// Atlas candles reader (private Worker, reached only through torosol's `ATLAS` service binding).
// Returns real trades from pinned markets or says why it cannot. It never fills gaps, never
// invents a bar, has no storage bindings and holds no credentials.

export type AtlasTf = '1m' | '5m' | '15m' | '1h' | '4h' | '1d'

export interface AtlasCandle {
  time: number // bucket start, unix seconds
  open: number
  high: number
  low: number
  close: number
  volSol: number
}

export interface AtlasCandlesPayload {
  version: 'atlas.candles.v1'
  status: 'ok' | 'no_market' | 'unavailable'
  reason: string | null
  mint: string
  tf: AtlasTf
  pool: string | null
  source: 'geckoterminal' | 'jupiter' | null
  verification: 'two-source' | 'single-source' | null
  observedAt: string | null // when the upstream was actually read
  lastTradeAt: string | null // start of the newest bucket that contains a trade
  omittedBars: number // impossible upstream bars (close above high, ...) left out, never repaired
  candles: AtlasCandle[]
}

const WSOL = 'So11111111111111111111111111111111111111112'

/** Reviewed markets only. Every entry must be SOL-quoted and confirmed by upstream pool metadata. */
export const MARKETS: Readonly<Record<string, { pool: string; quote: string }>> = {
  Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt: {
    pool: '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up',
    quote: WSOL,
  },
}

const TF: Readonly<Record<AtlasTf, { sec: number; gecko: string; jup: string }>> = {
  '1m': { sec: 60, gecko: 'minute?aggregate=1', jup: '1_MINUTE' },
  '5m': { sec: 300, gecko: 'minute?aggregate=5', jup: '5_MINUTE' },
  '15m': { sec: 900, gecko: 'minute?aggregate=15', jup: '15_MINUTE' },
  '1h': { sec: 3600, gecko: 'hour?aggregate=1', jup: '1_HOUR' },
  '4h': { sec: 14400, gecko: 'hour?aggregate=4', jup: '4_HOUR' },
  '1d': { sec: 86400, gecko: 'day?aggregate=1', jup: '1_DAY' },
}

export const isAtlasTf = (v: string): v is AtlasTf => Object.hasOwn(TF, v)

const TIMEOUT_MS = 4_500
const FRESH_MS = 20_000
const MAX_BARS = 500

/**
 * Validates a whole series. A malformed row rejects it. A bar whose prices contradict each other is left out
 * (callers report how many), and more than 5% of those rejects the series too.
 */
export function validateSeries(rows: AtlasCandle[], tf: AtlasTf, nowSec: number): AtlasCandle[] {
  const { sec } = TF[tf]
  const seen = new Set<number>()
  const out: AtlasCandle[] = []
  for (const c of rows) {
    const nums = [c.open, c.high, c.low, c.close]
    if (!Number.isInteger(c.time) || c.time % sec !== 0 || c.time > nowSec + 60) throw new Error('bad_time')
    if (seen.has(c.time)) throw new Error('duplicate_time')
    seen.add(c.time)
    if (nums.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n <= 0)) throw new Error('bad_price')
    const eps = c.high * 1e-9
    if (typeof c.volSol !== 'number' || !Number.isFinite(c.volSol) || c.volSol < 0) throw new Error('bad_volume')
    if (c.high + eps >= Math.max(c.open, c.close) && c.low - eps <= Math.min(c.open, c.close)) out.push(c)
  }
  if (rows.length === 0) throw new Error('empty')
  if (rows.length - out.length > rows.length * 0.05) throw new Error('bad_range')
  return out.sort((a, b) => a.time - b.time)
}

/** Two feeds agree when at least 90% of recent shared buckets have price ranges within 1% of touching. */
export function sourcesAgree(a: AtlasCandle[], b: AtlasCandle[]): boolean | null {
  const other = new Map(b.map((c) => [c.time, c]))
  const shared = a.filter((c) => other.has(c.time)).slice(-50)
  if (shared.length < 5) return null
  const ok = shared.filter((c) => {
    const o = other.get(c.time)!
    return c.low <= o.high * 1.01 && o.low <= c.high * 1.01
  })
  return ok.length / shared.length >= 0.9
}

async function getJson(url: string, fetcher: typeof fetch, accept: string): Promise<any> {
  // workerd rejects redirect: 'error'. With 'manual' a redirect is a non-ok 3xx and fails below.
  const r = await fetcher(url, { headers: { Accept: accept }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!r.ok) throw new Error(`http_${r.status}`)
  return r.json()
}

async function readGecko(mint: string, tf: AtlasTf, fetcher: typeof fetch, nowSec: number): Promise<{ bars: AtlasCandle[]; omitted: number }> {
  const m = MARKETS[mint]!
  const j = await getJson(
    `https://api.geckoterminal.com/api/v2/networks/solana/pools/${m.pool}/ohlcv/${TF[tf].gecko}&limit=${MAX_BARS}&currency=token&token=${mint}`,
    fetcher,
    'application/json;version=20230302',
  )
  if (j?.meta?.base?.address !== mint || j?.meta?.quote?.address !== m.quote) throw new Error('wrong_market')
  const list = j?.data?.attributes?.ohlcv_list
  if (!Array.isArray(list)) throw new Error('bad_shape')
  const bars = validateSeries(
    list.map((r: any) => ({ time: r?.[0], open: r?.[1], high: r?.[2], low: r?.[3], close: r?.[4], volSol: r?.[5] })),
    tf,
    nowSec,
  )
  return { bars, omitted: list.length - bars.length }
}

async function readJupiter(mint: string, tf: AtlasTf, fetcher: typeof fetch, nowSec: number): Promise<{ bars: AtlasCandle[]; omitted: number }> {
  const j = await getJson(
    `https://datapi.jup.ag/v2/charts/${mint}?interval=${TF[tf].jup}&to=${nowSec * 1000}&candles=300&type=price&quote=native`,
    fetcher,
    'application/json',
  )
  if (!Array.isArray(j?.candles)) throw new Error('bad_shape')
  const bars = validateSeries(
    j.candles.map((c: any) => ({ time: c?.time, open: c?.open, high: c?.high, low: c?.low, close: c?.close, volSol: c?.volume })),
    tf,
    nowSec,
  )
  return { bars, omitted: j.candles.length - bars.length }
}

const why = (r: PromiseSettledResult<unknown>) =>
  r.status === 'fulfilled' ? 'ok' : r.reason?.name === 'TimeoutError' ? 'timeout' : String(r.reason?.message || 'error').slice(0, 40)

export async function readCandles(
  mint: string,
  tf: AtlasTf,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
  nowMs = Date.now(),
): Promise<AtlasCandlesPayload> {
  const market = MARKETS[mint]
  const base = {
    version: 'atlas.candles.v1' as const,
    mint,
    tf,
    pool: market?.pool ?? null,
    source: null,
    verification: null,
    observedAt: null,
    lastTradeAt: null,
    omittedBars: 0,
    candles: [],
  }
  if (!market) return { ...base, status: 'no_market', reason: 'no_reviewed_market' }

  const nowSec = Math.floor(nowMs / 1000)
  const [g, j] = await Promise.allSettled([readGecko(mint, tf, fetcher, nowSec), readJupiter(mint, tf, fetcher, nowSec)])
  const gecko = g.status === 'fulfilled' ? g.value : null
  const jup = j.status === 'fulfilled' ? j.value : null
  if (!gecko && !jup) {
    return { ...base, status: 'unavailable', reason: `geckoterminal:${why(g)} jupiter:${why(j)}` }
  }
  const agree = gecko && jup ? sourcesAgree(gecko.bars, jup.bars) : null
  if (agree === false) return { ...base, status: 'unavailable', reason: 'sources_disagree' }

  const { bars: candles, omitted: omittedBars } = (gecko ?? jup)!
  return {
    ...base,
    status: 'ok',
    reason: null,
    source: gecko ? 'geckoterminal' : 'jupiter',
    verification: agree ? 'two-source' : 'single-source',
    observedAt: new Date(nowMs).toISOString(),
    lastTradeAt: new Date(candles[candles.length - 1]!.time * 1000).toISOString(),
    omittedBars,
    candles,
  }
}

const memo = new Map<string, { at: number; body: Promise<AtlasCandlesPayload> }>()
export const resetAtlasMemo = () => memo.clear()

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  })

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname !== '/v1/candles') return json({ error: 'not_found' }, 404)
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405)
    const mint = url.searchParams.get('mint') || ''
    const tf = url.searchParams.get('tf') || ''
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return json({ error: 'bad_mint' }, 400)
    if (!isAtlasTf(tf)) return json({ error: 'bad_tf' }, 400)

    // Only reviewed markets reach an upstream, so the memo is bounded by MARKETS x timeframes.
    const key = `${mint}|${tf}`
    const now = Date.now()
    const hit = memo.get(key)
    if (hit && now - hit.at < FRESH_MS) return json(await hit.body, 200)
    const body = readCandles(mint, tf)
    if (Object.hasOwn(MARKETS, mint)) memo.set(key, { at: now, body })
    const out = await body
    if (out.status === 'unavailable') memo.delete(key)
    return json(out, 200)
  },
}
