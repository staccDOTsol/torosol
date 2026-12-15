import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { PublicKey } from '@solana/web3.js'
import { ADDR, fetchLiveTorosolT22FeeBps, parseMintT22, resetRpcCircuitBreakersForTest } from '../functions/api/_shared'
import { barsFromTrades, extendBook, loadPoolTrades, parseTrades, resetPoolTradesForTest, syncPoolTrades, volume24hSol, type TradeBook } from '../functions/api/_poolTrades'
import { getIndexerStore } from '../functions/api/_indexerStore'
import { handleGetCandles } from '../functions/api/candles'
import { handlePrepareCreate } from '../functions/api/prepare-create'
import { handlePrepareWrapTrade } from '../functions/api/prepare-wrap-trade'
import { handlePrepareCreatorAction } from '../functions/api/prepare-creator-action'
import { CURATED_ORCA_POOLS, quoteOrcaDeposit } from '../src/lib/orcaLp'
import { normalizeLaunchedAsset } from '../src/lib/api'
import { feePct } from '../src/lib/nullable'
import { assetToDish, fmtBpsPct } from '../src/components/WrapLaunchpadData'
import { feeMint, serveToroFee } from './_toroFeeRpc'

const ORCA = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc'
const POOL = ADDR.ORCA_SOL_POOL
const env = { RPC_URL: 'http://127.0.0.1:1' } as any
const realFetch = globalThis.fetch
const reset = () => {
  globalThis.fetch = realFetch
  resetPoolTradesForTest()
  resetRpcCircuitBreakersForTest()
}
beforeEach(reset)
afterEach(reset)

const sqrt = (solPerToro: number) => BigInt(Math.round(Math.sqrt(1 / solPerToro) * 2 ** 64))
function traded(before: number, after: number, sol: number, over: { pool?: string; solIn?: boolean } = {}): string {
  const d = new Uint8Array(121)
  d.set([0xe1, 0xca, 0x49, 0xaf, 0x93, 0x2b, 0xa0, 0x96])
  d.set(new PublicKey(over.pool ?? POOL).toBytes(), 8)
  const solIn = over.solIn ?? true
  d[40] = solIn ? 1 : 0
  const v = new DataView(d.buffer)
  const u128 = (o: number, n: bigint) => { v.setBigUint64(o, n & (2n ** 64n - 1n), true); v.setBigUint64(o + 8, n >> 64n, true) }
  u128(41, sqrt(before)); u128(57, sqrt(after))
  v.setBigUint64(solIn ? 73 : 81, BigInt(Math.round(sol * 1e9)), true)
  v.setBigUint64(solIn ? 81 : 73, 7n, true)
  return `Program data: ${Buffer.from(d).toString('base64')}`
}
const inOrca = (...lines: string[]) => [`Program ${ORCA} invoke [1]`, ...lines, `Program ${ORCA} success`]

describe('trades decoded from Orca logs', () => {
  test('price before and after, and the SOL side in both directions', () => {
    for (const solIn of [true, false]) {
      const [t] = parseTrades(inOrca(traded(3.3, 3.31, 0.25, { solIn })), POOL, 100)!
      expect(t![0]).toBe(100)
      expect(t![1]).toBeCloseTo(0.25, 9)
      expect(t![2]).toBeCloseTo(3.3, 9)
      expect(t![3]).toBeCloseTo(3.31, 9)
    }
  })

  test('the same bytes printed by any other program are ignored', () => {
    const line = traded(3.3, 99, 1000)
    const evil = '11111111111111111111111111111112'
    expect(parseTrades([`Program ${evil} invoke [1]`, line, `Program ${evil} success`], POOL, 1)).toEqual([])
    // A program calling Orca can print before and after it, but not during it.
    const around = [`Program ${evil} invoke [1]`, line, `Program ${ORCA} invoke [2]`, `Program ${ORCA} success`, line, `Program ${evil} success`]
    expect(parseTrades(around, POOL, 1)).toEqual([])
    // A transfer hook called by Orca is not Orca either, and Orca's own line after it still counts.
    const hook = [`Program ${ORCA} invoke [1]`, `Program ${evil} invoke [2]`, line, `Program ${evil} success`, traded(3.3, 3.31, 1), `Program ${ORCA} success`]
    expect(parseTrades(hook, POOL, 1)!.length).toBe(1)
    // `Program log:` text cannot imitate a call.
    expect(parseTrades([`Program ${evil} invoke [1]`, `Program log: Program ${ORCA} invoke [2]`, line, `Program ${evil} success`], POOL, 1)).toEqual([])
  })

  test('a swap of nothing for nothing does not hide the real trade beside it', () => {
    // 94 of the 95 trades the live chart could not read (8-10 Dec 2026) looked like this.
    const empty = Buffer.from(traded(3.2, 3.3, 1).slice(14), 'base64')
    empty.fill(0, 73, 89)
    const line = `Program data: ${empty.toString('base64')}`
    const got = parseTrades(inOrca(line, traded(3.3, 3.31, 0.25)), POOL, 7)!
    expect(got.length).toBe(1)
    expect(got[0]![1]).toBeCloseTo(0.25, 9)
    expect(parseTrades(inOrca(line), POOL, 7)).toEqual([])
  })

  test('another pool is ignored; a cut log or an impossible price is unknown', () => {
    expect(parseTrades(inOrca(traded(3.3, 3.31, 1, { pool: ADDR.ORCA_USDC_POOL })), POOL, 1)).toEqual([])
    expect(parseTrades([...inOrca(traded(3.3, 3.31, 1)), 'Log truncated'], POOL, 1)).toBeNull()
    expect(parseTrades(inOrca(traded(3.3, 3.31, 0)), POOL, 1)).toBeNull()
  })
})

const NOW = Date.now()
const sec = Math.floor(NOW / 1000)
const book = (over: Partial<TradeBook> = {}): TradeBook => ({
  pool: POOL, newestSig: 'n', oldestSig: 'o', coveredFrom: sec - 2 * 86_400, readAt: NOW, unread: [], complete: false, sigs: [],
  trades: [[sec - 7200, 1, 3.3, 3.32], [sec - 7199, 2, 3.32, 3.29], [sec - 60, 0.5, 3.29, 3.3]], ...over,
})

describe('bars and volume', () => {
  test('bars hold trades only, and quiet periods get none', () => {
    const b = book({ trades: [[9000, 1, 3.3, 3.32], [9001, 2, 3.32, 3.29], [99_000, 0.5, 3.29, 3.3]], coveredFrom: 0 })
    expect(barsFromTrades(b, 900)).toEqual([
      { time: 9000, open: 3.3, high: 3.32, low: 3.29, close: 3.29, volSol: 3 },
      { time: 99_000, open: 3.29, high: 3.3, low: 3.29, close: 3.3, volSol: 0.5 },
    ])
    // A bucket that was only partly read has no bar.
    expect(barsFromTrades({ ...b, coveredFrom: 9001 }, 900).map((x) => x.time)).toEqual([99_000])
  })

  test('24h volume needs all 24 hours; an empty day is a measured zero', () => {
    expect(volume24hSol(book(), NOW)).toBeCloseTo(3.5)
    expect(volume24hSol(book({ trades: [] }), NOW)).toBe(0)
    expect(volume24hSol(null, NOW)).toBeNull()
    expect(volume24hSol(book({ coveredFrom: sec - 80_000 }), NOW)).toBeNull()
    expect(volume24hSol(book({ unread: [sec - 100] }), NOW)).toBeNull()
    expect(volume24hSol(book({ readAt: NOW - 11 * 60_000 }), NOW)).toBeNull()
  })
})

/** A chain of transactions, newest last. `missing` ones are not answered. */
function chain(n: number, missing = new Set<string>()) {
  const all = Array.from({ length: n }, (_, i) => ({ signature: `s${i}`, blockTime: sec - 3600 + i, err: null }))
  const get = (sig: string) => {
    if (missing.has(sig)) return null
    const i = Number(sig.slice(1))
    return { blockTime: sec - 3600 + i, meta: { logMessages: inOrca(traded(3 + i / 1000, 3 + (i + 1) / 1000, 1)) } }
  }
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    const one = (q: any) => {
      let result: unknown = null
      if (q.method === 'getTransaction') result = get(q.params[0])
      if (q.method === 'getSignaturesForAddress') {
        const o = q.params[1]
        let list = all
        if (o.until) list = all.slice(all.findIndex((s) => s.signature === o.until) + 1)
        if (o.before) list = all.slice(0, all.findIndex((s) => s.signature === o.before))
        result = [...list].reverse().slice(0, o.limit)
      }
      return { jsonrpc: '2.0', id: q.id, result }
    }
    const body = JSON.parse(String(init!.body))
    return Response.json(Array.isArray(body) ? body.map(one) : one(body))
  }) as unknown as typeof fetch
  return all
}

describe('the history never hides a gap', () => {
  test('when the first nodes answer without logs, each trade costs one request, not one per node', async () => {
    // 15 Dec 2026: three addresses of one provider answered with `logMessages: null`; the public node refuses batches.
    const all = Array.from({ length: 40 }, (_, i) => ({ signature: `s${i}`, blockTime: sec - 3600 + i, err: null }))
    const reads: string[] = []
    globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
      const host = new URL(String(u)).host
      const q = JSON.parse(String(init!.body))
      const noLog = host === 'nolog-a.test' || host === 'nolog-b.test'
      if (!noLog && host !== 'public.test') throw new Error('down')
      if (Array.isArray(q) && !noLog) return new Response('batch refused', { status: 400 })
      const one = (c: any) => {
        if (c.method === 'getSignaturesForAddress') return { id: c.id, result: [...all].reverse().slice(0, c.params[1].limit) }
        const i = Number(c.params[0].slice(1))
        return { id: c.id, result: { blockTime: sec - 3600 + i, meta: { logMessages: noLog ? null : inOrca(traded(3, 3.01, 1)) } } }
      }
      if (!Array.isArray(q) && q.method === 'getTransaction') reads.push(host)
      return Response.json(Array.isArray(q) ? q.map(one) : one(q))
    }) as unknown as typeof fetch
    const slow = { RPC_URL: 'http://nolog-a.test', SOLANA_RPC_URL: 'http://nolog-b.test', RPC_ENDPOINT: 'http://public.test' } as any
    const b = (await extendBook(slow, null, 400, NOW))!
    expect([b.trades.length, b.unread.length]).toEqual([40, 0])
    expect(reads.filter((h) => h !== 'public.test').length).toBeLessThanOrEqual(2)
    expect(reads.filter((h) => h === 'public.test').length).toBe(40)
  })

  test('a transaction that cannot be read stops the run, and is picked up later', async () => {
    const missing = new Set(['s20'])
    chain(30, missing)
    const a = (await extendBook(env, null, 400, NOW))!
    expect(a.oldestSig).toBe('s21')
    expect(a.trades.length).toBe(9)
    missing.clear()
    const b = (await extendBook(env, a, 400, NOW))!
    expect(b.oldestSig).toBe('s0')
    expect(b.trades.map((t) => t[0])).toEqual([...b.trades.map((t) => t[0])].sort((x, y) => x - y))
    expect(b.trades.length).toBe(30)
  })

  test('new trades that cannot be read do not count as a fresh read', async () => {
    chain(10)
    const a = (await extendBook(env, null, 400, NOW - 60_000))!
    chain(12, new Set(['s10']))
    const b = (await extendBook(env, a, 400, NOW))!
    expect([b.newestSig, b.readAt]).toEqual(['s9', NOW - 60_000])
  })
})

/** One pool as seen by several nodes. Each keeps only its newest `keep` transactions, as real nodes do. */
function nodes(total: number, keeps: Record<string, number>, odd: { noLog?: Record<string, number[]>; skip?: Record<string, number[]>; behind?: Record<string, number> } = {}) {
  resetRpcCircuitBreakersForTest()
  const time = (i: number) => sec - (2100 - i) * 180
  globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
    const host = new URL(String(u)).host
    const keep = keeps[host]
    if (keep === undefined) throw new Error('down')
    const one = (q: any) => {
      const reply = (result: unknown) => ({ jsonrpc: '2.0', id: q.id, result })
      if (q.method === 'getTransaction') {
        const i = Number(q.params[0].slice(1))
        if (total - i > keep) return reply(null)
        if (odd.noLog?.[host]?.includes(i)) return reply({ blockTime: time(i), meta: { logMessages: null } })
        return reply({ blockTime: time(i), meta: { logMessages: inOrca(traded(3, 3.01, 1)) } })
      }
      if (q.method !== 'getSignaturesForAddress') return reply(null)
      const o = q.params[1]
      const top = total - (odd.behind?.[host] ?? 0)
      const held = Array.from({ length: Math.min(keep, top) }, (_, k) => top - 1 - k).filter((i) => !odd.skip?.[host]?.includes(i))
      let list = held
      for (const key of ['until', 'before'] as const) {
        if (!o[key]) continue
        const at = held.indexOf(Number(o[key].slice(1)))
        if (at < 0) return { jsonrpc: '2.0', id: q.id, error: { code: -32020, message: `Transaction ${o[key]} not found` } }
        list = key === 'until' ? held.slice(0, at) : held.slice(at + 1)
      }
      return reply(list.slice(0, o.limit).map((i) => ({ signature: `s${i}`, blockTime: time(i), err: null })))
    }
    const body = JSON.parse(String(init!.body))
    return Response.json(Array.isArray(body) ? body.map(one) : one(body))
  }) as unknown as typeof fetch
}
const multi = { RPC_URL: 'https://empty.test', SOLANA_RPC_URL: 'https://short.test', RPC_ENDPOINT: 'https://full.test' } as any

describe('nodes that forget history', () => {
  test('an empty list is not an answer; the next node is asked', async () => {
    nodes(50, { 'empty.test': 0, 'full.test': 1e6 })
    expect((await extendBook(multi, null, 400, NOW))!.trades.length).toBe(50)
    nodes(50, { 'empty.test': 0 })
    await expect(extendBook(multi, null, 400, NOW)).rejects.toThrow()
  })

  test('the book keeps growing without a gap for 72 hours behind two short nodes', async () => {
    let b: TradeBook | null = null
    let failed = 0
    for (let total = 600; total < 600 + 1440; total += 2) {
      nodes(total, { 'empty.test': 0, 'short.test': 148, 'full.test': 1e6 })
      const next: TradeBook | null = await extendBook(multi, b, 400, NOW).catch(() => (failed++, b))
      b = next
    }
    expect(failed).toBe(0)
    expect(b!.newestSig).toBe('s2037')
    expect(b!.oldestSig).toBe('s0')
    expect(b!.trades.length).toBe(2038)
  })

  test('only short nodes left: new trades are kept, and old ones are never dropped', async () => {
    nodes(600, { 'full.test': 1e6 })
    const a = (await extendBook(multi, null, 300, NOW))!
    nodes(602, { 'short.test': 148 })
    const b = (await extendBook(multi, a, 400, NOW))!
    expect([b.newestSig, b.oldestSig, b.trades.length]).toEqual(['s601', a.oldestSig, a.trades.length + 2])
    // The node no longer holds our newest trade, so it cannot prove there is no hole. Nothing changes.
    nodes(900, { 'short.test': 148 })
    await expect(extendBook(multi, b, 400, NOW)).rejects.toThrow()
  })

  test('a transaction without its log is asked from the next node', async () => {
    nodes(50, { 'short.test': 1e6, 'full.test': 1e6 }, { noLog: { 'short.test': [10, 30, 49] } })
    const b = (await extendBook(multi, null, 400, NOW))!
    expect([b.trades.length, b.oldestSig]).toEqual([50, 's0'])
    // No node has the log: nothing is skipped, and the read does not count as fresh.
    nodes(52, { 'full.test': 1e6 }, { noLog: { 'full.test': [50] } })
    const c = (await extendBook(multi, b, 400, NOW + 1000))!
    expect([c.newestSig, c.readAt]).toEqual(['s49', NOW])
  })

  test('a node that is merely behind never resets the history', async () => {
    nodes(1500, { 'full.test': 1e6 })
    let b = (await extendBook(multi, null, 400, NOW))!
    for (let i = 0; i < 4; i++) b = (await extendBook(multi, b, 400, NOW))!
    expect(b.trades.length).toBe(1500)
    nodes(1500, { 'short.test': 1e6 }, { behind: { 'short.test': 10 } })
    await expect(extendBook(multi, b, 400, NOW)).rejects.toThrow()
    // A real hole of more than a page still starts again.
    nodes(2600, { 'full.test': 1e6 })
    expect((await extendBook(multi, b, 400, NOW))!.trades.length).toBe(400)
  })

  test('"nothing new" from a node that is behind is checked with another', async () => {
    nodes(50, { 'full.test': 1e6 })
    const a = (await extendBook(multi, null, 400, NOW))!
    nodes(60, { 'short.test': 1e6, 'full.test': 1e6 }, { behind: { 'short.test': 10 } })
    expect((await extendBook(multi, a, 400, NOW))!.newestSig).toBe('s59')
    nodes(50, { 'full.test': 1e6 })
    expect((await extendBook(multi, a, 400, NOW + 1000))!.readAt).toBe(NOW + 1000)
  })

  test('trades a node left out of its list are added later, once, in order', async () => {
    const whole = { 'full.test': 1e6 }
    nodes(50, whole, { skip: { 'full.test': [20, 21, 22] } })
    const a = (await extendBook(multi, null, 400, NOW))!
    expect(a.trades.length).toBe(47)
    nodes(50, whole, { noLog: { 'full.test': [21] } })
    expect((await extendBook(multi, a, 400, NOW + 1000))!.readAt).toBe(NOW)
    nodes(51, whole)
    const b = (await extendBook(multi, a, 400, NOW))!
    const times = b.trades.map((t) => t[0])
    expect([times.length, new Set(times).size]).toEqual([51, 51])
    expect(times).toEqual([...times].sort((x, y) => x - y))
    expect((await extendBook(multi, b, 400, NOW))!.trades.length).toBe(51)
  })

  test('a trade no node has the log of holds the history up for an hour, then counts as unknown', async () => {
    const whole = { 'full.test': 1e6 }
    nodes(2080, whole, { skip: { 'full.test': [2070] } })
    const a = (await extendBook(multi, null, 100, NOW))!
    nodes(2090, whole, { noLog: { 'full.test': [2070] } })
    let b = a
    for (let i = 1; i <= 12; i++) b = (await extendBook(multi, b, 100, NOW + i))!
    expect([b.newestSig, b.readAt, b.unread.length]).toEqual(['s2089', NOW, 0]) // new trades still arrive
    b = (await extendBook(multi, b, 100, NOW + 13))!
    expect([b.readAt, b.unread.length, b.stuck]).toEqual([NOW + 13, 1, undefined])
    expect(volume24hSol(b, NOW)).toBeNull()
    expect(b.oldestSig).not.toBe(a.oldestSig) // older history grows again
  })

  test('a known missing trade keeps the history incomplete, whatever the next list says', async () => {
    const whole = { 'full.test': 1e6 }
    for (const [missing, hide] of [[2050, true], [1900, false]] as const) {
      // 2050 is left out of the next list. 1900 is listed, but a page view only looks at the newest 100.
      nodes(2100, whole, { skip: { 'full.test': [missing] } })
      let b = (await extendBook(multi, null, 600, NOW))!
      nodes(2100, whole, { noLog: { 'full.test': [missing] } })
      b = (await extendBook(multi, b, 400, NOW + 1))!
      expect(b.held?.map(([s]) => s)).toEqual([`s${missing}`])
      nodes(2101, whole, { noLog: { 'full.test': [missing] }, ...(hide ? { skip: { 'full.test': [missing] } } : {}) })
      for (const budget of [40, 400]) {
        const n = (await extendBook(multi, b, budget, NOW + 60_000))!
        expect([n.newestSig, n.readAt, n.held?.map(([s]) => s)]).toEqual(['s2100', NOW, [`s${missing}`]])
        expect(volume24hSol(n, NOW + 60_000)).toBeNull()
        resetPoolTradesForTest(n)
        expect((await handleGetCandles(multi, { tf: '15m' })).unreadTrades).toBe(1)
      }
      nodes(2101, whole)
      const done = (await extendBook(multi, b, 400, NOW + 120_000))!
      expect([done.trades.length, done.held, done.readAt]).toEqual([done.sigs.length, [], NOW + 120_000])
      expect(volume24hSol(done, NOW + 120_000)).toBeCloseTo(done.trades.filter((t) => t[0] >= Math.floor((NOW + 120_000) / 1000) - 86_400).reduce((x, t) => x + t[1], 0), 9)
    }
  })

  test('several missing trades are given up together, and older history does not wait forever', async () => {
    const whole = { 'full.test': 1e6 }
    const gone = [50, 55, 60, 65, 70, 75, 80, 85]
    nodes(100, whole, { skip: { 'full.test': gone } })
    let b = (await extendBook(multi, null, 400, NOW))!
    nodes(100, whole, { noLog: { 'full.test': gone } })
    for (let i = 1; i <= 14; i++) b = (await extendBook(multi, b, 400, NOW + i))!
    expect([b.unread.length, b.held, b.readAt]).toEqual([8, [], NOW + 14])

    nodes(500, whole, { noLog: { 'full.test': [300] } })
    b = (await extendBook(multi, null, 100, NOW))!
    for (let i = 1; i <= 30; i++) {
      nodes(500 + i, whole, { noLog: { 'full.test': i % 6 === 0 ? [300, 499 + i] : [300] } })
      b = (await extendBook(multi, b, 400, NOW + i))!
    }
    expect(b.lost?.map(([s]) => s)).toEqual(['s300'])
    expect(Number(b.oldestSig.slice(1))).toBeLessThan(300)
  })

  test('a missing older trade is not forgotten when the next list leaves it out or fails', async () => {
    const whole = { 'full.test': 1e6 }
    nodes(500, whole, { noLog: { 'full.test': [300] } })
    const a = (await extendBook(multi, (await extendBook(multi, null, 100, NOW))!, 400, NOW))!
    expect([a.oldestSig, a.stuck?.sig, a.stuck?.runs]).toEqual(['s301', 's300', 1])
    nodes(500, whole, { noLog: { 'full.test': [300] }, skip: { 'full.test': [300] } })
    let b = a
    for (let i = 1; i <= 11; i++) b = (await extendBook(multi, b, 400, NOW + i))!
    expect([b.oldestSig, b.stuck?.runs]).toEqual(['s301', 12])
    b = (await extendBook(multi, b, 400, NOW + 12))!
    expect([b.lost?.map(([s]) => s), b.unread.length, Number(b.oldestSig.slice(1)) < 300]).toEqual([['s300'], 1, true])
  })

  test('a trade put back in line is stored once, even when a newer one shows up beside it', async () => {
    const whole = { 'full.test': 1e6 }
    for (const depth of [400, 1400]) {
      const end = 2100 - depth // the book's oldest
      const [newer, gone] = [end - 1, end - 2]
      nodes(2100, whole)
      let b = (await extendBook(multi, null, depth, NOW))!
      if (depth > 1000) b = (await extendBook(multi, b, depth - 1000, NOW))!
      expect(b.oldestSig).toBe(`s${end}`)
      // The first node leaves out `newer` and has no log of `gone`. The next leaves out `gone` and stops right after.
      nodes(2100, whole, { skip: { 'full.test': [newer] }, noLog: { 'full.test': [gone] } })
      b = (await extendBook(multi, b, 400, NOW + 1))!
      expect(b.stuck?.sig).toBe(`s${gone}`)
      nodes(2100, whole, { skip: { 'full.test': [gone] }, noLog: { 'full.test': [end - 3] } })
      b = (await extendBook(multi, b, 400, NOW + 2))!
      nodes(2100, whole)
      b = (await extendBook(multi, b, 400, NOW + 3))!
      const times = b.trades.map((t) => t[0])
      expect(new Set(times).size).toBe(times.length)
      expect(times).toEqual([...times].sort((x, y) => x - y))
      expect(times.length).toBe(depth + 400 + 2)
    }
  })

  test('a new trade the release before stopped at is not filed as old history', async () => {
    const whole = { 'full.test': 1e6 }
    nodes(500, whole)
    const a = (await extendBook(multi, null, 100, NOW))!
    nodes(501, whole)
    const { lost: _l, held: _h, ...old } = { ...a, stuck: { sig: 's500', runs: 3 } }
    const b = (await extendBook(multi, old, 400, NOW + 1))!
    expect(b.sigs.filter(([s]) => s === 's500').length).toBe(1)
    expect([b.newestSig, new Set(b.sigs.map(([s]) => s)).size, b.trades.length]).toEqual(['s500', b.sigs.length, b.sigs.length])
  })

  test('a missing trade counts as soon as a later one is in the book', () => {
    const now = NOW / 1000
    const b = book({ readAt: NOW - 120_000, trades: [[now - 7200, 1, 3.3, 3.32], [now - 30, 1, 3.3, 3.32]], held: [['x', now - 60, 1]] })
    expect(volume24hSol(b, NOW)).toBeNull()
    expect(volume24hSol({ ...b, held: [['x', now - 10, 1]] }, NOW)).toBe(2) // newer than everything read
  })

  test('another isolate with an older copy cannot erase a missing trade from a complete book', async () => {
    const whole = { 'full.test': 1e6 }
    nodes(2100, whole)
    const full = (await extendBook(multi, null, 400, NOW))!
    const stale = { ...full, complete: true, coveredFrom: full.coveredFrom - 100 }
    const stored = { ...full, complete: true, trades: full.trades.filter((_, i) => i !== 390), held: [['s2090', full.trades[390]![0], 1]], sigs: full.sigs.filter(([s]) => s !== 's2090') }
    let row = JSON.stringify(stored)
    const TORO_DB = { prepare: () => ({ bind: (...v: string[]) => ({ first: async () => ({ value: row }), run: async () => void (row = v[1]!) }) }) }
    nodes(2100, whole, { noLog: { 'full.test': [2090] }, skip: { 'full.test': [2090] } })
    resetPoolTradesForTest(stale as TradeBook)
    await syncPoolTrades({ ...multi, TORO_DB } as any)
    expect(JSON.parse(row).held.map(([s]: [string]) => s)).toEqual(['s2090'])
    await getIndexerStore({} as any).setMeta('pool_trades_v1', '') // the in-memory mirror is shared between tests
  })

  test('the number of unread transactions is for the period asked for, in whole bars', async () => {
    const h = (n: number) => Math.floor(sec / 3600) * 3600 - n * 3600
    const b = book({ coveredFrom: h(30), trades: [10, 9, 8].map((n) => [h(n) + 60, 1, 3, 3.1]), unread: [h(20) + 5, h(8) + 1800] })
    const count = async (q: object) => { resetPoolTradesForTest(b); return (await handleGetCandles(env, { tf: '1h', ...q })).unreadTrades }
    expect(await count({})).toBe(2)
    expect(await count({ from: h(12) })).toBe(1)
    expect(await count({ to: h(8) })).toBe(2) // the last bar is returned whole, so its gap counts
    expect(await count({ to: h(9) })).toBe(1)
    expect(await count({ from: h(21), to: h(19) })).toBe(1) // no bars at all
  })

  test('a trade the release before gave up on is recovered, unless another has the same time', async () => {
    const whole = { 'full.test': 1e6 }
    nodes(100, whole)
    const full = (await extendBook(multi, null, 400, NOW))!
    const time = full.sigs.find(([s]) => s === 's50')![1]
    const { lost: _l, held: _h, ...old } = { ...full, trades: full.trades.filter((t) => t[0] !== time), unread: [time] }
    const same = full.sigs.filter((s) => s[1] === time).length
    const b = (await extendBook(multi, old, 400, NOW + 1))!
    expect([same, b.trades.length, b.unread]).toEqual([1, 100, []])
    const tied = { ...old, sigs: [...old.sigs, ['other', time] as [string, number]].sort((x, y) => x[1] - y[1]) }
    expect((await extendBook(multi, tied, 400, NOW + 1))!.unread).toEqual([time])
  })

  test('a late new trade does not restart the wait for an older missing one', async () => {
    const whole = { 'full.test': 1e6 }
    nodes(100, whole, { skip: { 'full.test': [70] } })
    let b = (await extendBook(multi, null, 400, NOW))!
    b.stuck = { sig: 's70', runs: 1 } // as the release before stored it
    for (let i = 1; i <= 13; i++) {
      const n = 100 + i
      nodes(n, whole, { noLog: { 'full.test': i % 3 === 0 ? [70, n - 1] : [70] } })
      b = (await extendBook(multi, b, 400, NOW + i))!
    }
    expect([b.readAt, b.unread.length, b.lost?.map(([s]) => s)]).toEqual([NOW + 13, 1, ['s70']])
  })

  test('a trade given up on is put back, once and in place, when a node returns it', async () => {
    const whole = { 'full.test': 1e6 }
    const lost = [60, 65, 70, 75, 80]
    nodes(100, whole, { skip: { 'full.test': lost } })
    let b = (await extendBook(multi, null, 400, NOW))!
    nodes(100, whole, { noLog: { 'full.test': lost } })
    for (let i = 1; i <= 80; i++) b = (await extendBook(multi, b, 400, NOW + i))!
    expect([b.trades.length, b.unread.length, b.lost?.length, b.readAt]).toEqual([95, 5, 5, NOW + 80])
    resetPoolTradesForTest(b)
    const gap = await handleGetCandles(multi, { tf: '15m' })
    expect(gap.unreadTrades).toBe(5)

    nodes(100, whole)
    for (let i = 81; i <= 83; i++) b = (await extendBook(multi, b, 400, NOW + i))!
    expect([b.trades.length, b.unread, b.lost]).toEqual([100, [], []])
    expect(b.trades.map((t) => t[0])).toEqual([...b.trades.map((t) => t[0])].sort((x, y) => x - y))
    expect(new Set(b.sigs.map(([s]) => s)).size).toBe(100)
  })

  test('a partly recovered gap is stored even when nothing else changed', async () => {
    const whole = { 'full.test': 1e6 }
    nodes(50, whole, { skip: { 'full.test': [20, 21, 22] } })
    resetPoolTradesForTest()
    const rows: string[] = []
    const TORO_DB = { prepare: () => ({ bind: (...v: string[]) => ({ first: async () => (rows.length ? { value: rows.at(-1) } : null), run: async () => void rows.push(v[1]!) }) }) }
    await syncPoolTrades({ ...multi, TORO_DB } as any)
    nodes(50, whole, { noLog: { 'full.test': [21] } })
    await syncPoolTrades({ ...multi, TORO_DB } as any)
    expect(rows.map((r) => JSON.parse(r).trades.length)).toEqual([47, 48])
    await getIndexerStore({} as any).setMeta('pool_trades_v1', '') // the in-memory mirror is shared between tests
  })

  test('a failed read of the stored book never overwrites it', async () => {
    let writes = 0
    const TORO_DB = { prepare: (q: string) => ({ bind: () => ({
      first: async () => { throw new Error('D1 down') }, run: async () => { if (q.includes('indexer_meta')) writes++ }, all: async () => ({ results: [] }) }) }) }
    nodes(50, { 'full.test': 1e6 })
    await expect(syncPoolTrades({ ...multi, TORO_DB } as any)).rejects.toThrow('could not be read')
    expect(writes).toBe(0)
  })
})

describe('/api/candles', () => {
  const read = (b: TradeBook | null, mint = ADDR.TORO_MINT) => {
    resetPoolTradesForTest(b)
    if (!b) globalThis.fetch = (async () => { throw new Error('down') }) as any
    return handleGetCandles(env, { mint, tf: '15m' })
  }
  test('fresh, stale, too old, unread and unsupported are told apart', async () => {
    expect(await read(book())).toMatchObject({ status: 'ok', source: 'solana:orca', lastTradePriceSol: 3.3, latestNavFloorSol: null })
    expect(await read(book({ readAt: NOW - 3600_000 }))).toMatchObject({ status: 'stale', updatedAt: new Date(NOW - 3600_000).toISOString() })
    expect(await read(book({ readAt: NOW - 7 * 3600_000 }))).toMatchObject({ status: 'unavailable', candles: [], lastTradePriceSol: null })
    expect(await read(book({ coveredFrom: sec - 5 }))).toMatchObject({ status: 'unavailable', reason: 'history_too_short' })
    expect(await read(null)).toMatchObject({ status: 'unavailable', reason: 'trades_unread', candles: [] })
    expect(await read(book(), ADDR.USDC_MINT)).toMatchObject({ status: 'no_market', candles: [] })
  })
})

describe('an unread transfer fee is never a usual rate', () => {
  test('a scheduled change without the epoch is unknown; with it, exact', () => {
    const m = feeMint(500, 100, 1116)
    expect(parseMintT22(m, null).transferFeeBps).toBeNull()
    expect(parseMintT22(m, 1115).transferFeeBps).toBe(500)
    expect(parseMintT22(m, 1116).transferFeeBps).toBe(100)
    expect(parseMintT22(feeMint(500), null).transferFeeBps).toBe(500)
    expect([feePct(null), feePct(0), feePct(500), feePct(15)]).toEqual(['—', '0%', '5%', '0.15%'])
  })

  test('the launch builder follows the live fee and refuses without one', async () => {
    const body = { payer: '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2', mode: 'lst', name: 'stacc', symbol: 'stacc', seedSol: 0.1 } as any
    globalThis.fetch = (async () => { throw new Error('down') }) as any
    await expect(handlePrepareCreate(env, body)).rejects.toThrow('could not be read')
    for (const bps of [500, 100]) {
      resetRpcCircuitBreakersForTest()
      const restore = serveToroFee(feeMint(bps))
      expect((await fetchLiveTorosolT22FeeBps(env)).bps).toBe(bps)
      expect((await handlePrepareCreate(env, body, true)).ok).toBe(true)
      restore()
    }
  })

  test('changing a creator fee needs a stated fee', async () => {
    await expect(
      handlePrepareCreatorAction(env, { payer: '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2', mint: ADDR.TORO_MINT, action: 'set_fee' } as any),
    ).rejects.toThrow('newFeeBps is required')
    await expect(
      handlePrepareCreatorAction(env, { payer: ADDR.OPERATOR, mint: ADDR.TORO_MINT, action: 'set_fee', newFeeBps: null } as any),
    ).rejects.toThrow('newFeeBps is required')
  })

  test('an LP deposit has no amounts until both fees are read', () => {
    const pool = { ...CURATED_ORCA_POOLS.find((p) => p.tier === 'FLAGSHIP_SOL_TORO')!, liquidity: '1000000000' }
    const q = (t22FeeBpsB: number | null) =>
      quoteOrcaDeposit({
        pool: { ...pool, t22FeeBpsA: 0, t22FeeBpsB }, tickLower: pool.tickCurrent - 800, tickUpper: pool.tickCurrent + 800,
        inputAmountA: 1, inputAmountB: 0.3, inputAnchor: 'A', slippageBps: 100, autoMintToroSol: false, navSol: 3.28, solUsd: 57, vol24hUsd: 1,
      } as any)
    expect(q(null)).toMatchObject({ quotable: false, liquidity: 0n, tokenMaxA: 0n, estAprPct: null })
    expect(q(null).uiGrossB).toBeNaN()
    const [five, one] = [q(500), q(100)]
    expect(five.quotable && one.quotable).toBe(true)
    expect(five.grossB).toBeGreaterThan(one.grossB)
    expect(five.t22FeeB).toBeGreaterThan(one.t22FeeB)
  })
})

test('the client keeps an unread fee unknown and a real zero as zero', () => {
  const read = (over: object) => normalizeLaunchedAsset({ mint: ADDR.TORO_MINT, symbol: 'toroSOL', ...over } as any)!
  for (const missing of [{}, { currentFeeBps: null, feeRails: { transferFeeBps: null } }]) {
    expect(read(missing).currentFeeBps).toBeNull()
    expect(read({ feeRails: {}, ...missing }).feeRails!.transferFeeBps).toBeNull()
  }
  expect([read({ currentFeeBps: 0 }).currentFeeBps, read({ feeRails: { transferFeeBps: 0 } }).feeRails!.transferFeeBps]).toEqual([0, 0])
  expect(read({ currentFeeBps: 100 }).currentFeeBps).toBe(100)
})

test('a launched coin with unread fees shows dashes, not a usual rate', () => {
  const coin = { mint: 'So11111111111111111111111111111111111111112', kind: 'WRAPPED_SPL_T22', symbol: 'xY', name: 'Y', navFloorSol: 1.2, currentFeeBps: null, feeRails: {} } as any
  const d = assetToDish(coin, null, new Set())
  expect([d.transferFeeBps, d.cookFeeBps, d.uncookFeeBps, d.burnShareBps, d.roundTripPct, d.breakEvenPct]).toEqual([null, null, null, null, null, null])
  expect(fmtBpsPct(d.transferFeeBps)).toBe('—')
  expect(assetToDish({ ...coin, currentFeeBps: 0 }, null, new Set()).transferFeeBps).toBe(0)
  expect(assetToDish({ ...coin, mint: ADDR.TORO_MINT, kind: 'TOROSOL' }, null, new Set()).transferFeeBps).toBeNull()
})

test('a trade is never built for an amount nobody gave', async () => {
  const payer = '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2'
  for (const action of ['cook', 'uncook'] as const)
    for (const over of [{}, { amount: -1 }, { amount: 0 }, { amount: 'abc' }, { amount: Infinity }, { amount: 1, solInAmount: -5 }])
      await expect(handlePrepareWrapTrade(env, { payer, action, mint: ADDR.TORO_MINT, ...over } as any)).rejects.toThrow('amount must be a positive number')
})

test('a read that never finishes does not block the next visitor', async () => {
  const stored = JSON.stringify(book())
  const withDb = { ...env, TORO_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ value: stored }) }) }) } } as any
  globalThis.fetch = (() => new Promise(() => {})) as any
  const [a, b] = await Promise.all([loadPoolTrades(withDb), loadPoolTrades(withDb)])
  const c = await loadPoolTrades(withDb)
  for (const r of [a, b, c]) expect(r?.trades.length).toBe(3)
}, 10_000)
