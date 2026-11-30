#!/usr/bin/env bun
/**
 * 33_alt_rent_reclaimer.ts — Clean Owned Address Lookup Table (ALT) Batch Rent Reclaimer
 *
 * Recovers ~2.2576 SOL (~$160) of pure rent locked inside 1,754 clean owned ALTs:
 *   - GnTdsyRzW2pdAeWbfWwU2Uut6ghLfW6R1dsDUyDEUHUU (1,751 ALTs = ~2.2424 SOL)
 *   - 2HDozvLZ8JPC8tuj5gKicAX3UX92AaKqXKkNGTyQgxC5 (3 ALTs = ~0.0152 SOL)
 *
 * HARD GUARDRAILS:
 *   1. STRICTLY FAIL-CLOSED: Live broadcast requires ALL THREE:
 *        DRY_RUN=0  AND  --execute  AND  NO --dry-run
 *      (--dry-run ALWAYS overrides --execute and DRY_RUN=0).
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes state/alt_reclaimer_state.json or calls
 *      recordNonToroFleetHarvest during dry-run / plan modes.
 *   3. STRICT OPSEC:
 *      - HARD-BLOCKS leaked wallet 89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY at all layers.
 *      - Verifies every target authority on-chain is a clean SystemProgram EOA (data.length === 0,
 *        not a durable nonce or program account).
 *      - Loads authority keypairs strictly IN-MEMORY from CLAIMS_VAULT_DIR; NEVER prints,
 *        logs, or persists private keys, seed bytes, or local user paths.
 *      - feePayer = recipient = 331n (~/hooked.json); asserts simulated authority lamport delta === 0.
 *   4. EVERY transaction is simulated with sigVerify: true and replaceRecentBlockhash: false
 *      BEFORE broadcast, verified <= 1,232 bytes, and on close-ready batches asserts net
 *      simulated SOL gain > 0 with bracketed preBefore === preAfter balance race protection.
 *   5. Uses SysvarS1otHashes111111111111111111111111111 directly on-chain to verify exact
 *      512-rooted-slot cooldown expiry (deactivationSlot < oldestSlotInSlotHashes) so zero
 *      close-ready batches fail from skipped slots.
 *   6. Wires recordNonToroFleetHarvest (70% 331n / 30% Beat #5 toroSOL Burn-to-NAV) ONLY on
 *      confirmed live close transactions (idempotent by tx signature).
 *
 * Modes:
 *   --phase plan         Read-only live RPC inventory & cooldown report
 *   --phase close-ready  Batch CloseLookupTable (recipient = 331n) for all cooled ALTs
 *   --phase deactivate   Batch DeactivateLookupTable for all active ALTs
 *   --phase full         close-ready -> deactivate all active -> poll SlotHashes cooldown
 *                        -> close-ready across all newly cooled ALTs
 *
 * Options:
 *   --batch-size <1..21>      ALTs per tx (default: 20; auto-capped to fit <= 1,232 bytes)
 *   --max-batches <N>         Limit batches per phase (in DRY_RUN, defaults to 1 for deactivate
 *                             unless --all-dry-batches is passed; unlimited in LIVE)
 *   --all-dry-batches         Simulate every batch in DRY_RUN instead of sampling
 *   --cu-price <microLam>     Priority fee in microLamports/CU (default: 5000 -> ~300 lam/tx)
 *   --min-331-sol <SOL>       Hard minimum 331n SOL floor during deactivate (default: 0.15)
 *   --poll-ms <ms>            SlotHashes cooldown poll interval during --phase full (default: 15000)
 *   --authority <pubkey>      Restrict to one clean allow-listed authority (rejects 89VB5Umv)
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
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { loadManagerKeypair, RPC_URL, STATE_DIR } from './config'
import { recordNonToroFleetHarvest } from './lib_fleet_to_floor'
import {
  AtomicProceedsSplitPlan,
  buildAtomicProceedsSplitIx,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  recordAtomicProceedsSplit,
} from './lib_proceeds_split'
import { confirmByPolling, createConnection, log, sleep } from './tx'

// ---------------------------------------------------------------- Constants
const ALT_PROGRAM_ID = AddressLookupTableProgram.programId
const SLOT_HASHES_SYSVAR = new PublicKey('SysvarS1otHashes111111111111111111111111111')
const U64_MAX = (1n << 64n) - 1n
const MAX_WIRE_BYTES = 1232
const MIN_COOLDOWN_SLOTS = 512n

// Hard OPSEC blocklist — NEVER load, query, sign, deactivate, or close
const BLOCKED_LEAKED_WALLET = '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY'

// Clean verified owned ALT authorities
const CLEAN_ALT_AUTHORITIES: readonly string[] = [
  'GnTdsyRzW2pdAeWbfWwU2Uut6ghLfW6R1dsDUyDEUHUU',
  '2HDozvLZ8JPC8tuj5gKicAX3UX92AaKqXKkNGTyQgxC5',
]

const STATE_FILE = path.join(STATE_DIR, 'alt_reclaimer_state.json')

const VAULT_FILENAMES = [
  'gmail_vault.json',
  'local_vault.json',
  'local_p2_vault.json',
  'blindspot_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
] as const

type Phase = 'plan' | 'close-ready' | 'deactivate' | 'full'

interface CliConfig {
  phase: Phase
  isLive: boolean
  dryRunReason: string
  batchSize: number
  maxBatches: number | null
  allDryBatches: boolean
  cuPriceMicroLamports: number
  min331Sol: number
  pollMs: number
  authorities: string[]
}

interface OwnedAltAccount {
  pubkey: string
  authority: string
  lamports: number
  deactivationSlot: bigint
  lastExtendedSlot: bigint
  addressCount: number
  status: 'active' | 'cooling' | 'ready_to_close'
}

interface SlotHashesSnapshot {
  currentSlot: bigint
  entryCount: number
  newestSlot: bigint
  oldestSlot: bigint
}

interface BatchExecRecord {
  phase: 'close-ready' | 'deactivate'
  authority: string
  batchIndex: number
  altCount: number
  wireBytes: number
  unitsConsumed: number
  expectedLamports: number
  simDelta331Lamports: number | null
  simDeltaAuthorityLamports: number | null
  sig: string | null
  confirmedSlot?: number
  txFeeLamports?: number
  netReclaimedLamports?: number
  status: 'SIM_OK' | 'CONFIRMED' | 'FAILED'
  error?: string
  timestampUtc: string
}

interface AltReclaimerState {
  schemaVersion: string
  updatedAtUtc: string
  recipient: string
  authorities: string[]
  totals: {
    deactivateTxsConfirmed: number
    altsDeactivated: number
    closeTxsConfirmed: number
    altsClosed: number
    grossReclaimedLamports: number
    totalTxFeesLamports: number
    netReclaimedLamports: number
    netReclaimedSol: number
    maxDeactivationSlotSeen: string | null
  }
  deactivatedAlts: Record<string, { sig: string; slot: number; authority: string }>
  closedAlts: Record<string, { sig: string; slot: number; lamports: number; authority: string }>
  recentBatches: BatchExecRecord[]
}

// ---------------------------------------------------------------- Helpers
function round(n: number, d = 6): number {
  if (!Number.isFinite(n)) return 0
  const f = 10 ** d
  return Math.round(n * f) / f
}

function parseArgs(argv: string[]): CliConfig {
  const getArg = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag)
    if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1]
    const eq = argv.find((a) => a.startsWith(`${flag}=`))
    return eq ? eq.slice(flag.length + 1) : undefined
  }

  const rawPhase = (getArg('--phase') ?? 'plan').trim().toLowerCase()
  if (rawPhase !== 'plan' && rawPhase !== 'close-ready' && rawPhase !== 'deactivate' && rawPhase !== 'full') {
    throw new Error(`Invalid --phase "${rawPhase}". Expected one of: plan, close-ready, deactivate, full`)
  }
  const phase = rawPhase as Phase

  const hasExecute = argv.includes('--execute')
  const hasDryRun = argv.includes('--dry-run')
  const envDryRun = process.env.DRY_RUN

  // Fail-closed live execution gate: requires DRY_RUN=0 AND --execute AND NO --dry-run
  let isLive = false
  let dryRunReason = 'default fail-closed DRY_RUN'
  if (phase === 'plan') {
    isLive = false
    dryRunReason = 'phase=plan (read-only)'
  } else if (hasDryRun) {
    isLive = false
    dryRunReason = '--dry-run flag overrides execution'
  } else if (!hasExecute) {
    isLive = false
    dryRunReason = 'missing --execute flag'
  } else if (envDryRun !== '0') {
    isLive = false
    dryRunReason = `DRY_RUN=${envDryRun ?? '<unset>'} (must explicitly set DRY_RUN=0)`
  } else {
    isLive = true
    dryRunReason = 'LIVE_EXECUTE_AUTHORIZED'
  }

  const rawBatch = Number(getArg('--batch-size') ?? '20')
  const batchSize = Math.max(1, Math.min(21, Number.isFinite(rawBatch) ? Math.floor(rawBatch) : 20))

  const rawMaxBatches = getArg('--max-batches')
  const maxBatches =
    rawMaxBatches !== undefined && Number.isFinite(Number(rawMaxBatches)) && Number(rawMaxBatches) > 0
      ? Math.floor(Number(rawMaxBatches))
      : null

  const allDryBatches = argv.includes('--all-dry-batches')

  const rawCuPrice = Number(getArg('--cu-price') ?? '5000')
  const cuPriceMicroLamports = Math.max(
    0,
    Math.min(250_000, Number.isFinite(rawCuPrice) ? Math.floor(rawCuPrice) : 5000),
  )

  const rawMin331 = Number(getArg('--min-331-sol') ?? '0.15')
  const min331Sol = Math.max(0.05, Number.isFinite(rawMin331) ? rawMin331 : 0.15)

  const rawPollMs = Number(getArg('--poll-ms') ?? '15000')
  const pollMs = Math.max(3000, Number.isFinite(rawPollMs) ? Math.floor(rawPollMs) : 15_000)

  const rawAuth = getArg('--authority')?.trim()
  let authorities: string[] = [...CLEAN_ALT_AUTHORITIES]
  if (rawAuth) {
    if (rawAuth === BLOCKED_LEAKED_WALLET) {
      throw new Error('OPSEC HARD BLOCK: 89VB5Umv is strictly forbidden in 33_alt_rent_reclaimer.ts')
    }
    if (!CLEAN_ALT_AUTHORITIES.includes(rawAuth)) {
      throw new Error(
        `Refusing non-allowlisted authority ${rawAuth.slice(0, 8)}... Allowed: ${CLEAN_ALT_AUTHORITIES.map((a) => a.slice(0, 8)).join(', ')}`,
      )
    }
    authorities = [rawAuth]
  }

  return {
    phase,
    isLive,
    dryRunReason,
    batchSize,
    maxBatches,
    allDryBatches,
    cuPriceMicroLamports,
    min331Sol,
    pollMs,
    authorities,
  }
}

/**
 * In-memory vault keypair resolver (strictly zero disk/console/log secret leakage).
 * Never resolves 89VB5Umv under any circumstance.
 */
class InMemoryVaultResolver {
  private readonly vaultDir: string
  private readonly cache = new Map<string, Keypair>()
  private readonly attempted = new Set<string>()
  private readonly vaultCache = new Map<string, Record<string, { secret_b64?: string; file?: string }>>()

  constructor() {
    this.vaultDir = process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')
  }

  resolve(pubkeyStr: string): Keypair | null {
    if (pubkeyStr === BLOCKED_LEAKED_WALLET) {
      throw new Error('OPSEC HARD BLOCK: Attempted to resolve forbidden leaked keypair 89VB5Umv')
    }
    const cached = this.cache.get(pubkeyStr)
    if (cached) return cached
    if (this.attempted.has(pubkeyStr)) return null
    this.attempted.add(pubkeyStr)

    if (!fs.existsSync(this.vaultDir)) return null
    for (const vf of VAULT_FILENAMES) {
      const full = path.join(this.vaultDir, vf)
      if (!fs.existsSync(full)) continue
      let solMap = this.vaultCache.get(vf)
      if (!solMap) {
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as {
            sol?: Record<string, { secret_b64?: string; file?: string }>
          }
          solMap = parsed.sol ?? {}
          this.vaultCache.set(vf, solMap)
        } catch {
          solMap = {}
          this.vaultCache.set(vf, solMap)
        }
      }
      const entry = solMap[pubkeyStr]
      if (!entry) continue
      let kp: Keypair | null = null
      try {
        if (typeof entry.secret_b64 === 'string') {
          const bytes = Buffer.from(entry.secret_b64, 'base64')
          if (bytes.length === 64) kp = Keypair.fromSecretKey(bytes)
          else if (bytes.length === 32) kp = Keypair.fromSeed(bytes)
        } else if (typeof entry.file === 'string' && fs.existsSync(entry.file)) {
          const raw = JSON.parse(fs.readFileSync(entry.file, 'utf8')) as number[]
          if (Array.isArray(raw) && raw.length === 64) {
            kp = Keypair.fromSecretKey(Uint8Array.from(raw))
          }
        }
      } catch {
        kp = null
      }
      if (kp && kp.publicKey.toBase58() === pubkeyStr) {
        this.cache.set(pubkeyStr, kp)
        return kp
      }
    }
    return null
  }
}

async function rpcPost(method: string, params: unknown[]): Promise<any> {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      const txt = await res.text()
      if (res.status === 429 || !res.ok) {
        if (attempt < 5) {
          await sleep(500 * (attempt + 1))
          continue
        }
        throw new Error(`RPC HTTP ${res.status} on ${method}`)
      }
      const parsed = JSON.parse(txt) as { result?: any; error?: any }
      if (!parsed.error) return parsed.result
      if (attempt < 5) await sleep(500 * (attempt + 1))
      else throw new Error(`RPC error on ${method}: ${JSON.stringify(parsed.error)}`)
    } catch (e) {
      if (attempt < 5) await sleep(500 * (attempt + 1))
      else throw e
    }
  }
}

/**
 * Verify authority is a clean SystemProgram EOA (not leaked 89VB, not a durable nonce or program account).
 */
async function assertAuthorityCleanOpsec(conn: Connection, authStr: string): Promise<void> {
  if (authStr === BLOCKED_LEAKED_WALLET) {
    throw new Error('OPSEC HARD BLOCK: 89VB5Umv is forbidden')
  }
  const pk = new PublicKey(authStr)
  if (!PublicKey.isOnCurve(pk.toBytes())) {
    throw new Error(`OPSEC BLOCK: Authority ${authStr.slice(0, 8)} is off-curve (PDA)`)
  }
  const info = await conn.getAccountInfo(pk, 'confirmed')
  if (info) {
    if (!info.owner.equals(SystemProgram.programId)) {
      throw new Error(
        `OPSEC BLOCK: Authority ${authStr.slice(0, 8)} owned by non-System program ${info.owner.toBase58().slice(0, 8)}`,
      )
    }
    if (info.data.length !== 0) {
      throw new Error(
        `OPSEC BLOCK: Authority ${authStr.slice(0, 8)} has non-zero data (${info.data.length} B — possible nonce hijack!)`,
      )
    }
    if (info.executable) {
      throw new Error(`OPSEC BLOCK: Authority ${authStr.slice(0, 8)} is executable`)
    }
  }
}

/**
 * Read SysvarS1otHashes on-chain to obtain the exact oldest rooted slot still inside SlotHashes.
 * Solana allows CloseLookupTable iff deactivationSlot < oldestSlotInSlotHashes (and currentSlot > deactivationSlot + 512).
 */
async function fetchSlotHashesSnapshot(conn: Connection): Promise<SlotHashesSnapshot> {
  const [info, curSlot] = await Promise.all([
    conn.getAccountInfo(SLOT_HASHES_SYSVAR, 'confirmed'),
    conn.getSlot('confirmed'),
  ])
  if (!info || info.data.length < 48) {
    throw new Error('Failed to fetch SysvarS1otHashes on-chain')
  }
  const buf = Buffer.from(info.data)
  const count = Number(buf.readBigUInt64LE(0))
  if (count <= 0 || buf.length < 8 + count * 40) {
    throw new Error(`Unexpected SysvarS1otHashes layout (count=${count}, len=${buf.length})`)
  }
  const newestSlot = buf.readBigUInt64LE(8)
  const oldestSlot = buf.readBigUInt64LE(8 + (count - 1) * 40)
  return {
    currentSlot: BigInt(curSlot),
    entryCount: count,
    newestSlot,
    oldestSlot,
  }
}

/**
 * Dynamically fetch all owned Address Lookup Tables on-chain for a given clean authority.
 * Uses Helius getProgramAccountsV2 with pagination (falls back cleanly to standard getProgramAccounts if needed).
 */
async function fetchOwnedAltsForAuthority(
  conn: Connection,
  authority: string,
  slotHashes: SlotHashesSnapshot,
): Promise<OwnedAltAccount[]> {
  if (authority === BLOCKED_LEAKED_WALLET) {
    throw new Error('OPSEC HARD BLOCK: Refusing to scan ALTs for 89VB5Umv')
  }

  const rawAccounts: { pubkey: string; lamports: number; data: Buffer }[] = []
  let usedV2 = false
  try {
    let paginationKey: string | undefined
    while (true) {
      const cfg: Record<string, unknown> = {
        encoding: 'base64',
        limit: 1000,
        filters: [{ memcmp: { offset: 22, bytes: authority } }],
      }
      if (paginationKey) cfg.paginationKey = paginationKey
      const res = await rpcPost('getProgramAccountsV2', [ALT_PROGRAM_ID.toBase58(), cfg])
      usedV2 = true
      for (const acc of res?.accounts ?? []) {
        rawAccounts.push({
          pubkey: acc.pubkey,
          lamports: Number(acc.account.lamports),
          data: Buffer.from(acc.account.data[0], 'base64'),
        })
      }
      paginationKey = res?.paginationKey
      if (!paginationKey) break
      await sleep(100)
    }
  } catch {
    if (!usedV2) {
      const gpa = await conn.getProgramAccounts(ALT_PROGRAM_ID, {
        commitment: 'confirmed',
        filters: [{ memcmp: { offset: 22, bytes: authority } }],
      })
      for (const g of gpa) {
        rawAccounts.push({
          pubkey: g.pubkey.toBase58(),
          lamports: g.account.lamports,
          data: Buffer.from(g.account.data),
        })
      }
    } else {
      throw new Error(`getProgramAccountsV2 pagination failed for ${authority.slice(0, 8)}`)
    }
  }

  const out: OwnedAltAccount[] = []
  const seen = new Set<string>()
  for (const r of rawAccounts) {
    if (seen.has(r.pubkey)) continue
    seen.add(r.pubkey)
    const d = r.data
    if (d.length < 56) continue
    const typeIndex = d.readUInt32LE(0)
    if (typeIndex !== 1) continue // 1 = LookupTable
    const authOption = d[21]
    if (authOption !== 1) continue // frozen (authority = None) cannot be deactivated or closed
    const parsedAuth = new PublicKey(d.subarray(22, 54)).toBase58()
    if (parsedAuth !== authority) continue

    const deactivationSlot = d.readBigUInt64LE(4)
    const lastExtendedSlot = d.readBigUInt64LE(12)
    const addressCount = Math.floor((d.length - 56) / 32)

    let status: OwnedAltAccount['status']
    if (deactivationSlot === U64_MAX) {
      status = 'active'
    } else if (
      deactivationSlot < slotHashes.oldestSlot &&
      slotHashes.currentSlot > deactivationSlot + MIN_COOLDOWN_SLOTS
    ) {
      status = 'ready_to_close'
    } else {
      status = 'cooling'
    }

    out.push({
      pubkey: r.pubkey,
      authority,
      lamports: r.lamports,
      deactivationSlot,
      lastExtendedSlot,
      addressCount,
      status,
    })
  }

  // Deterministic ordering by pubkey so resumable runs stay clean
  out.sort((a, b) => a.pubkey.localeCompare(b.pubkey))
  return out
}

function loadState(recipient: string, authorities: string[]): AltReclaimerState {
  if (fs.existsSync(STATE_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as AltReclaimerState
      if (parsed && parsed.totals && parsed.deactivatedAlts && parsed.closedAlts) {
        return parsed
      }
    } catch {
      /* re-init fresh state */
    }
  }
  return {
    schemaVersion: '1.0.0',
    updatedAtUtc: new Date().toISOString(),
    recipient,
    authorities,
    totals: {
      deactivateTxsConfirmed: 0,
      altsDeactivated: 0,
      closeTxsConfirmed: 0,
      altsClosed: 0,
      grossReclaimedLamports: 0,
      totalTxFeesLamports: 0,
      netReclaimedLamports: 0,
      netReclaimedSol: 0,
      maxDeactivationSlotSeen: null,
    },
    deactivatedAlts: {},
    closedAlts: {},
    recentBatches: [],
  }
}

function saveStateAtomic(state: AltReclaimerState): void {
  fs.mkdirSync(STATE_DIR, { recursive: true })
  state.updatedAtUtc = new Date().toISOString()
  state.totals.netReclaimedSol = round(state.totals.netReclaimedLamports / LAMPORTS_PER_SOL, 9)
  const tmp = `${STATE_FILE}.tmp.${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, STATE_FILE)
}

/**
 * Build a VersionedTransaction (v0) for a batch of ALTs, dynamically ensuring wire size <= 1,232 bytes.
 */
function buildAltBatchTx(
  phase: 'close-ready' | 'deactivate',
  batch: OwnedAltAccount[],
  feePayer: Keypair,
  authorityKp: Keypair,
  recentBlockhash: string,
  cuPriceMicroLamports: number,
): {
  tx: VersionedTransaction
  usedBatch: OwnedAltAccount[]
  wireBytes: number
  cuLimit: number
  splitPlan: AtomicProceedsSplitPlan | null
} {
  let working = [...batch]
  while (working.length > 0) {
    // DeactivateLookupTable uses ~3,200 CU/ALT, CloseLookupTable uses ~2,250 CU/ALT; 4,000 CU/ALT + 15k gives wide headroom
    const cuLimit = Math.min(200_000, Math.max(25_000, working.length * 4_000 + 15_000))
    const ixs: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit })]
    if (cuPriceMicroLamports > 0) {
      ixs.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPriceMicroLamports }))
    }

    for (const alt of working) {
      const lookupTable = new PublicKey(alt.pubkey)
      if (phase === 'close-ready') {
        ixs.push(
          AddressLookupTableProgram.closeLookupTable({
            lookupTable,
            authority: authorityKp.publicKey,
            recipient: feePayer.publicKey,
          }),
        )
      } else {
        ixs.push(
          AddressLookupTableProgram.deactivateLookupTable({
            lookupTable,
            authority: authorityKp.publicKey,
          }),
        )
      }
    }

    // Atomic 1% SOL proceeds split -> Fy61NW... on reclaimed ALT rent (authority delta stays strictly === 0!)
    let splitPlan: AtomicProceedsSplitPlan | null = null
    if (phase === 'close-ready') {
      const grossBatchLamports = working.reduce((s, a) => s + a.lamports, 0)
      splitPlan = buildAtomicProceedsSplitIx(feePayer.publicKey, grossBatchLamports, {
        source: 'alt',
        includePending: true,
        maxSendLamports: Math.floor(grossBatchLamports * 0.5),
      })
      if (splitPlan.ix) {
        ixs.push(splitPlan.ix)
      }
    }

    const msgV0 = new TransactionMessage({
      payerKey: feePayer.publicKey,
      recentBlockhash,
      instructions: ixs,
    }).compileToV0Message()
    const vtx = new VersionedTransaction(msgV0)
    const signers = feePayer.publicKey.equals(authorityKp.publicKey) ? [feePayer] : [feePayer, authorityKp]
    vtx.sign(signers)
    const wireBytes = vtx.serialize().length
    if (wireBytes <= MAX_WIRE_BYTES) {
      return { tx: vtx, usedBatch: working, wireBytes, cuLimit, splitPlan }
    }
    working = working.slice(0, working.length - 1)
  }
  throw new Error('Could not fit even 1 ALT instruction into 1,232-byte wire limit')
}

/**
 * Simulate with sigVerify: true + replaceRecentBlockhash: false + bracketed balance race check,
 * and if LIVE, broadcast + confirm + verify exact on-chain post-balance & Beat #5 credit.
 */
async function executeBatch(
  conn: Connection,
  phase: 'close-ready' | 'deactivate',
  batch: OwnedAltAccount[],
  batchIndex: number,
  feePayer: Keypair,
  authorityKp: Keypair,
  cfg: CliConfig,
  state: AltReclaimerState | null,
): Promise<{ rec: BatchExecRecord; usedCount: number; confirmedSlot?: number }> {
  const authStr = authorityKp.publicKey.toBase58()
  const fpStr = feePayer.publicKey.toBase58()

  // Hard 331n floor check BEFORE deactivate batches
  const cur331Lamports = await conn.getBalance(feePayer.publicKey, 'confirmed')
  if (phase === 'deactivate' && cur331Lamports < Math.floor(cfg.min331Sol * LAMPORTS_PER_SOL)) {
    throw new Error(
      `331n SOL floor guard triggered: ${round(cur331Lamports / LAMPORTS_PER_SOL, 6)} SOL < ${cfg.min331Sol} SOL floor`,
    )
  }

  let built!: ReturnType<typeof buildAltBatchTx>
  let simDelta331: number | null = null
  let simDeltaAuth: number | null = null
  let simUnits = 0
  let lastValidBlockHeight = 0

  // Retry up to 4 times if Keeper/Deadzone concurrently moved 331n lamports during the bracketed sim snapshot (fail-closed!)
  for (let simTry = 0; simTry < 4; simTry++) {
    const bh = await conn.getLatestBlockhash('confirmed')
    lastValidBlockHeight = bh.lastValidBlockHeight
    built = buildAltBatchTx(phase, batch, feePayer, authorityKp, bh.blockhash, cfg.cuPriceMicroLamports)

    const [preBeforeFp, preBeforeAuth] = await conn.getMultipleAccountsInfo(
      [feePayer.publicKey, authorityKp.publicKey],
      'confirmed',
    )
    const preFpLam = preBeforeFp?.lamports ?? 0
    const preAuthLam = preBeforeAuth?.lamports ?? 0

    const sim = await conn.simulateTransaction(built.tx, {
      sigVerify: true,
      replaceRecentBlockhash: false,
      commitment: 'confirmed',
      accounts: {
        encoding: 'base64',
        addresses: [fpStr, authStr],
      },
    })

    const [preAfterFp, preAfterAuth] = await conn.getMultipleAccountsInfo(
      [feePayer.publicKey, authorityKp.publicKey],
      'confirmed',
    )
    const concurrentMoved =
      (preAfterFp?.lamports ?? 0) !== preFpLam || (preAfterAuth?.lamports ?? 0) !== preAuthLam

    if (sim.value.err) {
      const errStr = JSON.stringify(sim.value.err)
      log(`SIM FAILED [${phase} #${batchIndex} auth=${authStr.slice(0, 8)} n=${built.usedBatch.length}]: ${errStr}`)
      for (const l of (sim.value.logs ?? []).slice(-8)) log(`  | ${l}`)
      return {
        rec: {
          phase,
          authority: authStr,
          batchIndex,
          altCount: built.usedBatch.length,
          wireBytes: built.wireBytes,
          unitsConsumed: sim.value.unitsConsumed ?? 0,
          expectedLamports: built.usedBatch.reduce((s, a) => s + a.lamports, 0),
          simDelta331Lamports: null,
          simDeltaAuthorityLamports: null,
          sig: null,
          status: 'FAILED',
          error: errStr,
          timestampUtc: new Date().toISOString(),
        },
        usedCount: built.usedBatch.length,
      }
    }

    const postFpLam = sim.value.accounts?.[0]?.lamports ?? null
    const postAuthLam = sim.value.accounts?.[1]?.lamports ?? null
    simUnits = sim.value.unitsConsumed ?? 0

    if (concurrentMoved) {
      if (simTry < 3) {
        log(`  [${phase} #${batchIndex}] Concurrent balance move during sim snapshot — retrying cleanly (${simTry + 1}/3)...`)
        await sleep(400)
        continue
      }
      throw new Error(`CONCURRENT_BALANCE_MOVED: preBefore !== preAfter persisted across 4 retries on ${phase} #${batchIndex}`)
    }

    if (postAuthLam === null || postFpLam === null) {
      throw new Error(`SIM ACCOUNT SNAPSHOT MISSING for ${phase} #${batchIndex}`)
    }
    simDeltaAuth = postAuthLam - preAuthLam
    if (simDeltaAuth !== 0) {
      throw new Error(
        `OPSEC ASSERTION FAILED: authority ${authStr.slice(0, 8)} lamport delta === ${simDeltaAuth} (expected 0)`,
      )
    }
    simDelta331 = postFpLam - preFpLam

    const expectedGrossLamports = built.usedBatch.reduce((s, a) => s + a.lamports, 0)
    const plannedSplitLamports = Number(built.splitPlan?.sendLamports ?? 0n)
    if (phase === 'close-ready') {
      if (simDelta331 <= 0) {
        throw new Error(`CLOSE PROFIT GATE FAILED: simDelta331=${simDelta331} <= 0`)
      }
      if (simDelta331 < expectedGrossLamports - plannedSplitLamports - 50_000) {
        throw new Error(
          `CLOSE RECLAIM SHORTFALL: simDelta331=${simDelta331} < expectedGross(${expectedGrossLamports}) - split(${plannedSplitLamports}) - 50_000`,
        )
      }
    }
    break
  }

  const expectedLamports = built.usedBatch.reduce((s, a) => s + a.lamports, 0)

  if (!cfg.isLive) {
    log(
      `[DRY-RUN SIM OK] ${phase} #${batchIndex} auth=${authStr.slice(0, 8)} alts=${built.usedBatch.length} ` +
        `bytes=${built.wireBytes}/${MAX_WIRE_BYTES} cu=${simUnits}/${built.cuLimit} ` +
        `simDelta331=${simDelta331 !== null ? `${simDelta331 >= 0 ? '+' : ''}${simDelta331} lam (${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL)` : 'n/a'} ` +
        `simDeltaAuth=${simDeltaAuth ?? 'n/a'} expectedGross=${round(expectedLamports / LAMPORTS_PER_SOL, 6)} SOL`,
    )
    return {
      rec: {
        phase,
        authority: authStr,
        batchIndex,
        altCount: built.usedBatch.length,
        wireBytes: built.wireBytes,
        unitsConsumed: simUnits,
        expectedLamports,
        simDelta331Lamports: simDelta331,
        simDeltaAuthorityLamports: simDeltaAuth,
        sig: null,
        status: 'SIM_OK',
        timestampUtc: new Date().toISOString(),
      },
      usedCount: built.usedBatch.length,
    }
  }

  // LIVE BROADCAST (strictly gated by DRY_RUN=0 + --execute + no --dry-run)
  const rawTx = Buffer.from(built.tx.serialize())
  const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true, maxRetries: 3 })
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawTx)
  if (conf.err) {
    const errStr = typeof conf.err === 'string' ? conf.err : JSON.stringify(conf.err)
    log(`LIVE TX FAILED [${phase} #${batchIndex}]: ${sig} err=${errStr}`)
    return {
      rec: {
        phase,
        authority: authStr,
        batchIndex,
        altCount: built.usedBatch.length,
        wireBytes: built.wireBytes,
        unitsConsumed: simUnits,
        expectedLamports,
        simDelta331Lamports: simDelta331,
        simDeltaAuthorityLamports: simDeltaAuth,
        sig,
        status: 'FAILED',
        error: errStr,
        timestampUtc: new Date().toISOString(),
      },
      usedCount: built.usedBatch.length,
    }
  }

  // Fetch confirmed tx meta for exact slot + exact fee (retry briefly for RPC indexing lag)
  let confirmedSlot = 0
  let txFeeLamports = 10_000 + Math.ceil((built.cuLimit * cfg.cuPriceMicroLamports) / 1_000_000)
  for (let t = 0; t < 4; t++) {
    const txRes = await conn.getTransaction(sig, {
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 0,
    })
    if (txRes) {
      confirmedSlot = txRes.slot
      if (txRes.meta?.fee !== undefined) txFeeLamports = txRes.meta.fee
      break
    }
    await sleep(400)
  }
  if (confirmedSlot === 0) {
    confirmedSlot = await conn.getSlot('confirmed')
  }

  const splitSentLamports = phase === 'close-ready' ? Number(built.splitPlan?.sendLamports ?? 0n) : 0
  const netReclaimedLamports =
    phase === 'close-ready' ? Math.max(0, expectedLamports - txFeeLamports - splitSentLamports) : -txFeeLamports

  const rec: BatchExecRecord = {
    phase,
    authority: authStr,
    batchIndex,
    altCount: built.usedBatch.length,
    wireBytes: built.wireBytes,
    unitsConsumed: simUnits,
    expectedLamports,
    simDelta331Lamports: simDelta331,
    simDeltaAuthorityLamports: simDeltaAuth,
    sig,
    confirmedSlot,
    txFeeLamports,
    netReclaimedLamports,
    status: 'CONFIRMED',
    timestampUtc: new Date().toISOString(),
  }

  // Persist resumable state + wire 70/30 Beat #5 Burn-to-NAV credit ONLY on confirmed live closes
  if (state) {
    state.totals.totalTxFeesLamports += txFeeLamports
    if (phase === 'deactivate') {
      state.totals.deactivateTxsConfirmed += 1
      state.totals.altsDeactivated += built.usedBatch.length
      const prevMax = state.totals.maxDeactivationSlotSeen ? BigInt(state.totals.maxDeactivationSlotSeen) : 0n
      if (BigInt(confirmedSlot) > prevMax) {
        state.totals.maxDeactivationSlotSeen = String(confirmedSlot)
      }
      for (const a of built.usedBatch) {
        state.deactivatedAlts[a.pubkey] = { sig, slot: confirmedSlot, authority: authStr }
      }
    } else {
      state.totals.closeTxsConfirmed += 1
      state.totals.altsClosed += built.usedBatch.length
      state.totals.grossReclaimedLamports += expectedLamports
      state.totals.netReclaimedLamports += netReclaimedLamports
      for (const a of built.usedBatch) {
        state.closedAlts[a.pubkey] = { sig, slot: confirmedSlot, lamports: a.lamports, authority: authStr }
      }
      if (netReclaimedLamports > 0) {
        recordNonToroFleetHarvest(netReclaimedLamports / LAMPORTS_PER_SOL, `alt-rent-reclaim:${authStr.slice(0, 8)}`, {
          txSig: sig,
          idempotencyKey: sig,
        })
      }
      if (built.splitPlan && (built.splitPlan.sendLamports > 0n || built.splitPlan.splitLamports > 0n)) {
        recordAtomicProceedsSplit({
          source: 'alt',
          grossLamports: built.splitPlan.grossLamports,
          sentLamports: built.splitPlan.sendLamports,
          splitLamports: built.splitPlan.splitLamports,
          signature: sig,
          label: `alt-close:${authStr.slice(0, 8)}:${built.usedBatch.length}`,
          idempotencyKey: sig,
          dryRun: false,
        })
        log(
          `  [PROCEEDS SPLIT 1%] sent=${round(Number(built.splitPlan.sendLamports) / LAMPORTS_PER_SOL, 6)} SOL -> ${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 8)}.. (atomic in ${sig.slice(0, 12)}..)`,
        )
      }
    }
    state.recentBatches = [...state.recentBatches.slice(-49), rec]
    saveStateAtomic(state)
  }

  log(
    `[LIVE CONFIRMED] ${phase} #${batchIndex} auth=${authStr.slice(0, 8)} alts=${built.usedBatch.length} ` +
      `slot=${confirmedSlot} bytes=${built.wireBytes} cu=${simUnits} fee=${txFeeLamports} lam ` +
      `${phase === 'close-ready' ? `netReclaimed=+${round(netReclaimedLamports / LAMPORTS_PER_SOL, 6)} SOL` : ''} sig=${sig}`,
  )

  return { rec, usedCount: built.usedBatch.length, confirmedSlot }
}

async function runPhaseBatches(
  conn: Connection,
  phase: 'close-ready' | 'deactivate',
  altsByAuth: Map<string, OwnedAltAccount[]>,
  feePayer: Keypair,
  signers: Map<string, Keypair>,
  cfg: CliConfig,
  state: AltReclaimerState | null,
): Promise<{
  batchesRun: number
  batchesFailed: number
  altsProcessed: number
  grossLamports: number
  maxSlot: bigint
  records: BatchExecRecord[]
}> {
  let batchesRun = 0
  let batchesFailed = 0
  let altsProcessed = 0
  let grossLamports = 0
  let maxSlot = 0n
  const records: BatchExecRecord[] = []

  // In DRY_RUN mode: close-ready simulates ALL ready batches (16 ALTs = 1 tx); deactivate defaults to 1 sample batch unless --max-batches or --all-dry-batches is set
  const effectiveMaxBatches =
    cfg.maxBatches !== null
      ? cfg.maxBatches
      : !cfg.isLive && !cfg.allDryBatches && phase === 'deactivate'
        ? 1
        : Number.MAX_SAFE_INTEGER

  for (const [auth, list] of altsByAuth) {
    const targets = list.filter((a) => (phase === 'close-ready' ? a.status === 'ready_to_close' : a.status === 'active'))
    if (targets.length === 0) continue

    const authKp = signers.get(auth)
    if (!authKp) {
      throw new Error(`Missing in-memory signer for clean authority ${auth.slice(0, 8)}`)
    }

    let cursor = 0
    while (cursor < targets.length && batchesRun < effectiveMaxBatches) {
      const slice = targets.slice(cursor, cursor + cfg.batchSize)
      const { rec, usedCount, confirmedSlot } = await executeBatch(
        conn,
        phase,
        slice,
        batchesRun + 1,
        feePayer,
        authKp,
        cfg,
        state,
      )
      records.push(rec)
      batchesRun += 1
      if (rec.status === 'FAILED') {
        batchesFailed += 1
        // Do not silently skip failed ALTs; stop authority loop cleanly so caller can inspect
        break
      }
      altsProcessed += usedCount
      grossLamports += rec.expectedLamports
      if (confirmedSlot && BigInt(confirmedSlot) > maxSlot) maxSlot = BigInt(confirmedSlot)
      cursor += usedCount
      if (cursor < targets.length && batchesRun < effectiveMaxBatches) {
        await sleep(cfg.isLive ? 250 : 120)
      }
    }
  }

  return { batchesRun, batchesFailed, altsProcessed, grossLamports, maxSlot, records }
}

async function scanAllAuthorities(
  conn: Connection,
  authorities: string[],
): Promise<{
  slotHashes: SlotHashesSnapshot
  byAuth: Map<string, OwnedAltAccount[]>
  summary: {
    totalAlts: number
    active: number
    cooling: number
    readyToClose: number
    totalSol: number
    activeSol: number
    coolingSol: number
    readyToCloseSol: number
    maxCoolingDeactivationSlot: bigint
  }
}> {
  const slotHashes = await fetchSlotHashesSnapshot(conn)
  const byAuth = new Map<string, OwnedAltAccount[]>()

  let totalAlts = 0
  let active = 0
  let cooling = 0
  let readyToClose = 0
  let totalLam = 0
  let activeLam = 0
  let coolingLam = 0
  let readyLam = 0
  let maxCoolingDeact = 0n

  for (const auth of authorities) {
    const alts = await fetchOwnedAltsForAuthority(conn, auth, slotHashes)
    byAuth.set(auth, alts)
    for (const a of alts) {
      totalAlts += 1
      totalLam += a.lamports
      if (a.status === 'active') {
        active += 1
        activeLam += a.lamports
      } else if (a.status === 'ready_to_close') {
        readyToClose += 1
        readyLam += a.lamports
      } else {
        cooling += 1
        coolingLam += a.lamports
        if (a.deactivationSlot > maxCoolingDeact) maxCoolingDeact = a.deactivationSlot
      }
    }
  }

  return {
    slotHashes,
    byAuth,
    summary: {
      totalAlts,
      active,
      cooling,
      readyToClose,
      totalSol: round(totalLam / LAMPORTS_PER_SOL, 6),
      activeSol: round(activeLam / LAMPORTS_PER_SOL, 6),
      coolingSol: round(coolingLam / LAMPORTS_PER_SOL, 6),
      readyToCloseSol: round(readyLam / LAMPORTS_PER_SOL, 6),
      maxCoolingDeactivationSlot: maxCoolingDeact,
    },
  }
}

async function main() {
  const cfg = parseArgs(process.argv.slice(2))
  const conn = createConnection()
  const feePayer = loadManagerKeypair()
  const fpStr = feePayer.publicKey.toBase58()

  log(
    `=== 33_alt_rent_reclaimer | phase=${cfg.phase} | mode=${cfg.isLive ? 'LIVE_EXECUTE' : 'DRY_RUN'} (${cfg.dryRunReason}) ===`,
  )
  log(
    `feePayer/recipient=${fpStr} | batchSize=${cfg.batchSize} | cuPrice=${cfg.cuPriceMicroLamports} uLam/CU | authorities=${cfg.authorities.length}`,
  )

  // 1. Verify OPSEC on every clean authority on-chain
  for (const auth of cfg.authorities) {
    await assertAuthorityCleanOpsec(conn, auth)
  }
  log(`OPSEC PASS: All ${cfg.authorities.length} target authorities verified clean SystemProgram EOAs (0 leaked 89VB5Umv)`)

  // 2. Dynamic on-chain scan of ALTs + SysvarS1otHashes
  const pre331Bal = await conn.getBalance(feePayer.publicKey, 'confirmed')
  const scan = await scanAllAuthorities(conn, cfg.authorities)
  log(
    `SlotHashes: curSlot=${scan.slotHashes.currentSlot} oldestSlot=${scan.slotHashes.oldestSlot} (entries=${scan.slotHashes.entryCount}) | 331n=${round(pre331Bal / LAMPORTS_PER_SOL, 6)} SOL`,
  )
  for (const [auth, alts] of scan.byAuth) {
    const act = alts.filter((a) => a.status === 'active')
    const rdy = alts.filter((a) => a.status === 'ready_to_close')
    const cool = alts.filter((a) => a.status === 'cooling')
    const sol = round(alts.reduce((s, a) => s + a.lamports, 0) / LAMPORTS_PER_SOL, 6)
    log(
      `  auth=${auth.slice(0, 8)}... total=${alts.length} (active=${act.length}, readyToClose=${rdy.length}, cooling=${cool.length}) rent=${sol} SOL`,
    )
  }

  const estDeactTxs = Math.ceil(scan.summary.active / cfg.batchSize)
  const estCloseTxs = Math.ceil(scan.summary.totalAlts / cfg.batchSize)
  const estTotalGasSol = round(((estDeactTxs + estCloseTxs) * 10_350) / LAMPORTS_PER_SOL, 6)
  log(
    `TOTAL INVENTORY: ${scan.summary.totalAlts} ALTs = ${scan.summary.totalSol} SOL ` +
      `(readyNow=${scan.summary.readyToClose} / ${scan.summary.readyToCloseSol} SOL, active=${scan.summary.active} / ${scan.summary.activeSol} SOL, cooling=${scan.summary.cooling} / ${scan.summary.coolingSol} SOL) | ` +
      `estFullGas=${estTotalGasSol} SOL (${estDeactTxs} deact + ${estCloseTxs} close txs) -> estNetReclaim=+${round(scan.summary.totalSol - estTotalGasSol, 6)} SOL`,
  )

  if (cfg.phase === 'plan') {
    log('Phase=plan complete (read-only, 0 transactions simulated or broadcast, 0 state files written).')
    return
  }

  // 3. Resolve in-memory signers ONLY for clean authorities that have work to sign (NEVER logs secrets!)
  const vault = new InMemoryVaultResolver()
  const signers = new Map<string, Keypair>()
  for (const auth of cfg.authorities) {
    const alts = scan.byAuth.get(auth) ?? []
    if (alts.length === 0) continue
    const kp = vault.resolve(auth)
    if (!kp) {
      throw new Error(
        `Unable to resolve in-memory signer for clean authority ${auth.slice(0, 8)} (set CLAIMS_VAULT_DIR to vault directory)`,
      )
    }
    signers.set(auth, kp)
  }
  log(`Signers loaded strictly in-memory: ${signers.size}/${cfg.authorities.length} (0 secrets logged)`)

  // State object ONLY created & written in LIVE mode (zero dry-run state mutation!)
  const state = cfg.isLive ? loadState(fpStr, cfg.authorities) : null

  if (cfg.phase === 'close-ready') {
    const res = await runPhaseBatches(conn, 'close-ready', scan.byAuth, feePayer, signers, cfg, state)
    log(
      `PHASE close-ready DONE (${cfg.isLive ? 'LIVE' : 'DRY-RUN'}): batches=${res.batchesRun} failed=${res.batchesFailed} ` +
        `alts=${res.altsProcessed} gross=${round(res.grossLamports / LAMPORTS_PER_SOL, 6)} SOL`,
    )
    if (res.batchesFailed > 0) process.exit(1)
    return
  }

  if (cfg.phase === 'deactivate') {
    const res = await runPhaseBatches(conn, 'deactivate', scan.byAuth, feePayer, signers, cfg, state)
    log(
      `PHASE deactivate DONE (${cfg.isLive ? 'LIVE' : 'DRY-RUN'}): batches=${res.batchesRun} failed=${res.batchesFailed} ` +
        `alts=${res.altsProcessed} (${round(res.grossLamports / LAMPORTS_PER_SOL, 6)} SOL scheduled for ~512-slot cooldown)`,
    )
    if (res.batchesFailed > 0) process.exit(1)
    return
  }

  // cfg.phase === 'full'
  // Step A: Close any already-cooled ALTs right away (instant SOL inflow into 331n!)
  if (scan.summary.readyToClose > 0) {
    log(`--- FULL STEP 1/3: close-ready (${scan.summary.readyToClose} cooled ALTs = ${scan.summary.readyToCloseSol} SOL) ---`)
    const closeRes1 = await runPhaseBatches(conn, 'close-ready', scan.byAuth, feePayer, signers, cfg, state)
    if (closeRes1.batchesFailed > 0) {
      throw new Error(`Step 1 close-ready had ${closeRes1.batchesFailed} failed batch(es)`)
    }
  }

  // Step B: Deactivate all active ALTs
  let maxDeactSlot = scan.summary.maxCoolingDeactivationSlot
  if (scan.summary.active > 0) {
    log(`--- FULL STEP 2/3: deactivate (${scan.summary.active} active ALTs = ${scan.summary.activeSol} SOL) ---`)
    const deactRes = await runPhaseBatches(conn, 'deactivate', scan.byAuth, feePayer, signers, cfg, state)
    if (deactRes.batchesFailed > 0) {
      throw new Error(`Step 2 deactivate had ${deactRes.batchesFailed} failed batch(es)`)
    }
    if (deactRes.maxSlot > maxDeactSlot) maxDeactSlot = deactRes.maxSlot
  }

  if (!cfg.isLive) {
    log(
      `[DRY-RUN FULL PROOF COMPLETE] Simulated close-ready + deactivate with sigVerify:true (skipping 512-slot live cooldown wait in dry-run; 0 txs broadcast, 0 state files written).`,
    )
    return
  }

  // Step C (LIVE ONLY): Poll SysvarS1otHashes until ALL cooling ALTs age out of SlotHashes, closing in waves cleanly
  while (true) {
    const postScan = await scanAllAuthorities(conn, cfg.authorities)
    if (postScan.summary.readyToClose > 0) {
      log(
        `--- FULL STEP 3/3: Closing ${postScan.summary.readyToClose} cooled ALTs (${postScan.summary.readyToCloseSol} SOL) ---`,
      )
      const closeRes2 = await runPhaseBatches(conn, 'close-ready', postScan.byAuth, feePayer, signers, cfg, state)
      if (closeRes2.batchesFailed > 0) {
        throw new Error(`Step 3 close-ready had ${closeRes2.batchesFailed} failed batch(es)`)
      }
      continue
    }
    if (postScan.summary.cooling === 0) break
    const targetDeact =
      postScan.summary.maxCoolingDeactivationSlot > maxDeactSlot
        ? postScan.summary.maxCoolingDeactivationSlot
        : maxDeactSlot
    const sh = postScan.slotHashes
    const slotsRemaining = targetDeact + 516n > sh.currentSlot ? targetDeact + 516n - sh.currentSlot : 0n
    log(
      `  [COOLDOWN POLL] cooling=${postScan.summary.cooling} (${postScan.summary.coolingSol} SOL) | ` +
        `curSlot=${sh.currentSlot} oldestInSlotHashes=${sh.oldestSlot} targetMaxDeact=${targetDeact} remaining~=${slotsRemaining} slots`,
    )
    await sleep(cfg.pollMs)
  }

  const post331Bal = await conn.getBalance(feePayer.publicKey, 'confirmed')
  log(
    `=== FULL LIVE RECLAIM COMPLETE | 331n: ${round(pre331Bal / LAMPORTS_PER_SOL, 6)} -> ${round(post331Bal / LAMPORTS_PER_SOL, 6)} SOL | ` +
      `state totals: closed=${state?.totals.altsClosed ?? 0}, gross=${round((state?.totals.grossReclaimedLamports ?? 0) / LAMPORTS_PER_SOL, 6)} SOL, ` +
      `fees=${round((state?.totals.totalTxFeesLamports ?? 0) / LAMPORTS_PER_SOL, 6)} SOL, net=+${state?.totals.netReclaimedSol ?? 0} SOL ===`,
  )
}

main().catch((err) => {
  console.error('FATAL:', err instanceof Error ? err.message : err)
  process.exit(1)
})
