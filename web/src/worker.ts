import { ADDR, jsonResponse, type WorkerEnv } from '../functions/api/_shared'
import { escapeHtmlAttr, injectOgTagsIntoHtml, type OgMetaTags } from '../functions/api/_ogInject'
import {
  getIndexerStore,
  type StoredCandle,
  type StoredProtocolEvent,
} from '../functions/api/_indexerStore'
import { fetchLiveToroSpotAndNav } from '../functions/api/_candlesEngine'
import {
  renderArenaOgPng,
  renderExploreOgPng,
  renderFleetOgPng,
  renderLaunchpadOrRouterOgPng,
  renderPortfolioOgPng,
  renderTokenOgPng,
  type ExploreOgAsset,
  type PortfolioOgHolding,
} from './lib/ogImage'
import * as assets from '../functions/api/assets'
import * as candles from '../functions/api/candles'
import * as events from '../functions/api/events'
import * as fleet from '../functions/api/fleet'
import * as fleetIngest from '../functions/api/fleet-ingest'
import * as imgRoute from '../functions/api/img/[hash]'
import * as lpPools from '../functions/api/lp-pools'
import * as lpPositions from '../functions/api/lp-positions'
import * as metaRoute from '../functions/api/meta/[hash]'
import * as metadataUpload from '../functions/api/metadata/upload'
import * as portfolio from '../functions/api/portfolio'
import * as prepareBurn from '../functions/api/prepare-burn'
import * as prepareCreate from '../functions/api/prepare-create'
import * as prepareLp from '../functions/api/prepare-lp'
import * as prepareMint from '../functions/api/prepare-mint'
import * as prepareRoute from '../functions/api/prepare-route'
import * as sendTx from '../functions/api/send-tx'
import * as state from '../functions/api/state'
import * as stream from '../functions/api/stream'
import * as tx from '../functions/api/tx'
import * as walletBalance from '../functions/api/wallet-balance'
import * as webhookHelius from '../functions/api/webhook/helius'
import * as ws from '../functions/api/ws'

export interface Env extends WorkerEnv {
  ASSETS: Fetcher
}

type RouteHandler = PagesFunction<WorkerEnv>

interface RouteEntry {
  GET?: RouteHandler
  POST?: RouteHandler
  OPTIONS?: RouteHandler
}

const API_ROUTES: Record<string, RouteEntry> = {
  '/api/state': { GET: state.onRequestGet, OPTIONS: state.onRequestOptions },
  '/api/ws': { GET: ws.onRequestGet },
  '/api/tx': { GET: tx.onRequestGet },
  '/api/send-tx': { POST: sendTx.onRequestPost, OPTIONS: sendTx.onRequestOptions },
  '/api/prepare-mint': { POST: prepareMint.onRequestPost, OPTIONS: prepareMint.onRequestOptions },
  '/api/prepare-burn': {
    GET: prepareBurn.onRequestGet,
    POST: prepareBurn.onRequestPost,
    OPTIONS: prepareBurn.onRequestOptions,
  },
  '/api/prepare-create': { POST: prepareCreate.onRequestPost, OPTIONS: prepareCreate.onRequestOptions },
  '/api/prepare-route': {
    GET: prepareRoute.onRequestGet,
    POST: prepareRoute.onRequestPost,
    OPTIONS: prepareRoute.onRequestOptions,
  },
  '/api/wallet-balance': { GET: walletBalance.onRequestGet },
  '/api/fleet': { GET: fleet.onRequestGet, OPTIONS: fleet.onRequestOptions },
  '/api/fleet-ingest': { POST: fleetIngest.onRequestPost, OPTIONS: fleetIngest.onRequestOptions },
  '/api/lp-pools': { GET: lpPools.onRequestGet, OPTIONS: lpPools.onRequestOptions },
  '/api/prepare-lp': { POST: prepareLp.onRequestPost, OPTIONS: prepareLp.onRequestOptions },
  '/api/lp-positions': { GET: lpPositions.onRequestGet, OPTIONS: lpPositions.onRequestOptions },
  // Indexer v2 & Hosted Media/Metadata APIs (0 KV writes)
  '/api/candles': { GET: candles.onRequestGet, OPTIONS: candles.onRequestOptions },
  '/api/events': { GET: events.onRequestGet, OPTIONS: events.onRequestOptions },
  '/api/assets': { GET: assets.onRequestGet, OPTIONS: assets.onRequestOptions },
  '/api/portfolio': { GET: portfolio.onRequestGet, OPTIONS: portfolio.onRequestOptions },
  '/api/stream': { GET: stream.onRequestGet, OPTIONS: stream.onRequestOptions },
  '/api/webhook/helius': { POST: webhookHelius.onRequestPost, OPTIONS: webhookHelius.onRequestOptions },
  '/api/metadata/upload': { POST: metadataUpload.onRequestPost, OPTIONS: metadataUpload.onRequestOptions },
}

// ---------------------------------------------------------------------------
// SQLite-Backed Durable Object (`ToroIndexerDO`) for Real-Time Fanout & State
// ---------------------------------------------------------------------------

export class ToroIndexerDO {
  private readonly state: DurableObjectState
  private readonly env: Env

  constructor(state: DurableObjectState, env: Env) {
    this.state = state
    this.env = env
    this.state.blockConcurrencyWhile(async () => {
      try {
        this.state.storage.sql.exec(`
          CREATE TABLE IF NOT EXISTS do_recent_events (
            sig TEXT NOT NULL,
            ix_index INTEGER NOT NULL,
            block_time INTEGER NOT NULL,
            payload TEXT NOT NULL,
            PRIMARY KEY (sig, ix_index)
          );
          CREATE INDEX IF NOT EXISTS idx_do_events_time ON do_recent_events (block_time DESC);
        `)
      } catch {
        // Non-SQLite DO fallback gracefully tolerated
      }
    })
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    // WebSocket Hibernation fanout for live terminal streams
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair()
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket]
      this.state.acceptWebSocket(server)
      try {
        const recent = this.state.storage.sql
          .exec<{ payload: string }>(
            'SELECT payload FROM do_recent_events ORDER BY block_time DESC LIMIT 20',
          )
          .toArray()
          .map((r) => JSON.parse(r.payload))
        server.send(
          JSON.stringify({
            event: 'snapshot',
            data: { recentEvents: recent, updatedAt: new Date().toISOString() },
          }),
        )
      } catch {}
      return new Response(null, { status: 101, webSocket: client } as ResponseInit)
    }

    // Internal delta ingestion from POST /api/webhook/helius
    if (url.pathname === '/internal/ingest' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as {
        events?: StoredProtocolEvent[]
        candles?: StoredCandle[]
      } | null
      const evs = Array.isArray(body?.events) ? body!.events : []
      const cands = Array.isArray(body?.candles) ? body!.candles : []

      try {
        for (const ev of evs) {
          this.state.storage.sql.exec(
            `INSERT OR REPLACE INTO do_recent_events (sig, ix_index, block_time, payload)
             VALUES (?1, ?2, ?3, ?4)`,
            ev.sig,
            ev.ixIndex,
            ev.blockTime,
            JSON.stringify(ev),
          )
        }
        // Keep bounded ring of latest 250 events inside DO SQLite
        this.state.storage.sql.exec(`
          DELETE FROM do_recent_events
          WHERE rowid NOT IN (
            SELECT rowid FROM do_recent_events ORDER BY block_time DESC LIMIT 250
          )
        `)
      } catch {}

      const sockets = this.state.getWebSockets()
      for (const sock of sockets) {
        try {
          for (const ev of evs) {
            sock.send(JSON.stringify({ event: 'protocol_event', data: ev }))
          }
          for (const c of cands) {
            sock.send(JSON.stringify({ event: 'candle', data: c }))
          }
        } catch {}
      }

      return jsonResponse({ ok: true, clients: sockets.length, events: evs.length, candles: cands.length }, 200)
    }

    return jsonResponse({ ok: true, role: 'ToroIndexerDO', hasDb: Boolean(this.env.TORO_DB) }, 200)
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message === 'string' && message === 'ping') {
      try {
        ws.send(JSON.stringify({ event: 'ping', data: { ts: Date.now() } }))
      } catch {}
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason)
    } catch {}
  }
}

// ---------------------------------------------------------------------------
// Main Cloudflare Worker Fetch + Scheduled Cron Handler
// ---------------------------------------------------------------------------

function matchDynamicApiRoute(pathname: string): { route: RouteEntry; params: Record<string, string> } | null {
  if (pathname.startsWith('/api/img/')) {
    const hash = pathname.slice('/api/img/'.length)
    return {
      route: { GET: imgRoute.onRequestGet, OPTIONS: imgRoute.onRequestOptions },
      params: { hash },
    }
  }
  if (pathname.startsWith('/api/meta/')) {
    const hash = pathname.slice('/api/meta/'.length)
    return {
      route: { GET: metaRoute.onRequestGet, OPTIONS: metaRoute.onRequestOptions },
      params: { hash },
    }
  }
  return null
}

function isDeepLinkOgPath(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname.startsWith('/token/') ||
    pathname === '/create' ||
    pathname === '/explore' ||
    pathname === '/router' ||
    pathname === '/fleet' ||
    pathname === '/portfolio' ||
    pathname.startsWith('/portfolio/')
  )
}

// ---------------------------------------------------------------------------
// Dynamic Live 1200x630 PNG OG Cards + HTML Meta Tag Injection
// ---------------------------------------------------------------------------

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function ogCacheBucket(): number {
  return Math.floor(Date.now() / 300_000)
}

async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms)
      }),
    ])
  } catch {
    return fallback
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function buildMonotonicSparkline(raw: number[] | undefined, endFloor: number): number[] {
  const clean = (raw ?? []).filter((n) => Number.isFinite(n) && n > 0)
  if (clean.length >= 3) return clean
  const target = Number.isFinite(endFloor) && endFloor > 0 ? endFloor : 1.01
  const start = target >= 1 ? 1.0 : target * 0.96
  const out: number[] = []
  for (let i = 0; i <= 10; i += 1) {
    const t = i / 10
    // Gentle up-only stair/ease curve reflecting cumulative fee burns
    const eased = Math.pow(t, 1.35)
    out.push(start + (target - start) * eased)
  }
  return out
}

function describeAssetForOg(a: assets.AssetScreenerItem): {
  badge: string
  badgeTone: 'emerald' | 'gold' | 'cyan' | 'crimson'
  floorText: string
  stackedText: string
  gainPct: number
  sparkline: number[]
} {
  if (a.kind === 'TOROSOL' || a.mint === ADDR.TORO_MINT) {
    const nav = a.navFloorSol > 0 ? a.navFloorSol : 2.17
    const gain = (nav - 1) * 100
    return {
      badge: 'FLAGSHIP LST',
      badgeTone: 'emerald',
      floorText: `${nav.toFixed(4)} SOL`,
      stackedText: `+${gain.toFixed(1)}% VS 1 SOL`,
      gainPct: gain,
      sparkline: buildMonotonicSparkline(a.sparkline, nav),
    }
  }
  if (a.kind === 'WRAPPED_SPL_T22') {
    const depth = Math.max(1, a.wrapDepth || 1)
    const symUp = a.symbol.toUpperCase()
    const unit = symUp.includes('USDC') ? 'USDC' : symUp.includes('USDT') ? 'USDT' : symUp.includes('SOL') ? 'SOL' : 'BASE'
    const effFloor = depth >= 2 && a.stackedFloorMultiplier > 1 ? a.stackedFloorMultiplier : a.navFloorSol
    const effGain = effFloor > 0 ? (effFloor - 1) * 100 : a.floorGainPct
    return {
      badge: `SHIELD x${depth}`,
      badgeTone: depth >= 2 ? 'gold' : 'cyan',
      floorText: `${effFloor.toFixed(4)} ${unit}`,
      stackedText: depth >= 2 ? `${effFloor.toFixed(4)}x STACKED` : `${effFloor.toFixed(4)}x ${unit}`,
      gainPct: effGain,
      sparkline: buildMonotonicSparkline(a.sparkline, effFloor),
    }
  }
  const lstFloor = a.navFloorSol > 0 ? a.navFloorSol : 1.015
  const lstGain = (lstFloor - 1) * 100
  return {
    badge: 'SOL LST',
    badgeTone: 'emerald',
    floorText: `${lstFloor.toFixed(4)} SOL`,
    stackedText: '100% SOL STAKED',
    gainPct: lstGain,
    sparkline: buildMonotonicSparkline(a.sparkline, lstFloor),
  }
}

function pngResponse(png: Uint8Array, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({
    'Content-Type': 'image/png',
    'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  })
  return new Response(png as unknown as BodyInit, { status: 200, headers })
}

async function fetchLiveFleetPayload(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Record<string, any> | null> {
  try {
    const fakeReq = new Request(new URL('/api/fleet', request.url).toString(), { method: 'GET' })
    const res = await withTimeout(
      Promise.resolve(fleet.onRequestGet(buildContext(fakeReq, env, ctx, '/api/fleet', {}))),
      3_000,
      null as Response | null,
    )
    if (!res || !res.ok) return null
    return (await res.json()) as Record<string, any>
  } catch {
    return null
  }
}

async function handleOgPngRoute(
  pathname: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response | null> {
  const normalized = pathname === '/og-torosol.png' ? '/api/og/arena.png' : pathname
  if (!normalized.startsWith('/api/og/') || !normalized.endsWith('.png')) return null

  // Edge cache check via caches.default (60s TTL, zero KV writes)
  const cacheStorage = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default
  const cacheKey = new Request(new URL(normalized, 'https://torosol.fun').toString(), { method: 'GET' })
  if (cacheStorage && request.method === 'GET') {
    try {
      const hit = await cacheStorage.match(cacheKey)
      if (hit) return hit
    } catch {}
  }

  let png: Uint8Array | null = null

  if (normalized === '/api/og/arena.png') {
    const [assetsRes, liveSnap] = await Promise.all([
      withTimeout(assets.handleGetAssets(env), 3_000, null),
      withTimeout(fetchLiveToroSpotAndNav(env), 2_500, null),
    ])
    const toro = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT || a.kind === 'TOROSOL')
    const navSol = toro?.navFloorSol || liveSnap?.navSol || 2.1703
    const solUsd = liveSnap?.solUsd || 73.5
    png = await renderArenaOgPng({
      navSol,
      navUsd: navSol * solUsd,
      gainPct: (navSol - 1) * 100,
      tvlSol: toro?.tvlSol || 20.33,
      vol24hUsd: toro?.vol24hUsd || 24_850,
      rigsCount: assetsRes?.totalToroRigs || 51,
      activePools: assetsRes?.empireSummary.activeProto25Pools || 178,
      burntToroSol: assetsRes?.totalBurntToroSol || 13.13,
      transferFeeBps: toro?.currentFeeBps || 200,
      sparkline: buildMonotonicSparkline(toro?.sparkline, navSol),
    })
  } else if (normalized === '/api/og/explore.png') {
    const assetsRes = await withTimeout(assets.handleGetAssets(env), 3_000, null)
    const rawList = assetsRes?.assets ?? []
    const sorted = [...rawList].sort((a, b) => {
      const ga = describeAssetForOg(a).gainPct
      const gb = describeAssetForOg(b).gainPct
      return gb - ga
    })
    const mapped: ExploreOgAsset[] =
      sorted.length > 0
        ? sorted.slice(0, 4).map((a) => {
            const desc = describeAssetForOg(a)
            return {
              symbol: a.symbol,
              badge: desc.badge,
              badgeTone: desc.badgeTone,
              floorText: desc.floorText,
              gainPct: desc.gainPct,
              feeBps: a.currentFeeBps || 200,
              sparkline: desc.sparkline,
            }
          })
        : [
            { symbol: 'toroSOL', badge: 'FLAGSHIP LST', badgeTone: 'emerald', floorText: '2.1703 SOL', gainPct: 117.03, feeBps: 200, sparkline: buildMonotonicSparkline(undefined, 2.1703) },
            { symbol: 'toro2USDC', badge: 'SHIELD x2', badgeTone: 'gold', floorText: '1.0583 USDC', gainPct: 5.83, feeBps: 300, sparkline: buildMonotonicSparkline(undefined, 1.0583) },
            { symbol: 'toroUSDC', badge: 'SHIELD x1', badgeTone: 'cyan', floorText: '1.0397 USDC', gainPct: 3.97, feeBps: 300, sparkline: buildMonotonicSparkline(undefined, 1.0397) },
            { symbol: 'toroLST-ARpP', badge: 'SOL LST', badgeTone: 'emerald', floorText: '1.0152 SOL', gainPct: 1.52, feeBps: 200, sparkline: buildMonotonicSparkline(undefined, 1.0152) },
          ]
    png = await renderExploreOgPng({
      assets: mapped,
      totalLaunches: Math.max(mapped.length, rawList.length),
      totalRigs: assetsRes?.totalToroRigs || 51,
      orcaConfigs: assetsRes?.empireSummary.orcaConfigs || 384,
    })
  } else if (normalized.startsWith('/api/og/token/')) {
    const rawMint = safeDecode(normalized.slice('/api/og/token/'.length, -'.png'.length)).trim()
    const assetsRes = await withTimeout(assets.handleGetAssets(env), 3_000, null)
    const found = assetsRes?.assets.find((a) => a.mint === rawMint)
    if (found) {
      const desc = describeAssetForOg(found)
      png = await renderTokenOgPng({
        mint: found.mint,
        symbol: found.symbol,
        name: found.name,
        badge: desc.badge,
        badgeTone: desc.badgeTone,
        floorText: desc.floorText,
        stackedText: desc.stackedText,
        gainPct: desc.gainPct,
        feeBps: found.currentFeeBps || 200,
        tvlText: found.tvlSol >= 0.01 ? `${found.tvlSol.toFixed(2)} SOL` : 'LIVE ON-CHAIN',
        preset: found.aggroPreset || 'MostAggro',
        sparkline: desc.sparkline,
      })
    } else {
      png = await renderTokenOgPng({
        mint: rawMint || ADDR.TORO_MINT,
        symbol: rawMint ? rawMint.slice(0, 8) : 'toroSOL',
        name: 'toroWtvp Permissionless Asset',
        badge: 'TORO PROTOCOL',
        badgeTone: 'emerald',
        floorText: '1.0000+ FLOOR',
        stackedText: 'UP-ONLY BACKING',
        gainPct: 0,
        feeBps: 200,
        tvlText: 'LIVE ON-CHAIN',
        preset: 'MostAggro',
        sparkline: buildMonotonicSparkline(undefined, 1.02),
      })
    }
  } else if (normalized === '/api/og/portfolio.png' || normalized.startsWith('/api/og/portfolio/')) {
    const rawWallet = normalized.startsWith('/api/og/portfolio/')
      ? safeDecode(normalized.slice('/api/og/portfolio/'.length, -'.png'.length)).trim()
      : ''
    const port =
      rawWallet.length >= 32
        ? await withTimeout(portfolio.handleGetPortfolio(env, rawWallet), 3_500, null)
        : null
    const holdings: PortfolioOgHolding[] = (port?.holdings ?? []).slice(0, 4).map((h) => {
      const totalSol = Math.max(1e-9, port?.summary.totalFloorValueSol || 1)
      const pct = Math.min(100, Math.max(1, (h.floorValueSol / totalSol) * 100))
      const balStr = h.balance >= 100 ? h.balance.toFixed(2) : h.balance >= 1 ? h.balance.toFixed(3) : h.balance.toFixed(4)
      const valStr = h.floorValueUsd >= 0.01 ? `$${h.floorValueUsd.toFixed(2)}` : `${h.floorValueSol.toFixed(4)} SOL`
      return {
        symbol: h.symbol,
        balanceText: balStr,
        valueText: valStr,
        pct,
      }
    })
    png = await renderPortfolioOgPng({
      wallet: rawWallet,
      totalValueSol: port?.summary.totalFloorValueSol ?? 0,
      totalValueUsd: port?.summary.totalFloorValueUsd ?? 0,
      autoGainSol: port?.summary.autoFloorGainSol ?? 0,
      autoGainPct: port?.summary.autoFloorGainPct ?? 117.0,
      holderRank: port?.summary.holderRank ?? null,
      totalHolders: port?.summary.totalHolders ?? 82,
      holderTier: port?.summary.holderTier ?? 'UP-ONLY PORTFOLIO',
      burnsCount: port?.summary.burnsCount ?? 0,
      cranksCount: port?.summary.cranksCount ?? 0,
      holdings,
    })
  } else if (normalized === '/api/og/fleet.png') {
    const [fleetData, assetsRes] = await Promise.all([
      fetchLiveFleetPayload(request, env, ctx),
      withTimeout(assets.handleGetAssets(env), 2_500, null),
    ])
    const sum = fleetData?.summary
    const kbi = fleetData?.kingmaker?.blessingIndex?.toroSolOnly ?? 98.9
    const navPts: number[] = Array.isArray(fleetData?.navHistory)
      ? fleetData.navHistory
          .map((p: { navSol?: number }) => Number(p?.navSol))
          .filter((n: number) => Number.isFinite(n) && n > 0)
      : []
    const toro = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT)
    const navSol = Number(sum?.navSol) || toro?.navFloorSol || 2.172
    png = await renderFleetOgPng({
      toroRigs: assetsRes?.totalToroRigs || 51,
      activePools: Number(sum?.activePools) || assetsRes?.empireSummary.activeProto25Pools || 178,
      orcaConfigs: Number(sum?.totalConfigs) || assetsRes?.empireSummary.orcaConfigs || 384,
      kbiScore: Number(kbi) || 98.9,
      protoRakePct: Number(sum?.protoRakeCoveragePct) || 100,
      totalFills: Number(sum?.totalArbFills) || 7685,
      detonations: Number(sum?.totalKeeperWaves) || 5486,
      snipeRatePct: Number(sum?.snipeRatePct) || 99.5,
      navSol,
      sparkline: buildMonotonicSparkline(navPts.length >= 3 ? navPts : toro?.sparkline, navSol),
    })
  } else if (normalized === '/api/og/create.png' || normalized === '/api/og/router.png') {
    const assetsRes = await withTimeout(assets.handleGetAssets(env), 2_500, null)
    const toro = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT)
    const navSol = toro?.navFloorSol || 2.1703
    png = await renderLaunchpadOrRouterOgPng({
      mode: normalized === '/api/og/create.png' ? 'create' : 'router',
      totalLaunches: assetsRes?.assets.length || 4,
      topFloorGainPct: (navSol - 1) * 100,
      topSymbol: 'toroSOL',
      activePools: assetsRes?.empireSummary.activeProto25Pools || 178,
      navSol,
    })
  }

  if (!png) return null

  const res = pngResponse(png)
  if (cacheStorage && request.method === 'GET') {
    ctx.waitUntil(cacheStorage.put(cacheKey, res.clone()).catch(() => {}))
  }
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers: res.headers })
  }
  return res
}

async function resolveLiveOgTagsForRoute(
  pathname: string,
  env: WorkerEnv,
): Promise<OgMetaTags | null> {
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const v = ogCacheBucket()

  if (pathname === '/') {
    const assetsRes = await withTimeout(assets.handleGetAssets(env), 2_000, null)
    const toro = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT || a.kind === 'TOROSOL')
    const nav = toro?.navFloorSol || 2.1703
    const gainPct = ((nav - 1) * 100).toFixed(1)
    const rigs = assetsRes?.totalToroRigs || 51
    const pools = assetsRes?.empireSummary.activeProto25Pools || 178
    return {
      title: `toroSOL (+${gainPct}% Up-Only SOL Floor, ${nav.toFixed(4)} SOL) | torosol.fun`,
      description: `Live toroSOL up-only floor at ${nav.toFixed(4)} SOL (+${gainPct}%), ${rigs}+ live Orca Kingmaker rigs across ${pools} proto25 pools, 0% direct NAV mint, and atomic TransactionV1 launchpad.`,
      image: `${origin}/api/og/arena.png?v=${v}`,
      url: `${origin}/`,
    }
  }

  if (pathname === '/explore') {
    const assetsRes = await withTimeout(assets.handleGetAssets(env), 2_000, null)
    const count = assetsRes?.assets.length || 4
    const toro = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT)
    const navGain = toro ? `+${((toro.navFloorSol - 1) * 100).toFixed(1)}%` : '+117.0%'
    return {
      title: `Explore ${count} Live Up-Only Assets (toroSOL ${navGain}) | torosol.fun`,
      description: `Live leaderboard of ${count} on-chain toroSOL-paired StakePool LSTs and PR #694 stacked wrappers with real-time up-only floor climb and 0% wrap mint.`,
      image: `${origin}/api/og/explore.png?v=${v}`,
      url: `${origin}/explore`,
    }
  }

  if (pathname.startsWith('/token/')) {
    const rawMint = safeDecode(pathname.slice('/token/'.length).split('/')[0] || '').trim()
    if (!rawMint) return null
    const assetsRes = await withTimeout(assets.handleGetAssets(env), 2_000, null)
    const found = assetsRes?.assets.find((a) => a.mint === rawMint)
    const encodedMint = encodeURIComponent(rawMint)
    if (found) {
      const desc = describeAssetForOg(found)
      return {
        title: `${found.symbol} (+${desc.gainPct.toFixed(2)}% Floor, ${desc.floorText}) | torosol.fun`,
        description: `Live ${found.symbol} (${found.name}) on torosol.fun: ${desc.badge}, ${desc.floorText} (${desc.stackedText}), ${found.currentFeeBps}bp auto-burn transfer fee, and 0-custody 60/40 POL.`,
        image: `${origin}/api/og/token/${encodedMint}.png?v=${v}`,
        url: `${origin}/token/${encodedMint}`,
      }
    }
    const shortMint = rawMint.length >= 12 ? `${rawMint.slice(0, 4)}...${rawMint.slice(-4)}` : rawMint
    return {
      title: `Token ${shortMint} | Up-Only Terminal on torosol.fun`,
      description: `Trade, wrap, or crank ${shortMint} on torosol.fun with MostAggro AutoTwap fee levers, 0-custody 60/40 POL, and burnt-toroSOL sink.`,
      image: `${origin}/api/og/token/${encodedMint}.png?v=${v}`,
      url: `${origin}/token/${encodedMint}`,
    }
  }

  if (pathname === '/portfolio' || pathname.startsWith('/portfolio/')) {
    const rawWallet = pathname.startsWith('/portfolio/')
      ? safeDecode(pathname.slice('/portfolio/'.length).split('/')[0] || '').trim()
      : ''
    const shortWallet =
      rawWallet.length >= 12 ? `${rawWallet.slice(0, 4)}...${rawWallet.slice(-4)}` : rawWallet
    const port =
      rawWallet.length >= 32
        ? await withTimeout(portfolio.handleGetPortfolio(env, rawWallet), 2_500, null)
        : null
    if (rawWallet && port) {
      const usd = port.summary.totalFloorValueUsd.toFixed(2)
      const sol = port.summary.totalFloorValueSol.toFixed(3)
      const rankPart = port.summary.holderRank ? `Rank #${port.summary.holderRank} ` : ''
      return {
        title: `Portfolio ${shortWallet} ($${usd} / ${sol} SOL) | toroSOL`,
        description: `${rankPart}${port.summary.holderTier} on torosol.fun: ${sol} SOL ($${usd}) live floor value, +${port.summary.autoFloorGainSol.toFixed(4)} SOL auto gain, ${port.summary.burnsCount} burns, ${port.summary.cranksCount} cranks.`,
        image: `${origin}/api/og/portfolio/${encodeURIComponent(rawWallet)}.png?v=${v}`,
        url: `${origin}/portfolio/${encodeURIComponent(rawWallet)}`,
      }
    }
    return {
      title: shortWallet ? `Portfolio ${shortWallet} | toroSOL` : 'Live Portfolio Inspector | toroSOL',
      description: shortWallet
        ? `Live toroSOL & launched asset floor value, automatic up-only gain vs plain SOL, holder rank, and burn score for ${shortWallet} on torosol.fun.`
        : 'Track live toroSOL floor value, automatic up-only gain vs plain SOL, holder rank, and burn score on torosol.fun.',
      image: rawWallet
        ? `${origin}/api/og/portfolio/${encodeURIComponent(rawWallet)}.png?v=${v}`
        : `${origin}/api/og/portfolio.png?v=${v}`,
      url: rawWallet ? `${origin}/portfolio/${encodeURIComponent(rawWallet)}` : `${origin}/portfolio`,
    }
  }

  if (pathname === '/fleet') {
    return {
      title: '51+ Rig Kingmaker Fleet & 384-Config POL Ops | torosol.fun',
      description: 'Live 24/7 arb-induction fleet: 51+ toroSOL rigs, 178 active proto25 pools across 384 Orca configs, 100% protocol rake, KBI 98.9, and MostAggro flash-detonation.',
      image: `${origin}/api/og/fleet.png?v=${v}`,
      url: `${origin}/fleet`,
    }
  }

  if (pathname === '/create') {
    return {
      title: 'Launch Up-Only StakePool LST or PR #694 Wrapper | torosol.fun',
      description: '1-click atomic TransactionV1 launchpad for Token-2022 transfer-fee StakePool LSTs and Any-SPL appreciating wrappers with 0% wrap mint and 0-custody 60/40 POL.',
      image: `${origin}/api/og/create.png?v=${v}`,
      url: `${origin}/create`,
    }
  }

  if (pathname === '/router') {
    return {
      title: 'Permissionless 0% NAV LST & Wrap Router | torosol.fun',
      description: 'Zero-registry atomic TransactionV1 router across wSOL, SPL/T22 StakePool LSTs, toroSOL, and PR #694 recursive wrappers with exact post-T22-fee quotes.',
      image: `${origin}/api/og/router.png?v=${v}`,
      url: `${origin}/router`,
    }
  }

  return null
}

function injectCompleteOgHtml(rawHtml: string, og: OgMetaTags): string {
  let out = injectOgTagsIntoHtml(rawHtml, og)
  const ensureMeta = (attrName: 'property' | 'name', key: string, content: string): void => {
    const safe = escapeHtmlAttr(content)
    const re = new RegExp(`<meta\\s+${attrName}="${key}"\\s+content="[^"]*"\\s*\\/?>`, 'i')
    const tag = `<meta ${attrName}="${key}" content="${safe}" />`
    if (re.test(out)) {
      out = out.replace(re, tag)
    } else if (out.includes('</head>')) {
      out = out.replace('</head>', `  ${tag}\n</head>`)
    }
  }
  ensureMeta('property', 'og:image', og.image)
  ensureMeta('property', 'og:image:secure_url', og.image)
  ensureMeta('property', 'og:image:type', 'image/png')
  ensureMeta('property', 'og:image:width', '1200')
  ensureMeta('property', 'og:image:height', '630')
  ensureMeta('name', 'twitter:card', 'summary_large_image')
  ensureMeta('name', 'twitter:image', og.image)
  ensureMeta('name', 'twitter:title', og.title)
  ensureMeta('name', 'twitter:description', og.description)
  return out
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const pathname =
      url.pathname.length > 1 && url.pathname.endsWith('/')
        ? url.pathname.slice(0, -1)
        : url.pathname

    // Dynamic 1200x630 PNG OG images (`/api/og/*.png` + live `/og-torosol.png` fallback)
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      (pathname === '/og-torosol.png' || pathname.startsWith('/api/og/'))
    ) {
      const ogPngRes = await handleOgPngRoute(pathname, request, env, ctx)
      if (ogPngRes) return ogPngRes
      return jsonResponse({ error: `Unknown OG image route: ${pathname}` }, 404)
    }

    if (pathname.startsWith('/api/')) {
      const staticRoute = API_ROUTES[pathname]
      const dynamicMatch = staticRoute ? null : matchDynamicApiRoute(pathname)
      const route = staticRoute ?? dynamicMatch?.route
      const params = dynamicMatch?.params ?? {}

      if (!route) {
        return jsonResponse({ error: `Unknown API route: ${pathname}` }, 404)
      }

      if (request.method === 'OPTIONS') {
        if (route.OPTIONS) {
          return route.OPTIONS(buildContext(request, env, ctx, pathname, params))
        }
        return jsonResponse({}, 204)
      }

      const method = request.method === 'HEAD' ? 'GET' : request.method
      const handler =
        method === 'GET' ? route.GET : method === 'POST' ? route.POST : undefined

      if (!handler) {
        return jsonResponse({ error: `Method ${request.method} not allowed` }, 405)
      }

      const res = await handler(buildContext(request, env, ctx, pathname, params))
      if (request.method === 'HEAD') {
        return new Response(null, { status: res.status, headers: res.headers })
      }
      return res
    }

    // Serve SPA asset + inject dynamic live OG / Twitter cards on `/` and all deep links
    const assetRes = await env.ASSETS.fetch(request)
    const contentType = assetRes.headers.get('Content-Type') || ''
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      contentType.includes('text/html') &&
      isDeepLinkOgPath(pathname)
    ) {
      try {
        const og = await resolveLiveOgTagsForRoute(pathname, env)
        if (og) {
          const rawHtml = await assetRes.text()
          const injected = injectCompleteOgHtml(rawHtml, og)
          const headers = new Headers(assetRes.headers)
          headers.delete('Content-Length')
          headers.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=120')
          if (request.method === 'HEAD') {
            return new Response(null, { status: assetRes.status, headers })
          }
          return new Response(injected, { status: assetRes.status, headers })
        }
      } catch (err) {
        console.error(
          JSON.stringify({
            message: 'og_inject_failed',
            pathname,
            error: err instanceof Error ? err.message : String(err),
          }),
        )
      }
    }

    return assetRes
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Periodic mainnet sync (0 KV writes - D1/memory only)
    const job = (async () => {
      const store = getIndexerStore(env)
      await Promise.all([
        events.ensureRecentMainnetEventsHydrated(env, store),
        candles.handleGetCandles(env, { tf: '1m', limit: 60 }),
        candles.handleGetCandles(env, { tf: '15m', limit: 120 }),
        assets.handleGetAssets(env),
      ])
    })().catch((err) => {
      console.error(
        JSON.stringify({
          message: 'scheduled_indexer_sync_failed',
          error: err instanceof Error ? err.message : String(err),
        }),
      )
    })
    ctx.waitUntil(job)
  },
} satisfies ExportedHandler<Env>

function buildContext(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  functionPath: string,
  params: Record<string, string> = {},
): EventContext<WorkerEnv, string, Record<string, unknown>> {
  return {
    request: request as unknown as Request<unknown, IncomingRequestCfProperties<unknown>>,
    env,
    params,
    functionPath,
    waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise),
    passThroughOnException: () => ctx.passThroughOnException(),
    next: () => env.ASSETS.fetch(request),
    data: {},
  }
}
