import { CHAIN, shortAddr } from './constants'
import { derive, finiteOrNull } from './nullable'
import type { ArenaState, FleetTelemetryPayload, LaunchedAssetItem, NavHistoryPoint } from './types'

// /api/fleet blends chain reads with built-in defaults under one payload. Only rows that carry
// fields added by its chain read are evidence. Headline counts, TVL, gaps, dials and scores can be
// defaults with no marker, so nothing here reads them.
export const FLEET_TTL_MS = 90_000
export const MAX_PROTO_PCT = 25

export type FleetPool = {
  pool: string
  pair: string
  group: 'core' | 'bridge' | 'empire'
  toro: boolean
  active: boolean
  feeBps: number
  /** null when the source row does not include the protocol rate. */
  protoPct: number | null
}
export type FleetSnapshot = { at: number; stale: boolean; pools: FleetPool[] }
export type FleetFill = {
  at: number; pool: string; pair: string
  feeBps: number | null; volUsd: number | null; owedUsd: number | null
}

/** How far the site's clock is ahead of this one. Ages are measured on the site's clock, because a visitor's can be
 * minutes off. The header has whole seconds and arrives late, so this leans 2 s ahead: nothing read looks like the future. */
export function clockOffset(dateHeader: string | null, now: number): number | null {
  const at = dateHeader ? Date.parse(dateHeader) : NaN
  return Number.isFinite(at) ? at + 2000 - now : null
}

export async function readFleetReply(r: Response, now: number) {
  if (!r.ok) throw new Error(`Fleet HTTP ${r.status}`)
  const offset = clockOffset(r.headers.get('date'), now)
  const fleet = (await r.json()) as FleetTelemetryPayload
  // Other views read fleet.summary directly, so an incomplete reply must not replace the last good one.
  if (!fleet?.summary || !fleet.kingmaker) throw new Error('Fleet reply incomplete')
  return { fleet, offset }
}

/** A canonical timestamp that is not in the future. */
export function observedAt(value: unknown, now: number): number | null {
  if (typeof value !== 'string') return null
  const at = Date.parse(value)
  return Number.isFinite(at) && at > 0 && at <= now && new Date(at).toISOString() === value ? at : null
}

type Row = Record<string, unknown>
const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(isRow) : [])
const obj = (v: unknown): Row => (isRow(v) ? v : {})
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
export const isPubkey = (v: unknown): v is string => typeof v === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)
const num = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max
const u128 = (v: unknown): v is string =>
  typeof v === 'string' && /^(0|[1-9]\d{0,38})$/.test(v) && BigInt(v) < 1n << 128n

type Reading = Pick<FleetPool, 'pool' | 'active' | 'feeBps' | 'protoPct'>

// `liquidity` with matching raw and display rates is only present after a Whirlpool account read.
function whirlpoolReading(r: Row): Reading | null {
  if (!isPubkey(r.pool) || !u128(r.liquidity) || !Number.isInteger(r.feeRate) || !Number.isInteger(r.protoRate) ||
      !num(r.feeRate, 65_535) || !num(r.protoRate, 10_000) || !num(r.feeBps, 656) || !num(r.protoPct, 100) ||
      Math.abs(r.feeRate / 100 - r.feeBps) > 0.011 || Math.abs(r.protoRate / 100 - r.protoPct) > 0.011) return null
  const active = r.liquidity !== '0'
  if (r.active !== undefined && r.active !== active) return null
  return { pool: r.pool, active, feeBps: r.feeBps, protoPct: r.protoPct }
}

// The drop-in list starts as a constant. The producer sets this boolean only after reading the pool.
function dropInReading(r: Row): Reading | null {
  if (!isPubkey(r.pool) || typeof r.activeOnChain !== 'boolean' || !num(r.feeBps, 656)) return null
  return { pool: r.pool, active: r.activeOnChain, feeBps: r.feeBps, protoPct: null }
}

export function readFleetSnapshot(value: unknown, failed: boolean, now: number): FleetSnapshot | null {
  const data = obj(value)
  const at = observedAt(data.onChainHydratedAt, now)
  if (data.source !== 'onchain-live' || at == null || data.error) return null

  const tiers = rows(obj(data.kingmaker).sidePoolTiers)
  const dropIns = rows(obj(obj(data.empireEngines).dropInFactory).rigs)
  const listed = rows(data.pools)
  const rigs = rows(data.kingmakerRigs)

  const found = new Map<string, Reading | null>()
  const add = (r: Reading | null) => {
    if (!r) return
    const prev = found.get(r.pool)
    if (prev === undefined) return void found.set(r.pool, r)
    // Two readings of one pool that disagree establish neither. Drop-in rates are rounded to 0.1 bp.
    if (!prev || prev.active !== r.active || Math.abs(prev.feeBps - r.feeBps) > 0.051 ||
        (prev.protoPct != null && r.protoPct != null && prev.protoPct !== r.protoPct)) found.set(r.pool, null)
    else if (prev.protoPct == null) found.set(r.pool, r)
  }
  rigs.forEach(r => add(whirlpoolReading(r)))
  listed.forEach(r => add(whirlpoolReading(r)))
  dropIns.forEach(r => add(dropInReading(r)))

  const tierPairs = new Map(tiers.map(t => [t.poolAddress, text(t.pair)]))
  const pairs = new Map([...listed, ...dropIns].map(r => [r.pool, text(r.pair)]))
  const toroPools = new Set<unknown>([
    ...[...rigs, ...listed].filter(r => r.mintA === CHAIN.TORO_MINT || r.mintB === CHAIN.TORO_MINT).map(r => r.pool),
    ...dropIns.filter(r => r.kind === 'toro_bridge').map(r => r.pool),
  ])
  const pools: FleetPool[] = []
  for (const r of found.values()) {
    if (!r) continue
    const toro = toroPools.has(r.pool)
    pools.push({
      ...r, toro,
      pair: tierPairs.get(r.pool) ?? pairs.get(r.pool) ?? shortAddr(r.pool, 4),
      group: tierPairs.has(r.pool) ? 'core' : toro ? 'bridge' : 'empire',
    })
  }
  return pools.length ? { at, stale: failed || now - at >= FLEET_TTL_MS, pools } : null
}

/** Counts cover pools read in this snapshot, never an assumed fleet total. */
export function fleetCounts(snapshot: FleetSnapshot | null) {
  const toro = snapshot?.pools.filter(p => p.toro) ?? []
  const rated = snapshot?.pools.filter(p => p.protoPct != null) ?? []
  return {
    rigs: toro.length ? { active: toro.filter(p => p.active).length, read: toro.length } : null,
    rake: rated.length ? { max: rated.filter(p => p.protoPct === MAX_PROTO_PCT).length, read: rated.length } : null,
  }
}

export function fleetStatus(snapshot: FleetSnapshot | null, loading: boolean, now: number): string {
  if (!snapshot) return loading ? 'Checking pools' : 'Pool data unavailable'
  const s = Math.max(0, Math.floor((now - snapshot.at) / 1000))
  const age = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`
  return `${snapshot.stale ? 'Stale · last read' : 'Read'} ${age} ago`
}

/** Announced by screen readers, so it has no age: it changes only when the state does. */
export const fleetAnnouncement = (snapshot: FleetSnapshot | null, loading: boolean) =>
  !snapshot ? (loading ? 'Checking pools' : 'Pool data unavailable') : snapshot.stale ? 'Pool data is stale' : 'Pool data is current'

/** The registry knows pool names. Its rates and status can be defaults, so only the name is used. */
export function withPoolNames(snapshot: FleetSnapshot | null, registry: unknown): FleetSnapshot | null {
  if (!snapshot) return null
  const names = new Map(rows(registry).flatMap(r => { const pair = text(r.pair); return pair && pair !== 'toroSOL Rig' ? [[r.pool, pair] as const] : [] }))
  return { ...snapshot, pools: snapshot.pools.map(p => (p.pair === shortAddr(p.pool, 4) ? { ...p, pair: names.get(p.pool) ?? p.pair } : p)) }
}

export type FleetNav = { navSol: number; gainPct: number; tvlSol: number | null; stale: boolean }

/**
 * NAV from the /api/state stake-pool read, else the NAV in the fleet reply. Both producers send null rather
 * than a default, and retain a measured value for up to 15 minutes, so anything not provably fresh is stale.
 */
export function fleetNav(state: unknown, fleet: unknown, snapshot: FleetSnapshot | null, now: number): FleetNav | null {
  const s = obj(state), { navSol } = obj(s.prices), { tvlSol, poolTokenSupply } = obj(s.backing)
  const at = observedAt(s.fetchedAt, now)
  const known = (v: unknown): v is number => num(v, 1e12) && v > 0
  if (at != null && known(navSol) && known(tvlSol) && known(poolTokenSupply) &&
      Math.abs(tvlSol / poolTokenSupply - navSol) <= 1e-9 * navSol) {
    return { navSol, gainPct: (navSol - 1) * 100, tvlSol, stale: s.stale === true || now - at >= FLEET_TTL_MS }
  }
  const reported = obj(obj(fleet).summary).navSol
  return known(reported)
    ? { navSol: reported, gainPct: (reported - 1) * 100, tvlSol: null, stale: !snapshot || snapshot.stale } : null
}

// /api/assets replaces a missing sink, tip, creator share or burn share with these, unmarked.
// A value equal to its substitute proves nothing, so the whole split is withheld.
const splitDefaults = { protocolSinkBps: [1000], crankTipBps: [50, 150], creatorHarvestBps: [0], burnShareBps: [6000] }

/** Percentages of the total fee. No clamping and no split borrowed from another token. */
export function bountySplit(asset: LaunchedAssetItem | null | undefined) {
  if (!asset) return null
  for (const [field, substitutes] of Object.entries(splitDefaults)) {
    const v = asset[field as keyof typeof splitDefaults]
    if (!Number.isInteger(v) || !num(v, 10_000) || substitutes.includes(v)) return null
  }
  const [sink, tip, creator, burn] = [asset.protocolSinkBps!, asset.crankTipBps!, asset.creatorHarvestBps!, asset.burnShareBps!]
  const rest = 10_000 - sink - tip - creator
  if (rest < 0) return null
  return { tip: tip / 100, sink: sink / 100, creator: creator / 100,
    burn: (rest * burn) / 1e6, lp: (rest * (10_000 - burn)) / 1e6 }
}

// The producer turns missing fill amounts into 0, so 0 here means unknown.
const positive = (v: unknown) => (num(v, 1e12) && v > 0 ? v : null)

export function reportedFills(value: unknown, now: number): FleetFill[] {
  return rows(obj(value).recentFills).flatMap(r => {
    const at = observedAt(r.ts, now)
    if (at == null || !isPubkey(r.pool)) return []
    return [{ at, pool: r.pool, pair: text(r.pair) ?? shortAddr(r.pool, 4), feeBps: positive(r.feeBps),
      volUsd: positive(r.estVolUsd), owedUsd: positive(r.owedUsd) }]
  })
}

/** Unsigned actions include built-in examples stamped with the current time. */
export function signedActions(value: unknown) {
  return rows(obj(value).recentActions).flatMap(r =>
    typeof r.signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(r.signature)
      ? [{ signature: r.signature, kind: text(r.kind) ?? 'Transaction', summary: text(r.summary) ?? '' }] : [])
}

/** Built-in rows use shortened addresses and some carry fixed amounts, so they are left out.
 * A reported amount is null when nothing measured it. Range and lock status can still be defaults. */
export function listedPositions(value: unknown) {
  return rows(obj(value).lockedLps).flatMap(r =>
    isPubkey(r.nftMint) && isPubkey(r.pool)
      ? [{ mint: r.nftMint, pool: r.pool, pair: text(r.pair) ?? shortAddr(r.pool, 4),
          // For these locks the producer reports the whole pool's value, not the position's.
          wholePool: r.venue === 'ORCA_CUSTOM_LOCK', tvlUsd: finiteOrNull(r.tvlUsd), owedUsd: finiteOrNull(r.owedUsd) }] : [])
}

/** Pool values in the fleet document. They are reported, not part of this chain read. */
export function reportedPoolTvl(value: unknown): Map<string, number> {
  return new Map(rows(obj(value).pools).flatMap(r =>
    isPubkey(r.pool) && num(r.tvlUsd, 1e12) ? [[r.pool, r.tvlUsd] as [string, number]] : []))
}

/** USD value of a launched token's backing, or null when either input is unknown. */
export const assetTvlUsd = (a: LaunchedAssetItem, state: ArenaState | null) =>
  derive([a.tvlSol, state?.prices.solUsd], (tvl, price) => tvl * price)

/** Built-in points carry a label, as do some log milestones, so labelled points are left out. What remains was
 * recorded by the site or rebuilt from the keeper's log; the reply does not say which. */
export function reportedNavHistory(value: unknown, now: number): NavHistoryPoint[] {
  const data = obj(value)
  if (!['do', 'kv', 'github'].includes(String(data.baselineSource))) return []
  const all = rows(data.navHistory)
  // The chart formats `fills` directly, so a sample without it would break the page.
  const points = all.filter(p => p.label == null && observedAt(p.ts, now) != null && num(p.navSol, 1e6) && p.navSol > 0 && num(p.fills, 1e12)) as unknown as NavHistoryPoint[]
  return points.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))
}
