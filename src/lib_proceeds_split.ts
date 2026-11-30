/**
 * lib_proceeds_split.ts — Ongoing Atomic 1% SOL Proceeds Split Engine.
 *
 * Routes 1% (100 bps) of realized SOL proceeds atomically via SystemProgram.transfer
 * to Stacc's designated recipient vault:
 *   Fy61NWqRs2NgMH1vPu6tY518PbBKh6JbN9ydav1QPFay
 *
 * Design invariants:
 * - Per-engine atomic state files (`state/proceeds_split_<source>.json` via tmp + renameSync)
 *   so concurrent LaunchAgents (Keeper, Fleet, Deadzone, Harvester, CLI) NEVER race on one JSON file.
 * - STRICT zero-mutation dry-run guard: when `dryRun === true`, NO state file is ever created or written.
 * - Zero double-taxing: harvest-time proceeds accrue once per source (`recordAtomicProceedsSplit` or
 *   `accruePendingProceedsSplit`), and downstream carriers (e.g. Beat #5 subsidy tx or flush CLI) drain
 *   ONLY `pendingLamports` via `claimPendingProceedsSplit` without re-counting gross proceeds.
 * - Zero secrets, zero private keys, zero local paths.
 */
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js'
import fs from 'node:fs'
import path from 'node:path'
import { STATE_DIR } from './config'

export const PROCEEDS_SPLIT_VERSION = '1.0.0'
export const PROCEEDS_SPLIT_RECIPIENT_STR = 'Fy61NWqRs2NgMH1vPu6tY518PbBKh6JbN9ydav1QPFay'
export const PROCEEDS_SPLIT_RECIPIENT = new PublicKey(PROCEEDS_SPLIT_RECIPIENT_STR)
export const PROCEEDS_SPLIT_BPS = 100 // 1.00%

const MAX_RECENT_TXS = 50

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
  sendLamports: bigint
  pendingRemainder: bigint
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

function sanitizeSource(source: string): string {
  const clean = String(source || 'default')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32)
  return clean || 'default'
}

export function proceedsSplitStatePath(source: string): string {
  return path.join(STATE_DIR, `proceeds_split_${sanitizeSource(source)}.json`)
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
  const filePath = proceedsSplitStatePath(source)
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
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

export function buildAtomicProceedsSplitIx(
  payer: PublicKey,
  grossLamports: bigint | number,
  opts: {
    source: string
    bps?: number
    includePending?: boolean
    maxSendLamports?: bigint | number
    minSendLamports?: bigint | number
  },
): AtomicProceedsSplitPlan {
  const cleanSource = sanitizeSource(opts.source)
  const bps = opts.bps ?? PROCEEDS_SPLIT_BPS
  const gross = toBigIntLamports(grossLamports)
  const splitLamports = computeProceedsSplitLamports(gross, bps)
  const includePending = opts.includePending !== false
  const pendingBefore = includePending ? toBigIntLamports(readProceedsSplitState(cleanSource).pendingLamports) : 0n
  const desiredLamports = splitLamports + pendingBefore
  const maxSend =
    opts.maxSendLamports !== undefined ? toBigIntLamports(opts.maxSendLamports) : desiredLamports
  const minSend = opts.minSendLamports !== undefined ? toBigIntLamports(opts.minSendLamports) : 1n
  const capped = desiredLamports < maxSend ? desiredLamports : maxSend
  const sendLamports = capped >= minSend && capped > 0n ? capped : 0n
  const pendingRemainder = desiredLamports > sendLamports ? desiredLamports - sendLamports : 0n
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
    sendLamports,
    pendingRemainder,
  }
}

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
}): ProceedsSplitState {
  const cleanSource = sanitizeSource(args.source)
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
  }
  return next
}

export function accruePendingProceedsSplit(args: {
  source: string
  grossLamports: bigint | number
  splitLamports?: bigint | number
  bps?: number
  label?: string
  dryRun?: boolean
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
  })
}

/**
 * Drains ONLY already-accrued `pendingLamports` from `source` when carried atomically by
 * a downstream tx (e.g. Beat #5 subsidy tx or standalone flush CLI) — NEVER double-counts gross proceeds!
 */
export function claimPendingProceedsSplit(args: {
  source: string
  sentLamports: bigint | number
  signature?: string | null
  label?: string
  dryRun?: boolean
}): ProceedsSplitState {
  return recordAtomicProceedsSplit({
    source: args.source,
    grossLamports: 0n,
    splitLamports: 0n,
    sentLamports: args.sentLamports,
    signature: args.signature ?? null,
    label: args.label ?? 'pending-flush',
    dryRun: args.dryRun,
  })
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
    if (fs.existsSync(STATE_DIR)) {
      const files = fs
        .readdirSync(STATE_DIR)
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
