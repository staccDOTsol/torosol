/**
 * lib_proceeds_split.ts — Ongoing Batched (>= $1.10 USD) 1% SOL Proceeds Split Engine (v2.0.0).
 *
 * Routes 1% (100 bps) of realized SOL proceeds to Stacc's designated Swig recipient vault:
 *   Fy61NWqRs2NgMH1vPu6tY518PbBKh6JbN9ydav1QPFay
 *
 * Why >= $1.10 USD batching (v2.0.0):
 * - Swig auto-sweeps incoming deposits >= $1.00 USD via DepositNative, while micro-dust transfers
 *   (< $1) sit uncredited on-chain. Using a dynamic $1.10 USD floor (10% buffer over $1, clamped to
 *   [0.012, 0.025] SOL based on live SOL/USD) eliminates dust completely while sending clean sweeps.
 *
 * Design invariants:
 * - Per-engine atomic state files (`state/proceeds_split_<source>.json` via brief per-source lock
 *   + tmp + renameSync) so concurrent LaunchAgents (Keeper, Fleet, Deadzone, Harvester, Recovery, CLI)
 *   NEVER race or lose mid-flight accruals.
 * - Cross-engine aggregated flusher (`flushCombinedProceedsSplits`) sums `pendingLamports` across ALL
 *   `state/proceeds_split_*.json` files, guards with a global `.proceeds_split_flush.lock`, verifies
 *   `sigVerify: true` + exact post-tx recipient delta + `331n >= 0.25 SOL`, broadcasts ONE clean
 *   `>= $1.10 USD` transfer, and debits each source via **delta-subtraction** (preserving any concurrent
 *   accrual that landed during tx confirmation!).
 * - STRICT zero-mutation dry-run guard: when `dryRun === true`, NO state file and NO lockfile is ever
 *   created or written.
 * - Zero double-taxing: harvest-time proceeds accrue once per source, and downstream carriers / flushers
 *   drain ONLY `pendingLamports` without re-counting gross proceeds.
 * - Zero secrets, zero private keys, zero local paths.
 */
import {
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
import fs from 'node:fs'
import path from 'node:path'
import { SOL_USDC_ORACLE_POOL, STATE_DIR } from './config'
import { confirmByPolling, log } from './tx'
import { parseWhirlpool, sqrtPriceX64ToPrice } from './whirlpool'

export const PROCEEDS_SPLIT_VERSION = '2.0.0'
export const PROCEEDS_SPLIT_RECIPIENT_STR = 'Fy61NWqRs2NgMH1vPu6tY518PbBKh6JbN9ydav1QPFay'
export const PROCEEDS_SPLIT_RECIPIENT = new PublicKey(PROCEEDS_SPLIT_RECIPIENT_STR)
export const PROCEEDS_SPLIT_BPS = 100 // 1.00%

export const PROCEEDS_SPLIT_MIN_USD = Math.max(1.0, Number(process.env.PROCEEDS_SPLIT_MIN_USD ?? '1.10'))
export const PROCEEDS_SPLIT_SOL_USD_FALLBACK = Math.max(
  1,
  Number(process.env.PROCEEDS_SPLIT_SOL_USD_FALLBACK ?? '70'),
)
export const PROCEEDS_SPLIT_MIN_LAMPORTS_FLOOR = 12_000_000n // 0.012 SOL
export const PROCEEDS_SPLIT_MIN_LAMPORTS_CEIL = 25_000_000n // 0.025 SOL
export const PROCEEDS_SPLIT_PRICE_CACHE_MS = 5 * 60_000 // 5m price cache
export const PROCEEDS_SPLIT_HARD_MIN_POST_TX_SOL = 0.25

const MAX_RECENT_TXS = 50
const SOURCE_LOCK_STALE_MS = 15_000
const SOURCE_LOCK_WAIT_MS = 2_000
const COMBINED_FLUSH_LOCK_STALE_MS = 120_000
const DEFAULT_FLUSH_CU_LIMIT = 15_000
const DEFAULT_FLUSH_PRIO_FEE = Number(process.env.PROCEEDS_SPLIT_PRIO_FEE ?? '4000')
const TX_FEE_BUFFER_LAMPORTS = 50_000n
const WSOL_MINT_STR = 'So11111111111111111111111111111111111111112'

const WAIT_SAB = new Int32Array(new SharedArrayBuffer(4))

function resolveStateDir(): string {
  const override = process.env.PROCEEDS_SPLIT_STATE_DIR?.trim()
  return override || STATE_DIR
}

export interface ProceedsSplitTxRecord {
  ts: string
  source: string
  grossLamports: string
  splitDueLamports: string
  sentLamports: string
  sentSol: number
  signature: string | null
  label?: string
  idempotencyKey?: string
}

export interface ProceedsSplitState {
  version: string
  source: string
  recipient: string
  bps: number
  updatedAt: string
  totalGrossLamports: string
  totalSplitDueLamports: string
  totalSentLamports: string
  totalSentSol: number
  pendingLamports: string
  pendingSol: number
  txCount: number
  idempotencyKeys: string[]
  recentTxs: ProceedsSplitTxRecord[]
}

export interface AtomicProceedsSplitPlan {
  ix: TransactionInstruction | null
  source: string
  recipient: PublicKey
  bps: number
  grossLamports: bigint
  splitLamports: bigint
  pendingBefore: bigint
  desiredLamports: bigint
  minSendLamports: bigint
  minSendUsd: number
  sendLamports: bigint
  pendingRemainder: bigint
  deferredBelowMin: boolean
}

export interface ProceedsSplitAggregatedTotals {
  recipient: string
  bps: number
  totalGrossLamports: bigint
  totalGrossSol: number
  totalSplitDueLamports: bigint
  totalSplitDueSol: number
  totalSentLamports: bigint
  totalSentSol: number
  pendingLamports: bigint
  pendingSol: number
  txCount: number
  sources: string[]
  bySource: Record<
    string,
    {
      totalGrossSol: number
      totalSplitDueSol: number
      totalSentSol: number
      pendingLamports: string
      pendingSol: number
      txCount: number
      updatedAt: string
    }
  >
}

export interface SolUsdPriceQuote {
  solUsd: number
  source: string
  fetchedAtMs: number
  minSendUsd: number
  minSendLamports: bigint
}

export interface DebitPendingDeltaResult {
  source: string
  prevPendingLamports: bigint
  debitedLamports: bigint
  nextPendingLamports: bigint
  preservedConcurrentLamports: bigint
  state: ProceedsSplitState
}

export type CombinedFlushAction =
  | 'nothing_pending'
  | 'below_min_threshold'
  | 'locked_busy'
  | 'insufficient_headroom'
  | 'simulated_dry_run'
  | 'flushed_live'

export interface CombinedFlushSourceAllocation {
  source: string
  snapshotPendingLamports: bigint
  flushLamports: bigint
  postPendingLamports?: bigint
  preservedConcurrentLamports?: bigint
}

export interface CombinedFlushResult {
  action: CombinedFlushAction
  dryRun: boolean
  forced: boolean
  solUsd: number
  priceSource: string
  minSendUsd: number
  minSendLamports: bigint
  combinedPendingLamports: bigint
  sendLamports: bigint
  simOk: boolean
  broadcast: boolean
  sig: string | null
  cu: number
  txBytes: number
  payerBeforeLam: bigint
  payerAfterLam: bigint
  recipientBeforeLam: bigint
  recipientAfterLam: bigint
  recipientDeltaLam: bigint
  sources: CombinedFlushSourceAllocation[]
  reason: string
}

// ------------------------------------------------------------------- SOL/USD price cache & threshold

let cachedSolUsd: { solUsd: number; source: string; fetchedAtMs: number } | null = null

export function computeMinSendLamportsForSolUsd(
  solUsd?: number,
  minUsd: number = PROCEEDS_SPLIT_MIN_USD,
): bigint {
  const effectiveUsd =
    typeof solUsd === 'number' && Number.isFinite(solUsd) && solUsd > 0
      ? solUsd
      : PROCEEDS_SPLIT_SOL_USD_FALLBACK
  const effectiveMinUsd = Number.isFinite(minUsd) && minUsd > 0 ? minUsd : PROCEEDS_SPLIT_MIN_USD
  const raw = BigInt(Math.ceil((effectiveMinUsd / effectiveUsd) * LAMPORTS_PER_SOL))
  if (raw < PROCEEDS_SPLIT_MIN_LAMPORTS_FLOOR) return PROCEEDS_SPLIT_MIN_LAMPORTS_FLOOR
  if (raw > PROCEEDS_SPLIT_MIN_LAMPORTS_CEIL) return PROCEEDS_SPLIT_MIN_LAMPORTS_CEIL
  return raw
}

export function setProceedsSplitSolUsdPrice(solUsd: number, source = 'injected'): void {
  if (!Number.isFinite(solUsd) || solUsd <= 1) return
  cachedSolUsd = { solUsd, source, fetchedAtMs: Date.now() }
}

function peekTelemetrySolUsd(): { solUsd: number; fetchedAtMs: number } | null {
  try {
    const p = path.join(STATE_DIR, 'fleet_telemetry.json')
    if (!fs.existsSync(p)) return null
    const st = fs.statSync(p)
    if (Date.now() - st.mtimeMs > 10 * 60_000) return null
    const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as { solPriceUsd?: number }
    const px = Number(raw?.solPriceUsd ?? 0)
    if (Number.isFinite(px) && px > 1) return { solUsd: px, fetchedAtMs: st.mtimeMs }
  } catch {
    /* ignore read-only fallback */
  }
  return null
}

export function getCachedSolUsdPrice(): SolUsdPriceQuote {
  const now = Date.now()
  if (cachedSolUsd && now - cachedSolUsd.fetchedAtMs <= PROCEEDS_SPLIT_PRICE_CACHE_MS) {
    return {
      solUsd: cachedSolUsd.solUsd,
      source: cachedSolUsd.source,
      fetchedAtMs: cachedSolUsd.fetchedAtMs,
      minSendUsd: PROCEEDS_SPLIT_MIN_USD,
      minSendLamports: computeMinSendLamportsForSolUsd(cachedSolUsd.solUsd),
    }
  }
  const tel = peekTelemetrySolUsd()
  if (tel) {
    cachedSolUsd = { solUsd: tel.solUsd, source: 'fleet_telemetry', fetchedAtMs: tel.fetchedAtMs }
    return {
      solUsd: tel.solUsd,
      source: 'fleet_telemetry',
      fetchedAtMs: tel.fetchedAtMs,
      minSendUsd: PROCEEDS_SPLIT_MIN_USD,
      minSendLamports: computeMinSendLamportsForSolUsd(tel.solUsd),
    }
  }
  return {
    solUsd: PROCEEDS_SPLIT_SOL_USD_FALLBACK,
    source: 'fallback',
    fetchedAtMs: now,
    minSendUsd: PROCEEDS_SPLIT_MIN_USD,
    minSendLamports: computeMinSendLamportsForSolUsd(PROCEEDS_SPLIT_SOL_USD_FALLBACK),
  }
}

export function getProceedsSplitMinSendLamports(
  solUsdOverride?: number,
  minUsd: number = PROCEEDS_SPLIT_MIN_USD,
): bigint {
  if (typeof solUsdOverride === 'number' && Number.isFinite(solUsdOverride) && solUsdOverride > 1) {
    return computeMinSendLamportsForSolUsd(solUsdOverride, minUsd)
  }
  const q = getCachedSolUsdPrice()
  return computeMinSendLamportsForSolUsd(q.solUsd, minUsd)
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 3_000): Promise<any | null> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const resp = await fetch(url, { signal: ctrl.signal, headers: { accept: 'application/json' } })
    if (!resp.ok) return null
    return await resp.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function resolveProceedsSplitSolUsdPrice(opts?: {
  conn?: Connection
  forceRefresh?: boolean
  minUsd?: number
}): Promise<SolUsdPriceQuote> {
  const minUsd = opts?.minUsd ?? PROCEEDS_SPLIT_MIN_USD
  const now = Date.now()
  if (
    !opts?.forceRefresh &&
    cachedSolUsd &&
    cachedSolUsd.source !== 'fallback' &&
    now - cachedSolUsd.fetchedAtMs <= PROCEEDS_SPLIT_PRICE_CACHE_MS
  ) {
    return {
      solUsd: cachedSolUsd.solUsd,
      source: cachedSolUsd.source,
      fetchedAtMs: cachedSolUsd.fetchedAtMs,
      minSendUsd: minUsd,
      minSendLamports: computeMinSendLamportsForSolUsd(cachedSolUsd.solUsd, minUsd),
    }
  }

  // 1) On-chain Orca SOL/USDC Whirlpool oracle (fastest, 0 HTTP rate limits)
  if (opts?.conn) {
    try {
      const acc = await opts.conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed')
      if (acc?.data) {
        const px = sqrtPriceX64ToPrice(parseWhirlpool(acc.data).sqrtPrice, 9, 6)
        if (Number.isFinite(px) && px > 1 && px < 100_000) {
          cachedSolUsd = { solUsd: px, source: 'orca_sol_usdc', fetchedAtMs: Date.now() }
          return {
            solUsd: px,
            source: 'orca_sol_usdc',
            fetchedAtMs: cachedSolUsd.fetchedAtMs,
            minSendUsd: minUsd,
            minSendLamports: computeMinSendLamportsForSolUsd(px, minUsd),
          }
        }
      }
    } catch {
      /* fall through to HTTP feeds */
    }
  }

  // 2) Jupiter Lite Price API v3
  const jup = await fetchJsonWithTimeout(`https://lite-api.jup.ag/price/v3?ids=${WSOL_MINT_STR}`)
  const jupPx = Number(jup?.[WSOL_MINT_STR]?.usdPrice ?? jup?.data?.[WSOL_MINT_STR]?.price ?? 0)
  if (Number.isFinite(jupPx) && jupPx > 1 && jupPx < 100_000) {
    cachedSolUsd = { solUsd: jupPx, source: 'jupiter_v3', fetchedAtMs: Date.now() }
    return {
      solUsd: jupPx,
      source: 'jupiter_v3',
      fetchedAtMs: cachedSolUsd.fetchedAtMs,
      minSendUsd: minUsd,
      minSendLamports: computeMinSendLamportsForSolUsd(jupPx, minUsd),
    }
  }

  // 3) CoinGecko simple price
  const cg = await fetchJsonWithTimeout(
    'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd',
  )
  const cgPx = Number(cg?.solana?.usd ?? 0)
  if (Number.isFinite(cgPx) && cgPx > 1 && cgPx < 100_000) {
    cachedSolUsd = { solUsd: cgPx, source: 'coingecko', fetchedAtMs: Date.now() }
    return {
      solUsd: cgPx,
      source: 'coingecko',
      fetchedAtMs: cachedSolUsd.fetchedAtMs,
      minSendUsd: minUsd,
      minSendLamports: computeMinSendLamportsForSolUsd(cgPx, minUsd),
    }
  }

  // 4) Local telemetry fallback -> safe constant fallback ($70)
  const fallbackQuote = getCachedSolUsdPrice()
  return {
    ...fallbackQuote,
    minSendUsd: minUsd,
    minSendLamports: computeMinSendLamportsForSolUsd(fallbackQuote.solUsd, minUsd),
  }
}

// ------------------------------------------------------------------- locking (never used in dry-run!)

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err: any) {
    return err?.code === 'EPERM'
  }
}

function parseLockMeta(lockPath: string): { pid: number; startedAtMs: number } | null {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim()
    const [pidStr, tsStr] = raw.split(':')
    const pid = Number(pidStr)
    const startedAtMs = Number(tsStr)
    if (Number.isInteger(pid) && pid > 0) {
      return { pid, startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : 0 }
    }
  } catch {
    /* ignore */
  }
  return null
}

function isLockStale(lockPath: string, staleMs: number): boolean {
  try {
    const st = fs.statSync(lockPath)
    if (Date.now() - st.mtimeMs > staleMs) return true
    const meta = parseLockMeta(lockPath)
    if (meta && !isPidAlive(meta.pid)) return true
    return false
  } catch {
    return true
  }
}

function acquireFileLockSync(
  lockPath: string,
  staleMs: number,
  maxWaitMs: number,
): (() => void) | null {
  const dir = path.dirname(lockPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const deadline = Date.now() + Math.max(0, maxWaitMs)
  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600)
      try {
        fs.writeFileSync(fd, `${process.pid}:${Date.now()}`)
      } finally {
        fs.closeSync(fd)
      }
      let released = false
      return () => {
        if (released) return
        released = true
        try {
          fs.unlinkSync(lockPath)
        } catch {
          /* already removed */
        }
      }
    } catch (err: any) {
      if (err?.code !== 'EEXIST') return null
      if (isLockStale(lockPath, staleMs)) {
        try {
          fs.unlinkSync(lockPath)
        } catch {
          /* lost unlink race */
        }
        continue
      }
      if (Date.now() >= deadline) return null
      try {
        Atomics.wait(WAIT_SAB, 0, 0, 15)
      } catch {
        /* fallback if Atomics unavailable */
      }
    }
  }
}

function combinedFlushLockPath(): string {
  return path.join(resolveStateDir(), '.proceeds_split_flush.lock')
}

export function isCombinedFlushLockActive(): boolean {
  const lp = combinedFlushLockPath()
  if (!fs.existsSync(lp)) return false
  return !isLockStale(lp, COMBINED_FLUSH_LOCK_STALE_MS)
}

function tryAcquireCombinedFlushLock(): (() => void) | null {
  return acquireFileLockSync(combinedFlushLockPath(), COMBINED_FLUSH_LOCK_STALE_MS, 0)
}

function withProceedsSplitSourceLock<T>(source: string, fn: () => T): T {
  const clean = sanitizeSource(source)
  const lp = path.join(resolveStateDir(), `.proceeds_split_${clean}.lock`)
  const release = acquireFileLockSync(lp, SOURCE_LOCK_STALE_MS, SOURCE_LOCK_WAIT_MS)
  try {
    return fn()
  } finally {
    if (release) release()
  }
}

// ------------------------------------------------------------------- state helpers

function sanitizeSource(source: string): string {
  const clean = String(source || 'default')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32)
  return clean || 'default'
}

export function proceedsSplitStatePath(source: string): string {
  return path.join(resolveStateDir(), `proceeds_split_${sanitizeSource(source)}.json`)
}

function toBigIntLamports(val: bigint | number | string | undefined): bigint {
  if (typeof val === 'bigint') return val > 0n ? val : 0n
  if (typeof val === 'string') {
    try {
      const parsed = BigInt(val.trim())
      return parsed > 0n ? parsed : 0n
    } catch {
      return 0n
    }
  }
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return BigInt(Math.floor(val))
  }
  return 0n
}

function roundSol(lamports: bigint): number {
  return Number((Number(lamports) / LAMPORTS_PER_SOL).toFixed(9))
}

function emptyState(source: string): ProceedsSplitState {
  const clean = sanitizeSource(source)
  return {
    version: PROCEEDS_SPLIT_VERSION,
    source: clean,
    recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
    bps: PROCEEDS_SPLIT_BPS,
    updatedAt: new Date(0).toISOString(),
    totalGrossLamports: '0',
    totalSplitDueLamports: '0',
    totalSentLamports: '0',
    totalSentSol: 0,
    pendingLamports: '0',
    pendingSol: 0,
    txCount: 0,
    idempotencyKeys: [],
    recentTxs: [],
  }
}

export function readProceedsSplitState(source: string): ProceedsSplitState {
  const clean = sanitizeSource(source)
  const filePath = proceedsSplitStatePath(clean)
  const base = emptyState(clean)
  if (!fs.existsSync(filePath)) return base
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<ProceedsSplitState>
    const totalGross = toBigIntLamports(raw.totalGrossLamports)
    const totalSplitDue = toBigIntLamports(raw.totalSplitDueLamports)
    const totalSent = toBigIntLamports(raw.totalSentLamports)
    const pending = toBigIntLamports(raw.pendingLamports)
    return {
      version: String(raw.version || PROCEEDS_SPLIT_VERSION),
      source: clean,
      recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
      bps: Number.isFinite(Number(raw.bps)) ? Number(raw.bps) : PROCEEDS_SPLIT_BPS,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : base.updatedAt,
      totalGrossLamports: totalGross.toString(),
      totalSplitDueLamports: totalSplitDue.toString(),
      totalSentLamports: totalSent.toString(),
      totalSentSol: roundSol(totalSent),
      pendingLamports: pending.toString(),
      pendingSol: roundSol(pending),
      txCount: Number.isFinite(Number(raw.txCount)) ? Math.max(0, Math.floor(Number(raw.txCount))) : 0,
      idempotencyKeys: Array.isArray(raw.idempotencyKeys)
        ? raw.idempotencyKeys.filter((k): k is string => typeof k === 'string').slice(-200)
        : [],
      recentTxs: Array.isArray(raw.recentTxs) ? raw.recentTxs.slice(-MAX_RECENT_TXS) : [],
    }
  } catch {
    return base
  }
}

function writeProceedsSplitStateAtomic(source: string, state: ProceedsSplitState): void {
  const dir = resolveStateDir()
  const filePath = proceedsSplitStatePath(source)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.floor(Math.random() * 1e6)}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, filePath)
}

export function isProceedsSplitIdempotencyKeyPaid(source: string, key: string): boolean {
  if (!key) return false
  const st = readProceedsSplitState(source)
  return st.idempotencyKeys.includes(key)
}

export function computeProceedsSplitLamports(
  grossLamports: bigint | number,
  bps: number = PROCEEDS_SPLIT_BPS,
): bigint {
  const gross = toBigIntLamports(grossLamports)
  const clampedBps = Number.isFinite(bps) ? Math.max(0, Math.min(10_000, Math.round(bps))) : PROCEEDS_SPLIT_BPS
  if (gross <= 0n || clampedBps <= 0) return 0n
  return (gross * BigInt(clampedBps)) / 10_000n
}

// ------------------------------------------------------------------- inline builder (>= $1.10 guard!)

export function buildAtomicProceedsSplitIx(
  payer: PublicKey,
  grossLamports: bigint | number,
  opts: {
    source: string
    bps?: number
    includePending?: boolean
    maxSendLamports?: bigint | number
    minSendLamports?: bigint | number
    solUsd?: number
  },
): AtomicProceedsSplitPlan {
  const cleanSource = sanitizeSource(opts.source)
  const bps = opts.bps ?? PROCEEDS_SPLIT_BPS
  const gross = toBigIntLamports(grossLamports)
  const splitLamports = computeProceedsSplitLamports(gross, bps)
  // If a combined cross-engine flush is actively in-flight, do NOT also pull pendingBefore inline
  // (avoids ever double-spending already-snapshotted pending lamports!).
  const includePending = opts.includePending !== false && !isCombinedFlushLockActive()
  const pendingBefore = includePending ? toBigIntLamports(readProceedsSplitState(cleanSource).pendingLamports) : 0n
  const desiredLamports = splitLamports + pendingBefore
  const maxSend =
    opts.maxSendLamports !== undefined ? toBigIntLamports(opts.maxSendLamports) : desiredLamports
  const minSend =
    opts.minSendLamports !== undefined
      ? toBigIntLamports(opts.minSendLamports)
      : getProceedsSplitMinSendLamports(opts.solUsd)
  const capped = desiredLamports < maxSend ? desiredLamports : maxSend
  const sendLamports = capped >= minSend && capped > 0n ? capped : 0n
  const pendingRemainder = desiredLamports > sendLamports ? desiredLamports - sendLamports : 0n
  const deferredBelowMin = desiredLamports > 0n && sendLamports === 0n && capped < minSend
  const ix =
    sendLamports > 0n
      ? SystemProgram.transfer({
          fromPubkey: payer,
          toPubkey: PROCEEDS_SPLIT_RECIPIENT,
          lamports: sendLamports,
        })
      : null
  return {
    ix,
    source: cleanSource,
    recipient: PROCEEDS_SPLIT_RECIPIENT,
    bps,
    grossLamports: gross,
    splitLamports,
    pendingBefore,
    desiredLamports,
    minSendLamports: minSend,
    minSendUsd: PROCEEDS_SPLIT_MIN_USD,
    sendLamports,
    pendingRemainder,
    deferredBelowMin,
  }
}

// ------------------------------------------------------------------- lock-safe state recording & delta debit

export function recordAtomicProceedsSplit(args: {
  source: string
  grossLamports: bigint | number
  sentLamports: bigint | number
  splitLamports?: bigint | number
  bps?: number
  signature?: string | null
  label?: string
  idempotencyKey?: string
  dryRun?: boolean
  quiet?: boolean
}): ProceedsSplitState {
  const cleanSource = sanitizeSource(args.source)
  const executeUpdate = (): ProceedsSplitState => {
    const cur = readProceedsSplitState(cleanSource)
    if (args.idempotencyKey && cur.idempotencyKeys.includes(args.idempotencyKey)) {
      return cur
    }
    const gross = toBigIntLamports(args.grossLamports)
    const splitDue =
      args.splitLamports !== undefined
        ? toBigIntLamports(args.splitLamports)
        : computeProceedsSplitLamports(gross, args.bps ?? PROCEEDS_SPLIT_BPS)
    const sent = toBigIntLamports(args.sentLamports)
    const prevGross = toBigIntLamports(cur.totalGrossLamports)
    const prevDue = toBigIntLamports(cur.totalSplitDueLamports)
    const prevSent = toBigIntLamports(cur.totalSentLamports)
    const prevPending = toBigIntLamports(cur.pendingLamports)

    const nextGross = prevGross + gross
    const nextDue = prevDue + splitDue
    const nextSent = prevSent + sent
    const rawPending = prevPending + splitDue
    const nextPending = rawPending > sent ? rawPending - sent : 0n
    const nowIso = new Date().toISOString()

    const txRec: ProceedsSplitTxRecord | null =
      sent > 0n || splitDue > 0n
        ? {
            ts: nowIso,
            source: cleanSource,
            grossLamports: gross.toString(),
            splitDueLamports: splitDue.toString(),
            sentLamports: sent.toString(),
            sentSol: roundSol(sent),
            signature: args.signature ?? null,
            ...(args.label ? { label: args.label.slice(0, 80) } : {}),
            ...(args.idempotencyKey ? { idempotencyKey: args.idempotencyKey } : {}),
          }
        : null

    const next: ProceedsSplitState = {
      version: PROCEEDS_SPLIT_VERSION,
      source: cleanSource,
      recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
      bps: args.bps ?? PROCEEDS_SPLIT_BPS,
      updatedAt: nowIso,
      totalGrossLamports: nextGross.toString(),
      totalSplitDueLamports: nextDue.toString(),
      totalSentLamports: nextSent.toString(),
      totalSentSol: roundSol(nextSent),
      pendingLamports: nextPending.toString(),
      pendingSol: roundSol(nextPending),
      txCount: cur.txCount + (sent > 0n ? 1 : 0),
      idempotencyKeys: args.idempotencyKey
        ? [...cur.idempotencyKeys, args.idempotencyKey].slice(-200)
        : cur.idempotencyKeys,
      recentTxs: txRec ? [...cur.recentTxs, txRec].slice(-MAX_RECENT_TXS) : cur.recentTxs,
    }

    if (!args.dryRun) {
      writeProceedsSplitStateAtomic(cleanSource, next)
      if (!args.quiet && splitDue > 0n && sent === 0n) {
        log(
          `[proceeds-split] accrued +${splitDue.toString()} lam ` +
            `(source=${cleanSource}, sourcePending=${next.pendingSol.toFixed(6)} SOL < $${PROCEEDS_SPLIT_MIN_USD.toFixed(2)} min)`,
        )
      }
    }
    return next
  }

  if (args.dryRun) return executeUpdate()
  return withProceedsSplitSourceLock(cleanSource, executeUpdate)
}

export function accruePendingProceedsSplit(args: {
  source: string
  grossLamports: bigint | number
  splitLamports?: bigint | number
  bps?: number
  label?: string
  dryRun?: boolean
  quiet?: boolean
}): ProceedsSplitState {
  return recordAtomicProceedsSplit({
    source: args.source,
    grossLamports: args.grossLamports,
    splitLamports: args.splitLamports,
    bps: args.bps,
    sentLamports: 0n,
    signature: null,
    label: args.label ?? 'accrued-pending',
    dryRun: args.dryRun,
    quiet: args.quiet,
  })
}

/**
 * Race-safe delta-subtraction pending debit:
 * Re-reads fresh `pendingLamports` inside a brief per-source lock and subtracts ONLY
 * `debitedLamports` (NEVER blindly zeroes!), preserving any concurrent accrual that
 * landed mid-flight during RPC tx confirmation.
 */
export function debitPendingProceedsSplitDelta(args: {
  source: string
  debitedLamports: bigint | number
  signature?: string | null
  label?: string
  dryRun?: boolean
}): DebitPendingDeltaResult {
  const cleanSource = sanitizeSource(args.source)
  const debited = toBigIntLamports(args.debitedLamports)

  const executeDebit = (): DebitPendingDeltaResult => {
    const cur = readProceedsSplitState(cleanSource)
    const prevPending = toBigIntLamports(cur.pendingLamports)
    const prevSent = toBigIntLamports(cur.totalSentLamports)
    const nextPending = prevPending > debited ? prevPending - debited : 0n
    const preservedConcurrentLamports = nextPending
    const nextSent = prevSent + debited
    const nowIso = new Date().toISOString()

    const txRec: ProceedsSplitTxRecord | null =
      debited > 0n
        ? {
            ts: nowIso,
            source: cleanSource,
            grossLamports: '0',
            splitDueLamports: '0',
            sentLamports: debited.toString(),
            sentSol: roundSol(debited),
            signature: args.signature ?? null,
            label: (args.label ?? 'combined-batch-flush').slice(0, 80),
          }
        : null

    const next: ProceedsSplitState = {
      ...cur,
      version: PROCEEDS_SPLIT_VERSION,
      recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
      updatedAt: nowIso,
      totalSentLamports: nextSent.toString(),
      totalSentSol: roundSol(nextSent),
      pendingLamports: nextPending.toString(),
      pendingSol: roundSol(nextPending),
      txCount: cur.txCount + (debited > 0n ? 1 : 0),
      recentTxs: txRec ? [...cur.recentTxs, txRec].slice(-MAX_RECENT_TXS) : cur.recentTxs,
    }

    if (!args.dryRun && debited > 0n) {
      writeProceedsSplitStateAtomic(cleanSource, next)
    }
    return {
      source: cleanSource,
      prevPendingLamports: prevPending,
      debitedLamports: debited,
      nextPendingLamports: nextPending,
      preservedConcurrentLamports,
      state: next,
    }
  }

  if (args.dryRun) return executeDebit()
  return withProceedsSplitSourceLock(cleanSource, executeDebit)
}

/**
 * Drains ONLY already-accrued `pendingLamports` from `source` when carried atomically by
 * a downstream tx (e.g. Beat #5 subsidy tx or standalone flush CLI) — NEVER double-counts gross proceeds
 * and uses race-safe delta-subtraction!
 */
export function claimPendingProceedsSplit(args: {
  source: string
  sentLamports: bigint | number
  signature?: string | null
  label?: string
  dryRun?: boolean
}): ProceedsSplitState {
  return debitPendingProceedsSplitDelta({
    source: args.source,
    debitedLamports: args.sentLamports,
    signature: args.signature,
    label: args.label ?? 'pending-flush',
    dryRun: args.dryRun,
  }).state
}

export function readAllProceedsSplitTotals(): ProceedsSplitAggregatedTotals {
  let totalGrossLamports = 0n
  let totalSplitDueLamports = 0n
  let totalSentLamports = 0n
  let pendingLamports = 0n
  let txCount = 0
  const sources: string[] = []
  const bySource: ProceedsSplitAggregatedTotals['bySource'] = {}

  try {
    const dir = resolveStateDir()
    if (fs.existsSync(dir)) {
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.startsWith('proceeds_split_') && f.endsWith('.json'))
        .sort()
      for (const file of files) {
        const src = file.slice('proceeds_split_'.length, -'.json'.length)
        if (!src) continue
        const st = readProceedsSplitState(src)
        const g = toBigIntLamports(st.totalGrossLamports)
        const d = toBigIntLamports(st.totalSplitDueLamports)
        const s = toBigIntLamports(st.totalSentLamports)
        const p = toBigIntLamports(st.pendingLamports)
        totalGrossLamports += g
        totalSplitDueLamports += d
        totalSentLamports += s
        pendingLamports += p
        txCount += st.txCount
        sources.push(st.source)
        bySource[st.source] = {
          totalGrossSol: roundSol(g),
          totalSplitDueSol: roundSol(d),
          totalSentSol: roundSol(s),
          pendingLamports: p.toString(),
          pendingSol: roundSol(p),
          txCount: st.txCount,
          updatedAt: st.updatedAt,
        }
      }
    }
  } catch {
    /* read-only safe fallback */
  }

  return {
    recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
    bps: PROCEEDS_SPLIT_BPS,
    totalGrossLamports,
    totalGrossSol: roundSol(totalGrossLamports),
    totalSplitDueLamports,
    totalSplitDueSol: roundSol(totalSplitDueLamports),
    totalSentLamports,
    totalSentSol: roundSol(totalSentLamports),
    pendingLamports,
    pendingSol: roundSol(pendingLamports),
    txCount,
    sources,
    bySource,
  }
}

// ------------------------------------------------------------------- cross-engine aggregated flusher

export async function flushCombinedProceedsSplits(args: {
  conn: Connection
  manager: Keypair
  floorSol?: number
  minSendUsd?: number
  force?: boolean
  dryRun?: boolean
  label?: string
  cuLimit?: number
  prioFeeMicroLamports?: number
  quiet?: boolean
}): Promise<CombinedFlushResult> {
  const dryRun = Boolean(args.dryRun)
  const forced = Boolean(args.force)
  const minSendUsd = args.minSendUsd ?? PROCEEDS_SPLIT_MIN_USD
  const floorSol = Math.max(PROCEEDS_SPLIT_HARD_MIN_POST_TX_SOL, args.floorSol ?? PROCEEDS_SPLIT_HARD_MIN_POST_TX_SOL)
  const floorLam = BigInt(Math.ceil(floorSol * LAMPORTS_PER_SOL))
  const cuLimit = args.cuLimit ?? DEFAULT_FLUSH_CU_LIMIT
  const prioFee = args.prioFeeMicroLamports ?? DEFAULT_FLUSH_PRIO_FEE

  const price = await resolveProceedsSplitSolUsdPrice({ conn: args.conn, minUsd: minSendUsd })
  const minSendLamports = price.minSendLamports

  const baseResult = (
    action: CombinedFlushAction,
    combinedPendingLamports: bigint,
    reason: string,
    sources: CombinedFlushSourceAllocation[] = [],
  ): CombinedFlushResult => ({
    action,
    dryRun,
    forced,
    solUsd: price.solUsd,
    priceSource: price.source,
    minSendUsd,
    minSendLamports,
    combinedPendingLamports,
    sendLamports: 0n,
    simOk: false,
    broadcast: false,
    sig: null,
    cu: 0,
    txBytes: 0,
    payerBeforeLam: 0n,
    payerAfterLam: 0n,
    recipientBeforeLam: 0n,
    recipientAfterLam: 0n,
    recipientDeltaLam: 0n,
    sources,
    reason,
  })

  // Global cross-process flush lock (strictly skipped in dryRun so dry-run writes 0 files!)
  let releaseGlobalLock: (() => void) | null = null
  if (!dryRun) {
    releaseGlobalLock = tryAcquireCombinedFlushLock()
    if (!releaseGlobalLock) {
      const aggBusy = readAllProceedsSplitTotals()
      return baseResult(
        'locked_busy',
        aggBusy.pendingLamports,
        'Another combined proceeds-split flush is currently active',
      )
    }
  }

  try {
    const agg = readAllProceedsSplitTotals()
    const pendingEntries = Object.entries(agg.bySource)
      .map(([source, info]) => ({ source, pendingLam: toBigIntLamports(info.pendingLamports) }))
      .filter((e) => e.pendingLam > 0n)
    const combinedPendingLam = pendingEntries.reduce((acc, e) => acc + e.pendingLam, 0n)

    if (combinedPendingLam <= 0n) {
      return baseResult('nothing_pending', 0n, '0 pending lamports across all sources')
    }

    if (!forced && combinedPendingLam < minSendLamports) {
      const estUsd = (Number(combinedPendingLam) / LAMPORTS_PER_SOL) * price.solUsd
      const reason =
        `combinedPending=${(Number(combinedPendingLam) / LAMPORTS_PER_SOL).toFixed(6)} SOL ` +
        `(~$${estUsd.toFixed(4)} @ $${price.solUsd.toFixed(2)}/${price.source}) < ` +
        `min=${(Number(minSendLamports) / LAMPORTS_PER_SOL).toFixed(6)} SOL ($${minSendUsd.toFixed(2)})`
      return baseResult(
        'below_min_threshold',
        combinedPendingLam,
        reason,
        pendingEntries.map((e) => ({
          source: e.source,
          snapshotPendingLamports: e.pendingLam,
          flushLamports: 0n,
        })),
      )
    }

    const [payerBeforeNum, recipBeforeNum, bh] = await Promise.all([
      args.conn.getBalance(args.manager.publicKey, 'confirmed'),
      args.conn.getBalance(PROCEEDS_SPLIT_RECIPIENT, 'confirmed'),
      args.conn.getLatestBlockhash('confirmed'),
    ])
    const payerBeforeLam = BigInt(payerBeforeNum)
    const recipientBeforeLam = BigInt(recipBeforeNum)
    const headroomLam =
      payerBeforeLam > floorLam + TX_FEE_BUFFER_LAMPORTS
        ? payerBeforeLam - floorLam - TX_FEE_BUFFER_LAMPORTS
        : 0n

    if ((!forced && headroomLam < minSendLamports) || headroomLam <= 0n) {
      const reason =
        `Insufficient 331n headroom: balance=${(Number(payerBeforeLam) / LAMPORTS_PER_SOL).toFixed(6)} SOL, ` +
        `headroom=${(Number(headroomLam) / LAMPORTS_PER_SOL).toFixed(6)} SOL above floor=${floorSol.toFixed(3)} SOL`
      return {
        ...baseResult('insufficient_headroom', combinedPendingLam, reason),
        payerBeforeLam,
        payerAfterLam: payerBeforeLam,
        recipientBeforeLam,
        recipientAfterLam: recipientBeforeLam,
      }
    }

    // Allocate flush amount across sources (full flush when headroom covers all; FIFO partial >= minSendLamports otherwise)
    const targetSendLam = combinedPendingLam <= headroomLam ? combinedPendingLam : headroomLam
    let remainingToAllocate = targetSendLam
    const allocations: CombinedFlushSourceAllocation[] = []
    for (const e of pendingEntries) {
      if (remainingToAllocate <= 0n) break
      const alloc = e.pendingLam <= remainingToAllocate ? e.pendingLam : remainingToAllocate
      if (alloc > 0n) {
        allocations.push({
          source: e.source,
          snapshotPendingLamports: e.pendingLam,
          flushLamports: alloc,
        })
        remainingToAllocate -= alloc
      }
    }
    const sendLamports = allocations.reduce((acc, a) => acc + a.flushLamports, 0n)
    if (sendLamports <= 0n || (!forced && sendLamports < minSendLamports)) {
      return baseResult(
        'below_min_threshold',
        combinedPendingLam,
        `Allocatable flush ${sendLamports.toString()} lam < minSend ${minSendLamports.toString()} lam`,
        allocations,
      )
    }

    const txLabel =
      args.label ??
      `combined-flush(${allocations.map((a) => a.source).join(',')}${forced ? ',FORCE' : ''})`
    const tx = new Transaction()
    tx.add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: prioFee }),
      SystemProgram.transfer({
        fromPubkey: args.manager.publicKey,
        toPubkey: PROCEEDS_SPLIT_RECIPIENT,
        lamports: sendLamports,
      }),
    )
    tx.feePayer = args.manager.publicKey
    tx.recentBlockhash = bh.blockhash
    tx.sign(args.manager)

    const rawTx = tx.serialize()
    if (rawTx.length > 1232) {
      throw new Error(`Wire tx size ${rawTx.length}B exceeds legacy limit 1232B`)
    }

    const vtx = VersionedTransaction.deserialize(rawTx)
    const sim = await args.conn.simulateTransaction(vtx, {
      sigVerify: true,
      replaceRecentBlockhash: false,
      commitment: 'confirmed',
      accounts: {
        encoding: 'base64',
        addresses: [args.manager.publicKey.toBase58(), PROCEEDS_SPLIT_RECIPIENT_STR],
      },
    })

    const cu = sim.value.unitsConsumed ?? 0
    if (sim.value.err) {
      throw new Error(`Simulation failed (${txLabel}): ${JSON.stringify(sim.value.err)}`)
    }
    const accs = sim.value.accounts ?? []
    if (accs.length < 2 || !accs[0] || !accs[1]) {
      throw new Error(`Simulation returned incomplete post-tx account states (${txLabel})`)
    }

    const payerAfterLam = BigInt(accs[0].lamports)
    const recipientAfterLam = BigInt(accs[1].lamports)
    const recipientDeltaLam = recipientAfterLam - recipientBeforeLam

    if (recipientDeltaLam !== sendLamports) {
      throw new Error(
        `Invariant mismatch (${txLabel}): recipientDelta=${recipientDeltaLam.toString()} != expected=${sendLamports.toString()}`,
      )
    }
    if (payerAfterLam < floorLam) {
      throw new Error(
        `Post-tx floor guard failed (${txLabel}): payerAfter=${(Number(payerAfterLam) / 1e9).toFixed(6)} SOL < ${floorSol.toFixed(3)} SOL`,
      )
    }

    const estUsd = (Number(sendLamports) / LAMPORTS_PER_SOL) * price.solUsd
    if (!args.quiet) {
      log(
        `[proceeds-split] SIM OK (${dryRun ? 'DRY-RUN' : 'BROADCASTING'}, sigVerify=true) [${txLabel}] ` +
          `send=${(Number(sendLamports) / 1e9).toFixed(6)} SOL (~$${estUsd.toFixed(2)} @ $${price.solUsd.toFixed(2)}) -> ${PROCEEDS_SPLIT_RECIPIENT_STR} | ` +
          `331n: ${(Number(payerBeforeLam) / 1e9).toFixed(6)} -> ${(Number(payerAfterLam) / 1e9).toFixed(6)} SOL | ` +
          `recip: ${(Number(recipientBeforeLam) / 1e9).toFixed(6)} -> ${(Number(recipientAfterLam) / 1e9).toFixed(6)} SOL ` +
          `(+${recipientDeltaLam.toString()} lam) | cu=${cu} bytes=${rawTx.length}`,
      )
    }

    if (dryRun) {
      return {
        action: 'simulated_dry_run',
        dryRun: true,
        forced,
        solUsd: price.solUsd,
        priceSource: price.source,
        minSendUsd,
        minSendLamports,
        combinedPendingLamports: combinedPendingLam,
        sendLamports,
        simOk: true,
        broadcast: false,
        sig: null,
        cu,
        txBytes: rawTx.length,
        payerBeforeLam,
        payerAfterLam,
        recipientBeforeLam,
        recipientAfterLam,
        recipientDeltaLam,
        sources: allocations,
        reason: `DRY-RUN SIM OK: ${(Number(sendLamports) / 1e9).toFixed(6)} SOL (~$${estUsd.toFixed(2)}) across ${allocations.length} source(s)`,
      }
    }

    const sig = await args.conn.sendRawTransaction(rawTx, { skipPreflight: true })
    if (!args.quiet) log(`[proceeds-split] SENT [${txLabel}] ${sig}`)
    const conf = await confirmByPolling(args.conn, sig, bh.lastValidBlockHeight, 90_000, rawTx)
    if (conf.err) {
      throw new Error(`Tx failed on-chain (${sig}): ${JSON.stringify(conf.err)}`)
    }
    const [postPayerNum, postRecipNum] = await Promise.all([
      args.conn.getBalance(args.manager.publicKey, 'confirmed'),
      args.conn.getBalance(PROCEEDS_SPLIT_RECIPIENT, 'confirmed'),
    ])
    const obsPayerAfter = BigInt(postPayerNum)
    const obsRecipAfter = BigInt(postRecipNum)
    const obsDelta = obsRecipAfter - recipientBeforeLam

    // Atomically delta-subtract each source's flushed lamports (preserving any mid-flight concurrent accruals!)
    for (const alloc of allocations) {
      const deb = debitPendingProceedsSplitDelta({
        source: alloc.source,
        debitedLamports: alloc.flushLamports,
        signature: sig,
        label: txLabel,
        dryRun: false,
      })
      alloc.postPendingLamports = deb.nextPendingLamports
      alloc.preservedConcurrentLamports = deb.preservedConcurrentLamports
    }

    if (!args.quiet) {
      log(
        `[proceeds-split] CONFIRMED [${txLabel}] ${sig} | ` +
          `sent=${(Number(sendLamports) / 1e9).toFixed(6)} SOL (~$${estUsd.toFixed(2)}) | ` +
          `331n=${(Number(obsPayerAfter) / 1e9).toFixed(6)} SOL | ` +
          `recip=${(Number(obsRecipAfter) / 1e9).toFixed(6)} SOL (+${(Number(obsDelta) / 1e9).toFixed(6)} SOL)`,
      )
    }

    return {
      action: 'flushed_live',
      dryRun: false,
      forced,
      solUsd: price.solUsd,
      priceSource: price.source,
      minSendUsd,
      minSendLamports,
      combinedPendingLamports: combinedPendingLam,
      sendLamports,
      simOk: true,
      broadcast: true,
      sig,
      cu,
      txBytes: rawTx.length,
      payerBeforeLam,
      payerAfterLam: obsPayerAfter,
      recipientBeforeLam,
      recipientAfterLam: obsRecipAfter,
      recipientDeltaLam: obsDelta,
      sources: allocations,
      reason: `CONFIRMED ${sig}: ${(Number(sendLamports) / 1e9).toFixed(6)} SOL (~$${estUsd.toFixed(2)}) across ${allocations.length} source(s)`,
    }
  } finally {
    if (releaseGlobalLock) releaseGlobalLock()
  }
}

/**
 * Convenience helper for one-shot recovery / claim scripts:
 * Records realized SOL proceeds into `state/proceeds_split_<source>.json` (zero dust tx!)
 * and immediately triggers a clean `>= $1.10 USD` combined flush if total accrued pending
 * across all engines meets the Swig threshold.
 */
export async function recordAndFlushProceedsSplit(args: {
  conn: Connection
  manager: Keypair
  source: string
  grossLamports: bigint | number
  splitLamports?: bigint | number
  bps?: number
  label?: string
  idempotencyKey?: string
  floorSol?: number
  minSendUsd?: number
  dryRun?: boolean
  quiet?: boolean
}): Promise<{ state: ProceedsSplitState; flush: CombinedFlushResult | null }> {
  const state = recordAtomicProceedsSplit({
    source: args.source,
    grossLamports: args.grossLamports,
    splitLamports: args.splitLamports,
    bps: args.bps,
    sentLamports: 0n,
    signature: null,
    label: args.label,
    idempotencyKey: args.idempotencyKey,
    dryRun: args.dryRun,
    quiet: args.quiet,
  })
  const flush = await flushCombinedProceedsSplits({
    conn: args.conn,
    manager: args.manager,
    floorSol: args.floorSol,
    minSendUsd: args.minSendUsd,
    dryRun: args.dryRun,
    label: args.label ? `auto-flush:${args.label}` : `auto-flush:${sanitizeSource(args.source)}`,
    quiet: args.quiet,
  })
  return { state: args.dryRun ? state : readProceedsSplitState(args.source), flush }
}
