// Trades of the toroSOL pool, read from Solana itself.
//
// Orca's Whirlpool program logs one `Traded` event per swap with the exact price before and after and the
// exact amounts. Nothing here comes from a market data provider, so there are no display terms to clear.
//
// A "book" is one unbroken run of the pool's history: every transaction between `oldestSig` and `newestSig`
// was read. A transaction that cannot be read stops the run there and is tried again later, so a gap is never
// hidden. History grows backwards on every cron run until it covers KEEP_SEC.

import { PublicKey } from '@solana/web3.js'
import { ADDR, ASK_LAST_MS, base64ToBytes, fetchSolUsd, rpcBatchCall, rpcCall, type WorkerEnv } from './_shared'
import { getIndexerStore } from './_indexerStore'

const WHIRLPOOL_PROGRAM = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc'
/** First 8 bytes of sha256("event:Traded"). */
const TRADED = [0xe1, 0xca, 0x49, 0xaf, 0x93, 0x2b, 0xa0, 0x96]
const META_KEY = 'pool_trades_v1'
const KEEP_SEC = 30 * 86_400
const MAX_TRADES = 6_000
const PAGE = 1_000
const BATCH = 20
const MAX_SINGLES = 60
const TX_OPTS = { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }
const MEMO_MS = 15_000
/** A page view reads at most this many new transactions. */
const VIEW_BUDGET = 40
const VIEW_WAIT_MS = 3_000
/** The five-minute cron reads up to this many. Public nodes answer fewer; the next run carries on. */
const CRON_BUDGET = 400
/** Cron runs (an hour) that one transaction may hold up the history before its trades are recorded as unknown. */
const GIVE_UP_RUNS = 12
/** Missing transactions one cron run may give up on. Each costs a request to every node. */
const GIVE_UPS = 5
/** Transactions given up on that one cron run asks for again. It stops at the first that still fails. */
const RETRIES = 20

/** [unix seconds, SOL traded, SOL per toroSOL before, SOL per toroSOL after] */
export type PoolTrade = [time: number, sol: number, before: number, after: number]

export interface TradeBook {
  pool: string
  newestSig: string
  oldestSig: string
  /** Every transaction since this time was read. */
  coveredFrom: number
  /** When the newest end was last confirmed to be complete. */
  readAt: number
  /** Times of transactions whose trades are unknown: the log was cut short, or no node returned it yet (`lost`). */
  unread: number[]
  /** The keep limit was reached, so no older history is wanted. */
  complete: boolean
  /** Oldest first. */
  trades: PoolTrade[]
  /** [signature, time] of the newest transactions read, oldest first. Shows when a node's list skipped one. */
  sigs: Array<[string, number]>
  /** The transaction that older history stopped at because no node had its log. Without `time` the release before
   * this one wrote it, and it can be a new one. */
  stuck?: { sig: string; runs: number; time?: number }
  /** [signature, time, cron runs waited] of transactions seen in a list but not read yet. */
  held?: Array<[string, number, number]>
  /** [signature, time] of transactions given up on. Each is also in `unread` until a node returns its log. */
  lost?: Array<[string, number]>
}

/** Times of transactions missing from the book. One newer than both `readAt` and the last trade is only not read yet. */
export const missingTimes = (b: TradeBook): number[] => {
  const upTo = Math.max(b.readAt / 1000, b.trades[b.trades.length - 1]?.[0] ?? 0)
  return [...b.unread, ...(b.held ?? []).map(([, t]) => t).filter((t) => t <= upTo)]
}

interface SigInfo {
  signature: string
  blockTime?: number | null
  err: unknown
}

const solPerToro = (sqrtX64: bigint): number => {
  const torosPerSol = (Number(sqrtX64) / 2 ** 64) ** 2 // both tokens have 9 decimals
  return 1 / torosPerSol
}

/**
 * Swaps of `pool` in one transaction's log. Only lines printed while the Whirlpool program itself is running
 * count: any program can print the same bytes. Null when the validator cut the log short.
 */
export function parseTrades(logs: readonly string[], pool: string, time: number): PoolTrade[] | null {
  const stack: string[] = []
  const out: PoolTrade[] = []
  for (const line of logs) {
    if (line === 'Log truncated') return null
    const call = /^Program (\w+) (invoke \[\d+\]|success|failed)/.exec(line)
    if (call) {
      if (call[2]!.startsWith('invoke')) stack.push(call[1]!)
      else stack.pop()
      continue
    }
    if (!line.startsWith('Program data: ') || stack[stack.length - 1] !== WHIRLPOOL_PROGRAM) continue
    let d: Uint8Array
    try {
      d = base64ToBytes(line.slice(14).trim())
    } catch {
      continue
    }
    if (d.length < 89 || TRADED.some((b, i) => d[i] !== b)) continue
    if (new PublicKey(d.subarray(8, 40)).toBase58() !== pool) continue
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength)
    const u128 = (o: number) => v.getBigUint64(o, true) + (v.getBigUint64(o + 8, true) << 64n)
    const solIn = d[40] === 1 // token A is SOL
    // A swap through an empty range moves the price with nothing traded. It is not a trade, and not an unknown one.
    if (v.getBigUint64(73, true) === 0n && v.getBigUint64(81, true) === 0n) continue
    const sol = Number(v.getBigUint64(solIn ? 73 : 81, true)) / 1e9
    const before = solPerToro(u128(41))
    const after = solPerToro(u128(57))
    if (![sol, before, after].every((n) => Number.isFinite(n) && n > 0)) return null
    out.push([time, sol, before, after])
  }
  return out
}

/**
 * Nodes keep hours, days or all of the history, and a short one answers with an empty or cut list and no error.
 * `joins` must prove that a list connects to what is already known; otherwise the next node is asked.
 */
async function signatures(env: WorkerEnv, pool: string, opts: object, joins: (list: SigInfo[]) => boolean): Promise<SigInfo[]> {
  return rpcCall<SigInfo[]>(env, 'getSignaturesForAddress', [pool, { limit: PAGE, commitment: 'confirmed', ...opts }], (r) =>
    Array.isArray(r) && r.length > 0 && r.every((s) => typeof s?.signature === 'string') && joins(r))
}

/** Some nodes return a recent transaction without its log. That is not an answer. */
const hasLog = (tx: any): boolean => Array.isArray(tx?.meta?.logMessages)

/** Nodes that answered without a log. Asking them first costs a request each for every transaction. */
const logless = new Map<string, number>()
/** Public nodes refuse batches, and a batch from a node without logs is no use. Until then, ask one at a time. */
let noBatchUntil = 0
const readTx = (env: WorkerEnv, sig: string) =>
  rpcCall<any>(env, 'getTransaction', [sig, TX_OPTS], hasLog, logless, tally).catch(() => null)
/** What each node answered during one cron run, for its log line. */
const tally = new Map<string, number>()

/** Reads transactions in order and stops at the first one that is not available, unless it is in `giveUp`. */
async function readRun(env: WorkerEnv, pool: string, sigs: SigInfo[], maxSingles: number, giveUp?: ReadonlySet<string>): Promise<Array<{ sig: SigInfo; trades: PoolTrade[] | null }>> {
  const done: Array<{ sig: SigInfo; trades: PoolTrade[] | null }> = []
  let singles = maxSingles
  for (let i = 0; i < sigs.length; i += BATCH) {
    const chunk = sigs.slice(i, i + BATCH)
    const wanted = chunk.filter((s) => !s.err)
    let txs: any[] = wanted.map(() => null)
    if (wanted.length > 1 && Date.now() >= noBatchUntil) {
      txs = await rpcBatchCall<any>(env, wanted.map((s) => ({ method: 'getTransaction', params: [s.signature, TX_OPTS] })))
      if (!txs.some(hasLog)) noBatchUntil = Date.now() + ASK_LAST_MS
    }
    // Public nodes often answer only part of a batch. Ask again one at a time, oldest gap first, until one fails.
    for (let k = 0; k < wanted.length && singles > 0; k++) {
      if (hasLog(txs[k])) continue
      singles--
      txs[k] = await readTx(env, wanted[k]!.signature)
      if (!txs[k] && !giveUp?.has(wanted[k]!.signature)) break
    }
    const bySig = new Map(wanted.map((s, k) => [s.signature, txs[k]]))
    for (const sig of chunk) {
      if (sig.err) {
        done.push({ sig, trades: [] })
        continue
      }
      const tx = bySig.get(sig.signature)
      const time = Number(tx?.blockTime ?? sig.blockTime)
      if (!hasLog(tx) && giveUp?.has(sig.signature) && time > 0) {
        done.push({ sig, trades: null })
        continue
      }
      if (!hasLog(tx) || !Number.isFinite(time) || time <= 0) return done
      done.push({ sig: { ...sig, blockTime: time }, trades: parseTrades(tx.meta.logMessages, pool, time) })
    }
  }
  return done
}

/** Adds up to `budget` transactions to the book: new ones first, then (cron only) older history. Null when nothing is known. */
export async function extendBook(env: WorkerEnv, book: TradeBook | null, budget: number, nowMs: number): Promise<TradeBook | null> {
  const cron = budget > VIEW_BUDGET
  const singles = cron ? MAX_SINGLES : 5
  const pool = ADDR.ORCA_SOL_POOL
  const nowSec = Math.floor(nowMs / 1000)
  const timeOf = (s: SigInfo) => Number(s.blockTime ?? 0)

  // The list has to contain the newest known transaction. Asking for "everything until it" instead would let a
  // node that forgot it fail, or hide a hole.
  const at = (list: SigInfo[]) => list.findIndex((s) => s.signature === book?.newestSig)
  const lastTrade = book?.trades[book.trades.length - 1]?.[0] ?? book?.coveredFrom ?? 0
  // A full page without it is a real hole only when the whole page is newer. Otherwise the node is just behind.
  const hole = (list: SigInfo[]) => cron && list.length >= PAGE && timeOf(list[list.length - 1]!) > lastTrade
  let quiet: SigInfo[] | null = null
  let fresh = await signatures(env, pool, { limit: cron ? PAGE : 100 }, (list) => {
    if (book && at(list) < 0) return hole(list)
    // "Nothing new" may come from a node that is behind, so the cron asks one more.
    if (!cron || !book || at(list) > 0 || quiet) return true
    quiet = list
    return false
  }).catch((e) => {
    if (quiet) return quiet
    throw e
  })
  let skipped: SigInfo[] = []
  if (book) {
    const known = at(fresh)
    // More than a full page since the last read: the run would have a hole, so start a new one.
    if (known < 0) book = null
    else {
      // Public nodes sometimes leave transactions out of a list. Between two that were read, none may be missing.
      const read = new Set(book.sigs.map(([s]) => s))
      const last = fresh.map((s) => read.has(s.signature)).lastIndexOf(true)
      skipped = fresh.slice(known + 1, Math.max(known + 1, last)).filter((s) => !read.has(s.signature)).reverse()
      fresh = fresh.slice(0, known).filter((s) => !read.has(s.signature))
      // This node's list may leave out a transaction that another one showed. It is still missing.
      const listed = new Set([...fresh, ...skipped].map((s) => s.signature))
      for (const [signature, blockTime] of book.held ?? []) {
        if (!listed.has(signature) && !read.has(signature)) skipped.push({ signature, blockTime, err: null })
      }
      skipped.sort((a, b) => timeOf(a) - timeOf(b))
      // Some lists leave out the time. Without one, a transaction could never be given up on.
      const times = new Map((book.held ?? []).map(([s, t]) => [s, t]))
      const timed = (s: SigInfo): SigInfo => (timeOf(s) > 0 ? s : { ...s, blockTime: times.get(s.signature) ?? null })
      fresh = fresh.map(timed)
      skipped = skipped.map(timed)
    }
  }

  if (!book) {
    const run = await readRun(env, pool, fresh.slice(0, budget), singles) // newest first
    if (run.length === 0) return null
    const oldest = run[run.length - 1]!
    const coveredFrom = Math.min(...run.map((r) => timeOf(r.sig)).filter((t) => t > 0))
    if (!Number.isFinite(coveredFrom)) return null
    return {
      pool,
      newestSig: run[0]!.sig.signature,
      oldestSig: oldest.sig.signature,
      coveredFrom,
      readAt: nowMs,
      unread: run.filter((r) => r.trades === null).map((r) => timeOf(r.sig)),
      complete: false,
      // Newest transaction first, but swaps inside one transaction are already in order.
      trades: run.reverse().flatMap((r) => r.trades ?? []),
      sigs: run.map((r) => [r.sig.signature, timeOf(r.sig)]),
      held: [],
      lost: [],
    }
  }

  const next: TradeBook = { ...book, trades: [...book.trades], unread: [...book.unread], sigs: [...book.sigs] }
  fresh = fresh.reverse() // oldest first, so the run stays unbroken if it stops early
  const waited = new Map((book.held ?? []).map(([s, , runs]) => [s, runs]))
  if (book.stuck) waited.set(book.stuck.sig, Math.max(book.stuck.runs, waited.get(book.stuck.sig) ?? 0))
  const giveUp = new Set(cron ? [...waited].filter(([, runs]) => runs >= GIVE_UP_RUNS).slice(0, GIVE_UPS).map(([s]) => s) : [])
  const run = await readRun(env, pool, fresh.slice(0, budget), singles, giveUp)
  for (const r of run) {
    next.newestSig = r.sig.signature
    next.sigs.push([r.sig.signature, timeOf(r.sig)])
    if (r.trades === null) next.unread.push(timeOf(r.sig))
    else next.trades.push(...r.trades)
  }
  const found = skipped.length > 0 ? await readRun(env, pool, skipped.slice(0, budget), singles, giveUp) : []
  for (const r of found) {
    next.sigs.push([r.sig.signature, timeOf(r.sig)])
    if (r.trades === null) next.unread.push(timeOf(r.sig))
    else next.trades.push(...r.trades)
  }
  if (found.length > 0) {
    next.sigs.sort((a, b) => a[1] - b[1])
    next.trades.sort((a, b) => a[0] - b[0])
  }
  const giveUpOn = (r: { sig: SigInfo; trades: PoolTrade[] | null }) => {
    if (r.trades === null && giveUp.has(r.sig.signature)) next.lost = [...(next.lost ?? []), [r.sig.signature, timeOf(r.sig)]]
  }
  run.forEach(giveUpOn)
  found.forEach(giveUpOn)
  const upToDate = run.length === fresh.length && found.length === skipped.length
  if (upToDate) next.readAt = nowMs

  const left = budget - run.length - found.length
  if (cron && !next.complete && left > 0 && upToDate) {
    // No node going further back must not cost the new trades above.
    let older = await signatures(env, pool, { before: next.oldestSig, limit: Math.min(PAGE, left) }, (list) =>
      list.every((s) => s.signature !== next.oldestSig && timeOf(s) <= next.coveredFrom)).catch((): SigInfo[] => [])
    // It stays next in line even when this node leaves it out or has no list. Its place is by time: a node can also
    // list a newer one that the node before left out.
    const { sig, time } = book.stuck ?? {}
    if (sig && time && !older.some((s) => s.signature === sig)) {
      const at = older.findIndex((s) => timeOf(s) > 0 && timeOf(s) <= time)
      older.splice(at < 0 ? older.length : at, 0, { signature: sig, blockTime: time, err: null })
    }
    // Nodes can order one second differently, so a transaction may come up again past the end of the book.
    const got = new Set(next.sigs.map(([s]) => s))
    older = older.filter((s) => !got.has(s.signature))
    const back = await readRun(env, pool, older, singles, giveUp)
    const stop = older[back.length]
    next.stuck = stop && { sig: stop.signature, runs: (waited.get(stop.signature) ?? 0) + 1, time: timeOf(stop) || next.coveredFrom }
    back.forEach(giveUpOn)
    for (const r of back) {
      next.oldestSig = r.sig.signature
      next.sigs.unshift([r.sig.signature, timeOf(r.sig)])
      next.coveredFrom = timeOf(r.sig) || next.coveredFrom
      if (r.trades === null) next.unread.unshift(timeOf(r.sig))
      else next.trades.unshift(...r.trades)
    }
  }
  // A failed transaction changed nothing, so it is never missing.
  next.held = [...fresh.slice(run.length), ...skipped.slice(found.length)]
    .filter((s) => !s.err)
    .map((s) => [s.signature, timeOf(s) || nowSec, (waited.get(s.signature) ?? 0) + (cron ? 1 : 0)])
  // Nodes that refused a transaction for an hour may have it later. Its trades then go back where they belong.
  if (cron) {
    // The release before this one kept only the time. The signature is certain when nothing else has that time.
    const retry = book.lost ?? book.unread.flatMap((t) => {
      const same = book.sigs.filter((s) => s[1] === t)
      return same.length === 1 ? same : []
    })
    next.lost = [...retry, ...(next.lost ?? []).filter(([s]) => !retry.some(([r]) => r === s))]
    for (const [signature, time] of retry.slice(0, RETRIES)) {
      const tx = await readTx(env, signature)
      next.lost = next.lost!.filter(([s]) => s !== signature)
      if (!tx) {
        next.lost.push([signature, time]) // last in line, so one bad transaction cannot block the others
        break
      }
      const trades = parseTrades(tx.meta.logMessages, pool, Number(tx.blockTime) || time)
      if (trades === null) continue // cut short by the validator: unknown for good
      const at = next.unread.indexOf(time)
      if (at >= 0) next.unread.splice(at, 1)
      next.trades.push(...trades)
    }
    next.trades.sort((a, b) => a[0] - b[0])
  }
  if (next.sigs.length > PAGE) {
    // Whole seconds only: the order within one second is not certain.
    const cut = next.sigs[next.sigs.length - PAGE]![1]
    next.sigs = next.sigs.filter((s) => s[1] > cut)
  }
  const limit = nowSec - KEEP_SEC
  if (next.coveredFrom < limit || next.trades.length > MAX_TRADES) {
    next.complete = true
    const from = Math.max(limit, next.trades.length > MAX_TRADES ? next.trades[next.trades.length - MAX_TRADES]![0] + 1 : 0)
    next.trades = next.trades.filter((t) => t[0] >= from)
    next.unread = next.unread.filter((t) => t >= from)
    next.lost = next.lost?.filter(([, t]) => t >= from)
    next.held = next.held.filter(([, t]) => t >= from)
    next.coveredFrom = Math.max(next.coveredFrom, from)
  }
  return next
}

const validBook = (b: any): b is TradeBook =>
  b?.pool === ADDR.ORCA_SOL_POOL &&
  typeof b.newestSig === 'string' &&
  typeof b.oldestSig === 'string' &&
  Number.isFinite(b.coveredFrom) &&
  Number.isFinite(b.readAt) &&
  Array.isArray(b.unread) &&
  typeof b.complete === 'boolean' &&
  Array.isArray(b.trades) &&
  Array.isArray(b.sigs) &&
  b.trades.every((t: any) => Array.isArray(t) && t.length === 4 && t.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)))

let memo: TradeBook | null = null
let checkedAt = 0

export function resetPoolTradesForTest(book: TradeBook | null = null): void {
  memo = book
  checkedAt = book ? Date.now() : 0
  logless.clear()
  noBatchUntil = 0
}

/** The stored book, or this isolate's copy when that reaches further back. Throws when the store cannot be read. */
async function readStored(env: WorkerEnv): Promise<TradeBook | null> {
  const raw = await getIndexerStore(env).getMeta(META_KEY)
  let saved: TradeBook | null = null
  try {
    const parsed = raw ? JSON.parse(raw) : null
    if (validBook(parsed)) saved = parsed
  } catch {}
  // A complete book drops old trades, so its later start does not mean it has less.
  if (saved && (!memo || saved.complete || saved.coveredFrom <= memo.coveredFrom || memo.readAt < saved.readAt - 3600_000)) memo = saved
  return saved
}

/** Cron: reads new trades, extends the history and stores it. The only writer. */
export async function syncPoolTrades(env: WorkerEnv): Promise<void> {
  const saved = await readStored(env)
  tally.clear()
  const next = await extendBook(env, memo, CRON_BUDGET, Date.now())
  const nodes = [...tally].map(([k, n]) => `${k} x${n}`).join(', ') || 'no single reads'
  console.log(`pool trades: unread ${next?.unread.length ?? '?'}, lost ${next?.lost?.length ?? 0}, from ${next?.coveredFrom ?? '?'}; ${nodes}`)
  if (!next) return
  memo = next
  const text = JSON.stringify(next)
  if (text !== JSON.stringify(saved)) await getIndexerStore(env).setMeta(META_KEY, text)
}

/**
 * Page views: the stored book plus trades since. Never waits longer than VIEW_WAIT_MS for Solana; a slow or
 * failed read returns the book it has, with its original `readAt`.
 */
export async function loadPoolTrades(env: WorkerEnv): Promise<TradeBook | null> {
  if (memo && Date.now() - checkedAt < MEMO_MS) return memo
  // Each request waits only for its own work. A Worker cannot finish a read that a finished request started,
  // so a promise shared between requests would leave the chart empty for good.
  const first = Date.now() - checkedAt >= MEMO_MS
  if (first) checkedAt = Date.now()
  const work = (async () => {
    await readStored(env).catch(() => null)
    if (first) memo = (await extendBook(env, memo, VIEW_BUDGET, Date.now())) ?? memo
  })().catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([work, new Promise<void>((done) => { timer = setTimeout(done, VIEW_WAIT_MS) })])
  clearTimeout(timer)
  return memo
}

export interface TradeBar {
  time: number
  open: number
  high: number
  low: number
  close: number
  volSol: number
}

/** Bars hold trades only. A bucket that is only partly covered, and a quiet bucket, get no bar. */
export function barsFromTrades(book: TradeBook, sec: number): TradeBar[] {
  const out: TradeBar[] = []
  for (const [t, sol, before, after] of book.trades) {
    const time = Math.floor(t / sec) * sec
    if (time < book.coveredFrom) continue
    const bar = out[out.length - 1]
    if (bar?.time === time) {
      bar.high = Math.max(bar.high, before, after)
      bar.low = Math.min(bar.low, before, after)
      bar.close = after
      bar.volSol += sol
    } else {
      out.push({ time, open: before, high: Math.max(before, after), low: Math.min(before, after), close: after, volSol: sol })
    }
  }
  return out
}

export interface PoolVolume24h {
  /** SOL / toroSOL pool only. Null unless all 24 hours were read. */
  vol24hUsd: number | null
  source: 'onchain' | 'unavailable'
  updatedAt: string | null
}

const VOLUME_MAX_AGE_MS = 10 * 60_000

export function volume24hSol(book: TradeBook | null, nowMs: number): number | null {
  if (!book || nowMs - book.readAt > VOLUME_MAX_AGE_MS) return null
  const from = Math.floor(nowMs / 1000) - 86_400
  if (book.coveredFrom > from || missingTimes(book).some((t) => t >= from)) return null
  return book.trades.reduce((sum, [t, sol]) => (t >= from ? sum + sol : sum), 0)
}

export async function fetchPoolVolume24h(env: WorkerEnv): Promise<PoolVolume24h> {
  const [book, solUsd] = await Promise.all([loadPoolTrades(env).catch(() => null), fetchSolUsd(env).catch(() => null)])
  const sol = volume24hSol(book, Date.now())
  if (!book || sol === null || solUsd === null) return { vol24hUsd: null, source: 'unavailable', updatedAt: null }
  return { vol24hUsd: sol * solUsd, source: 'onchain', updatedAt: new Date(book.readAt).toISOString() }
}
