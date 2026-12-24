import { syncPoolTrades, fetchPoolVolume24h } from '../functions/api/_poolTrades'
import { feePct, byKnownDesc, derive, finiteOrNull, show } from './lib/nullable'
import { blenderStream } from '../functions/api/_blenderStream'
import { ALLOWED_TORO_FUNNEL_KEYS, getToroFunnelSnapshot } from '../functions/api/_funnel'
import { ADDR, base64ToBytes, jsonResponse, parseStakePool, parseMintT22, rpcCall, type WorkerEnv } from '../functions/api/_shared'
import { escapeHtmlAttr, injectOgTagsIntoHtml, type OgMetaTags } from '../functions/api/_ogInject'
import {
  getIndexerStore,
  type StoredCandle,
  type StoredProtocolEvent,
} from '../functions/api/_indexerStore'
import {
  fetchLiveToroSpotAndNav,
  rollupTickAcrossAllTimeframes,
} from '../functions/api/_candlesEngine'
import { discoverLiveToroProtocolAssets } from '../functions/api/_protocolDiscovery'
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
import { blenderScenario } from '../functions/api/_blenderScenario'
import * as assets from '../functions/api/assets'
import * as blenderApi from '../functions/api/blender'
import * as bounties from '../functions/api/bounties'
import * as candles from '../functions/api/candles'
import * as events from '../functions/api/events'
import * as fleet from '../functions/api/fleet'
import * as fleetIngest from '../functions/api/fleet-ingest'
import * as imgRoute from '../functions/api/img/[hash]'
import * as lpPools from '../functions/api/lp-pools'
import * as lpPositions from '../functions/api/lp-positions'
import * as metaRoute from '../functions/api/meta/[hash]'
import * as metadataUpload from '../functions/api/metadata/upload'
import * as mintInfo from '../functions/api/mint-info'
import * as portfolio from '../functions/api/portfolio'
import * as prepareBurn from '../functions/api/prepare-burn'
import * as prepareCrank from '../functions/api/prepare-crank'
import * as prepareCreate from '../functions/api/prepare-create'
import * as prepareCreatorAction from '../functions/api/prepare-creator-action'
import * as prepareLp from '../functions/api/prepare-lp'
import * as prepareMint from '../functions/api/prepare-mint'
import * as prepareRoute from '../functions/api/prepare-route'
import * as referrals from '../functions/api/referrals'
import * as prepareWrapTrade from '../functions/api/prepare-wrap-trade'
import * as rpcProxy from '../functions/api/rpc'
import * as rpcHealth from '../functions/api/rpc-health'
import * as sendTx from '../functions/api/send-tx'
import * as state from '../functions/api/state'
import * as stream from '../functions/api/stream'
import * as tokenMeta from '../functions/api/token-meta'
import { handleGetImgProxy, handleGetTokenIcon } from '../functions/api/token-icon'
import * as tx from '../functions/api/tx'
import * as walletBalance from '../functions/api/wallet-balance'
import * as webhookHelius from '../functions/api/webhook/helius'
import * as wrapAnnounce from '../functions/api/wrap-announce'
import * as wrapStream from '../functions/api/wrap-stream'
import * as ws from '../functions/api/ws'
import {
  handleActionsCrank,
  handleActionsJson,
  handleActionsLaunch,
  handleActionsMint,
  handleActionsSwap,
  handleActionsWrapLaunch,
  handleActionsWrapTrade,
  renderBlinkSquareIconPng,
} from '../functions/api/_actions'
import {
  handleActionsBlenderDeposit,
  handleActionsBlenderHedge,
  handleActionsBlenderLong,
  handleActionsBlenderShort,
} from '../functions/api/_blenderActions'
import {
  handleLlmsRoute,
  handleOpenApiRoute,
  handleRobotsRoute,
  handleSitemapRoute,
} from '../functions/api/agentDiscovery'
import {
  handleA2aEndpoint,
  handleMcpEndpoint,
  handleMcpServerCardRoute,
  handleWellKnownDiscovery,
  handleWellKnownMcp,
} from '../functions/api/mcp'
import {
  handleGetOgSvg,
  handleGetX402Games,
  handlePostX402Game,
  handlePostX402WrapLaunch,
  handlePostX402WrapTrade,
  warmX402GamesCache,
  type ToroGameSlug,
} from '../functions/api/x402-games'
import { applyWaresHeadersToResponse, buildWaresHeaders, getHolosolWares } from '../functions/api/_x402'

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
  '/api/referrals': { GET: referrals.onRequestGet },
  '/api/prepare-mint': { POST: prepareMint.onRequestPost, OPTIONS: prepareMint.onRequestOptions },
  '/api/prepare-burn': {
    GET: prepareBurn.onRequestGet,
    POST: prepareBurn.onRequestPost,
    OPTIONS: prepareBurn.onRequestOptions,
  },
  '/api/prepare-create': { POST: prepareCreate.onRequestPost, OPTIONS: prepareCreate.onRequestOptions },
  '/api/prepare-wrap-trade': { POST: prepareWrapTrade.onRequestPost, OPTIONS: prepareWrapTrade.onRequestOptions },
  '/api/wrap-announce': { POST: wrapAnnounce.onRequestPost, OPTIONS: wrapAnnounce.onRequestOptions },
  '/api/wrap-stream': { GET: wrapStream.onRequestGet, OPTIONS: wrapStream.onRequestOptions },
  '/api/prepare-crank': { POST: prepareCrank.onRequestPost, OPTIONS: prepareCrank.onRequestOptions },
  '/api/prepare-creator-action': {
    POST: prepareCreatorAction.onRequestPost,
    OPTIONS: prepareCreatorAction.onRequestOptions,
  },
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
  '/api/mint-info': { GET: mintInfo.onRequestGet, OPTIONS: mintInfo.onRequestOptions },
  '/api/token-meta': { GET: tokenMeta.onRequestGet, OPTIONS: tokenMeta.onRequestOptions },
  '/api/img-proxy': {
    GET: ({ request, env }) => handleGetImgProxy(request, env as Env),
    OPTIONS: ({ request, env }) => handleGetImgProxy(request, env as Env),
  },
  '/api/bounties': { GET: bounties.onRequestGet, OPTIONS: bounties.onRequestOptions },
  '/api/portfolio': { GET: portfolio.onRequestGet, OPTIONS: portfolio.onRequestOptions },
  '/api/stream': { GET: stream.onRequestGet, OPTIONS: stream.onRequestOptions },
  '/api/webhook/helius': { POST: webhookHelius.onRequestPost, OPTIONS: webhookHelius.onRequestOptions },
  '/api/metadata/upload': { POST: metadataUpload.onRequestPost, OPTIONS: metadataUpload.onRequestOptions },
  '/api/blender/discover': { GET: blenderApi.onRequestGetDiscover, OPTIONS: blenderApi.onRequestOptions },
  '/api/blender/vault': { GET: blenderApi.onRequestGetVault, OPTIONS: blenderApi.onRequestOptions },
  '/api/blender/prepare-tx': { POST: blenderApi.onRequestPostPrepareTx, OPTIONS: blenderApi.onRequestOptions },
  '/api/rpc': { POST: rpcProxy.onRequestPost, OPTIONS: rpcProxy.onRequestOptions },
  '/api/rpc/health': { GET: rpcHealth.onRequestGet, OPTIONS: rpcHealth.onRequestOptions },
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

          CREATE TABLE IF NOT EXISTS do_hosted_media (
            hash TEXT PRIMARY KEY,
            content_type TEXT NOT NULL,
            bytes INTEGER NOT NULL,
            data BLOB NOT NULL,
            created_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS do_hosted_metadata (
            hash TEXT PRIMARY KEY,
            image_hash TEXT NOT NULL,
            mint TEXT NOT NULL,
            name TEXT NOT NULL,
            symbol TEXT NOT NULL,
            kind TEXT NOT NULL,
            aggro_preset TEXT NOT NULL,
            raw_json TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_do_meta_mint ON do_hosted_metadata (mint);

          CREATE TABLE IF NOT EXISTS do_discovered_pdas (
            pubkey TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS do_fleet_snapshot (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            updated_at TEXT NOT NULL,
            payload TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS do_alarm_meta (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            last_alarm_at TEXT NOT NULL,
            last_activity_at TEXT NOT NULL,
            last_nav_sol REAL NOT NULL,
            alarm_runs INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS do_x402_ip_trials (
            ip_hash TEXT PRIMARY KEY,
            used INTEGER NOT NULL,
            reset_at_ms INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS do_x402_wrap_rebuilds (
            token TEXT PRIMARY KEY,
            fingerprint TEXT NOT NULL,
            uses_remaining INTEGER NOT NULL,
            expires_at_ms INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS do_wrap_events (
            id TEXT PRIMARY KEY,
            ts_ms INTEGER NOT NULL,
            kind TEXT NOT NULL,
            payload TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_do_wrap_events_ts ON do_wrap_events (ts_ms DESC);

          CREATE TABLE IF NOT EXISTS do_token_meta (
            mint TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            updated_at_ms INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS do_funnel_counters_v2 (
            k TEXT PRIMARY KEY,
            v INTEGER NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS do_funnel_meta_v2 (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            started_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `)
      } catch {
        // Non-SQLite DO fallback gracefully tolerated
      }
    })
  }

  private async touchActivityAndEnsureAlarm(nowMs = Date.now()): Promise<void> {
    const nowIso = new Date(nowMs).toISOString()
    try {
      const existing = this.state.storage.sql
        .exec<{ last_alarm_at: string; last_nav_sol: number; alarm_runs: number }>(
          'SELECT last_alarm_at, last_nav_sol, alarm_runs FROM do_alarm_meta WHERE id = 1 LIMIT 1',
        )
        .toArray()[0]
      this.state.storage.sql.exec(
        `INSERT OR REPLACE INTO do_alarm_meta (id, last_alarm_at, last_activity_at, last_nav_sol, alarm_runs)
         VALUES (1, ?1, ?2, ?3, ?4)`,
        existing?.last_alarm_at || '',
        nowIso,
        Number(existing?.last_nav_sol ?? 0),
        Number(existing?.alarm_runs ?? 0),
      )
    } catch {}

    try {
      const storageAny = this.state.storage as DurableObjectStorage & {
        getAlarm?: () => Promise<number | null>
        setAlarm?: (scheduledTime: number | Date) => Promise<void>
      }
      if (typeof storageAny.setAlarm === 'function') {
        const cur = typeof storageAny.getAlarm === 'function' ? await storageAny.getAlarm() : null
        if (!cur || cur < nowMs) {
          await storageAny.setAlarm(nowMs + 120_000)
        }
      }
    } catch {}
  }

  private async runAlarmRefresh(): Promise<{
    ok: boolean
    navSol: number | null
    spotSol: number | null
    discoveredAssets: number
    clientsNotified: number
    alarmRuns: number
  }> {
    const nowMs = Date.now()
    const nowSec = Math.floor(nowMs / 1000)
    const nowIso = new Date(nowMs).toISOString()
    let navSol: number | null = null
    let spotSol: number | null = null
    let discoveredAssets = 0
    let clientsNotified = 0

    let prevNavSol = 0
    let prevAlarmRuns = 0
    try {
      const prevMeta = this.state.storage.sql
        .exec<{ last_nav_sol: number; alarm_runs: number }>(
          'SELECT last_nav_sol, alarm_runs FROM do_alarm_meta WHERE id = 1 LIMIT 1',
        )
        .toArray()[0]
      prevNavSol = Number(prevMeta?.last_nav_sol ?? 0)
      prevAlarmRuns = Number(prevMeta?.alarm_runs ?? 0)
    } catch {}

    try {
      const store = getIndexerStore(this.env)
      const snap = await fetchLiveToroSpotAndNav(this.env)
      navSol = snap.navSol
      spotSol = snap.spotSol
      // No tick without a real read of both NAV and spot.
      const rolled =
        navSol !== null && spotSol !== null
          ? rollupTickAcrossAllTimeframes({
              mint: ADDR.TORO_MINT,
              blockTime: nowSec,
              spotSol,
              navFloorSol: navSol,
              volSol: 0,
              volUsd: 0,
            })
          : []
      // Conserve D1 daily write quota: write alarm candles on NAV movement (> 1e-5) or every 5th alarm
      const shouldPersistCandles = (navSol !== null && Math.abs(navSol - prevNavSol) > 1e-5) || prevAlarmRuns % 5 === 0
      if (rolled.length > 0 && shouldPersistCandles) {
        await store.upsertCandles(rolled)
      }
      // Run full protocol GPA discovery only every 5th alarm (~10-25 min) to conserve Helius RPC credits
      if (prevAlarmRuns % 5 === 0) {
        const disc = await discoverLiveToroProtocolAssets(this.env, store, snap.solUsd).catch(() => null)
        discoveredAssets = disc?.discoveredCount ?? 0
      }

      const sockets = this.state.getWebSockets()
      for (const sock of sockets) {
        try {
          sock.send(
            JSON.stringify({
              event: 'heartbeat',
              data: { ts: nowMs, navSol, spotSol, discoveredAssets },
            }),
          )
          clientsNotified += 1
        } catch {}
      }
    } catch {}

    let alarmRuns = 1
    let lastActivityMs = nowMs
    try {
      const prev = this.state.storage.sql
        .exec<{ last_activity_at: string; alarm_runs: number }>(
          'SELECT last_activity_at, alarm_runs FROM do_alarm_meta WHERE id = 1 LIMIT 1',
        )
        .toArray()[0]
      alarmRuns = Number(prev?.alarm_runs ?? 0) + 1
      if (prev?.last_activity_at) {
        const parsed = Date.parse(prev.last_activity_at)
        if (Number.isFinite(parsed)) lastActivityMs = parsed
      }
      this.state.storage.sql.exec(
        `INSERT OR REPLACE INTO do_alarm_meta (id, last_alarm_at, last_activity_at, last_nav_sol, alarm_runs)
         VALUES (1, ?1, ?2, ?3, ?4)`,
        nowIso,
        new Date(lastActivityMs).toISOString(),
        navSol ?? prevNavSol, // keep the last measured NAV when this read failed
        alarmRuns,
      )
    } catch {}

    // Re-arm alarm (120s while WS sockets are connected, 300s while recently active within 10m)
    try {
      const hasSockets = this.state.getWebSockets().length > 0
      const recentlyActive = nowMs - lastActivityMs < 10 * 60_000
      const storageAny = this.state.storage as DurableObjectStorage & {
        setAlarm?: (scheduledTime: number | Date) => Promise<void>
      }
      if ((hasSockets || recentlyActive) && typeof storageAny.setAlarm === 'function') {
        await storageAny.setAlarm(nowMs + (hasSockets ? 120_000 : 300_000))
      }
    } catch {}

    return { ok: true, navSol, spotSol, discoveredAssets, clientsNotified, alarmRuns }
  }

  async alarm(): Promise<void> {
    await this.runAlarmRefresh()
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    // WebSocket Hibernation fanout for live terminal streams
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair()
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket]
      this.state.acceptWebSocket(server)
      void this.touchActivityAndEnsureAlarm()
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

    // Durable media binary storage (5M free SQLite writes/day; immune to D1 100k cap!)
    if (url.pathname.startsWith('/internal/media/')) {
      const hash = url.pathname.slice('/internal/media/'.length).toLowerCase()
      if (!/^[a-f0-9]{64}$/.test(hash)) {
        return jsonResponse({ error: 'Invalid media hash' }, 400)
      }
      if (request.method === 'PUT') {
        const contentType = request.headers.get('X-Content-Type') || 'application/octet-stream'
        const createdAt = request.headers.get('X-Created-At') || new Date().toISOString()
        const rawBuf = new Uint8Array(await request.arrayBuffer())
        if (rawBuf.byteLength === 0 || rawBuf.byteLength > 1_572_864) {
          return jsonResponse({ error: 'Invalid media byte length' }, 400)
        }
        try {
          this.state.storage.sql.exec(
            `INSERT OR IGNORE INTO do_hosted_media (hash, content_type, bytes, data, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)`,
            hash,
            contentType,
            rawBuf.byteLength,
            rawBuf,
            createdAt,
          )
          return jsonResponse({ ok: true, hash, bytes: rawBuf.byteLength, storage: 'do' }, 200)
        } catch (err) {
          return jsonResponse({ error: err instanceof Error ? err.message : 'DO media write failed' }, 500)
        }
      }
      if (request.method === 'GET') {
        try {
          const rows = this.state.storage.sql
            .exec<{ hash: string; content_type: string; bytes: number; data: ArrayBuffer; created_at: string }>(
              'SELECT hash, content_type, bytes, data, created_at FROM do_hosted_media WHERE hash = ?1 LIMIT 1',
              hash,
            )
            .toArray()
          const row = rows[0]
          if (!row || !row.data) return jsonResponse({ error: 'Not found' }, 404)
          const rawData = row.data as ArrayBuffer | Uint8Array
          const raw = rawData instanceof Uint8Array ? rawData : new Uint8Array(rawData)
          return new Response(new Uint8Array(raw), {
            status: 200,
            headers: {
              'Content-Type': row.content_type,
              'X-Created-At': row.created_at,
              'X-Storage': 'do',
            },
          })
        } catch {
          return jsonResponse({ error: 'DO media read failed' }, 500)
        }
      }
      return jsonResponse({ error: 'Method not allowed' }, 405)
    }

    // Durable metadata JSON storage by content hash
    if (url.pathname.startsWith('/internal/meta/')) {
      const hash = url.pathname.slice('/internal/meta/'.length).toLowerCase()
      if (!/^[a-f0-9]{64}$/.test(hash)) {
        return jsonResponse({ error: 'Invalid metadata hash' }, 400)
      }
      if (request.method === 'PUT') {
        const body = (await request.json().catch(() => null)) as {
          imageHash?: string
          mint?: string
          name?: string
          symbol?: string
          kind?: string
          aggroPreset?: string
          rawJson?: string
          createdAt?: string
        } | null
        if (!body || typeof body.rawJson !== 'string') {
          return jsonResponse({ error: 'Missing rawJson' }, 400)
        }
        try {
          this.state.storage.sql.exec(
            `INSERT OR REPLACE INTO do_hosted_metadata
             (hash, image_hash, mint, name, symbol, kind, aggro_preset, raw_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
            hash,
            String(body.imageHash || ''),
            String(body.mint || ''),
            String(body.name || ''),
            String(body.symbol || ''),
            String(body.kind || 'lst'),
            String(body.aggroPreset || 'most-aggro'),
            body.rawJson,
            String(body.createdAt || new Date().toISOString()),
          )
          return jsonResponse({ ok: true, hash, storage: 'do' }, 200)
        } catch (err) {
          return jsonResponse({ error: err instanceof Error ? err.message : 'DO meta write failed' }, 500)
        }
      }
      if (request.method === 'GET') {
        try {
          const rows = this.state.storage.sql
            .exec<Record<string, SqlStorageValue>>(
              'SELECT hash, image_hash, mint, name, symbol, kind, aggro_preset, raw_json, created_at FROM do_hosted_metadata WHERE hash = ?1 LIMIT 1',
              hash,
            )
            .toArray()
          const row = rows[0]
          if (!row) return jsonResponse({ error: 'Not found' }, 404)
          return jsonResponse(row, 200)
        } catch {
          return jsonResponse({ error: 'DO meta read failed' }, 500)
        }
      }
      return jsonResponse({ error: 'Method not allowed' }, 405)
    }

    // Durable metadata lookup by Solana mint pubkey
    if (url.pathname.startsWith('/internal/meta-by-mint/') && request.method === 'GET') {
      const mint = decodeURIComponent(url.pathname.slice('/internal/meta-by-mint/'.length)).trim()
      if (!mint) return jsonResponse({ error: 'Missing mint' }, 400)
      try {
        const rows = this.state.storage.sql
          .exec<Record<string, SqlStorageValue>>(
            'SELECT hash, image_hash, mint, name, symbol, kind, aggro_preset, raw_json, created_at FROM do_hosted_metadata WHERE mint = ?1 ORDER BY created_at DESC LIMIT 1',
            mint,
          )
          .toArray()
        const row = rows[0]
        if (!row) return jsonResponse({ error: 'Not found' }, 404)
        return jsonResponse(row, 200)
      } catch {
        return jsonResponse({ error: 'DO meta-by-mint read failed' }, 500)
      }
    }

    // Dynamic on-chain 62c8kgj1 PDA cache (replaces static PDA tables for RPC-429 fallback)
    if (url.pathname === '/internal/pdas') {
      if (request.method === 'POST') {
        const body = (await request.json().catch(() => null)) as {
          pdas?: Array<{ pubkey?: string; kind?: string }>
        } | null
        const items = Array.isArray(body?.pdas) ? body!.pdas : []
        const nowIso = new Date().toISOString()
        let saved = 0
        try {
          for (const item of items) {
            const pk = typeof item?.pubkey === 'string' ? item.pubkey.trim() : ''
            const kind = typeof item?.kind === 'string' ? item.kind.trim() : 'unknown'
            if (pk.length >= 32 && pk.length <= 48) {
              this.state.storage.sql.exec(
                `INSERT OR REPLACE INTO do_discovered_pdas (pubkey, kind, updated_at)
                 VALUES (?1, ?2, ?3)`,
                pk,
                kind,
                nowIso,
              )
              saved += 1
            }
          }
          return jsonResponse({ ok: true, saved }, 200)
        } catch (err) {
          return jsonResponse({ error: err instanceof Error ? err.message : 'DO pdas write failed' }, 500)
        }
      }
      if (request.method === 'GET') {
        try {
          const rows = this.state.storage.sql
            .exec<{ pubkey: string; kind: string }>(
              'SELECT pubkey, kind FROM do_discovered_pdas ORDER BY updated_at DESC LIMIT 256',
            )
            .toArray()
          return jsonResponse({ pdas: rows.map((r) => r.pubkey), items: rows }, 200)
        } catch {
          return jsonResponse({ pdas: [], items: [] }, 200)
        }
      }
      return jsonResponse({ error: 'Method not allowed' }, 405)
    }

    // Durable fleet telemetry snapshot in DO SQLite (5M free writes/day; immune to KV daily cap!)
    if (url.pathname === '/internal/fleet') {
      if (request.method === 'PUT') {
        const rawText = await request.text().catch(() => '')
        if (!rawText || rawText.length > 262_144) {
          return jsonResponse({ error: 'Invalid fleet payload size' }, 400)
        }
        const updatedAt = request.headers.get('X-Updated-At') || new Date().toISOString()
        try {
          this.state.storage.sql.exec(
            `INSERT OR REPLACE INTO do_fleet_snapshot (id, updated_at, payload)
             VALUES (1, ?1, ?2)`,
            updatedAt,
            rawText,
          )
          // Do NOT wake idle DO alarms on background fleet pushes (avoids 24/7 empty-room alarm churn!)
          return jsonResponse({ ok: true, updatedAt, bytes: rawText.length, storage: 'do' }, 200)
        } catch (err) {
          return jsonResponse({ error: err instanceof Error ? err.message : 'DO fleet write failed' }, 500)
        }
      }
      if (request.method === 'GET') {
        try {
          const row = this.state.storage.sql
            .exec<{ updated_at: string; payload: string }>(
              'SELECT updated_at, payload FROM do_fleet_snapshot WHERE id = 1 LIMIT 1',
            )
            .toArray()[0]
          if (!row?.payload) return jsonResponse({ error: 'Not found' }, 404)
          return new Response(row.payload, {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'X-Updated-At': row.updated_at,
              'X-Storage': 'do',
            },
          })
        } catch {
          return jsonResponse({ error: 'DO fleet read failed' }, 500)
        }
      }
      return jsonResponse({ error: 'Method not allowed' }, 405)
    }

    // Global atomic x402 first-contact trial counter in DO SQLite (5M free writes/day, 0 KV writes, hashed IP only)
    if (url.pathname === '/internal/x402-trial' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as {
        ipHash?: string
        limit?: number
        windowMs?: number
      } | null
      const ipHash = typeof body?.ipHash === 'string' ? body.ipHash.trim().toLowerCase() : ''
      if (!/^[a-f0-9]{16,64}$/.test(ipHash)) {
        return jsonResponse({ error: 'Invalid ipHash' }, 400)
      }
      const limit = Math.max(1, Math.min(20, Math.floor(Number(body?.limit ?? 3) || 3)))
      const windowMs = Math.max(60_000, Math.min(7 * 86_400_000, Math.floor(Number(body?.windowMs ?? 86_400_000) || 86_400_000)))
      const nowMs = Date.now()
      try {
        const cur = this.state.storage.sql
          .exec<{ used: number; reset_at_ms: number }>(
            'SELECT used, reset_at_ms FROM do_x402_ip_trials WHERE ip_hash = ?1 LIMIT 1',
            ipHash,
          )
          .toArray()[0]
        if (!cur || Number(cur.reset_at_ms) <= nowMs) {
          const resetAtMs = nowMs + windowMs
          this.state.storage.sql.exec(
            `INSERT OR REPLACE INTO do_x402_ip_trials (ip_hash, used, reset_at_ms) VALUES (?1, 1, ?2)`,
            ipHash,
            resetAtMs,
          )
          // Opportunistic prune of expired rows
          this.state.storage.sql.exec('DELETE FROM do_x402_ip_trials WHERE reset_at_ms <= ?1', nowMs)
          return jsonResponse({ allowed: true, used: 1, remaining: Math.max(0, limit - 1), resetAtMs }, 200)
        }
        const curUsed = Number(cur.used)
        if (curUsed >= limit) {
          return jsonResponse({ allowed: false, used: curUsed, remaining: 0, resetAtMs: Number(cur.reset_at_ms) }, 200)
        }
        const nextUsed = curUsed + 1
        this.state.storage.sql.exec(
          'UPDATE do_x402_ip_trials SET used = ?1 WHERE ip_hash = ?2',
          nextUsed,
          ipHash,
        )
        return jsonResponse(
          { allowed: true, used: nextUsed, remaining: Math.max(0, limit - nextUsed), resetAtMs: Number(cur.reset_at_ms) },
          200,
        )
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'DO trial check failed' }, 500)
      }
    }

    // Cumulative durable multi-rail funnel counters v2 (clean external baseline + staccInternal bucket, 0 KV writes, #1324 + #1334)
    if (url.pathname === '/internal/funnel-inc-v2' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as { key?: string; delta?: number } | null
      const key = typeof body?.key === 'string' ? body.key.trim() : ''
      if (!ALLOWED_TORO_FUNNEL_KEYS.has(key)) {
        return jsonResponse({ error: 'Invalid funnel key' }, 400)
      }
      const delta = Number.isFinite(body?.delta) && Number(body?.delta) > 0 ? Math.floor(Number(body?.delta)) : 1
      const nowIso = new Date().toISOString()
      try {
        this.state.storage.sql.exec(
          'INSERT OR IGNORE INTO do_funnel_meta_v2 (id, started_at, updated_at) VALUES (1, ?1, ?1)',
          nowIso,
        )
        this.state.storage.sql.exec(
          'UPDATE do_funnel_meta_v2 SET updated_at = ?1 WHERE id = 1',
          nowIso,
        )
        this.state.storage.sql.exec(
          `INSERT INTO do_funnel_counters_v2 (k, v, updated_at) VALUES (?1, ?2, ?3)
           ON CONFLICT(k) DO UPDATE SET v = v + excluded.v, updated_at = excluded.updated_at`,
          key,
          delta,
          nowIso,
        )
        if (key.startsWith('staccInternal.') && key !== 'staccInternal.total') {
          this.state.storage.sql.exec(
            `INSERT INTO do_funnel_counters_v2 (k, v, updated_at) VALUES ('staccInternal.total', ?1, ?2)
             ON CONFLICT(k) DO UPDATE SET v = v + excluded.v, updated_at = excluded.updated_at`,
            delta,
            nowIso,
          )
        }
        return jsonResponse({ ok: true, key, updatedAt: nowIso }, 200)
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'DO funnel inc failed' }, 500)
      }
    }

    if (url.pathname === '/internal/funnel-get-v2' && request.method === 'GET') {
      const nowIso = new Date().toISOString()
      try {
        this.state.storage.sql.exec(
          'INSERT OR IGNORE INTO do_funnel_meta_v2 (id, started_at, updated_at) VALUES (1, ?1, ?1)',
          nowIso,
        )
        const meta = this.state.storage.sql
          .exec<{ started_at: string; updated_at: string }>(
            'SELECT started_at, updated_at FROM do_funnel_meta_v2 WHERE id = 1 LIMIT 1',
          )
          .toArray()[0]
        const rows = this.state.storage.sql
          .exec<{ k: string; v: number }>('SELECT k, v FROM do_funnel_counters_v2')
          .toArray()
          .map((r) => ({ k: String(r.k), v: Number(r.v) || 0 }))
        return jsonResponse(
          {
            ok: true,
            startedAt: meta?.started_at || nowIso,
            updatedAt: meta?.updated_at || nowIso,
            rows,
          },
          200,
        )
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'DO funnel get failed' }, 500)
      }
    }

    // Free-rebuild grace window for /api/x402/wrap/{trade,launch} (120s TTL, max 2 rebuilds, 0 KV writes, #1183)
    if (url.pathname === '/internal/x402-rebuild-issue' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as {
        token?: string
        fingerprint?: string
        maxUses?: number
        ttlMs?: number
      } | null
      const token = typeof body?.token === 'string' ? body.token.trim() : ''
      const fingerprint = typeof body?.fingerprint === 'string' ? body.fingerprint.trim().toLowerCase() : ''
      if (!/^wr_[a-f0-9]{16,64}$/.test(token) || !/^[a-f0-9]{16,64}$/.test(fingerprint)) {
        return jsonResponse({ error: 'Invalid rebuild token or fingerprint' }, 400)
      }
      const maxUses = Math.max(1, Math.min(5, Math.floor(Number(body?.maxUses ?? 2) || 2)))
      const ttlMs = Math.max(15_000, Math.min(300_000, Math.floor(Number(body?.ttlMs ?? 120_000) || 120_000)))
      const nowMs = Date.now()
      const expiresAtMs = nowMs + ttlMs
      try {
        this.state.storage.sql.exec(
          `INSERT OR REPLACE INTO do_x402_wrap_rebuilds (token, fingerprint, uses_remaining, expires_at_ms) VALUES (?1, ?2, ?3, ?4)`,
          token,
          fingerprint,
          maxUses,
          expiresAtMs,
        )
        this.state.storage.sql.exec('DELETE FROM do_x402_wrap_rebuilds WHERE expires_at_ms <= ?1', nowMs)
        return jsonResponse({ ok: true, token, usesRemaining: maxUses, expiresAtMs }, 200)
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'DO rebuild issue failed' }, 500)
      }
    }

    if (url.pathname === '/internal/x402-rebuild-consume' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as {
        token?: string
        fingerprint?: string
      } | null
      const token = typeof body?.token === 'string' ? body.token.trim() : ''
      const fingerprint = typeof body?.fingerprint === 'string' ? body.fingerprint.trim().toLowerCase() : ''
      if (!/^wr_[a-f0-9]{16,64}$/.test(token) || !/^[a-f0-9]{16,64}$/.test(fingerprint)) {
        return jsonResponse({ valid: false, usesRemaining: 0, reason: 'Invalid rebuildToken or fingerprint' }, 200)
      }
      const nowMs = Date.now()
      try {
        const cur = this.state.storage.sql
          .exec<{ fingerprint: string; uses_remaining: number; expires_at_ms: number }>(
            'SELECT fingerprint, uses_remaining, expires_at_ms FROM do_x402_wrap_rebuilds WHERE token = ?1 LIMIT 1',
            token,
          )
          .toArray()[0]
        if (!cur) {
          return jsonResponse({ valid: false, usesRemaining: 0, reason: 'Unknown or expired rebuildToken' }, 200)
        }
        const expMs = Number(cur.expires_at_ms)
        if (expMs <= nowMs) {
          this.state.storage.sql.exec('DELETE FROM do_x402_wrap_rebuilds WHERE token = ?1', token)
          return jsonResponse({ valid: false, usesRemaining: 0, reason: 'rebuildToken expired (120s window elapsed)' }, 200)
        }
        if (String(cur.fingerprint) !== fingerprint) {
          return jsonResponse(
            {
              valid: false,
              usesRemaining: Number(cur.uses_remaining),
              reason: 'rebuildToken parameters do not match original payer, mint, and action',
            },
            200,
          )
        }
        const rem = Number(cur.uses_remaining)
        if (rem <= 0) {
          this.state.storage.sql.exec('DELETE FROM do_x402_wrap_rebuilds WHERE token = ?1', token)
          return jsonResponse({ valid: false, usesRemaining: 0, reason: 'rebuildToken exhausted (max 2 free rebuilds)' }, 200)
        }
        const nextRem = rem - 1
        if (nextRem <= 0) {
          this.state.storage.sql.exec('DELETE FROM do_x402_wrap_rebuilds WHERE token = ?1', token)
        } else {
          this.state.storage.sql.exec(
            'UPDATE do_x402_wrap_rebuilds SET uses_remaining = ?1 WHERE token = ?2',
            nextRem,
            token,
          )
        }
        return jsonResponse({ valid: true, usesRemaining: nextRem, expiresAtMs: expMs }, 200)
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'DO rebuild consume failed' }, 500)
      }
    }

    if (url.pathname === '/internal/token-meta') {
      if (request.method === 'POST') {
        const body = (await request.json().catch(() => null)) as {
          items?: Array<{ mint?: string; updatedAtMs?: number }>
        } | null
        const items = Array.isArray(body?.items) ? body!.items : []
        let saved = 0
        try {
          for (const item of items.slice(0, 50)) {
            const mint = typeof item?.mint === 'string' ? item.mint.trim() : ''
            if (mint.length >= 32 && mint.length <= 48) {
              this.state.storage.sql.exec(
                `INSERT OR REPLACE INTO do_token_meta (mint, payload, updated_at_ms) VALUES (?1, ?2, ?3)`,
                mint,
                JSON.stringify(item),
                Number(item.updatedAtMs || Date.now()),
              )
              saved += 1
            }
          }
          return jsonResponse({ ok: true, saved }, 200)
        } catch (err) {
          return jsonResponse({ error: err instanceof Error ? err.message : 'DO token-meta write failed' }, 500)
        }
      }
      if (request.method === 'GET') {
        const raw = String(url.searchParams.get('mints') || '').trim()
        const mints = raw
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length >= 32 && s.length <= 48)
          .slice(0, 50)
        const items: unknown[] = []
        try {
          for (const mint of mints) {
            const row = this.state.storage.sql
              .exec<{ payload: string }>('SELECT payload FROM do_token_meta WHERE mint = ?1 LIMIT 1', mint)
              .toArray()[0]
            if (row?.payload) {
              try {
                items.push(JSON.parse(row.payload))
              } catch {}
            }
          }
          return jsonResponse({ ok: true, items }, 200)
        } catch {
          return jsonResponse({ ok: true, items: [] }, 200)
        }
      }
      return jsonResponse({ error: 'Method not allowed' }, 405)
    }

    if (url.pathname === '/internal/wrap-event' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as {
        event?: { id?: string; tsMs?: number; kind?: string }
        pda?: { pubkey?: string; kind?: string } | null
      } | null
      const ev = body?.event
      if (!ev || typeof ev.id !== 'string' || !ev.id) {
        return jsonResponse({ error: 'Invalid wrap event' }, 400)
      }
      const tsMs = Number(ev.tsMs || Date.now())
      const kind = String(ev.kind || 'LAUNCH')
      try {
        this.state.storage.sql.exec(
          `INSERT OR REPLACE INTO do_wrap_events (id, ts_ms, kind, payload) VALUES (?1, ?2, ?3, ?4)`,
          ev.id,
          tsMs,
          kind,
          JSON.stringify(ev),
        )
        // Retain newest 100 wrap events to bound SQLite size cleanly
        this.state.storage.sql.exec(
          `DELETE FROM do_wrap_events WHERE id NOT IN (SELECT id FROM do_wrap_events ORDER BY ts_ms DESC LIMIT 100)`,
        )
        if (body?.pda?.pubkey && body.pda.pubkey.length >= 32) {
          this.state.storage.sql.exec(
            `INSERT OR REPLACE INTO do_discovered_pdas (pubkey, kind, updated_at) VALUES (?1, ?2, ?3)`,
            body.pda.pubkey,
            body.pda.kind || 'WrapVault',
            new Date(tsMs).toISOString(),
          )
        }
        // Broadcast to any connected DO WebSockets immediately
        const frame = JSON.stringify({ event: 'wrap_event', data: ev })
        for (const ws of this.state.getWebSockets()) {
          try {
            ws.send(frame)
          } catch {}
        }
        return jsonResponse({ ok: true, id: ev.id }, 200)
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'DO wrap-event write failed' }, 500)
      }
    }

    if (url.pathname === '/internal/wrap-feed' && request.method === 'GET') {
      try {
        const rows = this.state.storage.sql
          .exec<{ payload: string }>('SELECT payload FROM do_wrap_events ORDER BY ts_ms DESC LIMIT 32')
          .toArray()
        const events = rows
          .map((r) => {
            try {
              return JSON.parse(r.payload)
            } catch {
              return null
            }
          })
          .filter(Boolean)
        return jsonResponse({ ok: true, events }, 200)
      } catch {
        return jsonResponse({ ok: true, events: [] }, 200)
      }
    }

    if (url.pathname === '/internal/tick' && request.method === 'POST') {
      const res = await this.runAlarmRefresh()
      return jsonResponse(res, 200)
    }

    if (url.pathname === '/internal/status' && request.method === 'GET') {
      let meta: { last_alarm_at: string; last_activity_at: string; last_nav_sol: number; alarm_runs: number } | undefined
      let hasFleetSnapshot = false
      try {
        meta = this.state.storage.sql
          .exec<{ last_alarm_at: string; last_activity_at: string; last_nav_sol: number; alarm_runs: number }>(
            'SELECT last_alarm_at, last_activity_at, last_nav_sol, alarm_runs FROM do_alarm_meta WHERE id = 1 LIMIT 1',
          )
          .toArray()[0]
        const fRow = this.state.storage.sql
          .exec<{ updated_at: string }>('SELECT updated_at FROM do_fleet_snapshot WHERE id = 1 LIMIT 1')
          .toArray()[0]
        hasFleetSnapshot = Boolean(fRow?.updated_at)
      } catch {}
      return jsonResponse(
        {
          ok: true,
          role: 'ToroIndexerDO',
          hasDb: Boolean(this.env.TORO_DB),
          activeSockets: this.state.getWebSockets().length,
          hasFleetSnapshot,
          alarmRuns: Number(meta?.alarm_runs ?? 0),
          lastAlarmAt: meta?.last_alarm_at || null,
          lastActivityAt: meta?.last_activity_at || null,
          lastNavSol: Number(meta?.last_nav_sol) || null, // the column starts at 0 before the first read
        },
        200,
      )
    }

    // Internal delta ingestion from POST /api/webhook/helius
    if (url.pathname === '/internal/ingest' && request.method === 'POST') {
      await this.touchActivityAndEnsureAlarm()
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
  if (pathname.startsWith('/api/token-icon/')) {
    const mint = pathname.slice('/api/token-icon/'.length)
    return {
      route: {
        GET: ({ request, env }) => handleGetTokenIcon(request, env as Env, mint),
        OPTIONS: ({ request, env }) => handleGetTokenIcon(request, env as Env, mint),
      },
      params: { mint },
    }
  }
  if (pathname.startsWith('/api/img/')) {
    const hash = pathname.slice('/api/img/'.length)
    return {
      route: { GET: imgRoute.onRequestGet, OPTIONS: imgRoute.onRequestOptions },
      params: { hash },
    }
  }
  if (pathname.startsWith('/api/media/')) {
    const hash = pathname.slice('/api/media/'.length)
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
    pathname === '/wrap' ||
    pathname.startsWith('/wrap/') ||
    pathname.startsWith('/token/') ||
    pathname === '/mint' ||
    pathname.startsWith('/mint/') ||
    pathname === '/swap' ||
    pathname.startsWith('/swap/') ||
    pathname === '/crank' ||
    pathname.startsWith('/crank/') ||
    pathname === '/launch' ||
    pathname.startsWith('/launch/') ||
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

// F6: live NAV for OG/title cards. Source of truth is /api/state (isolate + edge cached,
// same payload the arena hero renders). Hard-coded fallbacks used to leak into og:title
// (2.1703 SOL / +117%) whenever handleGetAssets missed its 2s budget.
// Sentinels are the fallback constants emitted by state/candles when the stake pool read fails.
const OG_NAV_SENTINELS = new Set([1.2804, 2.12, 2.17, 2.172, 2.1703, 2.36])
let lastLiveNavForOg: { navSol: number; at: number } | null = null
const OG_LAST_NAV_MAX_AGE_MS = 6 * 60 * 60 * 1000

function isLiveNav(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 1 && !OG_NAV_SENTINELS.has(n)
}

async function readStateNavForOg(env: WorkerEnv): Promise<number | null> {
  try {
    const res = await state.onRequestGet({ env } as unknown as Parameters<typeof state.onRequestGet>[0])
    if (!res.ok) return null
    const body = (await res.json()) as { prices?: { navSol?: unknown } }
    const nav = Number(body?.prices?.navSol)
    return isLiveNav(nav) ? nav : null
  } catch {
    return null
  }
}

async function readDirectStakePoolNavForOg(env: WorkerEnv): Promise<number | null> {
  try {
    // Fast single-account RPC read (no Jupiter/Coinbase SOL/USD lookup) so cold OG hits
    // resolve live StakePool NAV in ~25-100ms instead of stalling on external price feeds.
    const multi = await rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(
      env,
      'getMultipleAccounts',
      [[ADDR.STAKE_POOL], { encoding: 'base64', commitment: 'confirmed' }],
    )
    const raw = multi?.value?.[0]?.data?.[0]
    if (!raw) return null
    const sp = parseStakePool(base64ToBytes(raw))
    return isLiveNav(sp?.navSol) ? sp.navSol : null
  } catch {
    return null
  }
}

export function __resetOgNavCacheForTest(): void {
  lastLiveNavForOg = null
}

/** Live toroSOL NAV for OG cards, or null when nothing live is available (caller must omit numbers). */
async function resolveLiveToroNavForOg(
  env: WorkerEnv,
  assetsNav?: number | null,
): Promise<number | null> {
  // Prefer /api/state when warm (isolate/edge cache hit in <5ms), racing a direct StakePool
  // getMultipleAccounts read (~25-100ms cold) so cold isolates never stall on Jupiter/assets.
  const [fromState, fromStakePool] = await Promise.all([
    withTimeout(readStateNavForOg(env), 1_500, null),
    withTimeout(readDirectStakePoolNavForOg(env), 1_500, null),
  ])
  const candidate = isLiveNav(fromState)
    ? fromState
    : isLiveNav(fromStakePool)
      ? fromStakePool
      : isLiveNav(assetsNav)
        ? assetsNav
        : null
  const now = Date.now()
  if (candidate !== null) {
    lastLiveNavForOg = { navSol: candidate, at: now }
    return candidate
  }
  if (lastLiveNavForOg && now - lastLiveNavForOg.at < OG_LAST_NAV_MAX_AGE_MS) {
    return lastLiveNavForOg.navSol
  }
  return null
}

/** Measured points only. Fewer than two means the card says there is no history. */
function realSparkline(raw: Array<number | null> | undefined): number[] {
  const clean = (raw ?? []).filter((n): n is number => n !== null && Number.isFinite(n) && n > 0)
  return clean.length >= 2 ? clean : []
}

function describeAssetForOg(a: assets.AssetScreenerItem): {
  badge: string
  badgeTone: 'emerald' | 'gold' | 'cyan' | 'crimson'
  floorText: string
  stackedText: string
  gainPct: number | null
  sparkline: number[]
} {
  if (a.kind === 'TOROSOL' || a.mint === ADDR.TORO_MINT) {
    const nav = a.navFloorSol
    const gain = derive([nav], (n) => (n - 1) * 100)
    return {
      badge: 'FLAGSHIP LST',
      badgeTone: 'emerald',
      floorText: `${show(nav, (n) => n.toFixed(4), '--')} SOL`,
      stackedText: `${show(gain, (n) => `+${n.toFixed(1)}%`, '--')} VS 1 SOL`,
      gainPct: gain,
      sparkline: realSparkline(a.sparkline),
    }
  }
  if (a.kind === 'WRAPPED_SPL_T22') {
    const depth = Math.max(1, a.wrapDepth || 1)
    const symUp = a.symbol.toUpperCase()
    const unit = symUp.includes('USDC') ? 'USDC' : symUp.includes('USDT') ? 'USDT' : symUp.includes('SOL') ? 'SOL' : 'BASE'
    const effFloor = depth >= 2 ? a.stackedFloorMultiplier : a.navFloorSol
    const effGain = derive([effFloor], (n) => (n - 1) * 100)
    const effText = show(effFloor, (n) => n.toFixed(4), '--')
    return {
      badge: `SHIELD x${depth}`,
      badgeTone: depth >= 2 ? 'gold' : 'cyan',
      floorText: `${effText} ${unit}`,
      stackedText: depth >= 2 ? `${effText}x STACKED` : `${effText}x ${unit}`,
      gainPct: effGain,
      sparkline: realSparkline(a.sparkline),
    }
  }
  const lstFloor = a.navFloorSol
  const lstGain = derive([lstFloor], (n) => (n - 1) * 100)
  return {
    badge: 'SOL LST',
    badgeTone: 'emerald',
    floorText: `${show(lstFloor, (n) => n.toFixed(4), '--')} SOL`,
    stackedText: '100% SOL STAKED',
    gainPct: lstGain,
    sparkline: realSparkline(a.sparkline),
  }
}

function pngResponse(png: Uint8Array, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({
    'Content-Type': 'image/png',
    'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  })
  return new Response(png as unknown as BodyInit, { status: 200, headers })
}

async function fetchLiveFleetPayload(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  timeoutMs = 3_000,
): Promise<Record<string, any> | null> {
  try {
    const fakeReq = new Request(new URL('/api/fleet', request.url).toString(), { method: 'GET' })
    const res = await withTimeout(
      Promise.resolve(fleet.onRequestGet(buildContext(fakeReq, env, ctx, '/api/fleet', {}))),
      timeoutMs,
      null as Response | null,
    )
    if (!res || !res.ok) return null
    return (await res.json()) as Record<string, any>
  } catch {
    return null
  }
}

// Arena OG must not depend on the entire assets screener for unrelated metrics.
// Only timestamped observed reserve NAV samples, never market candles or a synthetic curve.
function arenaNavHistory(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const pts = new Map<number, number>()
  for (const p of raw) {
    const time = typeof p?.ts === 'string' ? Date.parse(p.ts) : NaN
    const nav = finiteOrNull(p?.navSol)
    if (Number.isFinite(time) && time <= Date.now() && nav !== null && nav > 0) pts.set(time, nav)
  }
  return realSparkline([...pts.entries()].sort((a, b) => a[0] - b[0]).map(([, n]) => n))
}

async function readArenaT22Fee(env: WorkerEnv): Promise<number | null> {
  const [mint, epoch] = await Promise.all([
    rpcCall<{ value: { data?: [string, string] } | null }>(env, 'getAccountInfo', [ADDR.TORO_MINT, { encoding: 'base64', commitment: 'confirmed' }]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
  ])
  const raw = mint?.value?.data?.[0]
  return raw ? parseMintT22(base64ToBytes(raw), finiteOrNull(epoch?.epoch)).transferFeeBps : null
}

async function readIndexedToroBurnsForOg(env: WorkerEnv): Promise<number | null> {
  // Exact aggregate actually indexed, not INITIAL_TOROSOL_ASSET baseline.
  const row = await env.TORO_DB?.prepare(
    'SELECT SUM(toro_burned) AS burned, COUNT(*) AS n FROM protocol_events WHERE toro_burned > 0'
  ).first<{ burned: number; n: number }>()
  return row && Number(row.n) > 0 ? finiteOrNull(row.burned) : null
}

function freshOgFleet(data: Record<string, any> | null): boolean {
  const age = Date.now() - Date.parse(data?.onChainHydratedAt || '')
  return data?.source === 'onchain-live' && Number.isFinite(age) && age >= 0 && age < 15 * 60_000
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
  const cachePath = normalized === '/api/og/arena.png' ? normalized + '?renderer=arena-v2' : normalized
  const cacheKey = new Request(new URL(cachePath, 'https://torosol.fun').toString(), { method: 'GET' })
  if (cacheStorage && request.method === 'GET') {
    try {
      const hit = await cacheStorage.match(cacheKey)
      if (hit) return hit
    } catch {}
  }

  let png: Uint8Array | null = null
  let cacheArena = true

  // 1:1 640x640 Solana Actions v2.2 / Dialect Blink square PNG icons (< 100KB, CORS *, 0 KV writes)
  if (normalized.startsWith('/api/og/blink/')) {
    const assetsRes = await withTimeout(assets.handleGetAssets(env), 2_200, null)
    const toro = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT || a.kind === 'TOROSOL')
    const toroSpark = realSparkline(toro?.sparkline)
    const toroGain = derive([toro?.navFloorSol], (n) => (n - 1) * 100) ?? undefined
    const toroCard = { title: 'toroSOL', ...(toroGain !== undefined ? { gainPct: toroGain } : {}) }
    if (normalized === '/api/og/blink/mint.png') {
      png = await renderBlinkSquareIconPng({
        accentRgb: [16, 185, 129],
        sparkline: toroSpark,
        ...toroCard,
        actionLabel: 'BUY',
        caption: '0% mint fee, 100% SOL-backed',
      })
    } else if (normalized === '/api/og/blink/swap.png') {
      png = await renderBlinkSquareIconPng({
        accentRgb: [6, 182, 212],
        sparkline: toroSpark,
        ...toroCard,
        actionLabel: 'SWAP',
        caption: 'Exact quotes, unsigned tx',
      })
    } else if (normalized === '/api/og/blink/crank.png') {
      png = await renderBlinkSquareIconPng({
        accentRgb: [245, 158, 11],
        sparkline: toroSpark,
        ...toroCard,
        actionLabel: 'CRANK',
        caption: 'Burn fees, earn the caller tip',
      })
    } else if (normalized === '/api/og/blink/launch.png') {
      png = await renderBlinkSquareIconPng({
        accentRgb: [255, 30, 66],
        sparkline: toroSpark,
        ...toroCard,
        actionLabel: 'LAUNCH',
        caption: 'Launch a token paired with toroSOL',
      })
    } else if (normalized.startsWith('/api/og/blink/token/')) {
      const mint = safeDecode(normalized.slice('/api/og/blink/token/'.length, -'.png'.length))
      const found = assetsRes?.assets.find((a) => a.mint === mint)
      const spark = realSparkline(found?.sparkline)
      const accent: readonly [number, number, number] =
        found?.kind === 'WRAPPED_SPL_T22' ? [245, 158, 11] : [16, 185, 129]
      png = await renderBlinkSquareIconPng({
        accentRgb: accent,
        sparkline: spark,
        title: found?.symbol || (mint ? `${mint.slice(0, 4)}...${mint.slice(-4)}` : 'toroSOL'),
        gainPct: derive([found?.navFloorSol], (n) => (n - 1) * 100) ?? undefined,
        actionLabel: 'BUY',
        caption: 'Mint at floor on torosol.fun',
      })
    }
  } else if (normalized === '/api/og/arena.png') {
    const [assetsRes, liveSnap, fleetData, fleetRaw, volume, fee, indexedBurns] = await Promise.all([
      withTimeout(assets.handleGetAssets(env), 7_500, null),
      withTimeout(fetchLiveToroSpotAndNav(env), 5_500, null),
      fetchLiveFleetPayload(request, env, ctx, 7_500),
      withTimeout(fleet.loadLiveFleetSnapshot(env), 4_500, null),
      withTimeout(fetchPoolVolume24h(env), 5_500, null),
      withTimeout(readArenaT22Fee(env), 4_500, null),
      withTimeout(readIndexedToroBurnsForOg(env), 4_500, null),
    ])
    const toro = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT || a.kind === 'TOROSOL')
    const navSol = isLiveNav(liveSnap?.navSol) ? liveSnap.navSol :
      isLiveNav(toro?.navFloorSol) ? toro.navFloorSol :
      await resolveLiveToroNavForOg(env)
    const solUsd = liveSnap?.solUsd ?? null
    const rigs = freshOgFleet(fleetData) && Array.isArray(fleetData?.kingmakerRigs)
      ? fleetData.kingmakerRigs.filter((r: any) => r?.mintA === ADDR.TORO_MINT || r?.mintB === ADDR.TORO_MINT)
      : null
    const hist = arenaNavHistory(fleetData?.navHistory)
    const rawHist = arenaNavHistory(fleetRaw?.navHistory)
    const sparkline = hist.length >= rawHist.length ? hist : rawHist
    const data = {
      navSol,
      navUsd: derive([navSol, solUsd], (n, p) => n * p),
      gainPct: derive([navSol], (n) => (n - 1) * 100),
      tvlSol: liveSnap?.tvlSol ?? toro?.tvlSol ?? null,
      vol24hUsd: volume?.source === 'onchain' ? volume.vol24hUsd : toro?.vol24hUsd ?? null,
      rigsCount: rigs?.length ?? (assetsRes?.coinsRead === true ? assetsRes.totalToroRigs : null),
      activePools: rigs ? rigs.filter((r: any) => r.active === true).length : null,
      burntToroSol: assetsRes?.coinsRead === true ? assetsRes.totalBurntToroSol : indexedBurns,
      burnsIndexedOnly: assetsRes?.coinsRead !== true,
      transferFeeBps: fee ?? toro?.currentFeeBps ?? null,
      sparkline,
    }
    cacheArena = data.navSol !== null && data.tvlSol !== null && data.vol24hUsd !== null &&
      data.rigsCount !== null && data.activePools !== null && data.burntToroSol !== null &&
      data.transferFeeBps !== null && sparkline.length >= 2
    png = await renderArenaOgPng(data)
  } else if (normalized === '/api/og/explore.png') {
    const [assetsRes, liveSnap] = await Promise.all([
      withTimeout(assets.handleGetAssets(env), 3_000, null),
      withTimeout(fetchLiveToroSpotAndNav(env), 2_000, null),
    ])
    const rawList = assetsRes?.assets ?? []
    const sorted = [...rawList].sort((a, b) => {
      return byKnownDesc(describeAssetForOg(a).gainPct, describeAssetForOg(b).gainPct)
    })
    const liveNavFallback = liveSnap?.navSol ?? null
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
              feeBps: a.currentFeeBps,
              sparkline: desc.sparkline,
            }
          })
        : [
            {
              symbol: 'toroSOL',
              badge: 'FLAGSHIP LST',
              badgeTone: 'emerald',
              floorText: `${show(liveNavFallback, (n) => n.toFixed(4), '--')} SOL`,
              gainPct: derive([liveNavFallback], (n) => (n - 1) * 100),
              feeBps: null,
              sparkline: realSparkline(undefined),
            },
          ]
    png = await renderExploreOgPng({
      assets: mapped,
      totalLaunches: Math.max(mapped.length, rawList.length),
      totalRigs: assetsRes?.totalToroRigs || null,
      orcaConfigs: assetsRes?.empireSummary.orcaConfigs || null,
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
        feeBps: found.currentFeeBps,
        tvlText: show(found.tvlSol, (n) => `${n.toFixed(2)} SOL`, 'TVL UNAVAILABLE'),
        preset: found.aggroPreset || 'MostAggro',
        sparkline: desc.sparkline,
      })
    } else {
      png = await renderTokenOgPng({
        mint: rawMint || ADDR.TORO_MINT,
        symbol: rawMint ? rawMint.slice(0, 8) : 'toroSOL',
        name: '62c8kgj1 Permissionless Asset',
        badge: 'TORO PROTOCOL',
        badgeTone: 'emerald',
        floorText: 'FLOOR UNAVAILABLE',
        stackedText: 'NOT INDEXED',
        gainPct: null,
        feeBps: null,
        tvlText: 'LIVE ON-CHAIN',
        preset: 'MostAggro',
        sparkline: realSparkline(undefined),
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
      // A bar needs both the holding and the total; unknown draws an empty bar.
      const pct = derive([h.floorValueSol, port?.summary.totalFloorValueSol], (v, t) => Math.min(100, (v / t) * 100)) ?? 0
      const balStr = h.balance >= 100 ? h.balance.toFixed(2) : h.balance >= 1 ? h.balance.toFixed(3) : h.balance.toFixed(4)
      const valStr = h.floorValueUsd !== null && h.floorValueUsd >= 0.01 ? `$${h.floorValueUsd.toFixed(2)}` : `${show(h.floorValueSol, (n) => n.toFixed(4), '--')} SOL`
      return {
        symbol: h.symbol,
        balanceText: balStr,
        valueText: valStr,
        pct,
      }
    })
    png = await renderPortfolioOgPng({
      wallet: rawWallet,
      totalValueSol: port?.summary.totalFloorValueSol ?? null,
      totalValueUsd: port?.summary.totalFloorValueUsd ?? null,
      autoGainSol: port?.summary.autoFloorGainSol ?? null,
      autoGainPct: port?.summary.autoFloorGainPct ?? null,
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
    const navSol = finiteOrNull(sum?.navSol) ?? toro?.navFloorSol ?? null
    png = await renderFleetOgPng({
      toroRigs: assetsRes?.totalToroRigs || null,
      activePools: Number(sum?.activePools) || assetsRes?.empireSummary.activeProto25Pools || null,
      orcaConfigs: Number(sum?.totalConfigs) || assetsRes?.empireSummary.orcaConfigs || null,
      kbiScore: Number(kbi) || null,
      protoRakePct: Number(sum?.protoRakeCoveragePct) || null,
      totalFills: Number(sum?.totalArbFills) || null,
      detonations: Number(sum?.totalKeeperWaves) || null,
      snipeRatePct: Number(sum?.snipeRatePct) || null,
      navSol,
      sparkline: realSparkline(navPts),
    })
  } else if (normalized === '/api/og/create.png' || normalized === '/api/og/router.png') {
    const assetsRes = await withTimeout(assets.handleGetAssets(env), 2_500, null)
    const toro = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT)
    const navSol = toro?.navFloorSol ?? null
    png = await renderLaunchpadOrRouterOgPng({
      mode: normalized === '/api/og/create.png' ? 'create' : 'router',
      totalLaunches: assetsRes?.assets.length || null,
      topFloorGainPct: derive([navSol], (n) => (n - 1) * 100),
      topSymbol: 'toroSOL',
      activePools: assetsRes?.empireSummary.activeProto25Pools || null,
      navSol,
    })
  }

  if (!png) return null

  const res = pngResponse(png, cacheArena ? undefined : { 'Cache-Control': 'no-store' })
  if (cacheArena && cacheStorage && request.method === 'GET') {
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
  searchParams?: URLSearchParams,
): Promise<OgMetaTags | null> {
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const v = ogCacheBucket()

  if (pathname === '/') {
    const [assetsRes, nav] = await Promise.all([
      withTimeout(assets.handleGetAssets(env), 2_500, null),
      resolveLiveToroNavForOg(env),
    ])
    const toroNav = assetsRes?.assets.find(
      (a) => a.mint === ADDR.TORO_MINT || a.kind === 'TOROSOL',
    )?.navFloorSol
    const resolvedNav = nav ?? (isLiveNav(toroNav) ? toroNav : null)
    const rigs = assetsRes?.totalToroRigs
    const pools = assetsRes?.empireSummary.activeProto25Pools
    const fleetText =
      rigs && pools ? `${rigs}+ live Orca Kingmaker rigs across ${pools} proto25 pools` : 'live Orca Kingmaker rigs'
    if (resolvedNav === null) {
      return {
        title: 'toroSOL | Up-Only SOL Floor | torosol.fun',
        description: `Live toroSOL up-only SOL floor, ${fleetText}, 0% direct NAV mint, and atomic TransactionV1 launchpad.`,
        image: `${origin}/api/og/arena.png?v=arena-v2-${v}`,
        url: `${origin}/`,
      }
    }
    const gainPct = ((resolvedNav - 1) * 100).toFixed(1)
    return {
      title: `toroSOL (+${gainPct}% Up-Only SOL Floor, ${resolvedNav.toFixed(4)} SOL) | torosol.fun`,
      description: `Live toroSOL up-only floor at ${resolvedNav.toFixed(4)} SOL (+${gainPct}%), ${fleetText}, 0% direct NAV mint, and atomic TransactionV1 launchpad.`,
      image: `${origin}/api/og/arena.png?v=arena-v2-${v}`,
      url: `${origin}/`,
    }
  }

  if (pathname === '/explore') {
    const assetsRes = await withTimeout(assets.handleGetAssets(env), 2_500, null)
    const count = assetsRes?.assets.length ?? null
    const toro = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT)
    const exploreNav = await resolveLiveToroNavForOg(env, toro?.navFloorSol)
    const navGain = exploreNav !== null ? ` (toroSOL +${((exploreNav - 1) * 100).toFixed(1)}%)` : ''
    const countText = count !== null ? `${count} ` : ''
    return {
      title: `Explore ${countText}Live Up-Only Assets${navGain} | torosol.fun`,
      description: `Live leaderboard of ${countText}on-chain toroSOL-paired StakePool LSTs and PR #694 stacked wrappers with real-time up-only floor climb and 0% wrap mint.`,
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
        // Share text leaves unknown numbers out instead of printing a dash.
        title:
          desc.gainPct === null
            ? `${found.symbol} | Up-Only Terminal on torosol.fun`
            : `${found.symbol} (+${desc.gainPct.toFixed(2)}% Floor, ${desc.floorText}) | torosol.fun`,
        description: `Live ${found.symbol} (${found.name}) on torosol.fun: ${desc.badge}, ${desc.gainPct === null ? '' : `${desc.floorText} (${desc.stackedText}), `}${found.currentFeeBps === null ? '' : `${feePct(found.currentFeeBps)} live transfer fee, `}and PDA-owned 60/40 POL.`,
        image: `${origin}/api/og/token/${encodedMint}.png?v=${v}`,
        url: `${origin}/token/${encodedMint}`,
      }
    }
    const shortMint = rawMint.length >= 12 ? `${rawMint.slice(0, 4)}...${rawMint.slice(-4)}` : rawMint
    return {
      title: `Token ${shortMint} | Up-Only Terminal on torosol.fun`,
      description: `Trade, wrap, or crank ${shortMint} on torosol.fun with AutoTwap fee levers, PDA-owned 60/40 POL, and burnt-toroSOL sink.`,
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
    if (rawWallet && port && port.summary.totalFloorValueSol !== null) {
      const sol = port.summary.totalFloorValueSol.toFixed(3)
      const usd = show(port.summary.totalFloorValueUsd, (n) => n.toFixed(2), '')
      const gain = show(port.summary.autoFloorGainSol, (n) => `+${n.toFixed(4)} SOL auto gain, `, '')
      const rankPart = port.summary.holderRank ? `Rank #${port.summary.holderRank} ` : ''
      return {
        title: `Portfolio ${shortWallet} (${usd && `$${usd} / `}${sol} SOL) | toroSOL`,
        description: `${rankPart}${port.summary.holderTier} on torosol.fun: ${sol} SOL${usd && ` ($${usd})`} live floor value, ${gain}${port.summary.burnsCount} burns, ${port.summary.cranksCount} cranks.`,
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

  if (pathname === '/fleet' || pathname === '/crank' || pathname.startsWith('/crank/')) {
    return {
      title: 'Kingmaker Fleet & 60/40 Burn Bounties | torosol.fun',
      description: 'Live arb-induction fleet: toroSOL rigs and proto25 pools on Orca, with permissionless 1.5% crank bounties.',
      image: `${origin}/api/og/fleet.png?v=${v}`,
      url: `${origin}${pathname}`,
    }
  }

  if (pathname === '/wrap' || pathname.startsWith('/wrap/') || pathname === '/create' || pathname === '/launch' || pathname.startsWith('/launch/')) {
    if (pathname === '/wrap/how' || pathname.startsWith('/wrap/how/') || searchParams?.has('how')) {
      return {
        title: 'How Up-Only Coins Work in 15 Seconds | torosol.fun/wrap/how',
        description: 'Live interactive tour: locked vault stays full while every trade burns supply, so the redemption floor only climbs. 1-click SOL in, SOL out.',
        image: `${origin}/og-wrap.png?v=${v}`,
        url: `${origin}${pathname}${searchParams?.has('how') ? '?how' : ''}`,
      }
    }
    const coinMatch = pathname.match(/^\/wrap\/coin\/([1-9A-HJ-NP-Za-km-z]{32,48})$/)
    if (coinMatch) {
      const coinMint = coinMatch[1]!
      const assetsRes = await withTimeout(assets.handleGetAssets(env), 2_000, null)
      const found = assetsRes?.assets.find((a) => a.mint === coinMint)
      const sym = found?.symbol || coinMint.slice(0, 6)
      const floor = found?.navFloorSol ?? null
      const floorTxt = show(floor, (n) => `${n.toFixed(2)}x Floor (+${((n - 1) * 100).toFixed(1)}%)`, 'Floor unavailable')
      return {
        title: `${sym} · ${floorTxt} | Up-Only on torosol.fun`,
        description: `Every trade burns ${sym} supply while the locked vault stays full. Buy or exit with SOL in 1 click.`,
        image: `${origin}/og-wrap.png?v=${v}`,
        url: `${origin}${pathname}`,
      }
    }
    return {
      title: 'Make any Solana coin go up-only | torosol.fun/wrap',
      description: 'Pick any coin. Set the burn tax. Every trade burns supply while the locked vault stays full, so the floor only climbs. 1-click SOL in, SOL out.',
      image: `${origin}/og-wrap.png?v=${v}`,
      url: `${origin}${pathname}`,
    }
  }

  if (pathname === '/router' || pathname === '/swap' || pathname.startsWith('/swap/')) {
    return {
      title: 'Permissionless 0% NAV LST & Wrap Router | torosol.fun',
      description: 'Zero-registry atomic router across wSOL, SPL/T22 StakePool LSTs, toroSOL, and PR #694 recursive wrappers with exact post-T22-fee quotes.',
      image: `${origin}/api/og/router.png?v=${v}`,
      url: `${origin}${pathname}`,
    }
  }

  if (pathname === '/mint' || pathname.startsWith('/mint/')) {
    return {
      title: 'Mint toroSOL at 0% Direct NAV | torosol.fun',
      description: 'Up-only Sanctum StakePool LST, 100% on-chain backed, 0% direct NAV mint, with Orca rigs burning fees into NAV.',
      image: `${origin}/api/og/arena.png?v=arena-v2-${v}`,
      url: `${origin}${pathname}`,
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
      out = out.replace(re, () => tag)
    } else if (out.includes('</head>')) {
      out = out.replace('</head>', () => `  ${tag}\n</head>`)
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

// Canonical SPA route allowlist so unknown paths return genuine HTTP 404 instead of SPA 200 catch-all (#1168)
export function isValidTorosolSpaRoute(rawPathname: string): boolean {
  const p = (rawPathname.replace(/\/+$/, '') || '/').toLowerCase()
  if (
    p === '/' ||
    p === '/terminal' ||
    p === '/wrap' ||
    p === '/wrap/explore' ||
    p === '/wrap/launch' ||
    p === '/wrap/kitchens' ||
    p === '/wrap/plate' ||
    p === '/explore' ||
    p === '/create' ||
    p === '/launch' ||
    p === '/router' ||
    p === '/swap' ||
    p === '/mint' ||
    p === '/crank' ||
    p === '/fleet' ||
    p === '/lp' ||
    p === '/portfolio'
  ) {
    return true
  }
  const exact = rawPathname.replace(/\/+$/, '') || '/'
  if (/^\/wrap\/how(?:\/\d+)?$/i.test(exact)) return true
  if (/^\/wrap\/coin\/[1-9A-HJ-NP-Za-km-z]{6,48}$/.test(exact)) return true
  if (/^\/coin\/[1-9A-HJ-NP-Za-km-z]{6,48}$/.test(exact)) return true
  if (/^\/token\/[1-9A-HJ-NP-Za-km-z]{6,48}$/.test(exact)) return true
  if (/^\/portfolio\/[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(exact)) return true
  if (/^\/launch\/[a-z0-9_-]{1,32}$/i.test(exact)) return true
  if (/^\/(?:mint|swap|crank)\/[a-z0-9_-]{1,48}$/i.test(exact)) return true
  return false
}

function buildHtml404Response(pathname: string, method: string): Response {
  const safePath = pathname.replace(/[<>"'&]/g, '')
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>404 Not Found | toroSOL</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080a0e;color:#e5e7eb;font-family:system-ui,-apple-system,sans-serif;padding:24px}.card{max-width:440px;width:100%;background:#10151d;border:1px solid #262c35;border-radius:24px;padding:28px;text-align:center;box-shadow:0 12px 30px -16px rgba(0,0,0,.45)}h1{margin:0 0 8px;font-size:44px;letter-spacing:-.03em}p{margin:0 0 18px;color:#9ca3af;font-size:14px}code{background:#161b23;padding:2px 6px;border-radius:6px;font-size:12px}.row{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}a{display:inline-flex;align-items:center;height:40px;padding:0 18px;border-radius:999px;font-weight:700;font-size:14px;text-decoration:none}.p{background:#eab308;color:#080a0e}.s{background:#161b23;color:#e5e7eb}</style></head><body><main class="card"><h1>404</h1><p>Page <code>${safePath}</code> does not exist on toroSOL.</p><div class="row"><a class="p" href="/wrap">Open /wrap</a><a class="s" href="/">Open Terminal</a></div></main></body></html>`
  return new Response(method === 'HEAD' ? null : html, {
    status: 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    },
  })
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/api/blender/stream') return blenderStream(request, env)
    const pathname =
      url.pathname.length > 1 && url.pathname.endsWith('/')
        ? url.pathname.slice(0, -1)
        : url.pathname

    // Solana Actions v2.2 / Dialect Blinks discovery rules (/actions.json & /.well-known/actions.json)
    if (pathname === '/actions.json' || pathname === '/.well-known/actions.json') {
      return handleActionsJson(request.method)
    }

    // Remote Stateless Streamable HTTP MCP (/mcp, /api/mcp, /.well-known/mcp.json)
    if (pathname === '/.well-known/mcp.json' || pathname === '/api/mcp') {
      return handleWellKnownMcp(request, env)
    }
    if (pathname === '/mcp/server-card') {
      return handleMcpServerCardRoute(request, env)
    }
    if (pathname === '/mcp') {
      return handleMcpEndpoint(request, env, ctx)
    }
    if (pathname === '/a2a' || (pathname === '/' && request.method === 'POST')) {
      return handleA2aEndpoint(request, env, ctx)
    }

    // Remaining /.well-known/* discovery docs: MCP server card, api-catalog, ai-catalog, agent-skills, did.json, Glama, and strict JSON 404s
    // (never SPA HTML) so RFC 9728 OAuth probes and MCP registries get machine-readable answers.
    if (pathname.startsWith('/.well-known/')) {
      const wkRes = await handleWellKnownDiscovery(request, env, pathname)
      if (wkRes.status === 404 || wkRes.status === 405) {
        const wares = await getHolosolWares(ctx)
        return applyWaresHeadersToResponse(wkRes, wares, (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, ''))
      }
      return wkRes
    }

    // AI-Agent Discovery & Search Engine Specs (0 KV writes)
    if (pathname === '/llms.txt') {
      return handleLlmsRoute(request, env, false)
    }
    if (pathname === '/llms-full.txt' || pathname === '/skill.md') {
      return handleLlmsRoute(request, env, true)
    }
    if (pathname === '/openapi.json' || pathname === '/swagger.json') {
      return handleOpenApiRoute(request, env)
    }
    if (pathname === '/robots.txt') {
      return handleRobotsRoute(request, env)
    }
    if (pathname === '/sitemap.xml') {
      return handleSitemapRoute(request, env)
    }
    if (pathname === '/privacy' || pathname === '/privacy/') {
      const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
      const privacyHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Privacy Policy | torosol.fun</title><style>body{margin:0;background:#0a0d12;color:#f8fafc;font:15px/1.6 system-ui,-apple-system,sans-serif;padding:32px 16px}main{max-width:720px;margin:0 auto;background:#111722;border:1px solid rgba(148,163,184,.18);border-radius:16px;padding:24px}h1{margin-top:0;font-size:22px}h2{font-size:16px;color:#14f195}a{color:#38bdf8}</style></head><body><main><h1>torosol.fun Privacy &amp; Data Handling Policy</h1><p>torosol.fun is a non-custodial Solana Token-2022 Up-Only LST, /wrap coin launcher, Sanctum SP12tWFx analytics, and x402 v2 MCP service operated by Dunn Creative Services / Holosol.</p><h2>1. Non-Custodial Wallet Operations</h2><p>We never ask for, receive, store, or transmit wallet private keys or seed phrases. Every transaction endpoint returns an unsigned Solana transaction for explicit signature in your own wallet.</p><h2>2. Minimal Ephemeral Operational Telemetry</h2><p>Caller IPs are hashed in an ephemeral 24-hour Cloudflare Durable Object counter solely to enforce the 3-call free trial on paid x402 game routes. Cumulative service funnel counters store aggregate counts only with zero raw IPs and zero personal credentials.</p><h2>3. No Sale of Personal Data</h2><p>We do not sell user data, embed third-party ad trackers, or retain private prompts. Contact via <a href="https://dcssquared.com">dcssquared.com</a> or <a href="${origin}/">${origin}</a>.</p></main></body></html>`
      return new Response(request.method === 'HEAD' ? null : privacyHtml, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'Access-Control-Allow-Origin': '*',
          Link: `<${origin}/.well-known/x402.json>; rel="payment", <${origin}/.well-known/agent-card.json>; rel="describedby", <${origin}/.well-known/api-catalog>; rel="api-catalog", <${origin}/openapi.json>; rel="service-desc", <${origin}/llms.txt>; rel="service-doc", <${origin}/.well-known/mcp/server-card.json>; rel="https://modelcontextprotocol.io/rel/server-card"`,
        },
      })
    }

    // Standardized cumulative multi-rail funnel telemetry (0 KV writes, #1324)
    if (pathname === '/api/funnel') {
      const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        })
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return jsonResponse({ error: `Method ${request.method} not allowed` }, 405)
      }
      const funnel = await getToroFunnelSnapshot(env, origin)
      return new Response(request.method === 'HEAD' ? null : JSON.stringify(funnel), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        },
      })
    }

    // Standardized holosol.game.v1 Verifiable x402 v2 Capital-Allocation Games
    if (pathname === '/api/x402/games') {
      if (request.method === 'OPTIONS' || request.method === 'GET' || request.method === 'HEAD') {
        return handleGetX402Games(request, env, ctx)
      }
      const wares = await getHolosolWares(ctx)
      const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
      return jsonResponse({ error: `Method ${request.method} not allowed`, wares }, 405, buildWaresHeaders(wares, origin))
    }
    if (pathname.startsWith('/api/x402/game/')) {
      const slug = pathname.slice('/api/x402/game/'.length) as ToroGameSlug
      const validSlugs: ReadonlySet<string> = new Set([
        'floor-arb',
        'burn-crank',
        'clmm-range',
        'blender-carry',
        'kelly-allocator',
        'starswar-lst-pot',
        'wrap-forge',
      ])
      if (!validSlugs.has(slug)) {
        const wares = await getHolosolWares(ctx)
        const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
        return jsonResponse({ error: `Unknown x402 game route: ${pathname}`, wares }, 404, buildWaresHeaders(wares, origin))
      }
      if (request.method === 'OPTIONS' || request.method === 'POST') {
        return handlePostX402Game(slug, request, env, ctx)
      }
      const wares = await getHolosolWares(ctx)
      const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
      return jsonResponse(
        { error: `Method ${request.method} not allowed; use POST ${pathname}`, wares },
        405,
        buildWaresHeaders(wares, origin),
      )
    }

    // x402 v2 /wrap endpoints: Verify -> Build -> Settle + 120s/2x free rebuild grace (#1177 + #1183)
    if (pathname === '/api/x402/wrap/trade' || pathname === '/api/x402/wrap/launch') {
      if (request.method === 'OPTIONS' || request.method === 'POST') {
        return pathname === '/api/x402/wrap/trade'
          ? handlePostX402WrapTrade(request, env, ctx)
          : handlePostX402WrapLaunch(request, env, ctx)
      }
      const wares = await getHolosolWares(ctx)
      const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
      return jsonResponse(
        { error: `Method ${request.method} not allowed; use POST ${pathname}`, wares },
        405,
        buildWaresHeaders(wares, origin),
      )
    }

    if (pathname === '/api/blender/simulate') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        })
      }
      try {
        if (!['GET', 'POST'].includes(request.method)) return jsonResponse({ ok: false, error: 'Method unavailable' }, 405)
        const body = request.method === 'POST' ? await request.json() : {}
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected a JSON object')
        const query: Record<string, string> = {}
        url.searchParams.forEach((value, key) => { query[key] = value })
        const result = await blenderScenario(env, { ...query, ...body })
        return jsonResponse({ ok: true, kvWrites: 0, ...result }, 200, { 'Cache-Control': 'no-store' })
      } catch (err) {
        return jsonResponse({ ok: false, error: (err as Error).message }, 400)
      }
    }

    // Solana Actions v2.2 / Blinks API endpoints (/api/actions/{mint,swap,crank,launch})
    if (pathname === '/api/actions/mint' || pathname.startsWith('/api/actions/mint/')) {
      const target = pathname.startsWith('/api/actions/mint/')
        ? safeDecode(pathname.slice('/api/actions/mint/'.length))
        : ''
      return handleActionsMint(request, env, target)
    }
    if (pathname === '/api/actions/swap' || pathname.startsWith('/api/actions/swap/')) {
      const pair = pathname.startsWith('/api/actions/swap/')
        ? safeDecode(pathname.slice('/api/actions/swap/'.length))
        : ''
      return handleActionsSwap(request, env, pair)
    }
    if (pathname === '/api/actions/crank' || pathname.startsWith('/api/actions/crank/')) {
      const targetMint = pathname.startsWith('/api/actions/crank/')
        ? safeDecode(pathname.slice('/api/actions/crank/'.length))
        : ''
      return handleActionsCrank(request, env, targetMint)
    }
    if (pathname === '/api/actions/launch' || pathname.startsWith('/api/actions/launch/')) {
      const sub = pathname.startsWith('/api/actions/launch/')
        ? safeDecode(pathname.slice('/api/actions/launch/'.length))
        : ''
      return handleActionsLaunch(request, env, sub)
    }
    if (pathname === '/api/actions/wrap-trade' || pathname.startsWith('/api/actions/wrap-trade/')) {
      const targetMint = pathname.startsWith('/api/actions/wrap-trade/')
        ? safeDecode(pathname.slice('/api/actions/wrap-trade/'.length))
        : ''
      return handleActionsWrapTrade(request, env, targetMint)
    }
    if (pathname === '/api/actions/wrap-launch' || pathname.startsWith('/api/actions/wrap-launch/')) {
      const sub = pathname.startsWith('/api/actions/wrap-launch/')
        ? safeDecode(pathname.slice('/api/actions/wrap-launch/'.length))
        : ''
      return handleActionsWrapLaunch(request, env, sub)
    }
    if (pathname === '/api/actions/deposit') {
      return handleActionsBlenderDeposit(request, env)
    }
    if (pathname === '/api/actions/short') {
      return handleActionsBlenderShort(request, env)
    }
    if (pathname === '/api/actions/long') {
      return handleActionsBlenderLong(request, env)
    }
    if (pathname === '/api/actions/hedge') {
      return handleActionsBlenderHedge(request, env)
    }

    // Clean SVG favicon on /favicon.ico so browsers never receive SPA HTML
    if ((request.method === 'GET' || request.method === 'HEAD') && pathname === '/favicon.ico') {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#09090d"/><path d="M12 18c4 10 10 14 20 14s16-4 20-14c2 12-4 22-12 26l-8 10-8-10c-8-4-14-14-12-26z" fill="#ff1e42"/><circle cx="25" cy="35" r="3" fill="#ffb800"/><circle cx="39" cy="35" r="3" fill="#ffb800"/></svg>`
      const headers = new Headers({
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      })
      return new Response(request.method === 'HEAD' ? null : svg, { status: 200, headers })
    }

    // Dynamic 1200x630 live SVG flex card (/og.svg)
    if ((request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') && pathname === '/og.svg') {
      return handleGetOgSvg(request, env, ctx)
    }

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
        const wares = await getHolosolWares(ctx)
        const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
        return jsonResponse({ error: `Unknown API route: ${pathname}`, wares }, 404, buildWaresHeaders(wares, origin))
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
        const wares = await getHolosolWares(ctx)
        const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
        return jsonResponse({ error: `Method ${request.method} not allowed`, wares }, 405, buildWaresHeaders(wares, origin))
      }

      const res = await handler(buildContext(request, env, ctx, pathname, params))
      if (request.method === 'HEAD') {
        return new Response(null, { status: res.status, headers: res.headers })
      }
      return res
    }

    // BlenderVaults Mainnet Vault UI hosted at https://torosol.fun/blender/
    if (url.pathname === '/blender') {
      const targetUrl = new URL(request.url)
      targetUrl.pathname = '/blender/'
      return Response.redirect(targetUrl.toString(), 301)
    }
    if (url.pathname === '/blender/' || url.pathname.startsWith('/blender/')) {
      const hasFileExt = /\.[a-z0-9]{1,8}$/i.test(url.pathname)
      if (hasFileExt || url.pathname === '/blender/') {
        return env.ASSETS.fetch(request)
      }
      const rootUrl = new URL(request.url)
      rootUrl.pathname = '/blender/'
      return env.ASSETS.fetch(new Request(rootUrl.toString(), request))
    }

    // HTTP Content Negotiation on GET / and /wrap for AI agents & CLI devs (browsers sending text/html still get SPA)
    if (
      (pathname === '/' || pathname === '/wrap' || pathname.startsWith('/wrap/')) &&
      (request.method === 'GET' || request.method === 'HEAD')
    ) {
      const accept = (request.headers.get('Accept') || '').toLowerCase()
      const wantsHtml = accept.includes('text/html')
      if (!wantsHtml && (accept.includes('text/markdown') || accept.includes('text/plain'))) {
        const mdRes = await handleLlmsRoute(
          request,
          env,
          false,
          accept.includes('text/markdown') ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8',
        )
        const wares = await getHolosolWares(ctx)
        const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
        const h = new Headers(mdRes.headers)
        h.set('Vary', 'Accept')
        h.set('Content-Signal', 'ai-train=yes, search=yes, ai-input=yes')
        h.set('Content-Usage', 'train-ai=y, search=y, ai-input=y')
        if (!h.has('x-markdown-tokens')) {
          const cl = Number(h.get('Content-Length') || 0)
          if (cl > 0) h.set('x-markdown-tokens', String(Math.max(1, Math.ceil(cl / 4))))
        }
        for (const [k, v] of Object.entries(buildWaresHeaders(wares, origin))) h.set(k, v)
        return new Response(mdRes.body, { status: mdRes.status, headers: h })
      }
    }

    // Serve SPA asset + inject dynamic live OG / Twitter cards on `/` and all deep links.
    // With `not_found_handling = "none"`, unknown paths reach the Worker and return genuine HTTP 404 (#1168),
    // while canonical SPA routes serve `index.html` with HTTP 200.
    let assetRes = await env.ASSETS.fetch(request)
    if (assetRes.status === 404) {
      if (isValidTorosolSpaRoute(pathname)) {
        const spaUrl = new URL('/', request.url)
        assetRes = await env.ASSETS.fetch(new Request(spaUrl.toString(), { method: 'GET' }))
      } else {
        return buildHtml404Response(pathname, request.method)
      }
    }
    const contentType = assetRes.headers.get('Content-Type') || ''
    if (contentType.includes('text/html') && !isValidTorosolSpaRoute(pathname)) {
      return buildHtml404Response(pathname, request.method)
    }
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      contentType.includes('text/html') &&
      isDeepLinkOgPath(pathname)
    ) {
      try {
        const og = await resolveLiveOgTagsForRoute(pathname, env, url.searchParams)
        if (og) {
          const rawHtml = await assetRes.text()
          const injected = injectCompleteOgHtml(rawHtml, og)
          const headers = new Headers(assetRes.headers)
          headers.delete('Content-Length')
          headers.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=120')
          if (pathname === '/' || pathname === '/wrap' || pathname.startsWith('/wrap/')) {
            const wares = await getHolosolWares(ctx)
            const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
            headers.set('Vary', 'Accept')
            for (const [k, v] of Object.entries(buildWaresHeaders(wares, origin))) headers.set(k, v)
          }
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

    if (pathname === '/') {
      const wares = await getHolosolWares(ctx)
      const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
      const headers = new Headers(assetRes.headers)
      headers.set('Vary', 'Accept')
      for (const [k, v] of Object.entries(buildWaresHeaders(wares, origin))) headers.set(k, v)
      return new Response(request.method === 'HEAD' ? null : assetRes.body, {
        status: assetRes.status,
        headers,
      })
    }

    if (request.method === 'HEAD') {
      return new Response(null, { status: assetRes.status, headers: assetRes.headers })
    }
    return assetRes
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Periodic mainnet sync (every 5m, 0 KV writes - D1/memory/edge-cache only)
    ctx.waitUntil(
      syncPoolTrades(env).catch((err) => {
        console.error(JSON.stringify({ message: 'pool_trades_sync_failed', error: err instanceof Error ? err.message : String(err) }))
      }),
    )
    const job = (async () => {
      const store = getIndexerStore(env)
      await Promise.all([
        events.ensureRecentMainnetEventsHydrated(env, store),
        assets.handleGetAssets(env),
        warmX402GamesCache(env).catch(() => {}),
        referrals.refreshReferralSnapshot(env).catch(() => {}),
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
