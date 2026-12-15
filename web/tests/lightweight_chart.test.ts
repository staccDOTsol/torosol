import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  nextSnapshot,
  priceDecimals,
  resolutionToTf,
  toSlots,
  viewStart,
  type ChartSnapshot,
} from '../src/components/TradingViewWrapChart'
import type { CandleBar, CandlesResponse } from '../src/lib/types'

const NOW = Date.UTC(2026, 11, 15, 12)
const T0 = NOW / 1000 - 900 * 40
const bar = (i: number, close = 3.2, step = 900): CandleBar => ({
  time: T0 + i * step, open: 3.2, high: 3.3, low: 3.1, close, navFloor: null, volSol: 0.5, volUsd: null, burnsCount: null, swapsCount: null,
})
const res = (over: Partial<CandlesResponse> = {}): CandlesResponse => ({
  mint: 'A', tf: '15m', source: 'atlas:geckoterminal', updatedAt: new Date(NOW).toISOString(), status: 'ok', reason: null,
  lastTradeAt: new Date(bar(1).time * 1000).toISOString(), latestSpotSol: null, latestNavFloorSol: null,
  candles: [bar(0), bar(1)], burnMarkers: [], ...over,
})
const snap = (over: Partial<ChartSnapshot> = {}): ChartSnapshot => ({
  mint: 'A', tf: '15m', status: 'ok', updatedAt: new Date(NOW).toISOString(), lastTradeAt: null, candles: [bar(0), bar(1)], ...over,
})

describe('gaps', () => {
  test('a quiet period becomes empty slots with no price and no volume', () => {
    const slots = toSlots([bar(0), bar(4)], '15m')
    expect(slots).toEqual([bar(0), { time: bar(1).time }, { time: bar(2).time }, { time: bar(3).time }, bar(4)])
  })

  test('neighbouring buckets get no slot between them, on every timeframe', () => {
    for (const [tf, step] of [['1m', 60], ['5m', 300], ['15m', 900], ['1h', 3600], ['4h', 14400], ['1d', 86400]] as const) {
      expect(toSlots([bar(0, 3.2, step), bar(1, 3.2, step)], tf)).toHaveLength(2)
      expect(toSlots([bar(0, 3.2, step), bar(3, 3.2, step)], tf)).toHaveLength(4)
    }
  })

  test('a real zero volume stays a measured bar', () => {
    expect(toSlots([{ ...bar(0), volSol: 0 }], '15m')).toEqual([{ ...bar(0), volSol: 0 }])
  })

  test('no bars gives no slots, and a very long gap stays bounded without moving any bar', () => {
    expect(toSlots([], '1m')).toEqual([])
    const slots = toSlots([bar(0, 3.2, 60), bar(40_000, 3.2, 60), bar(40_010, 3.2, 60)], '1m')
    expect(slots).toHaveLength(11)
    expect(slots[0]!.time).toBe(bar(40_000, 3.2, 60).time)
  })

  test('the opening view widens for sparse trades and stays within the data', () => {
    const dense = toSlots(Array.from({ length: 300 }, (_, i) => bar(i)), '15m')
    expect(viewStart(dense)).toBe(140)
    const sparse = toSlots(Array.from({ length: 100 }, (_, i) => bar(i * 8)), '15m')
    expect(sparse.length - viewStart(sparse)).toBe(8 * 39 + 1)
    expect(viewStart(toSlots([bar(0), bar(3000)], '15m'))).toBe(3001 - 480)
    expect(viewStart([])).toBe(0)
  })
})

describe('missing and stale data', () => {
  test('ok and stale answers show exactly their own bars', () => {
    expect(nextSnapshot(null, res(), 'A', '15m', NOW)).toMatchObject({ status: 'ok', candles: [bar(0), bar(1)] })
    expect(nextSnapshot(null, res({ status: 'stale' }), 'A', '15m', NOW)).toMatchObject({ status: 'stale', candles: [bar(0), bar(1)] })
  })

  test('unavailable and no_market clear bars that were already drawn', () => {
    for (const status of ['unavailable', 'no_market'] as const) {
      expect(nextSnapshot(snap(), res({ status, candles: [] }), 'A', '15m', NOW)).toMatchObject({ status, candles: [], lastTradeAt: null })
      // Bars sent along with such an answer are not drawn either.
      expect(nextSnapshot(null, res({ status }), 'A', '15m', NOW).candles).toEqual([])
    }
  })

  test('an ok answer without bars is unavailable, not an empty live chart', () => {
    expect(nextSnapshot(null, res({ candles: [] }), 'A', '15m', NOW).status).toBe('unavailable')
  })

  test('an unreachable API keeps bars as stale for six hours, then drops them', () => {
    expect(nextSnapshot(snap(), null, 'A', '15m', NOW + 60_000)).toMatchObject({ status: 'stale', candles: [bar(0), bar(1)] })
    expect(nextSnapshot(snap(), null, 'A', '15m', NOW + 6 * 3600_000)).toMatchObject({ status: 'unavailable', candles: [] })
    expect(nextSnapshot(snap({ updatedAt: '' }), null, 'A', '15m', NOW)).toMatchObject({ status: 'unavailable', candles: [] })
    expect(nextSnapshot(null, null, 'A', '15m', NOW)).toMatchObject({ status: 'unavailable', candles: [] })
  })

  test('another mint or timeframe never inherits bars or accepts a late answer', () => {
    expect(nextSnapshot(snap(), null, 'B', '15m', NOW)).toMatchObject({ mint: 'B', status: 'unavailable', candles: [] })
    expect(nextSnapshot(snap(), null, 'A', '1h', NOW)).toMatchObject({ tf: '1h', status: 'unavailable', candles: [] })
    expect(nextSnapshot(null, res(), 'A', '1h', NOW).candles).toEqual([])
    expect(nextSnapshot(null, res(), 'B', '15m', NOW).candles).toEqual([])
  })
})

test('timeframes and price precision', () => {
  expect(['1', '5', '15', '60', '240', '1D'].map(resolutionToTf)).toEqual(['1m', '5m', '15m', '1h', '4h', '1d'])
  expect([3.2, 150, 0.00001234, 0].map(priceDecimals)).toEqual([4, 4, 8, 4])
})

test('no licensed chart code is loaded, and attribution stays on', () => {
  const web = join(import.meta.dir, '..')
  const files = (readdirSync(join(web, 'src'), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && f !== 'worker.ts')
  for (const f of files) expect(readFileSync(join(web, 'src', f), 'utf8')).not.toMatch(/charting_library|window\.TradingView/)
  const src = readFileSync(join(web, 'src/components/TradingViewWrapChart.tsx'), 'utf8')
  expect(src).toContain("from 'lightweight-charts'")
  expect(src).toContain('attributionLogo: true')
  const lock = readFileSync(join(web, 'bun.lock'), 'utf8')
  expect(lock).toContain('lightweight-charts@5.3.0')
})
