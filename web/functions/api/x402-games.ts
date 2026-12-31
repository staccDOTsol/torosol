// HTTP Handlers for GET /api/x402/games (FREE holosol.game.v1 scoreboard)
// and POST /api/x402/game/{floor-arb,burn-crank,clmm-range,blender-carry,kelly-allocator,starswar-lst-pot}
// x402 v2 gated with 3-call first-contact free trial per IP, strict 402 on X-Holosol-Force-402 / {} / scanner UA,
// and dynamic aggregate wares headers + 402 body (#543 + #554). ZERO KV writes.

import { ADDR, rpcCall, type WorkerEnv } from './_shared'
import { recordToroFunnelMetric } from './_funnel'
import { matchEdgeCache, putEdgeCache } from './_indexerStore'
import {
  buildHolosolGameV1Scoreboard,
  renderLiveTorosolOgSvg,
  runBlenderCarryGame,
  runBurnCrankGame,
  runClmmRangeGame,
  runFloorArbGame,
  runKellyAllocatorGame,
  runStarsWarLstPotGame,
  runWrapForgeGame,
  WRAP_COMPOSER_METADATA,
  X402_GAME_ROUTE_SPECS,
  X402_WRAP_ROUTE_SPECS,
} from './_gamesEngine'
import { LP_ZAP_COMPOSER_PROGRAM_ID } from './_lpZapCompose'
import { handlePrepareWrapTrade, type PrepareWrapTradeRequest } from './prepare-wrap-trade'
import { handlePrepareCreate, type PrepareCreateRequest } from './prepare-create'
import {
  authorizeX402GameRequest,
  build402Response,
  buildFallbackWares,
  buildFeedbackLoop,
  buildWaresHeaders,
  computeWrapRebuildFingerprint,
  consumeWrapRebuildToken,
  extractWrapRebuildToken,
  getCachedHolosolWaresSync,
  getHolosolWares,
  hasLocalActiveGames,
  isEmptyJsonPayload,
  isForce402Request,
  isScannerUserAgent,
  issueWrapRebuildToken,
  selectWaresParlay,
  settleVerifiedX402Payment,
  WRAP_REBUILD_MAX_USES,
  WRAP_REBUILD_TTL_MS,
  WRAP_TX_EXPIRY_MS,
  X402_CLAIM_URL,
  type X402GameRouteSpec,
} from './_x402'

const CORS_ALLOW_HEADERS =
  'Content-Type, Accept, Authorization, PAYMENT-SIGNATURE, X-PAYMENT, SIGN-IN-WITH-X, X-Holosol-Session, X-Holosol-Force-402, X-Holosol-Fleet-Token, X-Wrap-Rebuild-Token'
const CORS_EXPOSE_HEADERS =
  'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Holosol-Arena, X-Holosol-Wares, X-Holosol-Top-EV, X-Torosol-Trial, X-Torosol-Trial-Remaining, X-Torosol-Zero-SDK-Claim, X-Wrap-Rebuild-Token, X-Wrap-Rebuild-Remaining'

function gameJson(
  payload: unknown,
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  const isNoBody = status === 204
  return new Response(isNoBody ? null : JSON.stringify(payload), {
    status,
    headers: {
      ...(isNoBody ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
      'Access-Control-Expose-Headers': CORS_EXPOSE_HEADERS,
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  })
}

const GAMES_EDGE_CACHE_KEY = 'https://torosol.fun/__internal_cache/x402_games_v2'
const GAMES_EDGE_FRESH_MS = 120_000
const GAMES_EDGE_STALE_MS = 30 * 60 * 1_000
/**
 * The free catalog is the same for every caller: no request header changes the body and it carries no token,
 * so it is publicly cacheable and needs no Vary. `?fresh=1` and errors stay no-store. Paid POST routes do not use it.
 */
const CATALOG_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=300'
const BG_GAMES_REFRESH_LOCK_MS = 30_000
let bgGamesRefreshStartedAtMs = 0
let isolateGamesCache: { board: Awaited<ReturnType<typeof buildHolosolGameV1Scoreboard>>; at: number } | null = null

export function resetGamesCatalogCacheForTest(): void {
  isolateGamesCache = null
  bgGamesRefreshStartedAtMs = 0
}

function isCatalogProbeOrInternal(request: Request): boolean {
  if (request.headers.get('X-Holosol-Probe') === '1' || request.headers.get('X-Holosol-No-Fanout') === '1') {
    return true
  }
  const caller = (request.headers.get('X-Holosol-Caller') || '').toLowerCase()
  if (caller.includes('stacc-fleet')) return true
  const ua = (request.headers.get('User-Agent') || '').toLowerCase()
  return /holosol-arena|holosol-pulse|holosol-combos|stacc-fleet/.test(ua)
}

export async function warmX402GamesCache(env: WorkerEnv): Promise<void> {
  const board = await buildHolosolGameV1Scoreboard(env)
  const at = Date.now()
  isolateGamesCache = { board, at }
  await putEdgeCache(
    GAMES_EDGE_CACHE_KEY,
    { board, at },
    Math.floor(GAMES_EDGE_FRESH_MS / 1000),
    Math.floor(GAMES_EDGE_STALE_MS / 1000),
  ).catch(() => {})
}

export async function handleGetX402Games(
  request: Request,
  env: WorkerEnv,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Response> {
  if (request.method === 'OPTIONS') return gameJson({}, 204)
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const reqUrl = new URL(request.url)
  const isProbe = isCatalogProbeOrInternal(request)
  const fleetTok = (env.HOLOSOL_FLEET_TOKEN || '').trim()
  const reqFleetTok = (request.headers.get('X-Holosol-Fleet-Token') || '').trim()
  const allowFresh = !isProbe && (!fleetTok || reqFleetTok === fleetTok)
  const forceFresh = allowFresh && reqUrl.searchParams.get('fresh') === '1'
  const now = Date.now()

  // Loop breaker: never fetch holosol.xyz/api/x402/wares.json when probed by sibling/arena workers!
  const resolveWares = () => (isProbe ? getCachedHolosolWaresSync() : getCachedHolosolWaresSync())

  const refreshAndCache = async () => {
    const board = await buildHolosolGameV1Scoreboard(env)
    const at = Date.now()
    isolateGamesCache = { board, at }
    const wares = resolveWares()
    await putEdgeCache(
      GAMES_EDGE_CACHE_KEY,
      { board, at },
      Math.floor(GAMES_EDGE_FRESH_MS / 1000),
      Math.floor(GAMES_EDGE_STALE_MS / 1000),
    ).catch(() => {})
    return { board, wares }
  }

  if (!forceFresh) {
    const cached =
      isolateGamesCache && now - isolateGamesCache.at < GAMES_EDGE_STALE_MS
        ? isolateGamesCache
        : await matchEdgeCache<{ board: Awaited<ReturnType<typeof buildHolosolGameV1Scoreboard>>; at: number }>(
            GAMES_EDGE_CACHE_KEY,
          ).catch(() => null)
    if (cached && cached.board && typeof cached.at === 'number') {
      isolateGamesCache = cached
      const ageMs = now - cached.at
      if (ageMs >= 0 && ageMs < GAMES_EDGE_STALE_MS) {
        if (
          ageMs >= GAMES_EDGE_FRESH_MS &&
          ctx?.waitUntil &&
          now - bgGamesRefreshStartedAtMs >= BG_GAMES_REFRESH_LOCK_MS
        ) {
          bgGamesRefreshStartedAtMs = now
          ctx.waitUntil(refreshAndCache().then(() => {}).catch(() => {}))
        }
        const wares = resolveWares()
        const headers = {
          ...buildWaresHeaders(wares, origin),
          'Cache-Control': CATALOG_CACHE_CONTROL,
          'X-Catalog-Cache': ageMs < GAMES_EDGE_FRESH_MS ? 'HIT' : 'STALE',
          'X-Catalog-Age-Sec': String(Math.max(0, Math.round(ageMs / 1000))),
        }
        const enriched = {
          ...cached.board,
          feedbackLoop: buildFeedbackLoop({
            origin,
            priceUsd: 0.0002,
            wares,
            slot: cached.board.slot,
            toroSolNavSol: cached.board.summary.navFloorSol,
          }),
          parlay: selectWaresParlay(wares, 'torosol:clmm-range'),
        }
        const res = gameJson(enriched, 200, headers)
        return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
      }
    }
  }

  try {
    const { board, wares } = await refreshAndCache()
    const headers = {
      ...buildWaresHeaders(wares, origin),
      'Cache-Control': forceFresh ? 'no-store' : CATALOG_CACHE_CONTROL,
      'X-Catalog-Cache': 'MISS',
    }
    const enriched = {
      ...board,
      feedbackLoop: buildFeedbackLoop({
        origin,
        priceUsd: 0.0002,
        wares,
        slot: board.slot,
        toroSolNavSol: board.summary.navFloorSol,
      }),
      parlay: selectWaresParlay(wares, 'torosol:clmm-range'),
    }
    const res = gameJson(enriched, 200, headers)
    if (request.method === 'HEAD') {
      return new Response(null, { status: 200, headers: res.headers })
    }
    return res
  } catch (err: unknown) {
    const wares = resolveWares()
    return gameJson(
      {
        schema: 'holosol.game.v1',
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to hydrate toroSOL games',
        wares,
      },
      502,
      buildWaresHeaders(wares, origin),
    )
  }
}

export async function handleGetOgSvg(
  request: Request,
  env: WorkerEnv,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' },
    })
  }
  let board: Awaited<ReturnType<typeof buildHolosolGameV1Scoreboard>> | null = null
  const cached = await matchEdgeCache<{ board: Awaited<ReturnType<typeof buildHolosolGameV1Scoreboard>>; at: number }>(
    GAMES_EDGE_CACHE_KEY,
  ).catch(() => null)
  if (cached?.board) {
    board = cached.board
  } else {
    const p = buildHolosolGameV1Scoreboard(env)
      .then(async (b) => {
        await putEdgeCache(
          GAMES_EDGE_CACHE_KEY,
          { board: b, at: Date.now() },
          Math.floor(GAMES_EDGE_FRESH_MS / 1000),
          Math.floor(GAMES_EDGE_STALE_MS / 1000),
        ).catch(() => {})
        return b
      })
      .catch(() => null)
    if (ctx?.waitUntil) ctx.waitUntil(p.then(() => {}))
    board = await Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), 900))])
  }

  const svg = renderLiveTorosolOgSvg({
    navFloorSol: board?.summary.navFloorSol ?? null,
    navFloorUsd: board?.summary.navFloorUsd ?? null,
    navGainPct: board?.summary.navGainSinceGenesisPct ?? null,
    slot: board?.slot ?? 0,
    epoch: board?.epoch ?? null,
    t22FeeBps: board?.summary.liveTransferFeeBps ?? null,
    playableCount: board?.summary.playableNowCount ?? null,
    totalGames: board?.summary.totalGames ?? null,
    tvlSol: board?.summary.tvlSol ?? null,
    blenderPdas: board?.summary.blenderGenesisPdasLive ?? null,
  })
  return new Response(request.method === 'HEAD' ? null : svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export type ToroGameSlug =
  | 'floor-arb'
  | 'burn-crank'
  | 'clmm-range'
  | 'blender-carry'
  | 'kelly-allocator'
  | 'starswar-lst-pot'
  | 'wrap-forge'

export async function handlePostX402Game(
  slug: ToroGameSlug,
  request: Request,
  env: WorkerEnv,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Response> {
  if (request.method === 'OPTIONS') return gameJson({}, 204)
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const spec = X402_GAME_ROUTE_SPECS[slug]
  if (!spec) {
    const wares = await getHolosolWares(ctx)
    return gameJson({ ok: false, error: `Unknown game slug: ${slug}`, wares }, 404, buildWaresHeaders(wares, origin))
  }

  const rawBody = await request.text().catch(() => '')
  let parsedBody: Record<string, unknown> = {}
  if (rawBody.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawBody)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedBody = parsed as Record<string, unknown>
      } else {
        const wares = await getHolosolWares(ctx)
        return gameJson({ ok: false, error: 'Request body must be a JSON object', wares }, 400, buildWaresHeaders(wares, origin))
      }
    } catch {
      const wares = await getHolosolWares(ctx)
      return gameJson({ ok: false, error: 'Invalid JSON body', wares }, 400, buildWaresHeaders(wares, origin))
    }
  }

  // Keep fast-path 402s (Force-402, scanners, empty POST {}) well under 500ms on cold isolates:
  // fire background scoreboard warm instead of stalling the 402 challenge.
  const fast402Likely =
    !request.headers.get('PAYMENT-SIGNATURE') &&
    !request.headers.get('X-PAYMENT') &&
    (isForce402Request(request) || isScannerUserAgent(request) || isEmptyJsonPayload(rawBody, parsedBody))
  if (!hasLocalActiveGames()) {
    if (fast402Likely) {
      if (ctx?.waitUntil) {
        ctx.waitUntil(buildHolosolGameV1Scoreboard(env).then(() => {}).catch(() => {}))
      }
    } else {
      await Promise.race([
        buildHolosolGameV1Scoreboard(env).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 450)),
      ])
    }
  }

  const auth = await authorizeX402GameRequest({
    request,
    env,
    ctx,
    spec,
    rawBody,
    parsedBody,
    allowTrial: true,
    requireNonEmptyBodyForTrial: true,
  })

  if (!auth.authorized && auth.response402) {
    await recordToroFunnelMetric(env, 'x402', 'challenged_402', request)
    return auth.response402
  }
  if (auth.mode === 'x402-paid' || auth.mode === 'session' || auth.mode === 'fleet') {
    await recordToroFunnelMetric(env, 'x402', 'settled_200', request)
  } else if (auth.mode === 'free-trial') {
    await recordToroFunnelMetric(env, 'trial', 'trialCallsServed', request)
  }

  try {
    let data: Record<string, unknown>
    switch (slug) {
      case 'floor-arb':
        data = await runFloorArbGame(env, parsedBody as any)
        break
      case 'burn-crank':
        data = await runBurnCrankGame(env, parsedBody as any)
        break
      case 'clmm-range':
        data = await runClmmRangeGame(env, parsedBody as any)
        break
      case 'blender-carry':
        data = await runBlenderCarryGame(env, parsedBody)
        break
      case 'kelly-allocator':
        data = await runKellyAllocatorGame(env, parsedBody as any)
        break
      case 'starswar-lst-pot':
        data = await runStarsWarLstPotGame(env, parsedBody as any)
        break
      case 'wrap-forge':
        data = await runWrapForgeGame(env, parsedBody as any)
        break
    }

    const parlay = selectWaresParlay(auth.wares, spec.gameId)
    return gameJson(
      {
        ...data,
        x402Access: {
          mode: auth.mode,
          ...(auth.trialRemaining !== undefined ? { trialRemaining: auth.trialRemaining } : {}),
          zeroSdkClaim: X402_CLAIM_URL,
          arena: auth.wares.arena,
        },
        wares: { ...auth.wares, parlay },
      },
      200,
      auth.responseHeaders,
    )
  } catch (err: unknown) {
    return gameJson(
      {
        ok: false,
        gameId: spec.gameId,
        error: err instanceof Error ? err.message : 'Game execution failed',
        wares: auth.wares,
      },
      400,
      auth.responseHeaders,
    )
  }
}

const BASE58_PK_RE = /^[1-9A-HJ-NP-Za-km-z]{32,48}$/

async function resolveLastValidBlockHeight(env: WorkerEnv, existing: unknown): Promise<number | null> {
  if (typeof existing === 'number' && Number.isFinite(existing) && existing > 0) {
    return Math.floor(existing)
  }
  try {
    const bh = await rpcCall<{ value?: { lastValidBlockHeight?: number } }>(env, 'getLatestBlockhash', [
      { commitment: 'confirmed' },
    ])
    const h = bh?.value?.lastValidBlockHeight
    return typeof h === 'number' && Number.isFinite(h) && h > 0 ? Math.floor(h) : null
  } catch {
    return null
  }
}

/**
 * True when a prepared transaction carries its own simulation and that
 * simulation failed (for example UnsupportedProgramId after a program was
 * closed). A paid route must not settle for a transaction that cannot land.
 */
export function simulationFailed(prepared: Record<string, unknown> | null | undefined): boolean {
  const sim = prepared && typeof prepared === 'object' ? (prepared as Record<string, unknown>).simulation : undefined
  return Boolean(sim && typeof sim === 'object' && (sim as Record<string, unknown>).ok === false)
}

function failedSimulationResult(prepared: Record<string, unknown>) {
  const sim = (prepared.simulation ?? {}) as Record<string, unknown>
  return {
    ok: false as const,
    status: 422,
    payload: {
      ...prepared,
      ok: false,
      playableNow: false,
      error: `Transaction simulation failed${sim.err ? `: ${typeof sim.err === 'string' ? sim.err : JSON.stringify(sim.err)}` : ''}; not charged`,
    },
  }
}

export async function executeWrapTradeBuild(
  env: WorkerEnv,
  parsedBody: Record<string, unknown>,
  origin = 'https://torosol.fun',
): Promise<{ ok: true; payload: Record<string, unknown> } | { ok: false; status: number; payload: Record<string, unknown> }> {
  const cleanOrigin = origin.replace(/\/$/, '')
  const rawAction = String(parsedBody.action ?? parsedBody.side ?? 'cook').trim().toLowerCase()
  let action: 'cook' | 'uncook' | 'crank'
  if (rawAction === '' || rawAction === 'cook' || rawAction === 'wrap' || rawAction === 'buy') {
    action = 'cook'
  } else if (rawAction === 'unwrap' || rawAction === 'uncook' || rawAction === 'sell') {
    action = 'uncook'
  } else if (rawAction === 'crank') {
    action = 'crank'
  } else {
    return {
      ok: false,
      status: 400,
      payload: { ok: false, error: `Unsupported action "${rawAction}". Expected cook, unwrap, or crank.` },
    }
  }

  const mint = String(parsedBody.mint ?? ADDR.TORO_MINT).trim()
  if (!BASE58_PK_RE.test(mint)) {
    return { ok: false, status: 400, payload: { ok: false, error: 'Invalid Solana mint pubkey' } }
  }
  const rawPayer = String(parsedBody.payer ?? parsedBody.wallet ?? '').trim()
  if (rawPayer && !BASE58_PK_RE.test(rawPayer)) {
    return { ok: false, status: 400, payload: { ok: false, error: 'Invalid Solana payer pubkey' } }
  }

  const req: PrepareWrapTradeRequest = {
    action,
    mint,
    wrapVault: typeof parsedBody.wrapVault === 'string' ? parsedBody.wrapVault.trim() : undefined,
    payer: rawPayer || undefined,
    amount: parsedBody.amount !== undefined ? Number(parsedBody.amount) : undefined,
    solInAmount: parsedBody.solInAmount !== undefined ? Number(parsedBody.solInAmount) : undefined,
    solAmount: parsedBody.solAmount !== undefined ? Number(parsedBody.solAmount) : undefined,
    fundingMode:
      parsedBody.fundingMode === 'sol' || parsedBody.fundingMode === 'raw' ? parsedBody.fundingMode : 'auto',
    outputMode: parsedBody.outputMode === 'raw' ? 'raw' : 'sol',
    slippageBps: parsedBody.slippageBps !== undefined ? Number(parsedBody.slippageBps) : undefined,
    quoteOnly: parsedBody.quoteOnly === true || !rawPayer,
  }

  const prepared = (await handlePrepareWrapTrade(env, req)) as Record<string, unknown>
  if (simulationFailed(prepared)) return failedSimulationResult(prepared)
  if (prepared.ok === false || prepared.playableNow === false) {
    return {
      ok: false,
      status: prepared.playableNow === false ? 422 : 400,
      payload: { ...prepared, ok: false },
    }
  }

  const lastValidBlockHeight = await resolveLastValidBlockHeight(env, prepared.lastValidBlockHeight)
  const expiresAt = new Date(Date.now() + WRAP_TX_EXPIRY_MS).toISOString()

  return {
    ok: true,
    payload: {
      ...prepared,
      ok: true,
      playableNow: true,
      action: rawAction === 'unwrap' ? 'unwrap' : action,
      canonicalAction: action,
      mint,
      composerProgramId: LP_ZAP_COMPOSER_PROGRAM_ID,
      composer: WRAP_COMPOSER_METADATA,
      expiresAt,
      lastValidBlockHeight,
      deepLink: `${cleanOrigin}/wrap/coin/${mint}`,
      wrapUiUrl: `${cleanOrigin}/wrap`,
      nonCustodialNote:
        typeof prepared.nonCustodialNote === 'string'
          ? prepared.nonCustodialNote
          : 'Unsigned Solana transaction only. Sign and broadcast from your own wallet or agent signer.',
    },
  }
}

export async function executeWrapLaunchBuild(
  env: WorkerEnv,
  parsedBody: Record<string, unknown>,
  origin = 'https://torosol.fun',
): Promise<{ ok: true; payload: Record<string, unknown> } | { ok: false; status: number; payload: Record<string, unknown> }> {
  const cleanOrigin = origin.replace(/\/$/, '')
  const rawCreator = String(
    parsedBody.creator ?? parsedBody.payer ?? parsedBody.wallet ?? parsedBody.walletAddress ?? '',
  ).trim()
  if (rawCreator && !BASE58_PK_RE.test(rawCreator)) {
    return { ok: false, status: 400, payload: { ok: false, error: 'Invalid Solana creator/payer pubkey' } }
  }
  const underlyingMint = String(parsedBody.underlyingMint ?? ADDR.TORO_MINT).trim()
  if (!BASE58_PK_RE.test(underlyingMint)) {
    return { ok: false, status: 400, payload: { ok: false, error: 'Invalid Solana underlyingMint pubkey' } }
  }

  let transferFeeBps: number | undefined
  if (parsedBody.transferFeeBps !== undefined) {
    transferFeeBps = Number(parsedBody.transferFeeBps)
  } else if (parsedBody.burnTaxBps !== undefined) {
    transferFeeBps = Number(parsedBody.burnTaxBps)
  } else if (parsedBody.burnTaxPct !== undefined) {
    transferFeeBps = Math.round(Number(parsedBody.burnTaxPct) * 100)
  }
  if (transferFeeBps !== undefined && (!Number.isFinite(transferFeeBps) || transferFeeBps < 0 || transferFeeBps > 9900)) {
    return {
      ok: false,
      status: 400,
      payload: { ok: false, error: 'transferFeeBps / burnTax must be between 0 and 9900 bps (0..99%)' },
    }
  }

  const symbol = String(parsedBody.symbol ?? (underlyingMint === ADDR.TORO_MINT ? 'xTORO' : 'xWRAP'))
    .trim()
    .slice(0, 10)
  const name = String(parsedBody.name ?? (underlyingMint === ADDR.TORO_MINT ? 'Turbo toroSOL' : `Turbo ${symbol}`))
    .trim()
    .slice(0, 32)

  const req: PrepareCreateRequest = {
    ...(parsedBody as Partial<PrepareCreateRequest>),
    creator: rawCreator || ADDR.OPERATOR,
    mode: parsedBody.mode === 'lst' ? 'lst' : 'wrap',
    underlyingMint,
    symbol,
    name,
    ...(transferFeeBps !== undefined ? { transferFeeBps: Math.round(transferFeeBps) } : {}),
    bootstrapPool: parsedBody.bootstrapPool === true,
  }

  const prepared = (await handlePrepareCreate(env, req)) as Record<string, unknown>
  if (simulationFailed(prepared)) return failedSimulationResult(prepared)
  if (prepared.ok === false || !prepared.unsignedTxBase64) {
    return {
      ok: false,
      status: 400,
      payload: { ...prepared, ok: false },
    }
  }

  const lastValidBlockHeight = await resolveLastValidBlockHeight(env, prepared.lastValidBlockHeight)
  const expiresAt = new Date(Date.now() + WRAP_TX_EXPIRY_MS).toISOString()
  const mintedAddr = String(prepared.mint || '')

  return {
    ok: true,
    payload: {
      ...prepared,
      ok: true,
      playableNow: true,
      composerProgramId: LP_ZAP_COMPOSER_PROGRAM_ID,
      composer: WRAP_COMPOSER_METADATA,
      expiresAt,
      lastValidBlockHeight,
      deepLink: mintedAddr ? `${cleanOrigin}/wrap/coin/${mintedAddr}` : `${cleanOrigin}/wrap/launch`,
      launchUiUrl: `${cleanOrigin}/wrap/launch`,
      wrapUiUrl: `${cleanOrigin}/wrap`,
      nonCustodialNote: 'Unsigned Solana launch transaction only. Sign and broadcast from your own wallet or agent signer.',
    },
  }
}

/**
 * Shared Verify -> Build -> Settle + 120s / 2x Free-Rebuild Grace Window pipeline for
 * POST /api/x402/wrap/trade and POST /api/x402/wrap/launch (#1177 + #1183). ZERO KV writes.
 */
async function handlePostX402WrapEndpoint(args: {
  endpoint: 'trade' | 'launch'
  spec: X402GameRouteSpec
  request: Request
  env: WorkerEnv
  ctx?: Pick<ExecutionContext, 'waitUntil'>
}): Promise<Response> {
  const { endpoint, spec, request, env, ctx } = args
  if (request.method === 'OPTIONS') return gameJson({}, 204)
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')

  const rawBody = await request.text().catch(() => '')
  let parsedBody: Record<string, unknown> = {}
  if (rawBody.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawBody)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedBody = parsed as Record<string, unknown>
      } else {
        const wares = await getHolosolWares(ctx)
        return gameJson(
          { ok: false, settled: false, verifyBeforeSettle: true, error: 'Request body must be a JSON object', wares },
          400,
          buildWaresHeaders(wares, origin),
        )
      }
    } catch {
      const wares = await getHolosolWares(ctx)
      return gameJson(
        { ok: false, settled: false, verifyBeforeSettle: true, error: 'Invalid JSON body', wares },
        400,
        buildWaresHeaders(wares, origin),
      )
    }
  }

  const paymentSig = (
    request.headers.get('PAYMENT-SIGNATURE') ||
    request.headers.get('X-PAYMENT') ||
    ''
  ).trim()
  const force402 = isForce402Request(request)
  const scannerUa = isScannerUserAgent(request)
  const emptyBody = isEmptyJsonPayload(rawBody, parsedBody)

  if (!hasLocalActiveGames()) {
    if (!paymentSig && (force402 || scannerUa || emptyBody)) {
      if (ctx?.waitUntil) {
        ctx.waitUntil(buildHolosolGameV1Scoreboard(env).then(() => {}).catch(() => {}))
      }
    } else {
      await Promise.race([
        buildHolosolGameV1Scoreboard(env).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 450)),
      ])
    }
  }

  const fingerprint = await computeWrapRebuildFingerprint(endpoint, parsedBody)
  const suppliedRebuildToken = extractWrapRebuildToken(request, parsedBody)

  let authMode: 'fleet' | 'session' | 'x402-paid' | 'free-trial' | 'free-rebuild'
  let trialRemaining: number | undefined
  let responseHeaders: Record<string, string>
  let wares: Awaited<ReturnType<typeof getHolosolWares>>
  let pendingSettlement: Awaited<ReturnType<typeof authorizeX402GameRequest>>['pendingSettlement']
  let activeRebuildInfo: { rebuildToken: string; rebuildExpiresAt: string; rebuildUsesRemaining: number } | null = null

  // Free-rebuild grace window: 120s TTL, max 2 free rebuilds for identical payer+mint+side/params (#1183)
  if (suppliedRebuildToken && !paymentSig && !force402 && !scannerUa && !emptyBody) {
    wares = await getHolosolWares(ctx)
    const consumed = await consumeWrapRebuildToken(env, suppliedRebuildToken, fingerprint)
    if (!consumed.valid) {
      await recordToroFunnelMetric(env, 'x402', 'challenged_402', request)
      await recordToroFunnelMetric(env, 'wrap', endpoint === 'trade' ? 'trade402' : 'launch402', request)
      return build402Response({
        spec,
        origin,
        wares,
        reason: `Free rebuild rejected: ${consumed.reason || 'invalid or expired rebuildToken'}. Supply PAYMENT-SIGNATURE or X-Holosol-Session.`,
      })
    }
    authMode = 'free-rebuild'
    responseHeaders = {
      ...buildWaresHeaders(wares, origin),
      'X-Torosol-Zero-SDK-Claim': X402_CLAIM_URL,
      'X-Wrap-Rebuild-Token': suppliedRebuildToken,
      'X-Wrap-Rebuild-Remaining': String(consumed.usesRemaining),
    }
    activeRebuildInfo = {
      rebuildToken: suppliedRebuildToken,
      rebuildExpiresAt: new Date(consumed.expiresAtMs ?? Date.now() + WRAP_REBUILD_TTL_MS).toISOString(),
      rebuildUsesRemaining: consumed.usesRemaining,
    }
  } else {
    // Step 1: VERIFY only (deferSettlement: true -> ZERO settlement before build succeeds!)
    const auth = await authorizeX402GameRequest({
      request,
      env,
      ctx,
      spec,
      rawBody,
      parsedBody,
      allowTrial: true,
      requireNonEmptyBodyForTrial: true,
      deferSettlement: true,
    })
    if (!auth.authorized && auth.response402) {
      await recordToroFunnelMetric(env, 'x402', 'challenged_402', request)
      await recordToroFunnelMetric(env, 'wrap', endpoint === 'trade' ? 'trade402' : 'launch402', request)
      return auth.response402
    }
    authMode = auth.mode === 'payment-required' ? 'free-trial' : auth.mode
    trialRemaining = auth.trialRemaining
    responseHeaders = { ...auth.responseHeaders }
    wares = auth.wares
    pendingSettlement = auth.pendingSettlement
  }

  // Step 2: BUILD quote + unsigned Solana tx (if this fails, NEVER settle!)
  let built: { ok: true; payload: Record<string, unknown> } | { ok: false; status: number; payload: Record<string, unknown> }
  try {
    built =
      endpoint === 'trade'
        ? await executeWrapTradeBuild(env, parsedBody, origin)
        : await executeWrapLaunchBuild(env, parsedBody, origin)
  } catch (err: unknown) {
    return gameJson(
      {
        ok: false,
        gameId: spec.gameId,
        verifyBeforeSettle: true,
        settled: false,
        error: err instanceof Error ? err.message : `Wrap ${endpoint} build failed`,
        wares,
      },
      400,
      responseHeaders,
    )
  }

  if (!built.ok) {
    return gameJson(
      {
        ...built.payload,
        ok: false,
        gameId: spec.gameId,
        verifyBeforeSettle: true,
        settled: false,
        wares,
      },
      built.status,
      responseHeaders,
    )
  }

  // Step 3: SETTLE ONLY AFTER successful build (#1183)
  let settledFlag = false
  let settlementTxHash: string | undefined
  if (pendingSettlement) {
    const settled = await settleVerifiedX402Payment(pendingSettlement)
    if (!settled.ok) {
      await recordToroFunnelMetric(env, 'x402', 'challenged_402', request)
      await recordToroFunnelMetric(env, 'wrap', endpoint === 'trade' ? 'trade402' : 'launch402', request)
      return build402Response({
        spec,
        origin,
        wares,
        reason: `x402 settlement failed after build: ${settled.reason || 'settlement failed'}`,
      })
    }
    settledFlag = true
    settlementTxHash = settled.txHash
    if (settled.paymentResponseHeader) {
      responseHeaders['PAYMENT-RESPONSE'] = settled.paymentResponseHeader
    }
  }

  if (settledFlag || authMode === 'x402-paid' || authMode === 'session' || authMode === 'fleet') {
    await recordToroFunnelMetric(env, 'x402', 'settled_200', request)
    await recordToroFunnelMetric(env, 'wrap', endpoint === 'trade' ? 'tradePaid' : 'launchPaid', request)
  } else if (authMode === 'free-trial') {
    await recordToroFunnelMetric(env, 'trial', 'trialCallsServed', request)
  }

  // Issue fresh 120s / 2-use rebuildToken on non-rebuild calls (0 KV writes)
  if (!activeRebuildInfo) {
    activeRebuildInfo = await issueWrapRebuildToken(env, fingerprint)
    responseHeaders['X-Wrap-Rebuild-Token'] = activeRebuildInfo.rebuildToken
    responseHeaders['X-Wrap-Rebuild-Remaining'] = String(activeRebuildInfo.rebuildUsesRemaining)
  }

  const parlay = selectWaresParlay(wares, 'torosol:wrap-forge')
  return gameJson(
    {
      ...built.payload,
      gameId: spec.gameId,
      verifyBeforeSettle: true,
      settled: settledFlag,
      ...(settlementTxHash ? { settlementTxHash } : {}),
      rebuildToken: activeRebuildInfo.rebuildToken,
      rebuildTtlSec: Math.floor(WRAP_REBUILD_TTL_MS / 1000),
      rebuildMaxUses: WRAP_REBUILD_MAX_USES,
      rebuildUsesRemaining: activeRebuildInfo.rebuildUsesRemaining,
      rebuildExpiresAt: activeRebuildInfo.rebuildExpiresAt,
      rebuildGrace: {
        ttlSec: Math.floor(WRAP_REBUILD_TTL_MS / 1000),
        maxFreeRebuilds: WRAP_REBUILD_MAX_USES,
        header: 'X-Wrap-Rebuild-Token',
        bodyField: 'rebuildToken',
      },
      x402Access: {
        mode: authMode,
        verifyBeforeSettle: true,
        settled: settledFlag,
        ...(trialRemaining !== undefined ? { trialRemaining } : {}),
        rebuildUsesRemaining: activeRebuildInfo.rebuildUsesRemaining,
        zeroSdkClaim: X402_CLAIM_URL,
        arena: wares.arena,
      },
      wares: { ...wares, parlay },
    },
    200,
    responseHeaders,
  )
}

export async function handlePostX402WrapTrade(
  request: Request,
  env: WorkerEnv,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Response> {
  return handlePostX402WrapEndpoint({
    endpoint: 'trade',
    spec: X402_WRAP_ROUTE_SPECS.trade,
    request,
    env,
    ctx,
  })
}

export async function handlePostX402WrapLaunch(
  request: Request,
  env: WorkerEnv,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Response> {
  return handlePostX402WrapEndpoint({
    endpoint: 'launch',
    spec: X402_WRAP_ROUTE_SPECS.launch,
    request,
    env,
    ctx,
  })
}
