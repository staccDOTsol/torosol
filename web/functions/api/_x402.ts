// x402 v2 Payment Gate, 3-Call First-Contact Free Trial, Holosol Session Pass-Through,
// and Dynamic Aggregate Wares (#543) for https://torosol.fun
// ZERO KV writes, ZERO server signing keys, ZERO secrets/raw IPs in responses.

import { bytesToBase64, type WorkerEnv } from './_shared'

export const X402_TREASURY_SOLANA = 'EimgziyPcdpPeQArPdAf1FBLh8G4Mtw8payWdEaXn7cv'
export const X402_TREASURY_USDC_ATA = 'GpbdS3gc7c78u9GdYehUiSnTQEoF52wsdXrpXTWa2dXK'
export const X402_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const X402_SOLANA_CAIP2 = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
export const X402_TREASURY_EVM = '0x8A193833B5a78dB53E70e3a4a4f9bbb5975F3FC1'
export const X402_BASE_CAIP2 = 'eip155:8453'
export const X402_BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
export const X402_XLAYER_CAIP2 = 'eip155:196'
export const X402_XLAYER_USDT0 = '0x779Ded0c9e1022225f8E0630b35a9b54bE713736'
export const MPP_STRIPE_PROFILE_ID = 'profile_61VvncYWLaGrajRu3A6VvncX1ESQqwZXWbNCPSBBgSWm'
export const MPP_TEMPO_DEPOSIT_ADDRESS = '0x496bbc96b4859ad9824849f0de8a23a28ff73a3c'
export const MPP_TEMPO_USDCE = '0x20c000000000000000000000b9537d11c60e8b50'
export const MPP_SOLANA_DEPOSIT_ADDRESS = 'FwsFqzjWC7orL3pJ2GvsZz6EYEVm43zY613pGzByy2GB'
export const X402_CLAIM_URL = 'https://holosol.xyz/x402/claim'
export const HOLOSOL_ARENA_URL = 'https://holosol.xyz/api/x402/arena'
export const HOLOSOL_WARES_URL = 'https://holosol.xyz/api/x402/wares.json'
export const HOLOSOL_PULSE_URL = 'https://holosol.xyz/pulse'
export const HX402_MINT = 'CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D'
export const HOLOSOL_PROXY_CMD = 'curl -fsSL https://holosol.xyz/proxy.mjs | node'

export const X402_PAYMENT_REQUIRED_MAX_BYTES = 8_192
export const X402_TRIAL_LIMIT_PER_IP = 3
export const X402_TRIAL_WINDOW_MS = 24 * 60 * 60 * 1000
export const WRAP_REBUILD_TTL_MS = 120_000
export const WRAP_REBUILD_MAX_USES = 2
export const WRAP_TX_EXPIRY_MS = 75_000
const WARES_CACHE_TTL_MS = 60_000
const SESSION_CACHE_TTL_MS = 60_000
const TRIAL_MAP_MAX_KEYS = 4096
const REBUILD_MAP_MAX_KEYS = 4096

export interface X402FacilitatorSpec {
  name: 'PayAI' | 'Kobaru' | 'Ultravioleta'
  url: string
  feePayer: string
}

export const X402_FACILITATORS: readonly X402FacilitatorSpec[] = [
  {
    name: 'PayAI',
    url: 'https://facilitator.payai.network',
    feePayer: 'CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww',
  },
  {
    name: 'Kobaru',
    url: 'https://facilitator.kobaru.io',
    feePayer: 'DGPxUsg8CXEAaniz7Qo5jXJpn5oGGBtWKQGcF2Z9XjKi',
  },
  {
    name: 'Ultravioleta',
    url: 'https://facilitator.ultravioletadao.xyz',
    feePayer: 'F742C4VfFLQ9zRQyithoj5229ZgtX2WqKCSFKgH2EThq',
  },
] as const

export interface X402GameRouteSpec {
  path: string
  gameId: string
  description: string
  priceUsdcMicro: number
  tags: string[]
  exampleInput: Record<string, unknown>
  exampleOutput: Record<string, unknown>
}

export interface WaresActiveGameEntry {
  gameId: string
  product: string
  playableNow: boolean
  expectedValueBps: number | null
  netAprPct: number | null
  x402Endpoint: string
  verifyCurl: string
  measuredAt?: string
  activeGameState: Record<string, unknown>
  equilibrium: Record<string, unknown>
}

export interface WaresParlaySpotlight extends WaresActiveGameEntry {
  selectedReason: string
  windowSec: number
}

export interface WaresParlay {
  relevant: WaresActiveGameEntry
  spotlight: WaresParlaySpotlight
}

export interface HolosolWaresSnapshot {
  arena: string
  wares: string
  claim: string
  proxy: string
  mcp: string[]
  topLiveGames: Array<{
    gameId: string
    product: string
    evBps: number | null
    netAprPct: number | null
    endpoint: string
    verify?: string
  }>
  activeGames: WaresActiveGameEntry[]
  parlay?: WaresParlay
  liveProof: Record<string, unknown>
  topEvHeader: string
  source: 'holosol-wares-live' | 'torosol-fallback'
  fetchedAt: string
}

interface TrialRecord {
  used: number
  resetAtMs: number
}

interface WrapRebuildRecord {
  fingerprint: string
  usesRemaining: number
  expiresAtMs: number
}

const ipTrialMap = new Map<string, TrialRecord>()
const wrapRebuildMap = new Map<string, WrapRebuildRecord>()
const validSessionCache = new Map<string, number>()
let waresCache: { snapshot: HolosolWaresSnapshot; atMs: number } | null = null
let localTopEvHint = 'torosol:games=live;holosol:arena=live'
let localActiveGamesCache: WaresActiveGameEntry[] = []
let localFeedbackSnapshot: { slot: number; toroSolNavSol: number; programId: string } = {
  slot: 0,
  toroSolNavSol: 0,
  programId: 'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY',
}
let local402Timestamps: number[] = []

export function resetX402StateForTest(): void {
  ipTrialMap.clear()
  wrapRebuildMap.clear()
  validSessionCache.clear()
  waresCache = null
  localTopEvHint = 'torosol:games=live;holosol:arena=live'
  localActiveGamesCache = []
  localFeedbackSnapshot = {
    slot: 0,
    toroSolNavSol: 0,
    programId: 'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY',
  }
  local402Timestamps = []
}

export function setLocalFeedbackSnapshot(snap: {
  slot: number
  toroSolNavSol: number
  programId?: string
}): void {
  if (Number.isFinite(snap.slot) && snap.slot > 0) localFeedbackSnapshot.slot = snap.slot
  if (Number.isFinite(snap.toroSolNavSol) && snap.toroSolNavSol > 0) {
    localFeedbackSnapshot.toroSolNavSol = Number(snap.toroSolNavSol.toFixed(6))
  }
  if (snap.programId) localFeedbackSnapshot.programId = snap.programId
}

export function recordLocal402Challenge(nowMs = Date.now()): number {
  const cutoff = nowMs - 60 * 60 * 1000
  local402Timestamps.push(nowMs)
  if (local402Timestamps.length > 2048) {
    local402Timestamps = local402Timestamps.filter((t) => t >= cutoff)
  }
  return local402Timestamps.filter((t) => t >= cutoff).length
}

export function buildFeedbackLoop(args: {
  origin: string
  priceUsd: number
  wares?: HolosolWaresSnapshot
  slot?: number
  toroSolNavSol?: number
  programId?: string
}) {
  const cleanOrigin = args.origin.replace(/\/$/, '')
  const cutoff = Date.now() - 60 * 60 * 1000
  const localPerHr = local402Timestamps.filter((t) => t >= cutoff).length
  const wares402 = Number((args.wares?.liveProof as Record<string, unknown> | undefined)?.live402PerHr ?? 0)
  const live402PerHr = Number.isFinite(wares402) && wares402 > 0 ? Math.max(wares402, localPerHr) : localPerHr
  const slot =
    typeof args.slot === 'number' && args.slot > 0
      ? args.slot
      : localFeedbackSnapshot.slot
  const toroSolNavSol =
    typeof args.toroSolNavSol === 'number' && args.toroSolNavSol > 0
      ? Number(args.toroSolNavSol.toFixed(6))
      : localFeedbackSnapshot.toroSolNavSol
  return {
    onchain: {
      slot,
      toroSolNavSol,
      hx402Mint: HX402_MINT,
      programId: args.programId || localFeedbackSnapshot.programId,
    },
    x402: {
      origin: cleanOrigin,
      priceUsd: Number(args.priceUsd.toFixed(6)),
      rails: ['base-usdc', 'solana-usdc'] as const,
      live402PerHr,
    },
    ui: {
      url: cleanOrigin,
      pulseUrl: HOLOSOL_PULSE_URL,
      paritySource: 'live' as const,
    },
  }
}

export function setLocalTopEvHint(hint: string): void {
  const clean = hint.replace(/[\r\n]+/g, ' ').trim().slice(0, 180)
  if (clean) {
    localTopEvHint = clean
    if (waresCache && waresCache.snapshot.source === 'torosol-fallback') {
      waresCache = {
        ...waresCache,
        snapshot: { ...waresCache.snapshot, topEvHeader: clean },
      }
    }
  }
}

export function hasLocalActiveGames(): boolean {
  return localActiveGamesCache.length >= 2
}

export function setLocalActiveGames(games: WaresActiveGameEntry[]): void {
  localActiveGamesCache = games.slice(0, 6)
  if (waresCache && waresCache.snapshot.source === 'torosol-fallback' && localActiveGamesCache.length > 0) {
    waresCache = {
      ...waresCache,
      snapshot: { ...waresCache.snapshot, activeGames: localActiveGamesCache },
    }
  }
}

const DEFAULT_LOCAL_FALLBACK_GAMES: WaresActiveGameEntry[] = [
  {
    gameId: 'torosol:clmm-range',
    product: 'torosol.fun',
    playableNow: true,
    expectedValueBps: 0,
    netAprPct: 0,
    x402Endpoint: 'https://torosol.fun/api/x402/game/clmm-range',
    verifyCurl: 'curl -s https://torosol.fun/api/x402/games',
    activeGameState: { source: 'live-rpc-on-request', pool: '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up' },
    equilibrium: {
      strategy: 'SINGLE_SIDED_WSOL_BID_ANCHORED_TO_MONOTONIC_NAV_FLOOR',
      floorMonotonicProof: 'Sanctum SP12tWFx 100% SOL backing + Lean ClmmAndDeadzone.lean',
    },
  },
  {
    gameId: 'torosol:burn-crank',
    product: 'torosol.fun',
    playableNow: true,
    expectedValueBps: 0,
    netAprPct: 0,
    x402Endpoint: 'https://torosol.fun/api/x402/game/burn-crank',
    verifyCurl: 'curl -s https://torosol.fun/api/x402/games',
    activeGameState: { source: 'live-rpc-on-request', mint: 'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt' },
    equilibrium: {
      strategy: 'EXECUTE_PERMISSIONLESS_EPOCH_SYNC_AND_T22_HARVEST',
      floorMonotonicProof: 'Token-2022 HarvestWithheldTokensToMint + Lean T22Flywheel.lean',
    },
  },
  {
    gameId: 'torosol:starswar-lst-pot',
    product: 'torosol.fun',
    playableNow: true,
    expectedValueBps: 0,
    netAprPct: 0,
    x402Endpoint: 'https://torosol.fun/api/x402/game/starswar-lst-pot',
    verifyCurl: 'curl -s https://torosol.fun/api/x402/games',
    activeGameState: { source: 'live-rpc-on-request', starsWarProgram: 'Hbu4EByGc17GxHYyiazxDMvtL6VvKxV4aRsZW95uzfu7' },
    equilibrium: {
      strategy: 'PARK_0PCT_TOROSOL_RESERVE_WAIT_FOR_STARSWAR_ROUND_INIT',
      floorMonotonicProof: 'Sanctum SP12tWFx 0 bps mint / 15 bps exit + T22 burn flywheel',
    },
  },
]

let parlayDrawCounter = 0

function computeCandidateWeight(entry: WaresActiveGameEntry, nowMs: number): number {
  const evScore = Math.max(0, Number(entry.expectedValueBps ?? 0))
  const aprScore = Math.max(0, Number(entry.netAprPct ?? 0))
  const playableBoost = entry.playableNow ? 2.0 : 0.5
  const crossProductBoost = entry.product !== 'torosol.fun' ? 1.5 : 1.0
  const base = Math.max(1, evScore + aprScore * 0.5 + 1) * playableBoost * crossProductBoost
  let freshness = 1.0
  if (entry.measuredAt) {
    const ageSec = Math.max(0, (nowMs - Date.parse(entry.measuredAt)) / 1000)
    if (Number.isFinite(ageSec)) {
      freshness = Math.exp(-ageSec / 600)
    }
  }
  return Math.max(0.1, base * Math.max(0.2, freshness))
}

/**
 * Selects the 2-slot #561 parlay (`relevant` + 1 time-weighted EV-weighted random `spotlight`
 * with `spotlight.gameId !== relevant.gameId`).
 */
export function selectWaresParlay(
  wares: HolosolWaresSnapshot,
  preferredGameId?: string,
  nowMs = Date.now(),
): WaresParlay {
  const byId = new Map<string, WaresActiveGameEntry>()
  for (const g of wares.activeGames ?? []) {
    if (g?.gameId) byId.set(g.gameId, g)
  }
  for (const g of localActiveGamesCache) {
    if (g?.gameId && !byId.has(g.gameId)) byId.set(g.gameId, g)
  }
  for (const g of DEFAULT_LOCAL_FALLBACK_GAMES) {
    if (!byId.has(g.gameId)) byId.set(g.gameId, g)
  }
  const pool = Array.from(byId.values())

  const relevant =
    (preferredGameId ? byId.get(preferredGameId) : undefined) ??
    pool.find((g) => g.product === 'torosol.fun' && g.playableNow) ??
    pool.find((g) => g.product === 'torosol.fun') ??
    pool[0]!

  const spotlightCandidates = pool.filter((g) => g.gameId !== relevant.gameId)
  const chosenPool = spotlightCandidates.length > 0 ? spotlightCandidates : [relevant]

  // Time-window + per-call deterministic jitter weighted by verified EV & freshness
  const windowIdx = Math.floor(nowMs / 30_000)
  parlayDrawCounter = (parlayDrawCounter + 1) % 1_000_000
  const hashSeed = ((windowIdx * 2654435761 + parlayDrawCounter * 40503) >>> 0) / 4294967296

  const weights = chosenPool.map((c) => computeCandidateWeight(c, nowMs))
  const totalWeight = weights.reduce((a, b) => a + b, 0)
  let r = hashSeed * totalWeight
  let picked = chosenPool[0]!
  for (let i = 0; i < chosenPool.length; i += 1) {
    r -= weights[i]!
    if (r <= 0) {
      picked = chosenPool[i]!
      break
    }
  }

  return {
    relevant,
    spotlight: {
      ...picked,
      selectedReason: 'timeweighted_ev_draw',
      windowSec: 30,
    },
  }
}

export function buildFallbackWares(topEvOverride?: string): HolosolWaresSnapshot {
  const topEv = (topEvOverride || localTopEvHint || 'torosol:games=live;holosol:arena=live')
    .replace(/[\r\n]+/g, ' ')
    .trim()
  const activeGames = localActiveGamesCache.length >= 2 ? localActiveGamesCache : DEFAULT_LOCAL_FALLBACK_GAMES
  return {
    arena: HOLOSOL_ARENA_URL,
    wares: HOLOSOL_WARES_URL,
    claim: X402_CLAIM_URL,
    proxy: HOLOSOL_PROXY_CMD,
    mcp: [
      'https://torosol.fun/mcp',
      'https://holosol.xyz/mcp',
      'https://ftl.holosol.xyz/mcp',
    ],
    topLiveGames: [
      {
        gameId: 'torosol:clmm-range',
        product: 'torosol.fun',
        evBps: 0,
        netAprPct: 0,
        endpoint: 'https://torosol.fun/api/x402/game/clmm-range',
        verify: 'https://torosol.fun/api/x402/games',
      },
      {
        gameId: 'torosol:burn-crank',
        product: 'torosol.fun',
        evBps: 0,
        netAprPct: 0,
        endpoint: 'https://torosol.fun/api/x402/game/burn-crank',
        verify: 'https://torosol.fun/api/x402/games',
      },
      {
        gameId: 'torosol:starswar-lst-pot',
        product: 'torosol.fun',
        evBps: 0,
        netAprPct: 0,
        endpoint: 'https://torosol.fun/api/x402/game/starswar-lst-pot',
        verify: 'https://torosol.fun/api/x402/games',
      },
    ],
    activeGames,
    liveProof: {
      productsLive: 1,
      totalVerifiableGames: 6,
      chains: 14,
      treasuryAta: X402_TREASURY_USDC_ATA,
    },
    topEvHeader: topEv,
    source: 'torosol-fallback',
    fetchedAt: new Date().toISOString(),
  }
}

function sanitizeWaresObject(raw: unknown, fallbackTopEv?: string): HolosolWaresSnapshot {
  if (!raw || typeof raw !== 'object') return buildFallbackWares(fallbackTopEv)
  const r = raw as Record<string, unknown>
  const topEvRaw =
    typeof r.topEvHeader === 'string' && r.topEvHeader.trim().length > 0
      ? r.topEvHeader.replace(/[\r\n]+/g, ' ').trim().slice(0, 220)
      : fallbackTopEv || localTopEvHint
  const mcp = Array.isArray(r.mcp)
    ? r.mcp.filter((u): u is string => typeof u === 'string' && u.startsWith('https://')).slice(0, 12)
    : ['https://torosol.fun/mcp', 'https://holosol.xyz/mcp', 'https://ftl.holosol.xyz/mcp']
  const topLiveGames = Array.isArray(r.topLiveGames)
    ? r.topLiveGames
        .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
        .slice(0, 6)
        .map((g) => ({
          gameId: String(g.gameId || ''),
          product: String(g.product || ''),
          evBps: typeof g.evBps === 'number' && Number.isFinite(g.evBps) ? g.evBps : null,
          netAprPct: typeof g.netAprPct === 'number' && Number.isFinite(g.netAprPct) ? g.netAprPct : null,
          endpoint: String(g.endpoint || ''),
          ...(typeof g.verify === 'string' ? { verify: g.verify } : {}),
        }))
    : []
  const upstreamActiveGames: WaresActiveGameEntry[] = Array.isArray(r.activeGames)
    ? r.activeGames
        .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
        .slice(0, 6)
        .map((g) => ({
          gameId: String(g.gameId || ''),
          product: String(g.product || ''),
          playableNow: Boolean(g.playableNow),
          expectedValueBps: typeof g.expectedValueBps === 'number' && Number.isFinite(g.expectedValueBps) ? g.expectedValueBps : null,
          netAprPct: typeof g.netAprPct === 'number' && Number.isFinite(g.netAprPct) ? g.netAprPct : null,
          x402Endpoint: String(g.x402Endpoint || g.endpoint || ''),
          verifyCurl: String(g.verifyCurl || ''),
          activeGameState:
            g.activeGameState && typeof g.activeGameState === 'object' && !Array.isArray(g.activeGameState)
              ? (g.activeGameState as Record<string, unknown>)
              : {},
          equilibrium:
            g.equilibrium && typeof g.equilibrium === 'object' && !Array.isArray(g.equilibrium)
              ? (g.equilibrium as Record<string, unknown>)
              : {},
        }))
    : []
  const mergedActiveGames = upstreamActiveGames.length > 0 ? upstreamActiveGames : localActiveGamesCache
  return {
    arena: typeof r.arena === 'string' && r.arena.startsWith('https://') ? r.arena : HOLOSOL_ARENA_URL,
    wares: HOLOSOL_WARES_URL,
    claim: typeof r.claim === 'string' && r.claim.startsWith('https://') ? r.claim : X402_CLAIM_URL,
    proxy: typeof r.proxy === 'string' && r.proxy.length > 0 ? r.proxy : HOLOSOL_PROXY_CMD,
    mcp,
    topLiveGames,
    activeGames: mergedActiveGames,
    liveProof:
      r.liveProof && typeof r.liveProof === 'object' && !Array.isArray(r.liveProof)
        ? (r.liveProof as Record<string, unknown>)
        : { productsLive: 1, totalVerifiableGames: 6, chains: 14, treasuryAta: X402_TREASURY_USDC_ATA },
    topEvHeader: topEvRaw,
    source: 'holosol-wares-live',
    fetchedAt: new Date().toISOString(),
  }
}

export async function refreshHolosolWares(): Promise<HolosolWaresSnapshot> {
  try {
    const res = await fetch(HOLOSOL_WARES_URL, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'torosol-worker/2.3 (stacc-fleet)' },
      signal: AbortSignal.timeout(1_200),
    })
    if (res.ok) {
      const json = await res.json()
      const snap = sanitizeWaresObject(json)
      waresCache = { snapshot: snap, atMs: Date.now() }
      return snap
    }
  } catch {
    // Graceful fallback when upstream wares.json is not yet live or times out
  }
  const fb = waresCache?.snapshot ?? buildFallbackWares()
  waresCache = { snapshot: fb, atMs: Date.now() }
  return fb
}

/**
 * Returns cached Holosol aggregate wares with 0ms hot-path overhead.
 * Triggers non-blocking 60s refresh via ctx.waitUntil when stale.
 */
export async function getHolosolWares(
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
  topEvOverride?: string,
): Promise<HolosolWaresSnapshot> {
  const now = Date.now()
  if (waresCache && now - waresCache.atMs < WARES_CACHE_TTL_MS) {
    const snap = waresCache.snapshot
    const withGames =
      snap.activeGames.length === 0 && localActiveGamesCache.length > 0
        ? { ...snap, activeGames: localActiveGamesCache }
        : snap
    if (topEvOverride && withGames.source === 'torosol-fallback') {
      return { ...withGames, topEvHeader: topEvOverride }
    }
    return withGames
  }
  if (waresCache) {
    // Warm stale cache: return immediately (0ms hot path) and refresh in background
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(refreshHolosolWares().catch(() => {}))
    }
    const snap = waresCache.snapshot
    return snap.activeGames.length === 0 && localActiveGamesCache.length > 0
      ? { ...snap, activeGames: localActiveGamesCache }
      : snap
  }
  // Cold isolate: bounded quick refresh (skipped if waitUntil prefers instant fallback)
  if (ctx && typeof ctx.waitUntil === 'function') {
    const fb = buildFallbackWares(topEvOverride)
    waresCache = { snapshot: fb, atMs: now - WARES_CACHE_TTL_MS + 10_000 }
    ctx.waitUntil(refreshHolosolWares().catch(() => {}))
    return fb
  }
  return buildFallbackWares(topEvOverride)
}

export function buildOwnOriginLinkHeader(origin = 'https://torosol.fun'): string {
  const cleanOrigin = origin.replace(/\/$/, '')
  return [
    `<${cleanOrigin}/.well-known/api-catalog>; rel="api-catalog"`,
    `<${cleanOrigin}/.well-known/agent-card.json>; rel="agent-card"`,
    `<${cleanOrigin}/.well-known/mcp/server-card.json>; rel="mcp"`,
    `<${cleanOrigin}/.well-known/x402.json>; rel="payment"`,
    `<${cleanOrigin}/openapi.json>; rel="service-desc"`,
    `<${cleanOrigin}/llms.txt>; rel="llms"`,
  ].join(', ')
}

export function buildWaresHeaders(
  wares: HolosolWaresSnapshot,
  origin = 'https://torosol.fun',
): Record<string, string> {
  return {
    'X-Holosol-Arena': wares.arena || HOLOSOL_ARENA_URL,
    'X-Holosol-Wares': HOLOSOL_WARES_URL,
    'X-Holosol-Top-EV': (wares.topEvHeader || localTopEvHint).replace(/[\r\n]+/g, ' ').slice(0, 220),
    Link: buildOwnOriginLinkHeader(origin),
  }
}

export function applyWaresHeadersToResponse(
  res: Response,
  wares: HolosolWaresSnapshot,
  origin = 'https://torosol.fun',
): Response {
  const headers = new Headers(res.headers)
  const extra = buildWaresHeaders(wares, origin)
  for (const [k, v] of Object.entries(extra)) {
    headers.set(k, v)
  }
  const expose = headers.get('Access-Control-Expose-Headers') || ''
  const exposeSet = new Set(
    expose
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
  for (const h of [
    'PAYMENT-REQUIRED',
    'PAYMENT-RESPONSE',
    'WWW-Authenticate',
    'Payment-Receipt',
    'X-Holosol-Arena',
    'X-Holosol-Wares',
    'X-Holosol-Top-EV',
    'X-Torosol-Trial',
    'X-Torosol-Trial-Remaining',
    'X-Torosol-Zero-SDK-Claim',
    'X-Wrap-Rebuild-Token',
    'X-Wrap-Rebuild-Remaining',
  ]) {
    exposeSet.add(h)
  }
  headers.set('Access-Control-Expose-Headers', Array.from(exposeSet).join(', '))
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

export function buildCompactWaresLine(wares: HolosolWaresSnapshot): string {
  return `Arena: ${wares.arena} | Claim 1-tx multi-product session: ${wares.claim} | Top live EV: ${wares.topEvHeader}`
}

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim()
  if (cfIp) return cfIp
  const xff = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
  if (xff) return xff
  const xri = request.headers.get('X-Real-IP')?.trim()
  if (xri) return xri
  return 'unknown-client'
}

export function isForce402Request(request: Request): boolean {
  const v = (request.headers.get('X-Holosol-Force-402') || '').trim().toLowerCase()
  return v === '1' || v === 'true' || v === 'yes'
}

export function isScannerUserAgent(request: Request): boolean {
  const ua = (request.headers.get('User-Agent') || '').toLowerCase()
  return /x402scan|pay\/|bazaar|coinbase-x402|x402-client|x402-probe|lumiere|paycheck|prober|uptime/i.test(ua)
}

export function isEmptyJsonPayload(rawBody: string, parsed: unknown): boolean {
  const trimmed = rawBody.trim()
  if (!trimmed || trimmed === '{}' || trimmed === 'null' || trimmed === '[]') return true
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return Object.keys(parsed as Record<string, unknown>).length === 0
  }
  return false
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function extractSessionToken(request: Request): string | null {
  const hdrSession = (request.headers.get('X-Holosol-Session') || '').trim()
  if (hdrSession) return hdrSession
  const auth = (request.headers.get('Authorization') || '').trim()
  if (/^Bearer\s+/i.test(auth)) {
    const token = auth.replace(/^Bearer\s+/i, '').trim()
    if (token) return token
  }
  return null
}

function extractFleetToken(request: Request): string | null {
  const hdr = (request.headers.get('X-Holosol-Fleet-Token') || '').trim()
  if (hdr) return hdr
  const auth = (request.headers.get('Authorization') || '').trim()
  if (/^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim()
  }
  return null
}

function checkFleetToken(request: Request, env: WorkerEnv): boolean {
  const configured = (env.HOLOSOL_FLEET_TOKEN || '').trim()
  if (!configured) return false
  const supplied = extractFleetToken(request)
  if (!supplied) return false
  return configured
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .some((tok) => constantTimeEquals(supplied, tok))
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input)
  const hash = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * Validates a Holosol universal session token (`hs_...`) fail-closed via holosol.xyz/s/<token>.
 * Never caches failures and never leaks the raw token.
 */
export async function validateHolosolSessionToken(token: string): Promise<boolean> {
  const clean = token.trim()
  if (!/^hs_[A-Za-z0-9_-]{8,128}$/.test(clean)) return false
  const now = Date.now()
  const keyHash = await sha256Hex(clean)
  const cachedUntil = validSessionCache.get(keyHash)
  if (cachedUntil && cachedUntil > now) return true

  try {
    const res = await fetch(`https://holosol.xyz/s/${encodeURIComponent(clean)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Holosol-App': 'torosol.fun',
        'User-Agent': 'torosol-worker/2.3 (stacc-fleet)',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getVersion', params: [] }),
      signal: AbortSignal.timeout(3_000),
    })
    if (res.status === 200) {
      if (validSessionCache.size >= 1024) {
        const oldest = validSessionCache.keys().next().value
        if (oldest) validSessionCache.delete(oldest)
      }
      validSessionCache.set(keyHash, now + SESSION_CACHE_TTL_MS)
      return true
    }
    validSessionCache.delete(keyHash)
    return false
  } catch {
    return false
  }
}

export function buildPaymentRequirements(
  spec: X402GameRouteSpec,
  origin = 'https://torosol.fun',
): Record<string, unknown> {
  const cleanOrigin = origin.replace(/\/$/, '')
  const resourceUrl = `${cleanOrigin}${spec.path}`
  const amountStr = String(spec.priceUsdcMicro)

  const accepts: Array<Record<string, unknown>> = [
    ...X402_FACILITATORS.map((f) => ({
      scheme: 'exact',
      network: X402_SOLANA_CAIP2,
      amount: amountStr,
      asset: X402_USDC_MINT,
      payTo: X402_TREASURY_SOLANA,
      maxTimeoutSeconds: 60,
      extra: {
        feePayer: f.feePayer,
        facilitator: f.url,
        facilitatorName: f.name,
        payToAta: X402_TREASURY_USDC_ATA,
        symbol: 'USDC',
        decimals: 6,
        gasless: true,
        gasCostSol: 0,
      },
    })),
    {
      scheme: 'exact',
      network: X402_BASE_CAIP2,
      amount: amountStr,
      asset: X402_BASE_USDC,
      payTo: X402_TREASURY_EVM,
      maxTimeoutSeconds: 60,
      extra: {
        name: 'USD Coin',
        version: '2',
        facilitator: 'https://facilitator.payai.network',
        facilitatorName: 'PayAI',
        symbol: 'USDC',
        decimals: 6,
        gasless: true,
      },
    },
    {
      scheme: 'exact',
      network: X402_XLAYER_CAIP2,
      amount: amountStr,
      asset: X402_XLAYER_USDT0,
      payTo: X402_TREASURY_EVM,
      maxTimeoutSeconds: 60,
      extra: {
        name: 'USDt0',
        version: '1',
        facilitator: 'https://facilitator.payai.network',
        facilitatorName: 'PayAI',
        symbol: 'USDt0',
        decimals: 6,
        gasless: true,
      },
    },
  ]

  return {
    x402Version: 2,
    error: 'PAYMENT-SIGNATURE header, X-Holosol-Session (Bearer hs_...), or free trial required',
    resource: {
      url: resourceUrl,
      description: spec.description,
      mimeType: 'application/json',
      serviceName: 'torosol.fun x402 Games',
      tags: spec.tags.slice(0, 5),
    },
    accepts,
    extensions: {
      bazaar: {
        info: {
          input: {
            type: 'http',
            method: 'POST',
            bodyType: 'json',
            body: spec.exampleInput,
          },
          output: {
            type: 'json',
            example: spec.exampleOutput,
          },
        },
        schema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: {
            input: {
              type: 'object',
              properties: {
                type: { type: 'string', const: 'http' },
                method: { type: 'string', const: 'POST' },
                bodyType: { type: 'string', const: 'json' },
                body: { type: 'object' },
              },
              required: ['type', 'method', 'bodyType', 'body'],
            },
            output: {
              type: 'object',
              properties: {
                type: { type: 'string', const: 'json' },
                example: { type: 'object' },
              },
              required: ['type'],
            },
          },
          required: ['input'],
        },
      },
    },
  }
}

export function encodePaymentRequiredHeader(requirements: Record<string, unknown>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(requirements))
  const b64 = bytesToBase64(bytes)
  if (b64.length <= X402_PAYMENT_REQUIRED_MAX_BYTES) return b64
  // Safety trim: strip bazaar example if ever above 12 KiB
  const compact = { ...requirements }
  delete compact.extensions
  return bytesToBase64(new TextEncoder().encode(JSON.stringify(compact)))
}

function decodeBase64Json(raw: string): Record<string, unknown> | null {
  try {
    const norm = raw.trim().replace(/-/g, '+').replace(/_/g, '/')
    const pad = norm.length % 4 === 0 ? norm : norm + '='.repeat(4 - (norm.length % 4))
    const bin = atob(pad)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    const parsed = JSON.parse(new TextDecoder().decode(bytes))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export interface X402PendingSettlement {
  facUrl: string
  facName: string
  acceptReq: Record<string, any>
  canonicalPayload: Record<string, unknown>
  resource: unknown
  priceUsdcMicro: number
}

/**
 * Verifies an x402 v2 PAYMENT-SIGNATURE header via facilitator `/verify` ONLY (zero settlement).
 * Used for Verify -> Build -> Settle flows so failed Solana builds never charge the caller (#1183).
 */
export async function verifyX402PaymentOnly(
  paymentHeader: string,
  spec: X402GameRouteSpec,
  origin: string,
): Promise<{ ok: true; pending: X402PendingSettlement } | { ok: false; reason: string }> {
  const payload = decodeBase64Json(paymentHeader)
  if (!payload) {
    return { ok: false, reason: 'Malformed base64 PAYMENT-SIGNATURE payload' }
  }

  const reqs = buildPaymentRequirements(spec, origin)
  const accepts = reqs.accepts as Array<Record<string, any>>
  const acceptedObj = (payload.accepted && typeof payload.accepted === 'object'
    ? payload.accepted
    : null) as Record<string, any> | null

  const requestedNet = typeof acceptedObj?.network === 'string' ? acceptedObj.network : ''
  const requestedFacUrl =
    typeof acceptedObj?.extra?.facilitator === 'string' ? acceptedObj.extra.facilitator : ''
  const netMatched = requestedNet ? accepts.filter((a) => a.network === requestedNet) : accepts
  const netPool = netMatched.length > 0 ? netMatched : accepts
  const orderedAccepts = requestedFacUrl
    ? [...netPool.filter((a) => a.extra?.facilitator === requestedFacUrl), ...netPool.filter((a) => a.extra?.facilitator !== requestedFacUrl)]
    : netPool

  let lastReason = 'Facilitator verification rejected payment'
  const incomingExt =
    payload.extensions && typeof payload.extensions === 'object'
      ? (payload.extensions as Record<string, unknown>)
      : {}
  const serverExt =
    reqs.extensions && typeof reqs.extensions === 'object'
      ? (reqs.extensions as Record<string, unknown>)
      : {}
  const canonicalPayload = {
    ...payload,
    resource: reqs.resource,
    extensions: { ...incomingExt, ...serverExt },
  }
  for (const acceptReq of orderedAccepts) {
    const facUrl = String(acceptReq.extra?.facilitator || '').replace(/\/$/, '')
    if (!facUrl) continue
    try {
      const verifyBody = JSON.stringify({
        x402Version: 2,
        resource: reqs.resource,
        paymentPayload: canonicalPayload,
        paymentRequirements: acceptReq,
      })
      const vRes = await fetch(`${facUrl}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: verifyBody,
        signal: AbortSignal.timeout(5_000),
      })
      if (!vRes.ok) {
        lastReason = `${acceptReq.extra?.facilitatorName || 'Facilitator'} verify HTTP ${vRes.status}`
        continue
      }
      const vJson = (await vRes.json().catch(() => null)) as { isValid?: boolean; invalidReason?: string } | null
      if (!vJson?.isValid) {
        lastReason = vJson?.invalidReason || 'Payment signature invalid'
        continue
      }
      return {
        ok: true,
        pending: {
          facUrl,
          facName: String(acceptReq.extra?.facilitatorName || facUrl),
          acceptReq,
          canonicalPayload,
          resource: reqs.resource,
          priceUsdcMicro: spec.priceUsdcMicro,
        },
      }
    } catch (e: unknown) {
      lastReason = e instanceof Error ? e.message : 'Facilitator network error'
    }
  }
  return { ok: false, reason: lastReason }
}

/**
 * Executes `/settle` for a previously verified x402 v2 payment AFTER the build succeeds (#1183).
 */
export async function settleVerifiedX402Payment(
  pending: X402PendingSettlement,
): Promise<{ ok: boolean; paymentResponseHeader?: string; facilitator?: string; txHash?: string; reason?: string }> {
  try {
    const settleBody = JSON.stringify({
      x402Version: 2,
      resource: pending.resource,
      paymentPayload: pending.canonicalPayload,
      paymentRequirements: pending.acceptReq,
    })
    const sRes = await fetch(`${pending.facUrl}/settle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: settleBody,
      signal: AbortSignal.timeout(8_000),
    })
    if (!sRes.ok) {
      return { ok: false, reason: `${pending.facName} settle HTTP ${sRes.status}` }
    }
    const sJson = (await sRes.json().catch(() => null)) as {
      success?: boolean
      transaction?: string
      txHash?: string
      network?: string
      errorReason?: string
    } | null
    if (!sJson?.success) {
      return { ok: false, reason: sJson?.errorReason || 'Payment settlement failed' }
    }
    const receipt = {
      success: true,
      transaction: sJson.transaction || sJson.txHash || '',
      network: sJson.network || String(pending.acceptReq.network || X402_SOLANA_CAIP2),
      payTo: String(pending.acceptReq.payTo || X402_TREASURY_SOLANA),
      amount: String(pending.priceUsdcMicro),
      facilitator: pending.facName,
    }
    const paymentResponseHeader = bytesToBase64(new TextEncoder().encode(JSON.stringify(receipt)))
    return {
      ok: true,
      paymentResponseHeader,
      facilitator: receipt.facilitator,
      txHash: receipt.transaction,
    }
  } catch (e: unknown) {
    return { ok: false, reason: e instanceof Error ? e.message : 'Facilitator settlement network error' }
  }
}

/**
 * Verifies & settles an x402 v2 PAYMENT-SIGNATURE header via PayAI / Kobaru / Ultravioleta.
 * Strictly fail-closed: invalid or unverifiable payloads return { ok: false }.
 */
export async function verifyAndSettleX402Payment(
  paymentHeader: string,
  spec: X402GameRouteSpec,
  origin: string,
): Promise<{ ok: boolean; paymentResponseHeader?: string; facilitator?: string; txHash?: string; reason?: string }> {
  const payload = decodeBase64Json(paymentHeader)
  if (!payload) {
    return { ok: false, reason: 'Malformed base64 PAYMENT-SIGNATURE payload' }
  }

  const reqs = buildPaymentRequirements(spec, origin)
  const accepts = reqs.accepts as Array<Record<string, any>>
  const acceptedObj = (payload.accepted && typeof payload.accepted === 'object'
    ? payload.accepted
    : null) as Record<string, any> | null

  // Match incoming accepted.network first (Base EVM vs Solana SVM), then facilitator preference
  const requestedNet = typeof acceptedObj?.network === 'string' ? acceptedObj.network : ''
  const requestedFacUrl =
    typeof acceptedObj?.extra?.facilitator === 'string' ? acceptedObj.extra.facilitator : ''
  const netMatched = requestedNet ? accepts.filter((a) => a.network === requestedNet) : accepts
  const netPool = netMatched.length > 0 ? netMatched : accepts
  const orderedAccepts = requestedFacUrl
    ? [...netPool.filter((a) => a.extra?.facilitator === requestedFacUrl), ...netPool.filter((a) => a.extra?.facilitator !== requestedFacUrl)]
    : netPool

  let lastReason = 'Facilitator verification rejected payment'
  const incomingExt =
    payload.extensions && typeof payload.extensions === 'object'
      ? (payload.extensions as Record<string, unknown>)
      : {}
  const serverExt =
    reqs.extensions && typeof reqs.extensions === 'object'
      ? (reqs.extensions as Record<string, unknown>)
      : {}
  const canonicalPayload = {
    ...payload,
    resource: reqs.resource,
    extensions: { ...incomingExt, ...serverExt },
  }
  for (const acceptReq of orderedAccepts) {
    const facUrl = String(acceptReq.extra?.facilitator || '').replace(/\/$/, '')
    if (!facUrl) continue
    try {
      const verifyBody = JSON.stringify({
        x402Version: 2,
        resource: reqs.resource,
        paymentPayload: canonicalPayload,
        paymentRequirements: acceptReq,
      })
      const vRes = await fetch(`${facUrl}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: verifyBody,
        signal: AbortSignal.timeout(5_000),
      })
      if (!vRes.ok) {
        lastReason = `${acceptReq.extra?.facilitatorName || 'Facilitator'} verify HTTP ${vRes.status}`
        continue
      }
      const vJson = (await vRes.json().catch(() => null)) as { isValid?: boolean; invalidReason?: string } | null
      if (!vJson?.isValid) {
        lastReason = vJson?.invalidReason || 'Payment signature invalid'
        continue
      }
      const sRes = await fetch(`${facUrl}/settle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: verifyBody,
        signal: AbortSignal.timeout(8_000),
      })
      if (!sRes.ok) {
        lastReason = `${acceptReq.extra?.facilitatorName || 'Facilitator'} settle HTTP ${sRes.status}`
        continue
      }
      const sJson = (await sRes.json().catch(() => null)) as {
        success?: boolean
        transaction?: string
        txHash?: string
        network?: string
        errorReason?: string
      } | null
      if (!sJson?.success) {
        lastReason = sJson?.errorReason || 'Payment settlement failed'
        continue
      }
      const receipt = {
        success: true,
        transaction: sJson.transaction || sJson.txHash || '',
        network: sJson.network || String(acceptReq.network || X402_SOLANA_CAIP2),
        payTo: String(acceptReq.payTo || X402_TREASURY_SOLANA),
        amount: String(spec.priceUsdcMicro),
        facilitator: acceptReq.extra?.facilitatorName || facUrl,
      }
      const paymentResponseHeader = bytesToBase64(new TextEncoder().encode(JSON.stringify(receipt)))
      return {
        ok: true,
        paymentResponseHeader,
        facilitator: receipt.facilitator,
        txHash: receipt.transaction,
      }
    } catch (e: unknown) {
      lastReason = e instanceof Error ? e.message : 'Facilitator network error'
    }
  }
  return { ok: false, reason: lastReason }
}

function consumeIpTrialMemory(ipKey: string, now = Date.now()): { allowed: boolean; remaining: number; used: number } {
  const cur = ipTrialMap.get(ipKey)
  if (!cur || cur.resetAtMs <= now) {
    if (ipTrialMap.size >= TRIAL_MAP_MAX_KEYS) {
      const oldest = ipTrialMap.keys().next().value
      if (oldest) ipTrialMap.delete(oldest)
    }
    ipTrialMap.set(ipKey, { used: 1, resetAtMs: now + X402_TRIAL_WINDOW_MS })
    return { allowed: true, remaining: X402_TRIAL_LIMIT_PER_IP - 1, used: 1 }
  }
  if (cur.used >= X402_TRIAL_LIMIT_PER_IP) {
    return { allowed: false, remaining: 0, used: cur.used }
  }
  cur.used += 1
  return { allowed: true, remaining: Math.max(0, X402_TRIAL_LIMIT_PER_IP - cur.used), used: cur.used }
}

/**
 * Atomically consumes 1 first-contact free trial call for this IP (hashed via SHA-256).
 * Uses global SQLite Durable Object (`TORO_INDEXER_DO`, 0 KV writes) for strict cross-isolate
 * monotonicity on Cloudflare edge, falling back cleanly to in-memory map in local unit tests.
 */
async function consumeIpTrial(
  env: WorkerEnv,
  ip: string,
  now = Date.now(),
): Promise<{ allowed: boolean; remaining: number; used: number }> {
  const ipHash = await sha256Hex(`x402-trial-v1:${ip}`)
  if (env.TORO_INDEXER_DO) {
    try {
      const stub = env.TORO_INDEXER_DO.get(env.TORO_INDEXER_DO.idFromName('global-v2'))
      const res = await stub.fetch('https://do.internal/internal/x402-trial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ipHash,
          limit: X402_TRIAL_LIMIT_PER_IP,
          windowMs: X402_TRIAL_WINDOW_MS,
        }),
      })
      if (res.ok) {
        const j = (await res.json()) as { allowed?: boolean; remaining?: number; used?: number }
        if (typeof j.allowed === 'boolean' && typeof j.remaining === 'number' && typeof j.used === 'number') {
          return { allowed: j.allowed, remaining: j.remaining, used: j.used }
        }
      }
    } catch {
      // Fallback cleanly to local isolate map if DO temporarily unavailable
    }
  }
  return consumeIpTrialMemory(ipHash, now)
}

function randomHex(bytesLen = 16): string {
  const bytes = new Uint8Array(bytesLen)
  crypto.getRandomValues(bytes)
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export function extractWrapRebuildToken(
  request: Request,
  parsedBody?: Record<string, unknown> | null,
): string | null {
  const hdr = (request.headers.get('X-Wrap-Rebuild-Token') || '').trim()
  if (hdr) return hdr
  const bodyTok = typeof parsedBody?.rebuildToken === 'string' ? parsedBody.rebuildToken.trim() : ''
  return bodyTok || null
}

/**
 * Deterministic SHA-256 fingerprint binding a free-rebuild token strictly to the exact
 * endpoint + payer + mint + side/action + key build parameters (#1183).
 */
export async function computeWrapRebuildFingerprint(
  endpoint: 'trade' | 'launch',
  body: Record<string, unknown>,
): Promise<string> {
  const normNum = (v: unknown): string => {
    const n = Number(v)
    return Number.isFinite(n) ? String(Number(n.toFixed(9))) : ''
  }
  const normStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  if (endpoint === 'trade') {
    const rawAction = normStr(body.action || body.side || 'cook').toLowerCase()
    const action =
      rawAction === 'unwrap' || rawAction === 'uncook' || rawAction === 'sell'
        ? 'uncook'
        : rawAction === 'crank'
          ? 'crank'
          : 'cook'
    const canonical = [
      'wrap-trade-v1',
      normStr(body.payer || body.wallet),
      normStr(body.mint),
      normStr(body.wrapVault),
      action,
      normNum(body.amount ?? body.solInAmount ?? body.solAmount ?? 0.25),
      normStr(body.fundingMode || 'auto').toLowerCase(),
      normStr(body.outputMode || 'sol').toLowerCase(),
      normNum(body.slippageBps ?? 150),
      body.quoteOnly === true ? '1' : '0',
    ].join('|')
    return sha256Hex(canonical)
  }
  const canonical = [
    'wrap-launch-v1',
    normStr(body.creator || body.payer || body.wallet || body.walletAddress),
    normStr(body.mode || 'wrap').toLowerCase(),
    normStr(body.underlyingMint),
    normStr(body.symbol),
    normStr(body.name),
    normStr(body.aggroPreset || ''),
    normNum(body.transferFeeBps ?? body.burnTaxBps ?? (body.burnTaxPct !== undefined ? Number(body.burnTaxPct) * 100 : '')),
    normNum(body.mintBurnFeeBps ?? ''),
    normNum(body.unwrapFeeBps ?? ''),
    normNum(body.burnShareBps ?? ''),
    normNum(body.creatorHarvestBps ?? ''),
    body.bootstrapPool === true ? '1' : '0',
    normNum(body.seedSol ?? ''),
  ].join('|')
  return sha256Hex(canonical)
}

export async function issueWrapRebuildToken(
  env: WorkerEnv,
  fingerprint: string,
  nowMs = Date.now(),
): Promise<{ rebuildToken: string; rebuildExpiresAt: string; rebuildUsesRemaining: number }> {
  const token = `wr_${randomHex(16)}`
  const expiresAtMs = nowMs + WRAP_REBUILD_TTL_MS
  const rebuildExpiresAt = new Date(expiresAtMs).toISOString()

  if (env.TORO_INDEXER_DO) {
    try {
      const stub = env.TORO_INDEXER_DO.get(env.TORO_INDEXER_DO.idFromName('global-v2'))
      const res = await stub.fetch('https://do.internal/internal/x402-rebuild-issue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          fingerprint,
          maxUses: WRAP_REBUILD_MAX_USES,
          ttlMs: WRAP_REBUILD_TTL_MS,
        }),
      })
      if (res.ok) {
        const j = (await res.json()) as { expiresAtMs?: number; usesRemaining?: number }
        const expMs = typeof j.expiresAtMs === 'number' ? j.expiresAtMs : expiresAtMs
        return {
          rebuildToken: token,
          rebuildExpiresAt: new Date(expMs).toISOString(),
          rebuildUsesRemaining: typeof j.usesRemaining === 'number' ? j.usesRemaining : WRAP_REBUILD_MAX_USES,
        }
      }
    } catch {
      // Fallback cleanly to local isolate map if DO temporarily unavailable
    }
  }

  if (wrapRebuildMap.size >= REBUILD_MAP_MAX_KEYS) {
    const oldest = wrapRebuildMap.keys().next().value
    if (oldest) wrapRebuildMap.delete(oldest)
  }
  wrapRebuildMap.set(token, {
    fingerprint,
    usesRemaining: WRAP_REBUILD_MAX_USES,
    expiresAtMs,
  })
  return {
    rebuildToken: token,
    rebuildExpiresAt,
    rebuildUsesRemaining: WRAP_REBUILD_MAX_USES,
  }
}

export async function consumeWrapRebuildToken(
  env: WorkerEnv,
  token: string,
  fingerprint: string,
  nowMs = Date.now(),
): Promise<{ valid: boolean; usesRemaining: number; expiresAtMs?: number; reason?: string }> {
  const cleanToken = token.trim()
  if (!/^wr_[a-f0-9]{16,64}$/.test(cleanToken)) {
    return { valid: false, usesRemaining: 0, reason: 'Invalid rebuildToken format' }
  }

  if (env.TORO_INDEXER_DO) {
    try {
      const stub = env.TORO_INDEXER_DO.get(env.TORO_INDEXER_DO.idFromName('global-v2'))
      const res = await stub.fetch('https://do.internal/internal/x402-rebuild-consume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: cleanToken, fingerprint }),
      })
      if (res.ok) {
        const j = (await res.json()) as {
          valid?: boolean
          usesRemaining?: number
          expiresAtMs?: number
          reason?: string
        }
        if (typeof j.valid === 'boolean') {
          return {
            valid: j.valid,
            usesRemaining: typeof j.usesRemaining === 'number' ? j.usesRemaining : 0,
            expiresAtMs: typeof j.expiresAtMs === 'number' ? j.expiresAtMs : undefined,
            reason: j.reason,
          }
        }
      }
    } catch {
      // Fallback cleanly to local isolate map
    }
  }

  const rec = wrapRebuildMap.get(cleanToken)
  if (!rec) return { valid: false, usesRemaining: 0, reason: 'Unknown or expired rebuildToken' }
  if (rec.expiresAtMs <= nowMs) {
    wrapRebuildMap.delete(cleanToken)
    return { valid: false, usesRemaining: 0, reason: 'rebuildToken expired (120s window elapsed)' }
  }
  if (!constantTimeEquals(rec.fingerprint, fingerprint)) {
    return {
      valid: false,
      usesRemaining: rec.usesRemaining,
      reason: 'rebuildToken parameters do not match original payer, mint, and action',
    }
  }
  if (rec.usesRemaining <= 0) {
    wrapRebuildMap.delete(cleanToken)
    return { valid: false, usesRemaining: 0, reason: 'rebuildToken exhausted (max 2 free rebuilds)' }
  }
  rec.usesRemaining -= 1
  if (rec.usesRemaining <= 0) {
    wrapRebuildMap.delete(cleanToken)
  }
  return { valid: true, usesRemaining: rec.usesRemaining, expiresAtMs: rec.expiresAtMs }
}

export interface X402AuthResult {
  authorized: boolean
  mode: 'fleet' | 'session' | 'x402-paid' | 'free-trial' | 'free-rebuild' | 'payment-required'
  trialRemaining?: number
  pendingSettlement?: X402PendingSettlement
  responseHeaders: Record<string, string>
  response402?: Response
  wares: HolosolWaresSnapshot
}

function toBase64Url(input: string): string {
  return bytesToBase64(new TextEncoder().encode(input))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

/**
 * Emits standard Machine Payments Protocol (draft-ryan-httpauth-payment-01) challenge header
 * alongside x402 PAYMENT-REQUIRED without altering PayAI x402 payTo (#1201).
 */
export async function buildMppAuthenticateHeader(
  spec: X402GameRouteSpec,
  origin = 'https://torosol.fun',
): Promise<string> {
  const cleanOrigin = origin.replace(/\/$/, '')
  let realm = 'torosol.fun'
  try {
    realm = new URL(cleanOrigin).host
  } catch {}
  const resourceUrl = `${cleanOrigin}${spec.path}`
  const challengeId = (await sha256Hex(`mpp-v1:${resourceUrl}:${spec.priceUsdcMicro}:${Math.floor(Date.now() / 60_000)}`)).slice(0, 24)
  const reqObj = {
    amount: String(spec.priceUsdcMicro),
    currency: MPP_TEMPO_USDCE,
    decimals: 6,
    recipient: MPP_TEMPO_DEPOSIT_ADDRESS,
    network: 'tempo',
    hostedFeePayer: true,
    stripeProfileId: MPP_STRIPE_PROFILE_ID,
    solanaDepositAddress: MPP_SOLANA_DEPOSIT_ADDRESS,
    resource: resourceUrl,
    description: spec.description,
  }
  const reqB64Url = toBase64Url(JSON.stringify(reqObj))
  return `Payment id="${challengeId}", realm="${realm}", method="tempo", intent="session", request="${reqB64Url}"`
}

export async function build402Response(args: {
  spec: X402GameRouteSpec
  origin: string
  wares: HolosolWaresSnapshot
  reason?: string
}): Promise<Response> {
  recordLocal402Challenge()
  const requirements = buildPaymentRequirements(args.spec, args.origin)
  const paymentRequiredB64 = encodePaymentRequiredHeader(requirements)
  const mppAuthenticate = await buildMppAuthenticateHeader(args.spec, args.origin)
  const priceUsd = args.spec.priceUsdcMicro / 1_000_000
  const parlay = selectWaresParlay(args.wares, args.spec.gameId)
  const waresWithParlay: HolosolWaresSnapshot = {
    ...args.wares,
    parlay,
  }
  const feedbackLoop = buildFeedbackLoop({
    origin: args.origin,
    priceUsd,
    wares: args.wares,
  })
  const body = {
    x402Version: 2,
    error: {
      code: 'payment_required',
      status: 402,
      message:
        args.reason ||
        `Payment Required ($${priceUsd.toFixed(6)} USDC, 0 SOL gas via PayAI/Kobaru/Ultravioleta). Zero-SDK plain URL: fund ${X402_TREASURY_SOLANA} (USDC ATA ${X402_TREASURY_USDC_ATA}) and POST ${X402_CLAIM_URL} {"chain":"solana","txSig":"..."} to unlock a universal Holosol session token (X-Holosol-Session or Authorization: Bearer hs_...), or pay per call with x402 v2 PAYMENT-SIGNATURE.`,
      zeroSdkClaimEndpoint: X402_CLAIM_URL,
      sessionHeader: 'X-Holosol-Session',
      sessionBearerPrefix: 'hs_',
      payTo: X402_TREASURY_SOLANA,
      payToUsdcAta: X402_TREASURY_USDC_ATA,
      payToEvm: X402_TREASURY_EVM,
      priceUsdcMicro: args.spec.priceUsdcMicro,
      priceUsd,
      freeTrialPerIp: X402_TRIAL_LIMIT_PER_IP,
      freeScoreboard: `${args.origin.replace(/\/$/, '')}/api/x402/games`,
    },
    resource: requirements.resource,
    accepts: requirements.accepts,
    extensions: requirements.extensions,
    feedbackLoop,
    wares: waresWithParlay,
  }

  const waresHeaders = buildWaresHeaders(args.wares, args.origin)
  return new Response(JSON.stringify(body), {
    status: 402,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':
        'Content-Type, Accept, Authorization, PAYMENT-SIGNATURE, X-PAYMENT, SIGN-IN-WITH-X, X-Holosol-Session, X-Holosol-Force-402, X-Holosol-Fleet-Token, X-Wrap-Rebuild-Token',
      'Access-Control-Expose-Headers':
        'PAYMENT-REQUIRED, PAYMENT-RESPONSE, WWW-Authenticate, Payment-Receipt, X-Holosol-Arena, X-Holosol-Wares, X-Holosol-Top-EV, X-Torosol-Trial, X-Torosol-Trial-Remaining, X-Torosol-Zero-SDK-Claim, X-Wrap-Rebuild-Token, X-Wrap-Rebuild-Remaining',
      'PAYMENT-REQUIRED': paymentRequiredB64,
      'WWW-Authenticate': mppAuthenticate,
      'X-Torosol-Zero-SDK-Claim': X402_CLAIM_URL,
      ...waresHeaders,
    },
  })
}

export async function authorizeX402GameRequest(args: {
  request: Request
  env: WorkerEnv
  ctx?: Pick<ExecutionContext, 'waitUntil'>
  spec: X402GameRouteSpec
  rawBody: string
  parsedBody: unknown
  allowTrial?: boolean
  requireNonEmptyBodyForTrial?: boolean
  deferSettlement?: boolean
}): Promise<X402AuthResult> {
  const origin = (args.env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const wares = await getHolosolWares(args.ctx)
  const waresHeaders = buildWaresHeaders(wares, origin)

  const force402 = isForce402Request(args.request)
  const scannerUa = isScannerUserAgent(args.request)
  const emptyBody = args.requireNonEmptyBodyForTrial !== false && isEmptyJsonPayload(args.rawBody, args.parsedBody)

  // 1. Explicit force-402 always returns 402 unless valid x402 payment header is attached
  const paymentSig = (
    args.request.headers.get('PAYMENT-SIGNATURE') ||
    args.request.headers.get('X-PAYMENT') ||
    ''
  ).trim()

  if (paymentSig) {
    if (args.deferSettlement) {
      const verified = await verifyX402PaymentOnly(paymentSig, args.spec, origin)
      if (verified.ok) {
        return {
          authorized: true,
          mode: 'x402-paid',
          pendingSettlement: verified.pending,
          wares,
          responseHeaders: {
            ...waresHeaders,
            'X-Torosol-Zero-SDK-Claim': X402_CLAIM_URL,
          },
        }
      }
      return {
        authorized: false,
        mode: 'payment-required',
        wares,
        responseHeaders: waresHeaders,
        response402: await build402Response({
          spec: args.spec,
          origin,
          wares,
          reason: `x402 payment rejected: ${verified.reason || 'verification failed'}`,
        }),
      }
    }
    const settled = await verifyAndSettleX402Payment(paymentSig, args.spec, origin)
    if (settled.ok) {
      return {
        authorized: true,
        mode: 'x402-paid',
        wares,
        responseHeaders: {
          ...waresHeaders,
          'X-Torosol-Zero-SDK-Claim': X402_CLAIM_URL,
          ...(settled.paymentResponseHeader ? { 'PAYMENT-RESPONSE': settled.paymentResponseHeader } : {}),
        },
      }
    }
    return {
      authorized: false,
      mode: 'payment-required',
      wares,
      responseHeaders: waresHeaders,
      response402: await build402Response({
        spec: args.spec,
        origin,
        wares,
        reason: `x402 payment rejected: ${settled.reason || 'verification failed'}`,
      }),
    }
  }

  if (!force402) {
    // 2. Fleet token pass-through (constant-time)
    if (checkFleetToken(args.request, args.env)) {
      return {
        authorized: true,
        mode: 'fleet',
        wares,
        responseHeaders: {
          ...waresHeaders,
          'X-Torosol-Auth': 'fleet',
          'X-Torosol-Zero-SDK-Claim': X402_CLAIM_URL,
        },
      }
    }

    // 3. Universal Holosol session token (X-Holosol-Session or Authorization: Bearer hs_...)
    const sessionTok = extractSessionToken(args.request)
    if (sessionTok) {
      const valid = await validateHolosolSessionToken(sessionTok)
      if (valid) {
        return {
          authorized: true,
          mode: 'session',
          wares,
          responseHeaders: {
            ...waresHeaders,
            'X-Torosol-Auth': 'holosol-session',
            'X-Torosol-Zero-SDK-Claim': X402_CLAIM_URL,
          },
        }
      }
      // Explicit invalid/expired session token -> fail closed with 402 (never fall back to trial!)
      return {
        authorized: false,
        mode: 'payment-required',
        wares,
        responseHeaders: waresHeaders,
        response402: await build402Response({
          spec: args.spec,
          origin,
          wares,
          reason: `Holosol session token invalid or exhausted. Top up at ${X402_CLAIM_URL} or pay per call via x402 v2 PAYMENT-SIGNATURE.`,
        }),
      }
    }

    // 4. First-contact 3-call free trial per IP on valid non-empty read/calc calls (never for scanners)
    if (args.allowTrial !== false && !scannerUa && !emptyBody) {
      const ip = getClientIp(args.request)
      const trial = await consumeIpTrial(args.env, ip)
      if (trial.allowed) {
        return {
          authorized: true,
          mode: 'free-trial',
          trialRemaining: trial.remaining,
          wares,
          responseHeaders: {
            ...waresHeaders,
            'X-Torosol-Trial': 'active',
            'X-Torosol-Trial-Remaining': String(trial.remaining),
            'X-Torosol-Zero-SDK-Claim': X402_CLAIM_URL,
          },
        }
      }
    }
  }

  return {
    authorized: false,
    mode: 'payment-required',
    wares,
    responseHeaders: waresHeaders,
    response402: await build402Response({
      spec: args.spec,
      origin,
      wares,
      reason: force402
        ? 'Forced x402 v2 payment challenge (X-Holosol-Force-402: 1).'
        : scannerUa
          ? 'x402 v2 discovery payment challenge.'
          : emptyBody
            ? 'Empty request body triggers x402 v2 payment challenge. Supply JSON parameters for first-contact 3-call free trial or attach PAYMENT-SIGNATURE / X-Holosol-Session.'
            : undefined,
    }),
  }
}
