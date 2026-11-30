#!/usr/bin/env bun
/**
 * 37_sbb_recovery_sweeper.ts — Wave 1A Live Solana Recovery Sweeper (sbb.money + AH Escrows)
 *
 * Sweeps ALL verified, OPSEC-safe, still-live Wave 1A recoveries directly into 331n (feePayer):
 *   - Lane A1 (ah-fees):    Auction House Fee Vaults (`update_auction_house` -> `331n` + `withdraw_from_fee`)
 *                           Safe even on nonce-hijacked authorities (`deltaAuthority === 0`, 0 lamports touch authority!).
 *   - Lane A2 (ah-escrows): Auction House Offer Escrows (`close_escrow_account` + atomic sweep -> `331n`)
 *                           STRICTLY gated to clean SystemProgram EOAs (`dataLen === 0`); HARD-BLOCKS nonce-hijacked / T22 wallets!
 *   - Lane A3 (candy):      Candy Machine v1/v2 `withdraw_funds` + atomic sweep -> `331n`
 *                           STRICTLY gated to clean SystemProgram EOAs (`dataLen === 0`); HARD-BLOCKS T22 404B wallets!
 *   - Lane A4 (dlmm):       Meteora DLMM empty (`all 70 bins L=0`) `close_position2` (`rent_receiver = 331n` directly!)
 *   - Lane A5 (serum):      Serum v3 empty (`baseTotal=0, quoteTotal=0, noOrders=true`) `CloseOpenOrders` (`dest = 331n` directly!)
 *   - Split (Fy61NW):       Accrues 1% of every confirmed recovery into `state/proceeds_split_sbb_recovery.json` via
 *                           `lib_proceeds_split.ts` v2 and executes ONE clean >= $1.10 combined sweep via
 *                           `flushCombinedProceedsSplits` at wave completion (zero < $1.00 Swig dust!).
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. Default is strictly DRY_RUN=1. LIVE broadcast requires BOTH `DRY_RUN=0` AND `--execute`
 *      (and NO `--dry-run` / `--plan`). `--dry-run` or `DRY_RUN=1` ALWAYS overrides `--execute`.
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes `state/sbb_recovery_wave1a_state.json`,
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
 *   DRY_RUN=1 bun run src/37_sbb_recovery_sweeper.ts --plan
 *   DRY_RUN=1 bun run src/37_sbb_recovery_sweeper.ts
 *   DRY_RUN=0 bun run src/37_sbb_recovery_sweeper.ts --execute
 *   DRY_RUN=0 bun run src/37_sbb_recovery_sweeper.ts --execute --lanes=ah-fees,ah-escrows,candy,dlmm,serum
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
  SYSVAR_RENT_PUBKEY,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js'
import { createCloseAccountInstruction } from '@solana/spl-token'
import { ATA_PROGRAM, loadManagerKeypair, RPC_URL, STATE_DIR, TOKEN_PROGRAM, WSOL_MINT } from './config'
import {
  accruePendingProceedsSplit,
  flushCombinedProceedsSplits,
  PROCEEDS_SPLIT_RECIPIENT_STR,
} from './lib_proceeds_split'
import { confirmByPolling, createConnection, log, sleep } from './tx'
import { deriveAta } from './whirlpool'

// ------------------------------------------------------------------- constants & program IDs
export const SBB_WAVE1A_STATE_FILE = path.join(STATE_DIR, 'sbb_recovery_wave1a_state.json')

const AUCTION_HOUSE_PROGRAM = new PublicKey('hausS13jsjafwWwGqZTUQRmWyvyxn9EQpqMwV1PBBmk')
const CANDY_V1_PROGRAM = new PublicKey('cndyAnrLdpjq1Ssp1z8xxDsB8dxe7u4HL5Nxi2K5WXZ')
const CANDY_V2_PROGRAM = new PublicKey('cndy3Z4yapfJBmL3ShUp5exZKqR3z33thTzeNMm2gRZ')
const METEORA_DLMM_PROGRAM = new PublicKey('LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo')
const SERUM_V3_PROGRAM = new PublicKey('9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin')

const PROTECTED_TORO_FLAGSHIP = new Set<string>([
  '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up',
  '88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB',
  '3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp',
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

const DEFAULT_LANES = ['ah-fees', 'ah-escrows', 'candy', 'dlmm', 'serum'] as const
type LaneName = (typeof DEFAULT_LANES)[number]

const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.SBB_PRIO_FEE ?? '5000')
const MAX_LEGACY_BYTES = 1_215

// Target public keys (all public on-chain addresses; dynamically audited live on RPC!)
const AH_FEE_WALLETS = [
  '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
  '7ihN8QaTfNoDTRTQGULCzbUT3PHwPDTu5Brcu4iT2paP',
  'D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE',
  'jbsdFgLWLcYWfPqBWAktzeyJ9EDLxyxpU4vYHhTAUJP',
] as const

const AH_ESCROW_CANDIDATES: ReadonlyArray<{ wallet: string; house: string; escrowPda: string }> = [
  {
    wallet: 'HyF5AZbWCfQV1EoGk1f3dBA9oUeMrWjx5QXNRreDzYwc',
    house: '3o9d13qUvEuuauhFrVom1vuCzgNsJifeaBYDPquaT73Y',
    escrowPda: 'CQNy9MtbSdv2Pqx1kE4VVhBxJ9J1aHGeMweMDVXFqnEn',
  },
  {
    wallet: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
    house: '4kWCif8bFVuntVbJrM39dU4m5MBGho66tcDG6pXay9yt',
    escrowPda: 'Gg9bTrWuCBu3huYti78bzhRyLuvXjjpCLBDNbZLNqwbw',
  },
  {
    wallet: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
    house: '61aKTJjyfYVDfCLcUkcF4YnNwzD5VfrJg8Ja47dJZdu1',
    escrowPda: '6ajGvd2bYBpFbV4L5RtAWwWg5qHLAFTH6yA9ixy1DLpx',
  },
  {
    wallet: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
    house: 'AoTS9Z8d7pe9sZ7coGUajK12TKaa9zbjRJa5UcZGxCnL',
    escrowPda: 'D7vjR6iTmkUFr1DC4itZWJmhzZFHG4NruXa9kaQYyddP',
  },
  {
    wallet: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
    house: 'DuKSLvL7iNkrB7a72XaQHEP7dtsqAuGpMMyvfnVHJsLK',
    escrowPda: 'Esdo3jNUZRLQDfb2GTKw89n3KQjAYbVPrRAawHvyiG7K',
  },
  {
    wallet: 'HtH9uiTPkZ4PS1LscbzfvfuMMmJdCTGav7N6Tfq6CCLU',
    house: 'DuKSLvL7iNkrB7a72XaQHEP7dtsqAuGpMMyvfnVHJsLK',
    escrowPda: '4gU34Z2mAVd9Jkotzow34i3XJpdWnDPwKhoDnyEsUs5h',
  },
  {
    wallet: 'D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE',
    house: '4CGznaPayA7JvXL6FCYQzSoKD9Sg7bKykb6iscGWwmqE',
    escrowPda: '9Vp6eg5jU8haX9tyJs7UzT6s91TKQspT4zsKqDip5xcs',
  },
  {
    wallet: 'D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE',
    house: '61aKTJjyfYVDfCLcUkcF4YnNwzD5VfrJg8Ja47dJZdu1',
    escrowPda: '26KmAHtMREaHjjQgLY3BsXTMCVVaEfMhZcGKSqHSXCBu',
  },
  {
    wallet: '6pyrvvkYqMYWmaugTFsy4kFVAdZhsNjSkwXtTvSCn1WH',
    house: '4kWCif8bFVuntVbJrM39dU4m5MBGho66tcDG6pXay9yt',
    escrowPda: 'Dpqjm1M6GAy696vk7wb4GZJjAf1w6ceHvmTv3dHSqb4G',
  },
]

const CANDY_WALLETS = [
  '5sBpMQgTi7phxqRnErfbwx29vUsbUZoy1MLgY7aXuqeo',
  '7L15s89MEW8T4GzjAn61mgMvcKy26N8s6PhHR4mDKd8e',
  '2ZS7w5kDmxopnnVL8dQaiDDitqrSNspjy8GLz9kvr3td',
  'HRtqsVx8KK1FLXbGRaKT479RJM6Q33aTsB99fbCpGkH7',
  '94novZTLy9QtzryKjDwFCRjvSbuY6Be9G9Wn9h2RGDCB',
  '4Nob9Ch4MZkcWELoizHKw7PYyszBbzr8LeQtVTBv1Pkw',
  '8bHQjYh6XCDBpWJWEyAvEVbie1JMDBz7561HJhxWidFC',
  '13JjA8Eux8AqBi1vxHbfcSyZpeyzfLdpf3orb8hRYRv2',
] as const

const DLMM_WALLETS = ['GnTdsyRzW2pdAeWbfWwU2Uut6ghLfW6R1dsDUyDEUHUU'] as const

const SERUM_WALLETS = [
  '4SmXnxM8bqRH2ZmDWYGK7zN4JJgLFEjBHa2kEnEbnftr',
  '95dGFxA6QBZ1Bgx2vc3ffEyHFAi5ogzJtt34QbbeVqS2',
  '4Nob9Ch4MZkcWELoizHKw7PYyszBbzr8LeQtVTBv1Pkw',
] as const

// ------------------------------------------------------------------- Anchor & Base58 helpers
function anchorDisc(name: string): Buffer {
  return crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)
}

const DISC = {
  ahUpdate: anchorDisc('update_auction_house'),
  ahWithdrawFromFee: anchorDisc('withdraw_from_fee'),
  ahCloseEscrow: anchorDisc('close_escrow_account'),
  candyWithdrawFunds: anchorDisc('withdraw_funds'),
  dlmmClosePosition2: anchorDisc('close_position2'),
  candyV1ConfigTag: Buffer.from([155, 12, 170, 224, 30, 250, 204, 130]),
  candyV2MachineTag: Buffer.from([51, 173, 177, 113, 25, 241, 109, 189]),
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
    // Pass 1: direct secret_b64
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

    // Pass 2: local keypair file (JSON array, embedded 64-byte array, or embedded base58 keypair)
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
          // Scan embedded 64-byte arrays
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
          // Scan embedded base58 64-byte keys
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
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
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
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      return await conn.getMultipleAccountsInfo(pks, 'confirmed')
    } catch (e) {
      if (attempt === 8) throw e
      await sleep(450 * attempt + Math.floor(Math.random() * 250))
    }
  }
  return []
}

async function getAccountInfoRetry(conn: Connection, pk: PublicKey) {
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      return await conn.getAccountInfo(pk, 'confirmed')
    } catch (e) {
      if (attempt === 8) throw e
      await sleep(450 * attempt + Math.floor(Math.random() * 250))
    }
  }
  return null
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

interface WalletOpsecInfo {
  wallet: string
  cleanEoa: boolean
  lamports: number
  owner: string
  dataLen: number
  nonceAuthority: string | null
}

async function inspectWalletsOpsec(conn: Connection, wallets: string[]): Promise<Map<string, WalletOpsecInfo>> {
  const uniq = Array.from(new Set(wallets))
  const out = new Map<string, WalletOpsecInfo>()
  for (let i = 0; i < uniq.length; i += 100) {
    const chunk = uniq.slice(i, i + 100)
    const infos = await getMultipleAccountsRetry(conn, chunk.map((w) => new PublicKey(w)))
    chunk.forEach((w, idx) => {
      const info = infos[idx]
      const cleanEoa =
        !info || (info.owner.equals(SystemProgram.programId) && info.data.length === 0 && !info.executable)
      let nonceAuthority: string | null = null
      if (info && info.owner.equals(SystemProgram.programId) && info.data.length === 80) {
        nonceAuthority = new PublicKey(info.data.subarray(8, 40)).toBase58()
      }
      out.set(w, {
        wallet: w,
        cleanEoa,
        lamports: info?.lamports ?? 0,
        owner: info ? info.owner.toBase58() : SystemProgram.programId.toBase58(),
        dataLen: info?.data.length ?? 0,
        nonceAuthority,
      })
    })
  }
  return out
}

export interface PlannedRecoveryTx {
  lane: LaneName
  label: string
  wallet: string
  signerKp: Keypair
  expectedGrossLamports: number
  cuLimit: number
  loadedDataLimitBytes?: number
  ixs: TransactionInstruction[]
  notes?: string
}

export interface BlockedRecoveryItem {
  lane: LaneName
  wallet: string
  target: string
  liveSol: number
  reason: string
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
  concurrentBalanceMoved: boolean
  sig: string | null
  error?: string
}

/**
 * Simulate with sigVerify: true + replaceRecentBlockhash: false + tight preBefore===preAfter bracket,
 * strictly enforcing `simDeltaWallet === 0` and `simDelta331 > 0` before optional LIVE broadcast.
 */
async function simulateAndMaybeExecuteTx(args: {
  conn: Connection
  manager: Keypair
  plan: PlannedRecoveryTx
  execute: boolean
}): Promise<ExecutedTxReceipt> {
  const { conn, manager, plan, execute } = args
  const payerStr = manager.publicKey.toBase58()
  const walletStr = plan.signerKp.publicKey.toBase58()
  const signers = manager.publicKey.equals(plan.signerKp.publicKey) ? [manager] : [manager, plan.signerKp]

  const budgetIxs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: plan.cuLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
  ]
  if (plan.loadedDataLimitBytes && plan.loadedDataLimitBytes > 0) {
    // ComputeBudget::SetLoadedAccountsDataSizeLimit = variant 4 + u32le(bytes)
    const buf = Buffer.alloc(5)
    buf[0] = 4
    buf.writeUInt32LE(Math.min(plan.loadedDataLimitBytes, 64 * 1024 * 1024), 1)
    budgetIxs.push(
      new TransactionInstruction({
        programId: ComputeBudgetProgram.programId,
        keys: [],
        data: buf,
      }),
    )
  }

  let rawBytes!: Buffer
  let lastValidBlockHeight = 0
  let simUnits = 0
  let simDelta331 = 0
  let simDeltaWallet = 0
  let concurrentMoved = false

  for (let attempt = 0; attempt < 3; attempt++) {
    const bh = await getLatestBlockhashRetry(conn)
    lastValidBlockHeight = bh.lastValidBlockHeight
    const tx = new Transaction({ feePayer: manager.publicKey, recentBlockhash: bh.blockhash })
    tx.add(...budgetIxs, ...plan.ixs)
    tx.sign(...signers)
    rawBytes = tx.serialize()
    if (rawBytes.length > MAX_LEGACY_BYTES) {
      throw new Error(`Wire overflow on ${plan.label}: ${rawBytes.length} > ${MAX_LEGACY_BYTES}`)
    }

    const inspectPks = [manager.publicKey, plan.signerKp.publicKey]
    const preBefore = await getMultipleAccountsRetry(conn, inspectPks)
    const preFpLam = preBefore[0]?.lamports ?? 0
    const preWalLam = preBefore[1]?.lamports ?? 0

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
        accounts: { encoding: 'base64', addresses: [payerStr, walletStr] },
      },
    ])

    const preAfter = await getMultipleAccountsRetry(conn, inspectPks)
    concurrentMoved =
      (preAfter[0]?.lamports ?? 0) !== preFpLam || (preAfter[1]?.lamports ?? 0) !== preWalLam

    const val = simResp.value
    simUnits = val.unitsConsumed ?? 0
    if (val.err !== null) {
      const errStr = JSON.stringify(val.err)
      log(`  [SIM FAIL] ${plan.label}: ${errStr} | logs=${(val.logs ?? []).slice(-6).join(' | ')}`)
      return {
        lane: plan.lane,
        label: plan.label,
        wallet: walletStr,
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
        concurrentBalanceMoved: concurrentMoved,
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

    if (!Array.isArray(val.accounts) || val.accounts.length < 2 || !val.accounts[0]) {
      throw new Error(`SIM_POST_ACCOUNTS_MISSING on ${plan.label}`)
    }
    const postFpLam = val.accounts[0].lamports
    const postWalLam = val.accounts[1] ? val.accounts[1].lamports : 0
    simDelta331 = postFpLam - preFpLam
    simDeltaWallet = postWalLam - preWalLam

    // IRON OPSEC INVARIANT: non-331n wallet lamport delta MUST be strictly === 0 (never leave dust for hijackers or drain wallet!)
    if (walletStr !== payerStr && simDeltaWallet !== 0) {
      throw new Error(
        `OPSEC INVARIANT FAILED on ${plan.label}: wallet ${walletStr.slice(0, 8)} delta=${simDeltaWallet} (expected 0)`,
      )
    }
    // PROFITABILITY INVARIANT: strictly net positive SOL delivered to 331n!
    if (simDelta331 <= 0) {
      throw new Error(`PROFIT GATE FAILED on ${plan.label}: simDelta331=${simDelta331} <= 0`)
    }
    break
  }

  log(
    `  [SIM OK] ${plan.label}: bytes=${rawBytes.length} cu=${simUnits} sigVerify=true ` +
      `delta331=+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL deltaWallet=${simDeltaWallet}`,
  )

  if (!execute) {
    return {
      lane: plan.lane,
      label: plan.label,
      wallet: walletStr,
      dryRun: true,
      status: 'SIM_OK',
      txBytes: rawBytes.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: simDelta331,
      simDelta331Sol: round(simDelta331 / LAMPORTS_PER_SOL, 6),
      simDeltaWalletLamports: simDeltaWallet,
      concurrentBalanceMoved: false,
      sig: null,
    }
  }

  // LIVE BROADCAST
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
      wallet: walletStr,
      dryRun: false,
      status: 'FAILED',
      txBytes: rawBytes.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: 0,
      simDelta331Sol: 0,
      simDeltaWalletLamports: simDeltaWallet,
      concurrentBalanceMoved: false,
      sig,
      error: errStr,
    }
  }
  log(`  [LIVE CONFIRMED] ${plan.label}: ${sig} (+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL -> 331n!)`)

  // Accrue 1% proceeds split into state/proceeds_split_sbb_recovery.json (flushed as ONE >= $1.10 sweep at wave end!)
  accruePendingProceedsSplit({
    source: 'sbb_recovery',
    grossLamports: BigInt(simDelta331),
    label: `${plan.label}:${sig.slice(0, 10)}`,
    dryRun: false,
  })

  return {
    lane: plan.lane,
    label: plan.label,
    wallet: walletStr,
    dryRun: false,
    status: 'CONFIRMED',
    txBytes: rawBytes.length,
    cu: simUnits,
    sigVerify: true,
    replaceRecentBlockhash: false,
    expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
    simDelta331Lamports: simDelta331,
    simDelta331Sol: round(simDelta331 / LAMPORTS_PER_SOL, 6),
    simDeltaWalletLamports: simDeltaWallet,
    concurrentBalanceMoved: false,
    sig,
  }
}

// ------------------------------------------------------------------- Lane Planners

async function planAhFeeVaults(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
  blocked: BlockedRecoveryItem[],
): Promise<PlannedRecoveryTx[]> {
  const plans: PlannedRecoveryTx[] = []

  for (const w of AH_FEE_WALLETS) {
    const kp = resolver.resolve(w)
    const accs = await rawRpc<Array<{ pubkey: string; account: { data: [string, string] } }>>('getProgramAccounts', [
      AUCTION_HOUSE_PROGRAM.toBase58(),
      { encoding: 'base64', filters: [{ memcmp: { offset: 168, bytes: w } }] },
    ])
    if (accs.length === 0) continue

    const parsed = accs
      .map((a) => {
        const d = Buffer.from(a.account.data[0], 'base64')
        if (d.length < 238) return null
        return {
          housePk: new PublicKey(a.pubkey),
          feeAccPk: new PublicKey(d.subarray(8, 40)),
          treDestPk: new PublicKey(d.subarray(72, 104)),
          feeDestPk: new PublicKey(d.subarray(104, 136)),
          treMintPk: new PublicKey(d.subarray(136, 168)),
          authorityPk: new PublicKey(d.subarray(168, 200)),
        }
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))

    const feeInfos = await getMultipleAccountsRetry(conn, parsed.map((p) => p.feeAccPk))
    for (let i = 0; i < parsed.length; i++) {
      const p = parsed[i]!
      const feeLam = feeInfos[i]?.lamports ?? 0
      if (feeLam < 100_000) continue // skip dust < 0.0001 SOL

      if (!kp) {
        blocked.push({
          lane: 'ah-fees',
          wallet: w,
          target: p.housePk.toBase58(),
          liveSol: round(feeLam / LAMPORTS_PER_SOL, 6),
          reason: 'NO_LOCAL_SIGNER',
        })
        continue
      }

      const ixs: TransactionInstruction[] = []
      let closeTempTreAta: PublicKey | null = null

      if (!p.feeDestPk.equals(manager.publicKey)) {
        // Determine treasuryWithdrawalDestination & owner cleanly with $0.00 stranded ATA rent
        let useTreDest = p.treDestPk
        let useTreDestOwner = p.treDestPk
        if (!p.treMintPk.equals(WSOL_MINT)) {
          const existingTreAcc = await getAccountInfoRetry(conn, p.treDestPk)
          if (existingTreAcc && existingTreAcc.owner.equals(TOKEN_PROGRAM) && existingTreAcc.data.length >= 64) {
            useTreDest = p.treDestPk
            useTreDestOwner = new PublicKey(existingTreAcc.data.subarray(32, 64))
          } else {
            // Existing treDest ATA was closed -> point temporarily to 331n ATA & close it atomically if newly created!
            const ata331 = deriveAta(manager.publicKey, p.treMintPk, TOKEN_PROGRAM)
            const ata331Info = await getAccountInfoRetry(conn, ata331)
            useTreDest = ata331
            useTreDestOwner = manager.publicKey
            if (!ata331Info) closeTempTreAta = ata331
          }
        }

        ixs.push(
          new TransactionInstruction({
            programId: AUCTION_HOUSE_PROGRAM,
            keys: [
              { pubkey: p.treMintPk, isSigner: false, isWritable: false },
              { pubkey: manager.publicKey, isSigner: true, isWritable: true },
              { pubkey: p.authorityPk, isSigner: true, isWritable: false },
              { pubkey: p.authorityPk, isSigner: false, isWritable: false },
              { pubkey: manager.publicKey, isSigner: false, isWritable: false }, // NEW feeWithdrawalDestination = 331n!
              { pubkey: useTreDest, isSigner: false, isWritable: true },
              { pubkey: useTreDestOwner, isSigner: false, isWritable: false },
              { pubkey: p.housePk, isSigner: false, isWritable: true },
              { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
              { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
            ],
            data: Buffer.concat([DISC.ahUpdate, Buffer.from([0, 0, 0])]),
          }),
        )
      }

      const amtBuf = Buffer.alloc(8)
      amtBuf.writeBigUInt64LE(BigInt(feeLam), 0)
      ixs.push(
        new TransactionInstruction({
          programId: AUCTION_HOUSE_PROGRAM,
          keys: [
            { pubkey: p.authorityPk, isSigner: true, isWritable: false },
            { pubkey: manager.publicKey, isSigner: false, isWritable: true }, // direct to 331n!
            { pubkey: p.feeAccPk, isSigner: false, isWritable: true },
            { pubkey: p.housePk, isSigner: false, isWritable: true },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: Buffer.concat([DISC.ahWithdrawFromFee, amtBuf]),
        }),
      )

      if (closeTempTreAta) {
        ixs.push(
          createCloseAccountInstruction(closeTempTreAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
        )
      }

      plans.push({
        lane: 'ah-fees',
        label: `ah-fee:${w.slice(0, 6)}:${p.housePk.toBase58().slice(0, 6)}`,
        wallet: w,
        signerKp: kp,
        expectedGrossLamports: feeLam,
        cuLimit: 120_000,
        ixs,
      })
    }
  }
  return plans
}

async function planAhOfferEscrows(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
  opsecMap: Map<string, WalletOpsecInfo>,
  blocked: BlockedRecoveryItem[],
): Promise<PlannedRecoveryTx[]> {
  const plans: PlannedRecoveryTx[] = []
  const escInfos = await getMultipleAccountsRetry(
    conn,
    AH_ESCROW_CANDIDATES.map((c) => new PublicKey(c.escrowPda)),
  )

  // Group clean claimable escrows per wallet so 1 tx sweeps all escrows for that wallet
  const byWallet = new Map<string, Array<{ housePk: PublicKey; escrowPk: PublicKey; bump: number; lamports: number }>>()

  for (let i = 0; i < AH_ESCROW_CANDIDATES.length; i++) {
    const c = AH_ESCROW_CANDIDATES[i]!
    const lam = escInfos[i]?.lamports ?? 0
    if (lam < 100_000) continue

    const opsec = opsecMap.get(c.wallet)
    const kp = resolver.resolve(c.wallet)
    if (!kp) {
      blocked.push({
        lane: 'ah-escrows',
        wallet: c.wallet,
        target: c.escrowPda,
        liveSol: round(lam / LAMPORTS_PER_SOL, 6),
        reason: 'NO_LOCAL_SIGNER',
      })
      continue
    }
    if (!opsec?.cleanEoa) {
      blocked.push({
        lane: 'ah-escrows',
        wallet: c.wallet,
        target: c.escrowPda,
        liveSol: round(lam / LAMPORTS_PER_SOL, 6),
        reason: `OPSEC_BLOCK_DIRTY_WALLET(owner=${opsec?.owner.slice(0, 8)},len=${opsec?.dataLen},nonceAuth=${opsec?.nonceAuthority?.slice(0, 8) ?? 'none'})`,
      })
      continue
    }

    const housePk = new PublicKey(c.house)
    const ownerPk = new PublicKey(c.wallet)
    const [derivedEscrow, bump] = PublicKey.findProgramAddressSync(
      [Buffer.from('auction_house'), housePk.toBuffer(), ownerPk.toBuffer()],
      AUCTION_HOUSE_PROGRAM,
    )
    if (!derivedEscrow.equals(new PublicKey(c.escrowPda))) {
      throw new Error(`Escrow PDA mismatch for ${c.wallet.slice(0, 8)} / ${c.house.slice(0, 8)}`)
    }
    const list = byWallet.get(c.wallet) ?? []
    list.push({ housePk, escrowPk: derivedEscrow, bump, lamports: lam })
    byWallet.set(c.wallet, list)
  }

  for (const [w, items] of byWallet.entries()) {
    const kp = resolver.resolve(w)!
    const totalLam = items.reduce((s, it) => s + it.lamports, 0)
    const ixs: TransactionInstruction[] = items.map(
      (it) =>
        new TransactionInstruction({
          programId: AUCTION_HOUSE_PROGRAM,
          keys: [
            { pubkey: kp.publicKey, isSigner: true, isWritable: true },
            { pubkey: it.escrowPk, isSigner: false, isWritable: true },
            { pubkey: it.housePk, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: Buffer.concat([DISC.ahCloseEscrow, Buffer.from([it.bump])]),
        }),
    )
    // Atomically sweep 100% of closed escrow lamports straight to 331n (deltaWallet === 0!)
    ixs.push(
      SystemProgram.transfer({
        fromPubkey: kp.publicKey,
        toPubkey: manager.publicKey,
        lamports: totalLam,
      }),
    )

    plans.push({
      lane: 'ah-escrows',
      label: `ah-escrow:${w.slice(0, 6)}:${items.length}x`,
      wallet: w,
      signerKp: kp,
      expectedGrossLamports: totalLam,
      cuLimit: 80_000 + items.length * 25_000,
      ixs,
    })
  }
  return plans
}

async function planCandyMachines(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
  opsecMap: Map<string, WalletOpsecInfo>,
  blocked: BlockedRecoveryItem[],
): Promise<PlannedRecoveryTx[]> {
  const plans: PlannedRecoveryTx[] = []
  const CM_DEFS = [
    { kind: 'cmv2' as const, program: CANDY_V2_PROGRAM, tag: DISC.candyV2MachineTag, hasCol: true },
    { kind: 'cmv1' as const, program: CANDY_V1_PROGRAM, tag: DISC.candyV1ConfigTag, hasCol: false },
  ]

  for (const w of CANDY_WALLETS) {
    const opsec = opsecMap.get(w)
    const kp = resolver.resolve(w)
    const found: Array<{
      kind: 'cmv1' | 'cmv2'
      program: PublicKey
      machinePk: PublicKey
      collectionPk: PublicKey | null
      lamports: number
      approxBytes: number
    }> = []

    for (const def of CM_DEFS) {
      const accs = await rawRpc<Array<{ pubkey: string; account: { lamports: number; data: [string, string]; space?: number } }>>(
        'getProgramAccounts',
        [
          def.program.toBase58(),
          {
            encoding: 'base64',
            dataSlice: { offset: 0, length: 48 },
            filters: [{ memcmp: { offset: 8, bytes: w } }],
          },
        ],
      )
      const valid = accs.filter((a) => {
        const d = Buffer.from(a.account.data[0], 'base64')
        return d.length >= 40 && d.subarray(0, 8).equals(def.tag) && a.account.lamports >= 100_000 && !PROTECTED_TORO_FLAGSHIP.has(a.pubkey)
      })
      const colPdas = def.hasCol
        ? valid.map((a) => PublicKey.findProgramAddressSync([Buffer.from('collection'), new PublicKey(a.pubkey).toBuffer()], def.program)[0])
        : []
      const colAccs = colPdas.length > 0 ? await getMultipleAccountsRetry(conn, colPdas) : []
      for (let i = 0; i < valid.length; i++) {
        const a = valid[i]!
        const machinePk = new PublicKey(a.pubkey)
        let collectionPk: PublicKey | null = null
        let totalLam = a.account.lamports
        if (def.hasCol) {
          const colAcc = colAccs[i]
          if (colAcc && colAcc.owner.equals(def.program)) {
            collectionPk = colPdas[i]!
            totalLam += colAcc.lamports
          }
        }
        const approxBytes = a.account.space ?? Math.ceil(a.account.lamports / 6960)
        found.push({
          kind: def.kind,
          program: def.program,
          machinePk,
          collectionPk,
          lamports: totalLam,
          approxBytes,
        })
      }
    }

    if (found.length === 0) continue

    if (!kp) {
      blocked.push({
        lane: 'candy',
        wallet: w,
        target: `${found.length} candy machines`,
        liveSol: round(found.reduce((s, f) => s + f.lamports, 0) / LAMPORTS_PER_SOL, 6),
        reason: 'NO_LOCAL_SIGNER',
      })
      continue
    }
    if (!opsec?.cleanEoa) {
      blocked.push({
        lane: 'candy',
        wallet: w,
        target: `${found.length} candy machines`,
        liveSol: round(found.reduce((s, f) => s + f.lamports, 0) / LAMPORTS_PER_SOL, 6),
        reason: `OPSEC_BLOCK_DIRTY_WALLET(owner=${opsec?.owner.slice(0, 8)},len=${opsec?.dataLen})`,
      })
      continue
    }

    // Batch cleanly (max 6 machines OR <= 10 MB loaded data per tx so Solana's loaded accounts cap is respected!)
    let batchIdx = 0
    for (let i = 0; i < found.length; ) {
      const batch: typeof found = []
      let batchBytes = 0
      while (i < found.length && batch.length < 6) {
        const next = found[i]!
        if (batch.length > 0 && batchBytes + next.approxBytes > 10 * 1024 * 1024) break
        batch.push(next)
        batchBytes += next.approxBytes
        i++
      }
      batchIdx++
      const batchLam = batch.reduce((s, f) => s + f.lamports, 0)
      const ixs: TransactionInstruction[] = batch.map((f) => {
        const keys = [
          { pubkey: f.machinePk, isSigner: false, isWritable: true },
          { pubkey: kp.publicKey, isSigner: true, isWritable: true },
        ]
        if (f.collectionPk) keys.push({ pubkey: f.collectionPk, isSigner: false, isWritable: true })
        return new TransactionInstruction({
          programId: f.program,
          keys,
          data: DISC.candyWithdrawFunds,
        })
      })
      // Atomically sweep 100% of closed Candy Machine rent straight to 331n!
      ixs.push(
        SystemProgram.transfer({
          fromPubkey: kp.publicKey,
          toPubkey: manager.publicKey,
          lamports: batchLam,
        }),
      )

      plans.push({
        lane: 'candy',
        label: `candy:${w.slice(0, 6)}:${batch[0]!.kind}#${batchIdx}(${batch.length}x)`,
        wallet: w,
        signerKp: kp,
        expectedGrossLamports: batchLam,
        cuLimit: 60_000 + batch.length * 30_000,
        loadedDataLimitBytes: Math.min(64 * 1024 * 1024, batchBytes + 4 * 1024 * 1024),
        ixs,
      })
    }
  }
  return plans
}

async function planMeteoraDlmmEmpty(
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
  blocked: BlockedRecoveryItem[],
): Promise<PlannedRecoveryTx[]> {
  const plans: PlannedRecoveryTx[] = []
  const [eventAuth] = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], METEORA_DLMM_PROGRAM)

  for (const w of DLMM_WALLETS) {
    const kp = resolver.resolve(w)
    const accs = await rawRpc<Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>>(
      'getProgramAccounts',
      [
        METEORA_DLMM_PROGRAM.toBase58(),
        { encoding: 'base64', filters: [{ memcmp: { offset: 40, bytes: w } }] },
      ],
    )
    for (const a of accs) {
      const d = Buffer.from(a.account.data[0], 'base64')
      if (d.length < 72 + 70 * 16) continue
      let nonZeroBins = 0
      for (let b = 0; b < 70; b++) {
        const lo = d.readBigUInt64LE(72 + b * 16)
        const hi = d.readBigUInt64LE(72 + b * 16 + 8)
        if (lo !== 0n || hi !== 0n) nonZeroBins++
      }
      if (nonZeroBins > 0) {
        blocked.push({
          lane: 'dlmm',
          wallet: w,
          target: a.pubkey,
          liveSol: round(a.account.lamports / LAMPORTS_PER_SOL, 6),
          reason: `NON_EMPTY_POSITION(${nonZeroBins}_bins_for_Wave1B)`,
        })
        continue
      }
      if (!kp) {
        blocked.push({
          lane: 'dlmm',
          wallet: w,
          target: a.pubkey,
          liveSol: round(a.account.lamports / LAMPORTS_PER_SOL, 6),
          reason: 'NO_LOCAL_SIGNER',
        })
        continue
      }

      plans.push({
        lane: 'dlmm',
        label: `dlmm-close:${w.slice(0, 6)}:${a.pubkey.slice(0, 6)}`,
        wallet: w,
        signerKp: kp,
        expectedGrossLamports: a.account.lamports,
        cuLimit: 80_000,
        ixs: [
          new TransactionInstruction({
            programId: METEORA_DLMM_PROGRAM,
            keys: [
              { pubkey: new PublicKey(a.pubkey), isSigner: false, isWritable: true },
              { pubkey: kp.publicKey, isSigner: true, isWritable: false },
              { pubkey: manager.publicKey, isSigner: false, isWritable: true }, // direct to 331n!
              { pubkey: eventAuth, isSigner: false, isWritable: false },
              { pubkey: METEORA_DLMM_PROGRAM, isSigner: false, isWritable: false },
            ],
            data: DISC.dlmmClosePosition2,
          }),
        ],
      })
    }
  }
  return plans
}

async function planSerumEmptyOpenOrders(
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
  blocked: BlockedRecoveryItem[],
): Promise<PlannedRecoveryTx[]> {
  const plans: PlannedRecoveryTx[] = []
  // Serum v3 CloseOpenOrders = [0x00, u32le(14)]
  const closeData = Buffer.from([0x00, 0x0e, 0x00, 0x00, 0x00])

  for (const w of SERUM_WALLETS) {
    const kp = resolver.resolve(w)
    const accs = await rawRpc<Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>>(
      'getProgramAccounts',
      [
        SERUM_V3_PROGRAM.toBase58(),
        { encoding: 'base64', filters: [{ dataSize: 3228 }, { memcmp: { offset: 45, bytes: w } }] },
      ],
    )
    const closable: Array<{ ooPk: PublicKey; marketPk: PublicKey; lamports: number }> = []
    for (const a of accs) {
      const d = Buffer.from(a.account.data[0], 'base64')
      const marketPk = new PublicKey(d.subarray(13, 45))
      const baseTotal = d.readBigUInt64LE(85)
      const quoteTotal = d.readBigUInt64LE(101)
      const freeLo = d.readBigUInt64LE(109)
      const freeHi = d.readBigUInt64LE(117)
      const noOrders = freeLo === 0xffffffffffffffffn && freeHi === 0xffffffffffffffffn
      if (baseTotal > 0n || quoteTotal > 0n || !noOrders) {
        blocked.push({
          lane: 'serum',
          wallet: w,
          target: a.pubkey,
          liveSol: round(a.account.lamports / LAMPORTS_PER_SOL, 6),
          reason: `HAS_OPEN_ORDERS_OR_FUNDS(base=${baseTotal},quote=${quoteTotal},noOrders=${noOrders}_for_Wave1B)`,
        })
        continue
      }
      closable.push({ ooPk: new PublicKey(a.pubkey), marketPk, lamports: a.account.lamports })
    }
    if (closable.length === 0) continue
    if (!kp) {
      blocked.push({
        lane: 'serum',
        wallet: w,
        target: `${closable.length} serum OOs`,
        liveSol: round(closable.reduce((s, x) => s + x.lamports, 0) / LAMPORTS_PER_SOL, 6),
        reason: 'NO_LOCAL_SIGNER',
      })
      continue
    }

    const totalLam = closable.reduce((s, x) => s + x.lamports, 0)
    plans.push({
      lane: 'serum',
      label: `serum-close:${w.slice(0, 6)}:${closable.length}x`,
      wallet: w,
      signerKp: kp,
      expectedGrossLamports: totalLam,
      cuLimit: 60_000 + closable.length * 25_000,
      ixs: closable.map(
        (c) =>
          new TransactionInstruction({
            programId: SERUM_V3_PROGRAM,
            keys: [
              { pubkey: c.ooPk, isSigner: false, isWritable: true },
              { pubkey: kp.publicKey, isSigner: true, isWritable: false },
              { pubkey: manager.publicKey, isSigner: false, isWritable: true }, // direct to 331n!
              { pubkey: c.marketPk, isSigner: false, isWritable: false },
            ],
            data: closeData,
          }),
      ),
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

  const modeBanner =
    cli.mode === 'plan'
      ? 'PLAN (READ-ONLY AUDIT)'
      : cli.execute
        ? 'LIVE MAINNET EXECUTE'
        : 'DRY-RUN SIMULATION (FAIL-CLOSED)'
  log(`=== 37_sbb_recovery_sweeper Wave 1A | ${modeBanner} | lanes=${Array.from(cli.lanes).join(',')} ===`)
  if (cli.explicitExecute && !cli.execute) {
    log('[guardrail] Fail-closed: LIVE requires BOTH DRY_RUN=0 AND --execute (and NO --dry-run/--plan) -> FORCING DRY-RUN')
  }

  const start331Lam = await getBalanceRetry(conn, manager.publicKey)
  log(`[live] 331n=${round(start331Lam / LAMPORTS_PER_SOL, 6)} SOL | splitRecipient=${PROCEEDS_SPLIT_RECIPIENT_STR}`)

  // Step 1: On-chain OPSEC scan of all target wallets
  const allWallets = [
    ...AH_FEE_WALLETS,
    ...AH_ESCROW_CANDIDATES.map((c) => c.wallet),
    ...CANDY_WALLETS,
    ...DLMM_WALLETS,
    ...SERUM_WALLETS,
  ]
  const opsecMap = await inspectWalletsOpsec(conn, allWallets)

  // Step 2: Plan every enabled lane live from on-chain RPC
  const plans: PlannedRecoveryTx[] = []
  const blocked: BlockedRecoveryItem[] = []

  if (cli.lanes.has('ah-fees')) plans.push(...(await planAhFeeVaults(conn, manager, resolver, blocked)))
  if (cli.lanes.has('ah-escrows')) plans.push(...(await planAhOfferEscrows(conn, manager, resolver, opsecMap, blocked)))
  if (cli.lanes.has('candy')) plans.push(...(await planCandyMachines(conn, manager, resolver, opsecMap, blocked)))
  if (cli.lanes.has('dlmm')) plans.push(...(await planMeteoraDlmmEmpty(manager, resolver, blocked)))
  if (cli.lanes.has('serum')) plans.push(...(await planSerumEmptyOpenOrders(manager, resolver, blocked)))

  const totalPlannedSol = round(plans.reduce((s, p) => s + p.expectedGrossLamports, 0) / LAMPORTS_PER_SOL, 6)
  const totalBlockedSol = round(blocked.reduce((s, b) => s + b.liveSol, 0), 6)
  log(
    `[plan] ${plans.length} claimable txs (${totalPlannedSol.toFixed(6)} SOL) | ` +
      `${blocked.length} opsec/key/wave1b blocked (${totalBlockedSol.toFixed(6)} SOL)`,
  )
  for (const b of blocked) {
    log(`  [BLOCKED] ${b.lane} ${b.wallet.slice(0, 8)}.. ${b.liveSol.toFixed(6)} SOL | ${b.reason}`)
  }

  const receipts: ExecutedTxReceipt[] = []
  if (cli.mode !== 'plan') {
    for (const plan of plans) {
      const rec = await simulateAndMaybeExecuteTx({
        conn,
        manager,
        plan,
        execute: cli.execute,
      })
      receipts.push(rec)
      if (cli.execute) await sleep(200)
    }
  }

  // Step 3: Swig-safe >= $1.10 combined 1% proceeds split flush -> Fy61NW...
  const totalRecoveredLamports = receipts
    .filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED')
    .reduce((s, r) => s + r.simDelta331Lamports, 0)
  const estWaveSplitSol = round((totalRecoveredLamports * 0.01) / LAMPORTS_PER_SOL, 6)

  let flushReport: Record<string, unknown> | null = null
  if (!cli.skipFlush && cli.mode !== 'plan') {
    const fl = await flushCombinedProceedsSplits({
      conn,
      manager,
      dryRun: !cli.execute,
      label: 'sbb-wave1a-flush',
    })
    flushReport = {
      action: fl.action,
      dryRun: fl.dryRun,
      solUsd: fl.solUsd,
      minSendUsd: fl.minSendUsd,
      minSendLamports: fl.minSendLamports.toString(),
      combinedPendingLamports: fl.combinedPendingLamports.toString(),
      sendLamports: fl.sendLamports.toString(),
      sendSol: round(Number(fl.sendLamports) / LAMPORTS_PER_SOL, 6),
      simOk: fl.simOk,
      broadcast: fl.broadcast,
      sig: fl.sig,
      recipientDeltaLam: fl.recipientDeltaLam.toString(),
      reason: fl.reason,
    }
    log(
      `[proceeds-split-flush] action=${fl.action} send=${round(Number(fl.sendLamports) / LAMPORTS_PER_SOL, 6)} SOL ` +
        `(wave1aEst1Pct=${estWaveSplitSol} SOL) sig=${fl.sig ?? 'none'} | ${fl.reason}`,
    )
  }

  const end331Lam = await getBalanceRetry(conn, manager.publicKey)
  const byLane: Record<string, { txs: number; ok: number; failed: number; recoveredSol: number }> = {}
  for (const r of receipts) {
    const row = byLane[r.lane] ?? { txs: 0, ok: 0, failed: 0, recoveredSol: 0 }
    row.txs += 1
    if (r.status === 'SIM_OK' || r.status === 'CONFIRMED') {
      row.ok += 1
      row.recoveredSol = round(row.recoveredSol + r.simDelta331Sol, 6)
    } else {
      row.failed += 1
    }
    byLane[r.lane] = row
  }

  const summary = {
    schemaVersion: '1.0.0',
    updatedAtUtc: new Date().toISOString(),
    wave: '1A',
    mode: cli.mode,
    dryRun: !cli.execute,
    feePayer: manager.publicKey.toBase58(),
    splitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
    toroSolUntouched: true,
    holosolUntouched: true,
    totals: {
      start331Sol: round(start331Lam / LAMPORTS_PER_SOL, 6),
      end331Sol: round(end331Lam / LAMPORTS_PER_SOL, 6),
      plannedTxCount: plans.length,
      plannedGrossSol: totalPlannedSol,
      okTxCount: receipts.filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED').length,
      failedTxCount: receipts.filter((r) => r.status === 'FAILED').length,
      recoveredNetSol: round(totalRecoveredLamports / LAMPORTS_PER_SOL, 6),
      estWave1PctSplitSol: estWaveSplitSol,
      blockedCount: blocked.length,
      blockedSol: totalBlockedSol,
      byLane,
    },
    proceedsSplitFlush: flushReport,
    blocked,
    receipts,
  }

  if (cli.execute) {
    writeJsonAtomic(SBB_WAVE1A_STATE_FILE, summary)
    log(`\n[DONE] LIVE Wave 1A receipt written -> state/sbb_recovery_wave1a_state.json`)
  } else {
    log(`\n[DONE] DRY-RUN complete — 0 state files written!`)
  }
  console.log(JSON.stringify(summary, null, 2))
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('[37_sbb_recovery_sweeper ERROR]', err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
