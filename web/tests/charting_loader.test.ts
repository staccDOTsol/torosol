import { expect, test } from 'bun:test'
import { ensureTradingViewLibraryLoaded, watchChartReady } from '../src/components/TradingViewWrapChart'

type Outcome = 'error' | 'no-widget' | 'success'
async function withScripts(outcomes: Outcome[], run: (urls: string[], removed: string[]) => Promise<void>) {
  const previous = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  }
  const urls: string[] = []
  const removed: string[] = []
  const win: { TradingView?: object } = {}
  const doc = {
    querySelector: () => ({ remove: () => removed.push('stale') }),
    createElement: () => ({ src: '', dataset: {}, remove() { removed.push(this.src) } }),
    head: {
      appendChild(script: HTMLScriptElement) {
        urls.push(script.src)
        const outcome = outcomes.shift()
        if (!outcome) throw new Error('Unexpected extra attempt')
        queueMicrotask(() => {
          if (outcome === 'success') win.TradingView = { widget: function Widget() {} }
          if (outcome === 'error') script.onerror?.(new Event('error'))
          else script.onload?.(new Event('load'))
        })
      },
    },
  }
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: win })
    Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
    await run(urls, removed)
  } finally {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

test('concurrent charts bypass old cached 404s and share one automatic retry', async () => {
  await withScripts(['error', 'success'], async (urls, removed) => {
    const first = ensureTradingViewLibraryLoaded()
    expect(ensureTradingViewLibraryLoaded()).toBe(first)
    await first
    await ensureTradingViewLibraryLoaded()
    expect(urls).toHaveLength(2)
    expect(urls[0]).toMatch(/^\/charting_library\/charting_library\.standalone\.js\?v=[a-f0-9]{12}$/)
    expect(urls[1]).toStartWith(urls[0] + '&retry=')
    expect(removed).toEqual(['stale', urls[0]])
  })
})

test('a loaded script without a widget and a second error leave the next mount retryable', async () => {
  await withScripts(['no-widget', 'error', 'success'], async (urls, removed) => {
    await expect(ensureTradingViewLibraryLoaded()).rejects.toThrow('Chart unavailable')
    expect(urls).toHaveLength(2)
    expect(removed).toEqual(['stale', ...urls])
    await ensureTradingViewLibraryLoaded()
    expect(urls).toHaveLength(3)
  })
})

test('a stalled iframe exposes retry, late readiness clears it, and unmounted widgets stay silent', async () => {
  const reports: boolean[] = []
  let ready!: () => void
  const widget = { onChartReady(cb: () => void) { ready = cb } }
  const stop = watchChartReady(widget, (ok) => reports.push(ok), 1)
  await Bun.sleep(15)
  expect(reports).toEqual([false])
  ready()
  expect(reports).toEqual([false, true])
  stop()
  const cancel = watchChartReady(widget, (ok) => reports.push(ok), 1)
  cancel()
  ready()
  await Bun.sleep(15)
  expect(reports).toEqual([false, true])
})

test('a ready iframe cancels its timeout', async () => {
  const reports: boolean[] = []
  const stop = watchChartReady({ onChartReady: (cb) => cb() }, (ok) => reports.push(ok), 1)
  await Bun.sleep(15)
  expect(reports).toEqual([true])
  stop()
})
