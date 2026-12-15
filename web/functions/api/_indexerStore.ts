// Zero-KV-Cap Storage Adapter (Cloudflare D1 + SQLite-DO + Isolate Memory Fallback + 5s Edge Cache)
// Guarantees ZERO KV writes on reads or indexer updates.

import { finiteOrNull } from '../../src/lib/nullable'
import { ADDR, type WorkerEnv } from './_shared'
import { CANONICAL_TOROSOL_AVATAR_URL, CANONICAL_TOROSOL_METADATA_URL } from './_mediaStore'

export type CandleTf = '1m' | '5m' | '15m' | '1h' | '4h' | '1d'

export const ALL_CANDLE_TFS: readonly CandleTf[] = ['1m', '5m', '15m', '1h', '4h', '1d'] as const

export const TF_SECONDS: Record<CandleTf, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
}

export function isValidTf(tf: string | null | undefined): tf is CandleTf {
  return tf === '1m' || tf === '5m' || tf === '15m' || tf === '1h' || tf === '4h' || tf === '1d'
}

export interface StoredCandle {
  mint: string
  tf: CandleTf
  bucketTs: number
  open: number
  high: number
  low: number
  close: number
  navFloor: number
  volSol: number
  volUsd: number
  burnsCount: number
  swapsCount: number
}

export type DecodeSource = 'emit_cpi' | 'emit' | 'tx_parse'

export interface StoredProtocolEvent {
  sig: string
  ixIndex: number
  slot: number
  blockTime: number
  kind: string
  decodeSource: DecodeSource
  mint: string
  symbol: string
  actor: string
  amountIn: number
  amountOut: number
  toroBurned: number
  navAfter: number
  feeBps: number
  label: string
  detail: string
  rawJson: string
}

export type AggroPresetName = 'Chill' | 'Balanced' | 'MostAggro'
export type FeeLeverModeName = 'CreatorSet' | 'AutoTwap' | 'Hybrid'
export type AssetKindName = 'TOROSOL' | 'LAUNCHED_LST' | 'WRAPPED_SPL_T22'

export interface AssetFeeRails {
  transferFeeBps: number | null
  nextEpochTransferFeeBps: number | null
  nextTransferFeeEpoch: number | null
  scheduledFeeEtaHours: number | null
  solDepositFeeBps: number | null
  solWithdrawalFeeBps: number | null
  nextSolWithdrawalFeeBps: number | null
  wrapFeeBps: number
  unwrapFeeBps: number
  slotRefEnabled: boolean
  slotRefFloorBps: number
  slotRefCapBps: number
  slotRefSlowFloorBps: number
  slotRefSlowCapBps: number
}

export interface StoredLaunchedAsset {
  mint: string
  symbol: string
  name: string
  kind: AssetKindName
  underlyingMint: string
  torosolPool: string
  aggroPreset: AggroPresetName
  feeMode: FeeLeverModeName
  currentFeeBps: number | null
  navFloor: number
  spotPrice: number
  tvlSol: number
  vol24hUsd: number
  totalBurned: number
  totalToroSolBurned: number
  creator: string
  createdSlot: number
  imageUrl: string
  metadataUrl: string
  liveOnChain: boolean
  updatedAt: string
  // Live on-chain protocol waterfall & creator/pair state (P3-1 / P3-3 / P1-5)
  protocolSinkBps?: number
  crankTipBps?: number
  creatorHarvestBps?: number
  burnShareBps?: number
  addLiqShareBps?: number
  managedPairPda?: string
  hasManagedPair?: boolean
  onChainCreator?: string
  creatorRenounced?: boolean
  vaultId?: string
  // Epoch-aware upcoming T22 fee change (#968 Edge #4 / #978 S4) & unharvested withheld lift (#968 Edge #2)
  nextEpochFeeBps?: number | null
  nextFeeEpoch?: number | null
  scheduledFeeEtaHours?: number | null
  pendingWithheldAtoms?: string
  pendingLiftPct?: number
  // Per-mint live on-chain authorities (#978 S7)
  authorities?: {
    mintAuthority: string | null
    freezeAuthority: string | null
    transferFeeConfigAuthority: string | null
    withdrawWithheldAuthority: string | null
    feeAuthorityOwner: string | null
    feeAuthorityKind: 'EOA Wallet' | 'Program PDA' | 'Program Account' | 'Revoked'
  }
  // Live on-chain 3-rail fees + PR #1508 SlotReferenceFee ratchet (#1001)
  feeRails?: AssetFeeRails
}

export interface StreamDeltaMessage {
  event: 'candle' | 'protocol_event' | 'asset' | 'wrap_event'
  data: unknown
}

export const INITIAL_TOROSOL_ASSET: StoredLaunchedAsset = {
  mint: ADDR.TORO_MINT,
  symbol: 'toroSOL',
  name: 'toroSOL',
  kind: 'TOROSOL',
  underlyingMint: ADDR.WSOL_MINT,
  torosolPool: ADDR.ORCA_SOL_POOL,
  aggroPreset: 'MostAggro',
  feeMode: 'AutoTwap',
  currentFeeBps: null,
  // Placeholders for NOT NULL columns. /api/assets shows live reads, or unknown for old rows.
  navFloor: 1,
  spotPrice: 1,
  tvlSol: 0,
  vol24hUsd: 0,
  totalBurned: 1.62,
  totalToroSolBurned: 1.62,
  creator: ADDR.OPERATOR,
  createdSlot: 0,
  imageUrl: CANONICAL_TOROSOL_AVATAR_URL,
  metadataUrl: CANONICAL_TOROSOL_METADATA_URL,
  liveOnChain: true,
  updatedAt: '2026-11-30T22:45:00.000Z',
}

// ---------------------------------------------------------------------------
// Finite Number Guards (Zero NaN / Infinity Guarantee)
// ---------------------------------------------------------------------------

export function safeFinite(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

export function safePositive(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export function safeNonNeg(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

export function roundNum(v: number, dec = 6): number {
  if (!Number.isFinite(v)) return 0
  const m = 10 ** dec
  return Math.round(v * m) / m
}

export function sanitizeCandle(c: StoredCandle): StoredCandle | null {
  const bucketTs = Math.floor(safeFinite(c.bucketTs, 0))
  const close = safePositive(c.close, 0)
  if (bucketTs <= 0 || close <= 0) return null
  const open = safePositive(c.open, close)
  const rawHigh = safePositive(c.high, Math.max(open, close))
  const rawLow = safePositive(c.low, Math.min(open, close))
  const high = Math.max(rawHigh, open, close)
  const low = Math.min(rawLow, open, close)
  const navFloor = safePositive(c.navFloor, close)
  return {
    mint: String(c.mint || ADDR.TORO_MINT),
    tf: c.tf,
    bucketTs,
    open: roundNum(open, 8),
    high: roundNum(high, 8),
    low: roundNum(low, 8),
    close: roundNum(close, 8),
    navFloor: roundNum(navFloor, 8),
    volSol: roundNum(safeNonNeg(c.volSol, 0), 8),
    volUsd: roundNum(safeNonNeg(c.volUsd, 0), 4),
    burnsCount: Math.max(0, Math.floor(safeFinite(c.burnsCount, 0))),
    swapsCount: Math.max(0, Math.floor(safeFinite(c.swapsCount, 0))),
  }
}

// ---------------------------------------------------------------------------
// In-Isolate Real-Time Stream Pub/Sub Bus (for SSE subscribers)
// ---------------------------------------------------------------------------

type StreamListener = (msg: StreamDeltaMessage) => void
const streamListeners = new Set<StreamListener>()

export function subscribeStreamDeltas(listener: StreamListener): () => void {
  streamListeners.add(listener)
  return () => {
    streamListeners.delete(listener)
  }
}

export function publishStreamDelta(msg: StreamDeltaMessage): void {
  for (const fn of streamListeners) {
    try {
      fn(msg)
    } catch {
      // Isolate listener errors
    }
  }
}

// ---------------------------------------------------------------------------
// In-Isolate Memory Fallback Store (used for local dev, tests & pre-D1 deploy)
// ---------------------------------------------------------------------------

interface MemoryState {
  candles: Map<string, StoredCandle> // key: `${mint}|${tf}|${bucketTs}`
  events: Map<string, StoredProtocolEvent> // key: `${sig}|${ixIndex}`
  assets: Map<string, StoredLaunchedAsset> // key: mint
  meta: Map<string, { value: string; updatedAt: string }>
}

const MAX_MEM_CANDLES = 8_000
const MAX_MEM_EVENTS = 2_000

const memoryState: MemoryState = {
  candles: new Map(),
  events: new Map(),
  assets: new Map([[INITIAL_TOROSOL_ASSET.mint, { ...INITIAL_TOROSOL_ASSET }]]),
  meta: new Map(),
}

export function resetMemoryIndexerStoreForTest(): void {
  memoryState.candles.clear()
  memoryState.events.clear()
  memoryState.assets.clear()
  memoryState.assets.set(INITIAL_TOROSOL_ASSET.mint, { ...INITIAL_TOROSOL_ASSET })
  memoryState.meta.clear()
  d1AssetWriteMemo.clear()
}

function pruneMapIfNeeded<K, V>(map: Map<K, V>, max: number): void {
  if (map.size <= max) return
  const drop = map.size - max
  let i = 0
  for (const key of map.keys()) {
    map.delete(key)
    i++
    if (i >= drop) break
  }
}

function mergeCandleRecords(prev: StoredCandle | undefined, incoming: StoredCandle, mode: 'replace' | 'accumulate'): StoredCandle {
  if (!prev || mode === 'replace') return incoming
  return {
    mint: incoming.mint,
    tf: incoming.tf,
    bucketTs: incoming.bucketTs,
    open: prev.open > 0 ? prev.open : incoming.open,
    high: Math.max(prev.high, incoming.high, incoming.close),
    low: Math.min(prev.low > 0 ? prev.low : incoming.low, incoming.low, incoming.close),
    close: incoming.close,
    navFloor: Math.max(prev.navFloor, incoming.navFloor),
    volSol: roundNum(prev.volSol + incoming.volSol, 8),
    volUsd: roundNum(prev.volUsd + incoming.volUsd, 4),
    burnsCount: prev.burnsCount + incoming.burnsCount,
    swapsCount: prev.swapsCount + incoming.swapsCount,
  }
}

// ---------------------------------------------------------------------------
// Unified IndexerStore API (D1 primary, Memory fallback, 0 KV writes!)
// ---------------------------------------------------------------------------

export interface IndexerStore {
  readonly backend: 'd1' | 'memory'
  upsertCandles(candles: StoredCandle[], mode?: 'replace' | 'accumulate'): Promise<number>
  getCandles(mint: string, tf: CandleTf, limit: number): Promise<StoredCandle[]>
  upsertEvents(events: StoredProtocolEvent[]): Promise<number>
  getEvents(opts: { mint?: string; kind?: string; limit: number }): Promise<StoredProtocolEvent[]>
  getBurnSummary(mint?: string): Promise<{ totalBurntToroSol: number; totalBurnsCount: number }>
  upsertAsset(asset: Partial<StoredLaunchedAsset> & { mint: string }): Promise<StoredLaunchedAsset>
  getAssets(): Promise<StoredLaunchedAsset[]>
  getAsset(mint: string): Promise<StoredLaunchedAsset | null>
  getMeta(key: string): Promise<string | null>
  setMeta(key: string, value: string): Promise<void>
}

export function getIndexerStore(env: WorkerEnv): IndexerStore {
  const db = env.TORO_DB
  if (db) {
    return createD1Store(db)
  }
  return createMemoryStore()
}

function createMemoryStore(): IndexerStore {
  return {
    backend: 'memory',

    async upsertCandles(candles: StoredCandle[], mode: 'replace' | 'accumulate' = 'accumulate'): Promise<number> {
      let count = 0
      for (const raw of candles) {
        const clean = sanitizeCandle(raw)
        if (!clean) continue
        const key = `${clean.mint}|${clean.tf}|${clean.bucketTs}`
        const merged = mergeCandleRecords(memoryState.candles.get(key), clean, mode)
        memoryState.candles.set(key, merged)
        count++
      }
      pruneMapIfNeeded(memoryState.candles, MAX_MEM_CANDLES)
      return count
    },

    async getCandles(mint: string, tf: CandleTf, limit: number): Promise<StoredCandle[]> {
      const cap = Math.max(1, Math.min(1000, Math.floor(limit)))
      const out: StoredCandle[] = []
      for (const c of memoryState.candles.values()) {
        if (c.mint === mint && c.tf === tf) out.push(c)
      }
      out.sort((a, b) => a.bucketTs - b.bucketTs)
      return out.length > cap ? out.slice(out.length - cap) : out
    },

    async upsertEvents(events: StoredProtocolEvent[]): Promise<number> {
      let count = 0
      for (const ev of events) {
        if (!ev.sig) continue
        const key = `${ev.sig}|${ev.ixIndex}`
        const prev = memoryState.events.get(key)
        // Prefer emit_cpi over emit/tx_parse on duplicate (sig, ixIndex)
        if (prev && prev.decodeSource === 'emit_cpi' && ev.decodeSource !== 'emit_cpi') continue
        memoryState.events.set(key, {
          ...ev,
          amountIn: roundNum(safeNonNeg(ev.amountIn, 0), 8),
          amountOut: roundNum(safeNonNeg(ev.amountOut, 0), 8),
          toroBurned: roundNum(safeNonNeg(ev.toroBurned, 0), 8),
          navAfter: roundNum(safeNonNeg(ev.navAfter, 0), 8),
          feeBps: roundNum(safeNonNeg(ev.feeBps, 0), 2),
        })
        count++
      }
      pruneMapIfNeeded(memoryState.events, MAX_MEM_EVENTS)
      return count
    },

    async getEvents(opts: { mint?: string; kind?: string; limit: number }): Promise<StoredProtocolEvent[]> {
      const cap = Math.max(1, Math.min(500, Math.floor(opts.limit)))
      const kindFilter = opts.kind && opts.kind !== 'ALL' ? opts.kind.toUpperCase() : null
      const out: StoredProtocolEvent[] = []
      for (const ev of memoryState.events.values()) {
        if (opts.mint && ev.mint !== opts.mint) continue
        if (kindFilter && ev.kind.toUpperCase() !== kindFilter) continue
        out.push(ev)
      }
      out.sort((a, b) => b.blockTime - a.blockTime || b.slot - a.slot || a.ixIndex - b.ixIndex)
      return out.slice(0, cap)
    },

    async getBurnSummary(mint?: string): Promise<{ totalBurntToroSol: number; totalBurnsCount: number }> {
      let sum = 0
      let count = 0
      for (const ev of memoryState.events.values()) {
        if (mint && ev.mint !== mint) continue
        if (ev.toroBurned > 0 || ev.kind === 'BURN' || ev.kind === 'CRANK_60_40') {
          if (ev.toroBurned > 0) sum += ev.toroBurned
          if (ev.kind === 'BURN' || ev.kind === 'CRANK_60_40' || ev.toroBurned > 0) count++
        }
      }
      const toroAsset = memoryState.assets.get(ADDR.TORO_MINT)
      const baselineBurnt = !mint || mint === ADDR.TORO_MINT ? (toroAsset?.totalToroSolBurned ?? 1.62) : 0
      return {
        totalBurntToroSol: roundNum(Math.max(baselineBurnt, sum), 6),
        totalBurnsCount: count,
      }
    },

    async upsertAsset(patch: Partial<StoredLaunchedAsset> & { mint: string }): Promise<StoredLaunchedAsset> {
      const prev = memoryState.assets.get(patch.mint)
      const isPlaceholderSym = (s?: string) => !s || s === 'ASSET' || /^t[A-Z0-9]{4}$/.test(s)
      const isPlaceholderName = (s?: string) =>
        !s || s === 'Launched Asset' || /^toroWrap [1-9A-HJ-NP-Za-km-z]{6}$/.test(s) || /^Launched LST [1-9A-HJ-NP-Za-km-z]{6}$/.test(s)
      const chosenSymbol =
        prev && !isPlaceholderSym(prev.symbol) && isPlaceholderSym(patch.symbol)
          ? prev.symbol
          : (patch.symbol ?? prev?.symbol ?? 'ASSET')
      const chosenName =
        prev && !isPlaceholderName(prev.name) && isPlaceholderName(patch.name)
          ? prev.name
          : (patch.name ?? prev?.name ?? chosenSymbol)
      const nextNav = Math.max(
        safePositive(prev?.navFloor, 0),
        safePositive(patch.navFloor, 0),
      ) || 1
      const nextSpot =
        patch.spotPrice && patch.spotPrice > 0 && !(prev && prev.spotPrice > 1.0001 && patch.spotPrice <= 1.0)
          ? patch.spotPrice
          : safePositive(prev?.spotPrice, nextNav)
      const merged: StoredLaunchedAsset = {
        mint: patch.mint,
        symbol: chosenSymbol,
        name: chosenName,
        kind: patch.kind ?? prev?.kind ?? 'LAUNCHED_LST',
        underlyingMint: patch.underlyingMint ?? prev?.underlyingMint ?? ADDR.WSOL_MINT,
        torosolPool:
          prev && prev.torosolPool && prev.torosolPool !== ADDR.ORCA_SOL_POOL && isPlaceholderSym(patch.symbol)
            ? prev.torosolPool
            : (patch.torosolPool ?? prev?.torosolPool ?? ADDR.ORCA_SOL_POOL),
        aggroPreset: patch.aggroPreset ?? prev?.aggroPreset ?? 'Balanced',
        feeMode: patch.feeMode ?? prev?.feeMode ?? 'AutoTwap',
        currentFeeBps: finiteOrNull(patch.currentFeeBps ?? prev?.currentFeeBps),
        navFloor: nextNav,
        spotPrice: Math.max(nextSpot, nextNav),
        tvlSol: patch.tvlSol !== undefined ? safeNonNeg(patch.tvlSol, 0) : safeNonNeg(prev?.tvlSol, 0),
        vol24hUsd: Math.max(safeNonNeg(patch.vol24hUsd, 0), safeNonNeg(prev?.vol24hUsd, 0)),
        totalBurned: Math.max(safeNonNeg(patch.totalBurned, 0), safeNonNeg(prev?.totalBurned, 0)),
        totalToroSolBurned: Math.max(safeNonNeg(patch.totalToroSolBurned, 0), safeNonNeg(prev?.totalToroSolBurned, 0)),
        creator: patch.creator ?? prev?.creator ?? ADDR.OPERATOR,
        createdSlot: Math.max(
          Math.floor(safeFinite(patch.createdSlot, 0)),
          Math.floor(safeFinite(prev?.createdSlot, 0)),
        ),
        imageUrl: patch.imageUrl || prev?.imageUrl || '',
        metadataUrl: patch.metadataUrl || prev?.metadataUrl || '',
        liveOnChain: patch.liveOnChain ?? prev?.liveOnChain ?? true,
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      }
      memoryState.assets.set(merged.mint, merged)
      return merged
    },

    async getAssets(): Promise<StoredLaunchedAsset[]> {
      return Array.from(memoryState.assets.values()).sort((a, b) => {
        if (a.mint === ADDR.TORO_MINT) return -1
        if (b.mint === ADDR.TORO_MINT) return 1
        return b.tvlSol - a.tvlSol
      })
    },

    async getAsset(mint: string): Promise<StoredLaunchedAsset | null> {
      return memoryState.assets.get(mint) ?? null
    },

    async getMeta(key: string): Promise<string | null> {
      return memoryState.meta.get(key)?.value ?? null
    },

    async setMeta(key: string, value: string): Promise<void> {
      memoryState.meta.set(key, { value, updatedAt: new Date().toISOString() })
    },
  }
}

let d1QuotaBlockedUntil = 0
const d1AssetWriteMemo = new Map<string, { fp: string; at: number }>()
const D1_ASSET_WRITE_DEDUPE_MS = 60_000
function isD1StoreUsable(): boolean {
  return Date.now() >= d1QuotaBlockedUntil
}
function recordD1StoreError(err: unknown): void {
  const msg = String((err as { message?: string })?.message ?? err ?? '')
  if (msg.includes('7500') || msg.toLowerCase().includes('limit') || msg.toLowerCase().includes('exceeded')) {
    d1QuotaBlockedUntil = Date.now() + 60_000
  }
}

function createD1Store(db: D1Database): IndexerStore {
  const memMirror = createMemoryStore()

  return {
    backend: 'd1',

    async upsertCandles(candles: StoredCandle[], mode: 'replace' | 'accumulate' = 'accumulate'): Promise<number> {
      const cleanList: StoredCandle[] = []
      for (const raw of candles) {
        const clean = sanitizeCandle(raw)
        if (clean) cleanList.push(clean)
      }
      if (cleanList.length === 0) return 0

      // Keep in-isolate mirror warm too
      await memMirror.upsertCandles(cleanList, mode)
      if (!isD1StoreUsable()) return cleanList.length

      const sql =
        mode === 'replace'
          ? `INSERT INTO candles (mint, tf, bucket_ts, open, high, low, close, nav_floor, vol_sol, vol_usd, burns_count, swaps_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(mint, tf, bucket_ts) DO UPDATE SET
               open = excluded.open,
               high = excluded.high,
               low = excluded.low,
               close = excluded.close,
               nav_floor = excluded.nav_floor,
               vol_sol = MAX(candles.vol_sol, excluded.vol_sol),
               vol_usd = MAX(candles.vol_usd, excluded.vol_usd),
               burns_count = MAX(candles.burns_count, excluded.burns_count),
               swaps_count = MAX(candles.swaps_count, excluded.swaps_count)`
          : `INSERT INTO candles (mint, tf, bucket_ts, open, high, low, close, nav_floor, vol_sol, vol_usd, burns_count, swaps_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(mint, tf, bucket_ts) DO UPDATE SET
               high = MAX(candles.high, excluded.high),
               low = MIN(candles.low, excluded.low),
               close = excluded.close,
               nav_floor = MAX(candles.nav_floor, excluded.nav_floor),
               vol_sol = candles.vol_sol + excluded.vol_sol,
               vol_usd = candles.vol_usd + excluded.vol_usd,
               burns_count = candles.burns_count + excluded.burns_count,
               swaps_count = candles.swaps_count + excluded.swaps_count`

      try {
        const stmt = db.prepare(sql)
        for (let i = 0; i < cleanList.length; i += 60) {
          const chunk = cleanList.slice(i, i + 60)
          await db.batch(
            chunk.map((c) =>
              stmt.bind(
                c.mint,
                c.tf,
                c.bucketTs,
                c.open,
                c.high,
                c.low,
                c.close,
                c.navFloor,
                c.volSol,
                c.volUsd,
                c.burnsCount,
                c.swapsCount,
              ),
            ),
          )
        }
      } catch (err) {
        recordD1StoreError(err)
        // Fallback silently to memMirror if D1 migration hasn't been applied or D1 hit 7500 quota
      }
      return cleanList.length
    },

    async getCandles(mint: string, tf: CandleTf, limit: number): Promise<StoredCandle[]> {
      const cap = Math.max(1, Math.min(1000, Math.floor(limit)))
      if (isD1StoreUsable()) {
      try {
        const res = await db
          .prepare(
            `SELECT mint, tf, bucket_ts, open, high, low, close, nav_floor, vol_sol, vol_usd, burns_count, swaps_count
             FROM candles
             WHERE mint = ?1 AND tf = ?2
             ORDER BY bucket_ts DESC
             LIMIT ?3`,
          )
          .bind(mint, tf, cap)
          .all<Record<string, unknown>>()
        const rows = (res.results ?? [])
          .map((r) =>
            sanitizeCandle({
              mint: String(r.mint ?? mint),
              tf: (String(r.tf ?? tf) as CandleTf),
              bucketTs: Number(r.bucket_ts),
              open: Number(r.open),
              high: Number(r.high),
              low: Number(r.low),
              close: Number(r.close),
              navFloor: Number(r.nav_floor),
              volSol: Number(r.vol_sol),
              volUsd: Number(r.vol_usd),
              burnsCount: Number(r.burns_count),
              swapsCount: Number(r.swaps_count),
            }),
          )
          .filter((c): c is StoredCandle => c !== null)
          .reverse()
        if (rows.length > 0) return rows
      } catch (err) {
        recordD1StoreError(err)
        // Fall through to memory mirror
      }
      }
      return memMirror.getCandles(mint, tf, cap)
    },

    async upsertEvents(events: StoredProtocolEvent[]): Promise<number> {
      const valid = events.filter((e) => Boolean(e.sig))
      if (valid.length === 0) return 0
      await memMirror.upsertEvents(valid)
      if (!isD1StoreUsable()) return valid.length

      try {
        const stmt = db.prepare(
          `INSERT INTO protocol_events (
             sig, ix_index, slot, block_time, kind, decode_source, mint, symbol, actor,
             amount_in, amount_out, toro_burned, nav_after, fee_bps, label, detail, raw_json
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
           ON CONFLICT(sig, ix_index) DO UPDATE SET
             decode_source = CASE WHEN protocol_events.decode_source = 'emit_cpi' THEN 'emit_cpi' ELSE excluded.decode_source END,
             kind = CASE WHEN protocol_events.decode_source = 'emit_cpi' THEN protocol_events.kind ELSE excluded.kind END,
             amount_in = MAX(protocol_events.amount_in, excluded.amount_in),
             amount_out = MAX(protocol_events.amount_out, excluded.amount_out),
             toro_burned = MAX(protocol_events.toro_burned, excluded.toro_burned),
             nav_after = CASE WHEN excluded.nav_after > 0 THEN excluded.nav_after ELSE protocol_events.nav_after END,
             fee_bps = CASE WHEN excluded.fee_bps > 0 THEN excluded.fee_bps ELSE protocol_events.fee_bps END`,
        )
        for (let i = 0; i < valid.length; i += 40) {
          const chunk = valid.slice(i, i + 40)
          await db.batch(
            chunk.map((ev) =>
              stmt.bind(
                ev.sig,
                ev.ixIndex,
                ev.slot,
                ev.blockTime,
                ev.kind,
                ev.decodeSource,
                ev.mint,
                ev.symbol,
                ev.actor,
                roundNum(safeNonNeg(ev.amountIn, 0), 8),
                roundNum(safeNonNeg(ev.amountOut, 0), 8),
                roundNum(safeNonNeg(ev.toroBurned, 0), 8),
                roundNum(safeNonNeg(ev.navAfter, 0), 8),
                roundNum(safeNonNeg(ev.feeBps, 0), 2),
                ev.label.slice(0, 120),
                ev.detail.slice(0, 280),
                ev.rawJson.slice(0, 4000),
              ),
            ),
          )
        }
      } catch (err) {
        recordD1StoreError(err)
        // Memory mirror retained
      }
      return valid.length
    },

    async getEvents(opts: { mint?: string; kind?: string; limit: number }): Promise<StoredProtocolEvent[]> {
      const cap = Math.max(1, Math.min(500, Math.floor(opts.limit)))
      const kindFilter = opts.kind && opts.kind !== 'ALL' ? opts.kind.toUpperCase() : null
      if (isD1StoreUsable()) {
      try {
        const where: string[] = []
        const binds: unknown[] = []
        if (opts.mint) {
          where.push(`mint = ?${binds.length + 1}`)
          binds.push(opts.mint)
        }
        if (kindFilter) {
          where.push(`kind = ?${binds.length + 1}`)
          binds.push(kindFilter)
        }
        binds.push(cap)
        const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
        const res = await db
          .prepare(
            `SELECT sig, ix_index, slot, block_time, kind, decode_source, mint, symbol, actor,
                    amount_in, amount_out, toro_burned, nav_after, fee_bps, label, detail, raw_json
             FROM protocol_events
             ${whereClause}
             ORDER BY block_time DESC, slot DESC, ix_index ASC
             LIMIT ?${binds.length}`,
          )
          .bind(...binds)
          .all<Record<string, unknown>>()
        const rows: StoredProtocolEvent[] = (res.results ?? []).map((r) => ({
          sig: String(r.sig ?? ''),
          ixIndex: Number(r.ix_index ?? 0),
          slot: Number(r.slot ?? 0),
          blockTime: Number(r.block_time ?? 0),
          kind: String(r.kind ?? 'SWAP'),
          decodeSource: (String(r.decode_source ?? 'tx_parse') as DecodeSource),
          mint: String(r.mint ?? ADDR.TORO_MINT),
          symbol: String(r.symbol ?? 'toroSOL'),
          actor: String(r.actor ?? ''),
          amountIn: safeNonNeg(r.amount_in, 0),
          amountOut: safeNonNeg(r.amount_out, 0),
          toroBurned: safeNonNeg(r.toro_burned, 0),
          navAfter: safeNonNeg(r.nav_after, 0),
          feeBps: safeNonNeg(r.fee_bps, 0),
          label: String(r.label ?? ''),
          detail: String(r.detail ?? ''),
          rawJson: String(r.raw_json ?? '{}'),
        }))
        if (rows.length > 0) return rows
      } catch (err) {
        recordD1StoreError(err)
        // Fall through
      }
      }
      return memMirror.getEvents(opts)
    },

    async getBurnSummary(mint?: string): Promise<{ totalBurntToroSol: number; totalBurnsCount: number }> {
      if (isD1StoreUsable()) {
      try {
        const sql = mint
          ? `SELECT COALESCE(SUM(toro_burned), 0) AS total_burned, COUNT(*) AS cnt
             FROM protocol_events
             WHERE mint = ?1 AND (toro_burned > 0 OR kind IN ('BURN', 'CRANK_60_40'))`
          : `SELECT COALESCE(SUM(toro_burned), 0) AS total_burned, COUNT(*) AS cnt
             FROM protocol_events
             WHERE toro_burned > 0 OR kind IN ('BURN', 'CRANK_60_40')`
        const stmt = mint ? db.prepare(sql).bind(mint) : db.prepare(sql)
        const row = await stmt.first<{ total_burned?: number; cnt?: number }>()
        const sum = safeNonNeg(row?.total_burned, 0)
        const cnt = Math.max(0, Math.floor(safeFinite(row?.cnt, 0)))
        const baseline = !mint || mint === ADDR.TORO_MINT ? INITIAL_TOROSOL_ASSET.totalToroSolBurned : 0
        return {
          totalBurntToroSol: roundNum(Math.max(baseline, sum), 6),
          totalBurnsCount: cnt,
        }
      } catch (err) {
        recordD1StoreError(err)
      }
      }
      return memMirror.getBurnSummary(mint)
    },

    async upsertAsset(patch: Partial<StoredLaunchedAsset> & { mint: string }): Promise<StoredLaunchedAsset> {
      const merged = await memMirror.upsertAsset(patch)
      // The fee column is NOT NULL, so a row with an unread fee stays in memory.
      if (!isD1StoreUsable() || merged.currentFeeBps === null) return merged
      // Deduplicate identical asset writes within 60s to preserve D1 daily write budget
      const nowMs = Date.now()
      const fp = `${merged.symbol}|${merged.currentFeeBps}|${roundNum(merged.navFloor, 6)}|${roundNum(merged.spotPrice, 6)}|${roundNum(merged.tvlSol, 4)}|${roundNum(merged.totalBurned, 6)}|${roundNum(merged.totalToroSolBurned, 6)}|${merged.imageUrl}|${merged.torosolPool}`
      const prevWrite = d1AssetWriteMemo.get(merged.mint)
      if (prevWrite && prevWrite.fp === fp && nowMs - prevWrite.at < D1_ASSET_WRITE_DEDUPE_MS) {
        return merged
      }
      try {
        await db
          .prepare(
            `INSERT INTO launched_assets (
               mint, symbol, name, kind, underlying_mint, torosol_pool, aggro_preset, fee_mode,
               current_fee_bps, nav_floor, spot_price, tvl_sol, vol_24h_usd, total_burned,
               total_torosol_burned, creator, created_slot, image_url, metadata_url, live_on_chain, updated_at
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21)
             ON CONFLICT(mint) DO UPDATE SET
               symbol = excluded.symbol,
               name = excluded.name,
               kind = excluded.kind,
               underlying_mint = excluded.underlying_mint,
               torosol_pool = excluded.torosol_pool,
               aggro_preset = excluded.aggro_preset,
               fee_mode = excluded.fee_mode,
               current_fee_bps = excluded.current_fee_bps,
               nav_floor = MAX(launched_assets.nav_floor, excluded.nav_floor),
               spot_price = CASE WHEN excluded.spot_price > 1.0 OR launched_assets.spot_price <= 1.0 THEN excluded.spot_price ELSE launched_assets.spot_price END,
               tvl_sol = ${patch.tvlSol !== undefined ? 'excluded.tvl_sol' : 'launched_assets.tvl_sol'},
               vol_24h_usd = MAX(launched_assets.vol_24h_usd, excluded.vol_24h_usd),
               total_burned = MAX(launched_assets.total_burned, excluded.total_burned),
               total_torosol_burned = MAX(launched_assets.total_torosol_burned, excluded.total_torosol_burned),
               image_url = CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE launched_assets.image_url END,
               metadata_url = CASE WHEN excluded.metadata_url != '' THEN excluded.metadata_url ELSE launched_assets.metadata_url END,
               live_on_chain = excluded.live_on_chain,
               updated_at = excluded.updated_at`,
          )
          .bind(
            merged.mint,
            merged.symbol,
            merged.name,
            merged.kind,
            merged.underlyingMint,
            merged.torosolPool,
            merged.aggroPreset,
            merged.feeMode,
            merged.currentFeeBps,
            merged.navFloor,
            merged.spotPrice,
            merged.tvlSol,
            merged.vol24hUsd,
            merged.totalBurned,
            merged.totalToroSolBurned,
            merged.creator,
            merged.createdSlot,
            merged.imageUrl,
            merged.metadataUrl,
            merged.liveOnChain ? 1 : 0,
            merged.updatedAt,
          )
          .run()
        d1AssetWriteMemo.set(merged.mint, { fp, at: nowMs })
      } catch (err) {
        recordD1StoreError(err)
        // Memory mirror retained
      }
      return merged
    },

    async getAssets(): Promise<StoredLaunchedAsset[]> {
      if (isD1StoreUsable()) {
      try {
        const res = await db
          .prepare(
            `SELECT mint, symbol, name, kind, underlying_mint, torosol_pool, aggro_preset, fee_mode,
                    current_fee_bps, nav_floor, spot_price, tvl_sol, vol_24h_usd, total_burned,
                    total_torosol_burned, creator, created_slot, image_url, metadata_url, live_on_chain, updated_at
             FROM launched_assets
             ORDER BY CASE WHEN mint = ?1 THEN 0 ELSE 1 END, tvl_sol DESC`,
          )
          .bind(ADDR.TORO_MINT)
          .all<Record<string, unknown>>()
        const rows: StoredLaunchedAsset[] = (res.results ?? []).map((r) => ({
          mint: String(r.mint ?? ''),
          symbol: String(r.symbol ?? 'ASSET'),
          name: String(r.name ?? 'Launched Asset'),
          kind: (String(r.kind ?? 'LAUNCHED_LST') as AssetKindName),
          underlyingMint: String(r.underlying_mint ?? ADDR.WSOL_MINT),
          torosolPool: String(r.torosol_pool ?? ADDR.ORCA_SOL_POOL),
          aggroPreset: (String(r.aggro_preset ?? 'Balanced') as AggroPresetName),
          feeMode: (String(r.fee_mode ?? 'AutoTwap') as FeeLeverModeName),
          currentFeeBps: finiteOrNull(r.current_fee_bps),
          navFloor: safePositive(r.nav_floor, 1),
          spotPrice: safePositive(r.spot_price, 1),
          tvlSol: safeNonNeg(r.tvl_sol, 0),
          vol24hUsd: safeNonNeg(r.vol_24h_usd, 0),
          totalBurned: safeNonNeg(r.total_burned, 0),
          totalToroSolBurned: safeNonNeg(r.total_torosol_burned, 0),
          creator: String(r.creator ?? ADDR.OPERATOR),
          createdSlot: Math.max(0, Math.floor(safeFinite(r.created_slot, 0))),
          imageUrl: String(r.image_url ?? ''),
          metadataUrl: String(r.metadata_url ?? ''),
          liveOnChain: Number(r.live_on_chain ?? 1) !== 0,
          updatedAt: String(r.updated_at ?? ''),
        }))
        if (rows.length > 0) return rows
      } catch (err) {
        recordD1StoreError(err)
        // Fall through
      }
      }
      return memMirror.getAssets()
    },

    async getAsset(mint: string): Promise<StoredLaunchedAsset | null> {
      if (isD1StoreUsable()) {
      try {
        const r = await db
          .prepare(
            `SELECT mint, symbol, name, kind, underlying_mint, torosol_pool, aggro_preset, fee_mode,
                    current_fee_bps, nav_floor, spot_price, tvl_sol, vol_24h_usd, total_burned,
                    total_torosol_burned, creator, created_slot, image_url, metadata_url, live_on_chain, updated_at
             FROM launched_assets WHERE mint = ?1`,
          )
          .bind(mint)
          .first<Record<string, unknown>>()
        if (r) {
          return {
            mint: String(r.mint ?? mint),
            symbol: String(r.symbol ?? 'ASSET'),
            name: String(r.name ?? 'Launched Asset'),
            kind: (String(r.kind ?? 'LAUNCHED_LST') as AssetKindName),
            underlyingMint: String(r.underlying_mint ?? ADDR.WSOL_MINT),
            torosolPool: String(r.torosol_pool ?? ADDR.ORCA_SOL_POOL),
            aggroPreset: (String(r.aggro_preset ?? 'Balanced') as AggroPresetName),
            feeMode: (String(r.fee_mode ?? 'AutoTwap') as FeeLeverModeName),
            currentFeeBps: finiteOrNull(r.current_fee_bps),
            navFloor: safePositive(r.nav_floor, 1),
            spotPrice: safePositive(r.spot_price, 1),
            tvlSol: safeNonNeg(r.tvl_sol, 0),
            vol24hUsd: safeNonNeg(r.vol_24h_usd, 0),
            totalBurned: safeNonNeg(r.total_burned, 0),
            totalToroSolBurned: safeNonNeg(r.total_torosol_burned, 0),
            creator: String(r.creator ?? ADDR.OPERATOR),
            createdSlot: Math.max(0, Math.floor(safeFinite(r.created_slot, 0))),
            imageUrl: String(r.image_url ?? ''),
            metadataUrl: String(r.metadata_url ?? ''),
            liveOnChain: Number(r.live_on_chain ?? 1) !== 0,
            updatedAt: String(r.updated_at ?? ''),
          }
        }
      } catch (err) {
        recordD1StoreError(err)
        // Fall through
      }
      }
      return memMirror.getAsset(mint)
    },

    async getMeta(key: string): Promise<string | null> {
      if (isD1StoreUsable()) {
      try {
        const r = await db.prepare('SELECT value FROM indexer_meta WHERE key = ?1').bind(key).first<{ value?: string }>()
        return r && typeof r.value === 'string' ? r.value : await memMirror.getMeta(key)
      } catch (err) {
        recordD1StoreError(err)
      }
      }
      // "Not stored" and "could not look" must differ, or a caller would overwrite what it failed to read.
      throw new Error(`Stored ${key} could not be read`)
    },

    async setMeta(key: string, value: string): Promise<void> {
      await memMirror.setMeta(key, value)
      if (!isD1StoreUsable()) return
      try {
        await db
          .prepare(
            `INSERT INTO indexer_meta (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          )
          .bind(key, value, new Date().toISOString())
          .run()
      } catch (err) {
        recordD1StoreError(err)
      }
    },
  }
}

// ---------------------------------------------------------------------------
// 5s Cloudflare caches.default Edge Cache Helper (Zero KV Writes!)
// ---------------------------------------------------------------------------

export async function matchEdgeCache<T>(cacheKeyUrl: string): Promise<T | null> {
  const cfCache = typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : null
  if (!cfCache) return null
  try {
    const hit = await cfCache.match(cacheKeyUrl)
    if (!hit) return null
    return (await hit.json()) as T
  } catch {
    return null
  }
}

export async function putEdgeCache(cacheKeyUrl: string, payload: unknown, maxAgeSec = 5, swrSec = 20): Promise<void> {
  const cfCache = typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : null
  if (!cfCache) return
  try {
    await cfCache.put(
      cacheKeyUrl,
      new Response(JSON.stringify(payload), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `public, max-age=${maxAgeSec}, stale-while-revalidate=${swrSec}`,
        },
      }),
    )
  } catch {
    // Ignore edge cache errors in local Node/Bun environments
  }
}
