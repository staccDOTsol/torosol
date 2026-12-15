import { describe, expect, test } from 'bun:test'
import atlas, { MARKETS, readCandles, resetAtlasMemo, sourcesAgree, validateSeries, type AtlasCandle } from '../atlas/candles'
import { feedLabel } from '../src/components/TradingViewWrapChart'

const MINT = Object.keys(MARKETS)[0]!
const { pool, quote } = MARKETS[MINT]!
const NOW = Date.UTC(2026, 11, 15, 12, 0, 0)
const BASE = NOW / 1000 - 900 * 20

const bar = (i: number, p = 3.2): AtlasCandle => ({
  time: BASE + i * 900, open: p, high: p * 1.001, low: p * 0.999, close: p, volSol: 0.5,
})
const bars = (n: number, p?: number) => Array.from({ length: n }, (_, i) => bar(i, p))

const gecko = (rows: AtlasCandle[], base = MINT) => ({
  meta: { base: { address: base }, quote: { address: quote } },
  data: { attributes: { ohlcv_list: rows.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volSol]) } },
})
const jup = (rows: AtlasCandle[]) => ({ candles: rows.map(({ volSol, ...c }) => ({ ...c, volume: volSol })) })

/** Serves each upstream from a body, or an HTTP status when given a number. */
const upstream = (g: unknown, j: unknown) =>
  (async (url: any) => {
    const v = String(url).includes('geckoterminal') ? g : j
    return typeof v === 'number' ? new Response('', { status: v }) : Response.json(v)
  }) as unknown as typeof fetch

describe('Atlas candle reader', () => {
  test('two agreeing sources give the exact upstream bars and the real last trade time', async () => {
    const rows = bars(10)
    const r = await readCandles(MINT, '15m', upstream(gecko([...rows].reverse()), jup(rows)), NOW)
    expect(r).toMatchObject({ status: 'ok', source: 'geckoterminal', verification: 'two-source', pool })
    expect(r.candles).toEqual(rows)
    expect(r.lastTradeAt).toBe(new Date(rows[9]!.time * 1000).toISOString())
  })

  test('quiet periods stay empty instead of being filled', async () => {
    const rows = [bar(0), bar(7)]
    const r = await readCandles(MINT, '15m', upstream(gecko(rows), 503), NOW)
    expect(r.candles.map((c) => c.time)).toEqual([rows[0]!.time, rows[1]!.time])
    expect(r.verification).toBe('single-source')
  })

  test('falls to the second source, and says so, when the first fails', async () => {
    const r = await readCandles(MINT, '15m', upstream(429, jup(bars(6))), NOW)
    expect(r).toMatchObject({ status: 'ok', source: 'jupiter', verification: 'single-source' })
  })

  test('both sources down, disagreeing sources and the wrong market are unavailable with no bars', async () => {
    expect(await readCandles(MINT, '15m', upstream(429, 503), NOW)).toMatchObject({
      status: 'unavailable', reason: 'geckoterminal:http_429 jupiter:http_503', candles: [],
    })
    expect(sourcesAgree(bars(10), bars(10, 4))).toBe(false)
    expect(await readCandles(MINT, '15m', upstream(gecko(bars(10)), jup(bars(10, 4))), NOW)).toMatchObject({
      status: 'unavailable', reason: 'sources_disagree', candles: [],
    })
    expect((await readCandles(MINT, '15m', upstream(gecko(bars(6), quote), 503), NOW)).reason).toContain('wrong_market')
  })

  test('redirects are refused with an option workerd supports', async () => {
    const modes: unknown[] = []
    const moved = (async (_u: any, init: RequestInit) => {
      modes.push(init.redirect)
      return new Response(null, { status: 302, headers: { location: 'https://elsewhere.test' } })
    }) as any
    expect((await readCandles(MINT, '15m', moved, NOW)).reason).toBe('geckoterminal:http_302 jupiter:http_302')
    expect(modes).toEqual(['manual', 'manual'])
  })

  test('one malformed row rejects the whole series', () => {
    const now = NOW / 1000
    const bad: Array<Partial<AtlasCandle>> = [
      { close: 0 }, { open: null as any }, { high: 1 }, { volSol: -1 }, { volSol: null as any }, { time: BASE + 1 }, { time: now + 9000 },
    ]
    for (const patch of bad) expect(() => validateSeries([bar(0), { ...bar(1), ...patch }], '15m', now)).toThrow()
    expect(() => validateSeries([bar(0), bar(0)], '15m', now)).toThrow('duplicate_time')
    expect(() => validateSeries([], '15m', now)).toThrow('empty')
    expect(validateSeries([{ ...bar(0), volSol: 0 }], '15m', now)[0]!.volSol).toBe(0)
  })

  test('a few impossible bars are left out and counted, never repaired', async () => {
    const rows = bars(60).map((b) => ({ ...b, time: b.time - 900 * 60 }))
    rows[10] = { ...rows[10]!, close: 4 } // close above high
    const r = await readCandles(MINT, '15m', upstream(429, jup(rows)), NOW)
    expect(r).toMatchObject({ status: 'ok', omittedBars: 1 })
    expect(r.candles.length).toBe(59)
    expect(r.candles.some((c) => c.time === rows[10]!.time)).toBe(false)
    for (const i of [1, 2, 3]) rows[i] = { ...rows[i]!, close: 4 }
    expect((await readCandles(MINT, '15m', upstream(429, jup(rows)), NOW)).reason).toContain('jupiter:bad_range')
  })

  test('an unreviewed mint is no_market and never reaches an upstream', async () => {
    let calls = 0
    const r = await readCandles(quote, '15m', (async () => { calls++; return new Response() }) as any, NOW)
    expect(r).toMatchObject({ status: 'no_market', candles: [] })
    expect(calls).toBe(0)
  })

  test('the Worker rejects anything but a valid GET', async () => {
    resetAtlasMemo()
    const get = (q: string, init?: RequestInit) => atlas.fetch(new Request(`https://a.internal${q}`, init)).then((r) => r.status)
    expect(await get('/')).toBe(404)
    expect(await get(`/v1/candles?mint=${MINT}&tf=15m`, { method: 'POST' })).toBe(405)
    expect(await get('/v1/candles?mint=nope&tf=15m')).toBe(400)
    expect(await get(`/v1/candles?mint=${MINT}&tf=2m`)).toBe(400)
  })
})

test('chart label states what the bars are', () => {
  const at = new Date(NOW - 13 * 3600_000).toISOString()
  expect(feedLabel({ status: 'ok', lastTradeAt: at }, NOW).text).toBe('LAST TRADE 13h ago')
  expect(feedLabel({ status: 'stale', lastTradeAt: at }, NOW).text).toBe('STALE · last trade 13h ago')
  expect(feedLabel({ status: 'unavailable', lastTradeAt: null }, NOW).text).toBe('PRICE FEED UNAVAILABLE')
  expect(feedLabel({ status: 'no_market', lastTradeAt: null }, NOW).text).toBe('NO MARKET YET')
  expect(feedLabel({ status: 'ok', lastTradeAt: null }, NOW).text).toContain('—')
  expect(feedLabel({ status: 'ok', lastTradeAt: at, unreadTrades: 2 }, NOW)).toEqual({ text: 'LAST TRADE 13h ago · 2 TX UNREAD', tone: 'warn' })
  expect(feedLabel({ status: 'ok', lastTradeAt: at, unreadTrades: 0 }, NOW).tone).toBe('ok')
})
