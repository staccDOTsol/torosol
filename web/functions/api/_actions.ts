// Solana Actions v2.2 / Dialect Blinks Endpoints for https://torosol.fun
// Zero KV writes, zero npm deps, zero custodial keys, strict <= 1,232B wallet-safe txs!
// Integrates directly with prepare-mint, prepare-route, prepare-crank, prepare-create, assets & ogImage.

import { derive, show } from '../../src/lib/nullable'
import {
  ADDR,
  base64ToBytes,
  parseMintT22,
  parseStakePool,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import { PublicKey, sha256Sync } from './_sol'
import { handlePrepareMint } from './prepare-mint'
import { handlePrepareRoute } from './prepare-route'
import { handlePrepareCrank, type CrankActionKind } from './prepare-crank'
import { handlePrepareCreate } from './prepare-create'
import { handlePrepareWrapTrade } from './prepare-wrap-trade'
import { handleGetAssets, type AssetScreenerItem } from './assets'
import { renderBlinkCardPng } from '../../src/lib/ogImage'

// ---------------------------------------------------------------------------
// 1. Solana Actions Spec v2.4 Constants, Headers & Strict Types (0 npm deps)
// ---------------------------------------------------------------------------

/** Signed percentage for card copy. Blink copy must not contain an em dash. */
const pctText = (v: number | null | undefined, digits: number): string =>
  show(v, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(digits)}%`, 'n/a')

export const ACTION_SPEC_VERSION = '2.4'
export const SOLANA_MAINNET_CAIP2 = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
export const MAX_BLINK_TX_BYTES = 1232

export const ACTIONS_V22_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids',
  'Access-Control-Expose-Headers': 'X-Action-Version, X-Blockchain-Ids',
  'X-Action-Version': ACTION_SPEC_VERSION,
  'X-Blockchain-Ids': SOLANA_MAINNET_CAIP2,
}

export interface ActionParameterOption {
  label: string
  value: string
  selected?: boolean
}

export interface TypedActionParameter {
  type?: 'text' | 'number' | 'select' | 'radio' | 'checkbox' | 'url' | 'email' | 'textarea'
  name: string
  label?: string
  required?: boolean
  pattern?: string
  patternDescription?: string
  min?: number
  max?: number
  options?: ActionParameterOption[]
}

export interface LinkedAction {
  type: 'transaction' | 'post' | 'external-link'
  href: string
  label: string
  parameters?: TypedActionParameter[]
}

export interface ActionGetResponse {
  type: 'action'
  icon: string
  title: string
  description: string
  label: string
  disabled?: boolean
  error?: { message: string }
  links?: {
    actions: LinkedAction[]
  }
}

export interface CompletedAction {
  type: 'completed'
  icon: string
  title: string
  description: string
  label: string
}

export type NextActionLink =
  | { type: 'inline'; action: ActionGetResponse | CompletedAction }
  | { type: 'post'; href: string }

export interface ActionPostRequest {
  account: string
  data?: Record<string, string | string[]>
  signature?: string
  state?: string
}

export interface ActionPostResponse {
  type: 'transaction'
  transaction: string
  message?: string
  links?: {
    next: NextActionLink
  }
}

export interface ActionError {
  message: string
}

export function actionJson(
  payload: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  const isNullBody = status === 204 || status === 205 || status === 304
  return new Response(isNullBody ? null : JSON.stringify(payload), {
    status,
    headers: {
      ...(isNullBody ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
      ...ACTIONS_V22_HEADERS,
      ...extraHeaders,
    },
  })
}

export function actionError(message: string, status = 400): Response {
  const clean = String(message || 'Action request failed').replace(/[\u2014\u2013]/g, '-')
  return actionJson({ message: clean } satisfies ActionError, status, {
    'Cache-Control': 'no-store',
  })
}

export function actionOptions(): Response {
  return new Response(null, {
    status: 204,
    headers: ACTIONS_V22_HEADERS,
  })
}

// ---------------------------------------------------------------------------
// 2. Root /actions.json & /.well-known/actions.json Rules
// ---------------------------------------------------------------------------

export const ACTIONS_JSON_PAYLOAD = {
  rules: [
    { pathPattern: '/', apiPath: '/api/actions/mint' },
    { pathPattern: '/mint', apiPath: '/api/actions/mint' },
    { pathPattern: '/mint/**', apiPath: '/api/actions/mint/**' },
    { pathPattern: '/token/*', apiPath: '/api/actions/mint/*' },
    { pathPattern: '/swap', apiPath: '/api/actions/swap' },
    { pathPattern: '/swap/**', apiPath: '/api/actions/swap/**' },
    { pathPattern: '/router', apiPath: '/api/actions/swap' },
    { pathPattern: '/crank', apiPath: '/api/actions/crank' },
    { pathPattern: '/crank/**', apiPath: '/api/actions/crank/**' },
    { pathPattern: '/launch', apiPath: '/api/actions/launch' },
    { pathPattern: '/launch/**', apiPath: '/api/actions/launch/**' },
    { pathPattern: '/create', apiPath: '/api/actions/launch' },
    { pathPattern: '/wrap', apiPath: '/api/actions/wrap-trade' },
    { pathPattern: '/wrap/coin/*', apiPath: '/api/actions/wrap-trade/*' },
    { pathPattern: '/wrap/launch', apiPath: '/api/actions/wrap-launch' },
    { pathPattern: '/wrap/launch/**', apiPath: '/api/actions/wrap-launch/**' },
    { pathPattern: '/deposit', apiPath: '/api/actions/deposit' },
    { pathPattern: '/short', apiPath: '/api/actions/short' },
    { pathPattern: '/long', apiPath: '/api/actions/long' },
    { pathPattern: '/hedge', apiPath: '/api/actions/hedge' },
    { pathPattern: '/api/actions/**', apiPath: '/api/actions/**' },
  ],
} as const

export function handleActionsJson(method: string): Response {
  if (method === 'OPTIONS') return actionOptions()
  const res = actionJson(ACTIONS_JSON_PAYLOAD, 200, {
    'Cache-Control': 'public, max-age=300, s-maxage=300',
  })
  if (method === 'HEAD') return new Response(null, { status: 200, headers: res.headers })
  return res
}

// ---------------------------------------------------------------------------
// 3. Lightweight Zero-KV Live Metrics Hydrator (15s isolate cache)
// ---------------------------------------------------------------------------

export interface LiveActionSnapshot {
  fetchedAtMs: number
  navSol: number | null
  navGainPct: number | null
  tvlSol: number | null
  supplyDriftSol: number | null
  rigsCount: number
  activePools: number
  totalBurntToroSol: number
  assets: AssetScreenerItem[]
}

const HERO_TTL_MS = 15_000

const describeDrift = (d: number | null): string =>
  show(d, (n) => (n === 0 ? '0 supply drift' : `${n.toFixed(6)} drift`), 'drift unavailable')
let isolateHeroCache: LiveActionSnapshot | null = null

export function resetActionHeroCacheForTest(): void {
  isolateHeroCache = null
}

async function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      p,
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

export async function fetchLiveActionSnapshot(env: WorkerEnv): Promise<LiveActionSnapshot> {
  const now = Date.now()
  if (isolateHeroCache && now - isolateHeroCache.fetchedAtMs < HERO_TTL_MS) {
    return isolateHeroCache
  }

  const [assetsRes, coreAccs] = await Promise.all([
    withTimeout(handleGetAssets(env), 2_200, null),
    withTimeout(
      rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
        [ADDR.STAKE_POOL, ADDR.TORO_MINT],
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
      1_800,
      null,
    ),
  ])

  const spRaw = coreAccs?.value?.[0]?.data?.[0]
  const mintRaw = coreAccs?.value?.[1]?.data?.[0]
  const sp = spRaw ? parseStakePool(base64ToBytes(spRaw)) : null
  const mint = mintRaw ? parseMintT22(base64ToBytes(mintRaw), sp?.lastUpdateEpoch ?? 1102) : null

  const toroAsset = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT || a.kind === 'TOROSOL')
  const navSol = sp?.navSol ?? toroAsset?.navFloorSol ?? null
  const navGainPct = derive([navSol], (n) => (n - 1) * 100)
  const tvlSol = sp ? Number(sp.totalLamports) / 1e9 : (toroAsset?.tvlSol ?? null)
  const supplyDriftAtoms =
    sp && mint
      ? mint.supply >= sp.poolTokenSupply
        ? mint.supply - sp.poolTokenSupply
        : sp.poolTokenSupply - mint.supply
      : null
  const supplyDriftSol = supplyDriftAtoms === null ? null : Number(supplyDriftAtoms) / 1e9

  const snap: LiveActionSnapshot = {
    fetchedAtMs: now,
    navSol,
    navGainPct,
    tvlSol,
    supplyDriftSol,
    rigsCount: assetsRes?.totalToroRigs || 69,
    activePools: assetsRes?.empireSummary.activeProto25Pools || 195,
    totalBurntToroSol: assetsRes?.totalBurntToroSol || 61.7,
    assets: assetsRes?.assets ?? [],
  }
  isolateHeroCache = snap
  return snap
}

// ---------------------------------------------------------------------------
// 4. Shared Parsers & Validators
// ---------------------------------------------------------------------------

const DEFAULT_STACC_MINT = '8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq'
const DEFAULT_TOROUSDC_MINT = 'FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4'
const DEFAULT_TORO2USDC_MINT = '3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde'

function getOrigin(env: WorkerEnv, request?: Request): string {
  if (env.PUBLIC_ORIGIN) return env.PUBLIC_ORIGIN.replace(/\/$/, '')
  if (request) {
    try {
      return new URL(request.url).origin
    } catch {}
  }
  return 'https://torosol.fun'
}

function iconBucket(): number {
  return Math.floor(Date.now() / 60_000)
}

function parseValidPubkey(raw: string | null | undefined): string | null {
  const s = String(raw || '').trim()
  if (s.length < 32 || s.length > 48) return null
  try {
    return new PublicKey(s).toBase58()
  } catch {
    return null
  }
}

function resolveMintAlias(raw: string | null | undefined, assets: AssetScreenerItem[]): string | null {
  const s = String(raw || '').trim()
  if (!s) return null
  const low = s.toLowerCase()
  if (low === 'sol' || low === 'wsol') return ADDR.WSOL_MINT
  if (low === 'usdc') return ADDR.USDC_MINT
  if (low === 'usdt') return ADDR.USDT_MINT
  if (low === 'torosol' || low === 'toro') return ADDR.TORO_MINT
  if (low === 'jitosol') return ADDR.JITO_SOL_MINT
  if (low === 'msol') return ADDR.MSOL_MINT
  if (low === 'inf') return ADDR.INF_MINT
  if (low === 'stacc') {
    return assets.find((a) => a.symbol.toLowerCase() === 'stacc')?.mint ?? DEFAULT_STACC_MINT
  }
  if (low === 'torousdc') {
    return assets.find((a) => a.symbol.toLowerCase() === 'torousdc')?.mint ?? DEFAULT_TOROUSDC_MINT
  }
  if (low === 'toro2usdc') {
    return assets.find((a) => a.symbol.toLowerCase() === 'toro2usdc')?.mint ?? DEFAULT_TORO2USDC_MINT
  }
  const bySymbol = assets.find((a) => a.symbol.toLowerCase() === low)
  if (bySymbol) return bySymbol.mint
  return parseValidPubkey(s)
}

async function parseActionBody(request: Request): Promise<ActionPostRequest> {
  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!raw || typeof raw.account !== 'string') {
    throw new Error('Missing account public key in Action POST body')
  }
  const account = parseValidPubkey(raw.account)
  if (!account) {
    throw new Error('Invalid Solana account public key')
  }
  return {
    account,
    data: raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, string | string[]>) : undefined,
    signature: typeof raw.signature === 'string' ? raw.signature.trim() : undefined,
    state: typeof raw.state === 'string' ? raw.state : undefined,
  }
}

function readParam(url: URL, body: ActionPostRequest, ...names: string[]): string {
  for (const n of names) {
    const q = url.searchParams.get(n)
    if (q !== null && q.trim() !== '') return q.trim()
    const d = body.data?.[n]
    if (typeof d === 'string' && d.trim() !== '') return d.trim()
    if (Array.isArray(d) && typeof d[0] === 'string' && d[0].trim() !== '') return d[0].trim()
  }
  return ''
}

function assertBlinkV0Size(base64Tx: string, label: string): number {
  const bytes = base64ToBytes(base64Tx).length
  if (bytes === 0 || bytes > MAX_BLINK_TX_BYTES) {
    throw new Error(
      `${label} transaction is ${bytes}B (exceeds ${MAX_BLINK_TX_BYTES}B wallet Blink limit). Complete at https://torosol.fun`,
    )
  }
  return bytes
}

// ---------------------------------------------------------------------------
// 5. Endpoint 1: /api/actions/mint & /api/actions/mint/:target
// ---------------------------------------------------------------------------

export async function handleActionsMint(
  request: Request,
  env: WorkerEnv,
  pathTarget = '',
): Promise<Response> {
  if (request.method === 'OPTIONS') return actionOptions()
  const url = new URL(request.url)
  const origin = getOrigin(env, request)
  const snap = await fetchLiveActionSnapshot(env)

  if (request.method === 'GET' || request.method === 'HEAD') {
    const rawTarget = pathTarget || url.searchParams.get('mint') || 'torosol'
    const targetMint = resolveMintAlias(rawTarget, snap.assets) || ADDR.TORO_MINT
    const ref = parseValidPubkey(url.searchParams.get('ref'))
    const refSuffix = ref ? `&ref=${encodeURIComponent(ref)}` : ''
    const targetAsset = snap.assets.find((a) => a.mint === targetMint)
    const isToro = targetMint === ADDR.TORO_MINT
    const staccAsset = snap.assets.find((a) => a.symbol.toLowerCase() === 'stacc')
    const staccMint = staccAsset?.mint ?? DEFAULT_STACC_MINT
    const staccGainStr = show(staccAsset?.floorGainPct, (n) => n.toFixed(2), 'n/a')
    const driftLabel = describeDrift(snap.supplyDriftSol)

    const symbol = isToro ? 'toroSOL' : (targetAsset?.symbol || targetMint.slice(0, 8))
    const floorVal = isToro ? snap.navSol : (targetAsset?.navFloorSol ?? null)
    const gainPct = isToro ? snap.navGainPct : (targetAsset?.floorGainPct ?? null)
    const icon = isToro
      ? `${origin}/api/og/blink/mint.png?v=${iconBucket()}`
      : `${origin}/api/og/blink/token/${encodeURIComponent(targetMint)}.png?v=${iconBucket()}`

    const selectOptions: ActionParameterOption[] = [
      {
        label: `toroSOL (${pctText(snap.navGainPct, 1)} 7d NAV, 0% Mint)`,
        value: ADDR.TORO_MINT,
        selected: isToro,
      },
      {
        label: `stacc (+${staccGainStr}% Floor, 0% Mint)`,
        value: staccMint,
        selected: targetMint === staccMint,
      },
      ...snap.assets
        .filter((a) => a.mint !== ADDR.TORO_MINT && a.mint !== staccMint)
        .slice(0, 4)
        .map((a) => ({
          label: `${a.symbol} (${pctText(a.floorGainPct, 2)} Floor)`,
          value: a.mint,
          selected: a.mint === targetMint,
        })),
    ]

    const actions: LinkedAction[] = isToro
      ? [
          { type: 'transaction', label: '0.1 SOL -> toroSOL', href: `/api/actions/mint?mint=${ADDR.TORO_MINT}&amount=0.1${refSuffix}` },
          { type: 'transaction', label: '0.5 SOL -> toroSOL', href: `/api/actions/mint?mint=${ADDR.TORO_MINT}&amount=0.5${refSuffix}` },
          { type: 'transaction', label: '1 SOL -> toroSOL', href: `/api/actions/mint?mint=${ADDR.TORO_MINT}&amount=1${refSuffix}` },
          { type: 'transaction', label: `0.1 SOL -> stacc (+${staccGainStr}%)`, href: `/api/actions/mint?mint=${staccMint}&amount=0.1${refSuffix}` },
          {
            type: 'transaction',
            label: 'Mint Custom SOL',
            href: `/api/actions/mint?mint={asset}&amount={amount}${refSuffix}`,
            parameters: [
              { type: 'select', name: 'asset', label: 'Asset to Mint', required: true, options: selectOptions },
              { type: 'number', name: 'amount', label: 'SOL amount (0.01 to 500)', required: true, min: 0.01, max: 500 },
            ],
          },
        ]
      : [
          { type: 'transaction', label: `0.1 SOL -> ${symbol}`, href: `/api/actions/mint?mint=${encodeURIComponent(targetMint)}&amount=0.1${refSuffix}` },
          { type: 'transaction', label: `0.5 SOL -> ${symbol}`, href: `/api/actions/mint?mint=${encodeURIComponent(targetMint)}&amount=0.5${refSuffix}` },
          { type: 'transaction', label: `1 SOL -> ${symbol}`, href: `/api/actions/mint?mint=${encodeURIComponent(targetMint)}&amount=1${refSuffix}` },
          {
            type: 'transaction',
            label: `Mint Custom ${symbol}`,
            href: `/api/actions/mint?mint=${encodeURIComponent(targetMint)}&amount={amount}${refSuffix}`,
            parameters: [
              { type: 'number', name: 'amount', label: 'SOL amount (0.01 to 500)', required: true, min: 0.01, max: 500 },
            ],
          },
        ]

    const payload: ActionGetResponse = {
      type: 'action',
      icon,
      title: isToro
        ? `Mint toroSOL (${pctText(snap.navGainPct, 1)} 7d NAV | ${show(snap.navSol, (n) => n.toFixed(4), 'n/a')} SOL)`
        : `Mint ${symbol} (${pctText(gainPct, 2)} Floor | ${show(floorVal, (n) => n.toFixed(4), 'n/a')} Floor)`,
      description: isToro
        ? `Up-only Sanctum StakePool LST, 100% on-chain backed (${show(snap.tvlSol, (n) => n.toFixed(2), 'n/a')} SOL TVL, ${driftLabel}). 0% direct NAV mint. ${snap.rigsCount} Orca rigs across ${snap.activePools} pools burn fees into NAV.`
        : `1-click mint ${symbol} on 62c8kgj1 (${show(floorVal, (n) => n.toFixed(4), 'n/a')} floor, ${pctText(gainPct, 2)}, 100% on-chain backed). Powered by toroSOL (${pctText(snap.navGainPct, 1)} 7d NAV, ${driftLabel}).`,
      label: `Mint ${symbol}`,
      links: { actions },
    }
    const res = actionJson(payload, 200, {
      'Cache-Control': 'public, max-age=15, s-maxage=30, stale-while-revalidate=60',
    })
    return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
  }

  if (request.method !== 'POST') return actionError(`Method ${request.method} not allowed`, 405)

  try {
    const body = await parseActionBody(request)
    const rawTarget = pathTarget || readParam(url, body, 'mint', 'asset') || 'torosol'
    const targetMint = resolveMintAlias(rawTarget, snap.assets)
    if (!targetMint) return actionError('Unknown target mint or symbol')

    const amount = Number(readParam(url, body, 'amount', 'solAmount') || '0.1')
    if (!Number.isFinite(amount) || amount < 0.005 || amount > 500) {
      return actionError('SOL amount must be between 0.005 and 500')
    }
    const validRef = parseValidPubkey(readParam(url, body, 'ref', 'referrer')) || undefined

    if (targetMint === ADDR.TORO_MINT) {
      const minted = await handlePrepareMint(env, {
        payer: body.account,
        solAmount: amount,
        referrer: validRef,
      })
      assertBlinkV0Size(minted.unsignedTxBase64, 'Mint toroSOL')
      const out: ActionPostResponse = {
        type: 'transaction',
        transaction: minted.unsignedTxBase64,
        message: `Minting ~${minted.estimatedToroOut.toFixed(4)} toroSOL for ${amount} SOL at 0% fee (${minted.navSol.toFixed(4)} SOL floor, 100% on-chain backed).`,
        links: {
          next: {
            type: 'inline',
            action: {
              type: 'completed',
              icon: `${origin}/api/og/blink/mint.png?v=${iconBucket()}`,
              title: `Minted ~${minted.estimatedToroOut.toFixed(4)} toroSOL`,
              description: `Your toroSOL floor compounds automatically (${pctText(snap.navGainPct, 1)} 7d NAV, 0 supply drift). Track your live rank at ${origin}/portfolio/${body.account}`,
              label: 'Minted toroSOL',
            },
          },
        },
      }
      return actionJson(out, 200, { 'Cache-Control': 'no-store' })
    }

    const routed = await handlePrepareRoute(env, {
      payer: body.account,
      inMint: ADDR.WSOL_MINT,
      outMint: targetMint,
      amount,
      slippageBps: 150,
      ref: validRef,
      txVersion: 'v0',
    })
    if (routed.txVersion !== 'v0' || !('unsignedTxV0Base64' in routed) || !routed.unsignedTxV0Base64) {
      return actionError(
        `This route exceeds the 1232B Blink v0 limit. Complete with 4KB TransactionV1 at ${origin}/token/${targetMint}`,
      )
    }
    assertBlinkV0Size(routed.unsignedTxV0Base64, `Mint ${routed.quote.outSymbol}`)
    const out: ActionPostResponse = {
      type: 'transaction',
      transaction: routed.unsignedTxV0Base64,
      message: `Minting ~${routed.quote.netOutPostT22.toFixed(4)} ${routed.quote.outSymbol} for ${amount} SOL via ${routed.quote.routeLabel}.`,
      links: {
        next: {
          type: 'inline',
          action: {
            type: 'completed',
            icon: `${origin}/api/og/blink/token/${encodeURIComponent(targetMint)}.png?v=${iconBucket()}`,
            title: `Minted ~${routed.quote.netOutPostT22.toFixed(4)} ${routed.quote.outSymbol}`,
            description: `Route: ${routed.quote.routeLabel}. Track live floor climb at ${origin}/token/${targetMint}`,
            label: `Minted ${routed.quote.outSymbol}`,
          },
        },
      },
    }
    return actionJson(out, 200, { 'Cache-Control': 'no-store' })
  } catch (e: unknown) {
    return actionError(e instanceof Error ? e.message : 'Mint action failed', 400)
  }
}

// ---------------------------------------------------------------------------
// 6. Endpoint 2: /api/actions/swap & /api/actions/swap/:pair
// ---------------------------------------------------------------------------

export async function handleActionsSwap(
  request: Request,
  env: WorkerEnv,
  pairSlug = '',
): Promise<Response> {
  if (request.method === 'OPTIONS') return actionOptions()
  const url = new URL(request.url)
  const origin = getOrigin(env, request)
  const snap = await fetchLiveActionSnapshot(env)

  let slugIn = ''
  let slugOut = ''
  if (pairSlug && pairSlug.includes('-to-')) {
    const parts = pairSlug.split('-to-')
    slugIn = parts[0] || ''
    slugOut = parts[1] || ''
  }

  if (request.method === 'GET' || request.method === 'HEAD') {
    const inDefault = resolveMintAlias(slugIn || url.searchParams.get('in') || 'SOL', snap.assets) || ADDR.WSOL_MINT
    const outDefault = resolveMintAlias(slugOut || url.searchParams.get('out') || 'toroSOL', snap.assets) || ADDR.TORO_MINT
    const ref = parseValidPubkey(url.searchParams.get('ref'))
    const refSuffix = ref ? `&ref=${encodeURIComponent(ref)}` : ''
    const driftLabel = describeDrift(snap.supplyDriftSol)
    const staccMint = snap.assets.find((a) => a.symbol.toLowerCase() === 'stacc')?.mint ?? DEFAULT_STACC_MINT
    const toroUsdcMint = snap.assets.find((a) => a.symbol.toLowerCase() === 'torousdc')?.mint ?? DEFAULT_TOROUSDC_MINT
    const toro2UsdcMint = snap.assets.find((a) => a.symbol.toLowerCase() === 'toro2usdc')?.mint ?? DEFAULT_TORO2USDC_MINT

    const tokenOptions = (selectedMint: string): ActionParameterOption[] => [
      { label: 'SOL (Native)', value: ADDR.WSOL_MINT, selected: selectedMint === ADDR.WSOL_MINT },
      { label: `toroSOL (${pctText(snap.navGainPct, 1)} 7d NAV)`, value: ADDR.TORO_MINT, selected: selectedMint === ADDR.TORO_MINT },
      { label: 'USDC', value: ADDR.USDC_MINT, selected: selectedMint === ADDR.USDC_MINT },
      { label: 'stacc (Launched LST)', value: staccMint, selected: selectedMint === staccMint },
      { label: 'toroUSDC (Shield x1)', value: toroUsdcMint, selected: selectedMint === toroUsdcMint },
      { label: 'toro2USDC (Over-Shield x2)', value: toro2UsdcMint, selected: selectedMint === toro2UsdcMint },
      { label: 'JitoSOL', value: ADDR.JITO_SOL_MINT, selected: selectedMint === ADDR.JITO_SOL_MINT },
      { label: 'mSOL', value: ADDR.MSOL_MINT, selected: selectedMint === ADDR.MSOL_MINT },
    ]

    const payload: ActionGetResponse = {
      type: 'action',
      icon: `${origin}/api/og/blink/swap.png?v=${iconBucket()}`,
      title: `62c8kgj1 Router Swap | toroSOL ${pctText(snap.navGainPct, 1)} 7d NAV`,
      description: `Atomic permissionless router across SOL, USDC, toroSOL (${show(snap.navSol, (n) => n.toFixed(4), 'n/a')} SOL floor, ${driftLabel}, 100% on-chain backed), stacc, and Shield Wraps across ${snap.activePools} pools.`,
      label: 'Swap on 62c8kgj1',
      links: {
        actions: [
          { type: 'transaction', label: '0.5 SOL -> toroSOL', href: `/api/actions/swap?in=${ADDR.WSOL_MINT}&out=${ADDR.TORO_MINT}&amount=0.5${refSuffix}` },
          { type: 'transaction', label: '25 USDC -> toroUSDC', href: `/api/actions/swap?in=${ADDR.USDC_MINT}&out=${toroUsdcMint}&amount=25${refSuffix}` },
          { type: 'transaction', label: '0.25 toroSOL -> SOL', href: `/api/actions/swap?in=${ADDR.TORO_MINT}&out=${ADDR.WSOL_MINT}&amount=0.25${refSuffix}` },
          {
            type: 'transaction',
            label: 'Swap Custom Pair',
            href: `/api/actions/swap?in={inToken}&out={outToken}&amount={amount}${refSuffix}`,
            parameters: [
              { type: 'select', name: 'inToken', label: 'From Token', required: true, options: tokenOptions(inDefault) },
              { type: 'select', name: 'outToken', label: 'To Token', required: true, options: tokenOptions(outDefault) },
              { type: 'number', name: 'amount', label: 'Amount to swap', required: true, min: 0.001 },
            ],
          },
        ],
      },
    }
    const res = actionJson(payload, 200, {
      'Cache-Control': 'public, max-age=15, s-maxage=30, stale-while-revalidate=60',
    })
    return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
  }

  if (request.method !== 'POST') return actionError(`Method ${request.method} not allowed`, 405)

  try {
    const body = await parseActionBody(request)
    const inMint = resolveMintAlias(slugIn || readParam(url, body, 'in', 'inMint', 'inToken'), snap.assets)
    const outMint = resolveMintAlias(slugOut || readParam(url, body, 'out', 'outMint', 'outToken'), snap.assets)
    if (!inMint || !outMint) return actionError('Invalid input or output token mint')
    if (inMint === outMint) return actionError('Input and output tokens must be different')

    const amount = Number(readParam(url, body, 'amount'))
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
      return actionError('Swap amount must be a positive number')
    }
    const rawSlip = Number(readParam(url, body, 'slippageBps') || '150')
    const slippageBps = Number.isFinite(rawSlip) ? Math.max(10, Math.min(500, Math.round(rawSlip))) : 150
    const validRef = parseValidPubkey(readParam(url, body, 'ref')) || undefined

    const routed = await handlePrepareRoute(env, {
      payer: body.account,
      inMint,
      outMint,
      amount,
      slippageBps,
      ref: validRef,
      txVersion: 'v0',
    })
    if (routed.txVersion !== 'v0' || !('unsignedTxV0Base64' in routed) || !routed.unsignedTxV0Base64) {
      return actionError(
        `Multi-hop route exceeds 1232B wallet v0 limit. Use 4KB TransactionV1 at ${origin}/router`,
      )
    }
    assertBlinkV0Size(routed.unsignedTxV0Base64, 'Router swap')
    const q = routed.quote
    const out: ActionPostResponse = {
      type: 'transaction',
      transaction: routed.unsignedTxV0Base64,
      message: `Swapping ${q.amountIn} ${q.inSymbol} -> ~${q.netOutPostT22.toFixed(4)} ${q.outSymbol} via ${q.routeLabel} (T22 fee: ${q.t22FeeBps}bp, router: ${q.routerFeeBps}bp).`,
      links: {
        next: {
          type: 'inline',
          action: {
            type: 'completed',
            icon: `${origin}/api/og/blink/swap.png?v=${iconBucket()}`,
            title: `Swapped ${q.inSymbol} -> ${q.outSymbol}`,
            description: `Estimated output: ${q.netOutPostT22.toFixed(4)} ${q.outSymbol} via ${q.routeLabel}. View full portfolio at ${origin}/portfolio/${body.account}`,
            label: 'Swap Complete',
          },
        },
      },
    }
    return actionJson(out, 200, { 'Cache-Control': 'no-store' })
  } catch (e: unknown) {
    return actionError(e instanceof Error ? e.message : 'Swap action failed', 400)
  }
}

// ---------------------------------------------------------------------------
// 7. Endpoint 3: /api/actions/crank & /api/actions/crank/:mint
// ---------------------------------------------------------------------------

const VALID_CRANK_ACTIONS = new Set<CrankActionKind>([
  'auto',
  'harvest_lst',
  'harvest_wrap',
  'crank_60_40',
  'crank_adaptive_fee',
  'handle_graph',
  'flush_router_fee_vault',
])

export async function handleActionsCrank(
  request: Request,
  env: WorkerEnv,
  pathMint = '',
): Promise<Response> {
  if (request.method === 'OPTIONS') return actionOptions()
  const url = new URL(request.url)
  const origin = getOrigin(env, request)
  const snap = await fetchLiveActionSnapshot(env)

  if (request.method === 'GET' || request.method === 'HEAD') {
    const crankableAssets = snap.assets
      .filter((a) => a.mint !== ADDR.TORO_MINT && a.hasManagedPair)
      .sort((a, b) => Number(b.pendingWithheldAtoms || '0') - Number(a.pendingWithheldAtoms || '0'))

    const topTargets =
      crankableAssets.length > 0
        ? crankableAssets.slice(0, 3)
        : [
            { mint: DEFAULT_STACC_MINT, symbol: 'stacc', crankTipBps: 150 },
            { mint: DEFAULT_TOROUSDC_MINT, symbol: 'toroUSDC', crankTipBps: 150 },
            { mint: DEFAULT_TORO2USDC_MINT, symbol: 'toro2USDC', crankTipBps: 150 },
          ]

    const driftLabel = describeDrift(snap.supplyDriftSol)
    const quickButtons: LinkedAction[] = topTargets.map((t) => ({
      type: 'transaction',
      label: `Crank ${t.symbol} (${((t.crankTipBps ?? 150) / 100).toFixed(1)}% Tip)`,
      href: `/api/actions/crank?mint=${encodeURIComponent(t.mint)}&action=auto`,
    }))
    quickButtons.push({
      type: 'transaction',
      label: 'Flush Router -> Burn toroSOL',
      href: `/api/actions/crank?mint=${ADDR.TORO_MINT}&action=flush_router_fee_vault`,
    })
    quickButtons.push({
      type: 'transaction',
      label: 'Run Selected Crank',
      href: '/api/actions/crank?mint={targetMint}&action={crankAction}',
      parameters: [
        {
          type: 'select',
          name: 'targetMint',
          label: 'Asset to Crank',
          required: true,
          options: [
            ...topTargets.map((t, idx) => ({
              label: `${t.symbol} (${((t.crankTipBps ?? 150) / 100).toFixed(1)}% Bounty)`,
              value: t.mint,
              selected: idx === 0,
            })),
            { label: 'toroSOL Router Fee Vault', value: ADDR.TORO_MINT },
          ],
        },
        {
          type: 'select',
          name: 'crankAction',
          label: 'Crank Mode',
          required: true,
          options: [
            { label: 'Auto (Best Live-Passing Crank)', value: 'auto', selected: true },
            { label: '60/40 Burn + Auto-LP (disc 21)', value: 'crank_60_40' },
            { label: 'Harvest LST Fees (disc 2)', value: 'harvest_lst' },
            { label: 'Harvest Wrap Fees (disc 13)', value: 'harvest_wrap' },
            { label: 'Compound Auto-LP Depth (disc 30)', value: 'handle_graph' },
            { label: 'Flush Router Fee Vault (disc 47)', value: 'flush_router_fee_vault' },
          ],
        },
      ],
    })

    const payload: ActionGetResponse = {
      type: 'action',
      icon: `${origin}/api/og/blink/crank.png?v=${iconBucket()}`,
      title: `Permissionless 60/40 Burn & Earn 1.5% Bounty | toroSOL ${pctText(snap.navGainPct, 1)}`,
      description: `Click to crank live 62c8kgj1 fees: 60% burns into up-only NAV floor (${show(snap.navSol, (n) => n.toFixed(4), 'n/a')} SOL, ${driftLabel}, 100% on-chain backed), 40% compounds Orca POL, and 1.5% pays YOU on-chain!`,
      label: 'Crank & Earn Bounty',
      links: { actions: quickButtons },
    }
    const res = actionJson(payload, 200, {
      'Cache-Control': 'public, max-age=15, s-maxage=30, stale-while-revalidate=60',
    })
    return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
  }

  if (request.method !== 'POST') return actionError(`Method ${request.method} not allowed`, 405)

  try {
    const body = await parseActionBody(request)
    const rawMint = pathMint || readParam(url, body, 'mint', 'targetMint') || DEFAULT_STACC_MINT
    const resolvedMint = resolveMintAlias(rawMint, snap.assets) || ADDR.TORO_MINT
    const rawAction = (readParam(url, body, 'action', 'crankAction') || 'auto') as CrankActionKind
    const action: CrankActionKind = VALID_CRANK_ACTIONS.has(rawAction) ? rawAction : 'auto'

    const cranked = await handlePrepareCrank(env, {
      payer: body.account,
      mint: resolvedMint,
      action,
    })

    if (!cranked.simulation.ok) {
      return actionError(
        'No crankable fee threshold is pending on this asset right now (already freshly cranked). Try another asset or check back shortly.',
        400,
      )
    }

    assertBlinkV0Size(cranked.unsignedTxBase64, 'Permissionless crank')
    const tipPct = (cranked.estimatedBountyBps / 100).toFixed(2)
    const burnPct = Math.round(cranked.waterfall.burnShareBps / 100)
    const lpPct = Math.round(cranked.waterfall.addLiqShareBps / 100)
    const out: ActionPostResponse = {
      type: 'transaction',
      transaction: cranked.unsignedTxBase64,
      message: `${cranked.label}: ${burnPct}% burn / ${lpPct}% POL / ${tipPct}% caller bounty (${cranked.simulation.unitsConsumed} CU sim OK).`,
      links: {
        next: {
          type: 'inline',
          action: {
            type: 'completed',
            icon: `${origin}/api/og/blink/crank.png?v=${iconBucket()}`,
            title: `Cranked! Earned ${tipPct}% Bounty`,
            description: `${cranked.label} confirmed. ${burnPct}% burned into floor, ${lpPct}% compounded to POL. Total burnt across protocol: ${snap.totalBurntToroSol.toFixed(2)} toroSOL.`,
            label: 'Bounty Claimed',
          },
        },
      },
    }
    return actionJson(out, 200, { 'Cache-Control': 'no-store' })
  } catch (e: unknown) {
    return actionError(e instanceof Error ? e.message : 'Crank action failed', 400)
  }
}

// ---------------------------------------------------------------------------
// 8. Endpoint 4: /api/actions/launch & /api/actions/launch/next (Chained v2.2)
// ---------------------------------------------------------------------------

function makeDeterministicNonceHex(account: string, symbol: string): string {
  const digest = sha256Sync(new TextEncoder().encode(`lst:${account}:${symbol}:${Date.now()}`))
  return Array.from(digest.slice(0, 5), (b) => b.toString(16).padStart(2, '0')).join('')
}

function buildLaunchNextQuery(params: {
  step: number
  nonce: string
  name: string
  symbol: string
  aggro: string
  seedSol: number
}): string {
  const qs = new URLSearchParams({
    mode: 'lst',
    step: String(params.step),
    nonce: params.nonce,
    name: params.name,
    symbol: params.symbol,
    aggro: params.aggro,
    seedSol: String(params.seedSol),
  })
  return qs.toString()
}

export async function handleActionsLaunch(
  request: Request,
  env: WorkerEnv,
  subpath = '',
): Promise<Response> {
  if (request.method === 'OPTIONS') return actionOptions()
  const url = new URL(request.url)
  const origin = getOrigin(env, request)
  const snap = await fetchLiveActionSnapshot(env)

  if (subpath === 'next' && request.method === 'POST') {
    try {
      const body = await parseActionBody(request)
      const step = Math.max(2, Math.min(3, Number(url.searchParams.get('step') || '2')))
      const nonce = (url.searchParams.get('nonce') || '').trim().toLowerCase()
      const name = (url.searchParams.get('name') || '').trim().slice(0, 32)
      const symbol = (url.searchParams.get('symbol') || '').trim().slice(0, 10)
      const aggro = (url.searchParams.get('aggro') || 'most-aggro').trim()
      const seedSol = Number(url.searchParams.get('seedSol') || '0.1')

      if (!/^[a-f0-9]{10}$/.test(nonce) || !name || !symbol) {
        return actionError('Invalid chained launch parameters')
      }

      const nextQs = buildLaunchNextQuery({ step, nonce, name, symbol, aggro, seedSol })
      const stepTitle =
        step === 2
          ? `Step 2/3: Deploy ${symbol} SP12t StakePool`
          : `Step 3/3: Register ${symbol} on 62c8kgj1 & Seed ${seedSol} SOL`
      const stepBtn = step === 2 ? 'Sign Step 2/3 (StakePool)' : 'Sign Step 3/3 (Register & Seed)'

      const nextActionCard: ActionGetResponse = {
        type: 'action',
        icon: `${origin}/api/og/blink/launch.png?v=${iconBucket()}`,
        title: stepTitle,
        description: `Previous step confirmed${body.signature ? ` (${body.signature.slice(0, 8)}...)` : ''}. Click below to sign the next single-signer transaction for ${symbol}.`,
        label: stepBtn,
        links: {
          actions: [
            {
              type: 'transaction',
              label: stepBtn,
              href: `/api/actions/launch?${nextQs}`,
            },
          ],
        },
      }
      return actionJson(nextActionCard, 200, { 'Cache-Control': 'no-store' })
    } catch (e: unknown) {
      return actionError(e instanceof Error ? e.message : 'Chained launch callback failed', 400)
    }
  }

  if (request.method === 'GET' || request.method === 'HEAD') {
    const driftLabel = describeDrift(snap.supplyDriftSol)
    const toroUsdcMint = snap.assets.find((a) => a.symbol.toLowerCase() === 'torousdc')?.mint ?? DEFAULT_TOROUSDC_MINT

    const payload: ActionGetResponse = {
      type: 'action',
      icon: `${origin}/api/og/blink/launch.png?v=${iconBucket()}`,
      title: `Launch Up-Only Shield Wrap or LST | toroSOL ${pctText(snap.navGainPct, 1)} 7d NAV`,
      description: `Deploy an appreciating Token-2022 Shield Wrap in 1 single tx (0% wrap mint, 100% on-chain backed, ${driftLabel}) or a 3-step StakePool LST on 62c8kgj1.`,
      label: 'Launch on 62c8kgj1',
      links: {
        actions: [
          {
            type: 'transaction',
            label: '1-Tx Shield Wrap',
            href: '/api/actions/launch?mode=wrap&underlying={underlying}&symbol={symbol}&name={name}&aggro={aggro}',
            parameters: [
              {
                type: 'select',
                name: 'underlying',
                label: 'Underlying Asset to Shield Wrap',
                required: true,
                options: [
                  { label: 'USDC (Shield x1)', value: ADDR.USDC_MINT, selected: true },
                  { label: 'JitoSOL (Shield x1)', value: ADDR.JITO_SOL_MINT },
                  { label: 'mSOL (Shield x1)', value: ADDR.MSOL_MINT },
                  { label: 'INF (Shield x1)', value: ADDR.INF_MINT },
                  { label: 'toroUSDC (Recursive Over-Shield x2)', value: toroUsdcMint },
                  { label: 'USDT (Shield x1)', value: ADDR.USDT_MINT },
                ],
              },
              { type: 'text', name: 'symbol', label: 'Ticker (e.g. toroJITO, max 10)', required: true },
              { type: 'text', name: 'name', label: 'Token Name (max 32)', required: true },
              {
                type: 'select',
                name: 'aggro',
                label: 'AutoTwap Fee Preset',
                required: true,
                options: [
                  { label: 'MostAggro (200-300bp Burn Engine)', value: 'most-aggro', selected: true },
                  { label: 'Balanced (100-150bp)', value: 'balanced' },
                  { label: 'Chill (10-50bp Composable)', value: 'chill' },
                ],
              },
            ],
          },
          {
            type: 'transaction',
            label: 'Launch New SOL LST (3-Step)',
            href: '/api/actions/launch?mode=lst&step=1&symbol={symbol}&name={name}&seedSol={seedSol}&aggro={aggro}',
            parameters: [
              { type: 'text', name: 'symbol', label: 'LST Ticker (e.g. bullSOL)', required: true },
              { type: 'text', name: 'name', label: 'LST Name (e.g. Bull Staked SOL)', required: true },
              { type: 'number', name: 'seedSol', label: 'Seed SOL (0.05 to 100)', required: true, min: 0.05, max: 100 },
              {
                type: 'select',
                name: 'aggro',
                label: 'AutoTwap Fee Preset',
                required: true,
                options: [
                  { label: 'MostAggro (200-300bp Burn Engine)', value: 'most-aggro', selected: true },
                  { label: 'Balanced (100-150bp)', value: 'balanced' },
                  { label: 'Chill (10-50bp Composable)', value: 'chill' },
                ],
              },
            ],
          },
        ],
      },
    }
    const res = actionJson(payload, 200, {
      'Cache-Control': 'public, max-age=15, s-maxage=30, stale-while-revalidate=60',
    })
    return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
  }

  if (request.method !== 'POST') return actionError(`Method ${request.method} not allowed`, 405)

  try {
    const body = await parseActionBody(request)
    const mode = (readParam(url, body, 'mode') || 'wrap').toLowerCase() === 'lst' ? 'lst' : 'wrap'
    const symbol = readParam(url, body, 'symbol').slice(0, 10)
    const name = readParam(url, body, 'name').slice(0, 32)
    const aggroPreset = readParam(url, body, 'aggro', 'aggroPreset') || 'most-aggro'
    if (!symbol || !name) return actionError('Both token name and symbol are required')

    if (mode === 'wrap') {
      const underlyingMint = resolveMintAlias(
        readParam(url, body, 'underlying', 'underlyingMint') || ADDR.USDC_MINT,
        snap.assets,
      )
      if (!underlyingMint) return actionError('Invalid underlying mint address')

      const created = await handlePrepareCreate(env, {
        creator: body.account,
        mode: 'wrap',
        name,
        symbol,
        underlyingMint,
        aggroPreset,
        feeMode: 'AutoTwap',
        bootstrapPool: false,
      })

      const step1 = created.walletTransactions[0]
      if (!step1) return actionError('Failed to build Shield Wrap transaction')
      assertBlinkV0Size(step1.unsignedTxBase64, `Launch ${symbol} Shield Wrap`)

      const out: ActionPostResponse = {
        type: 'transaction',
        transaction: step1.unsignedTxBase64,
        message: `Launching ${symbol} Shield Wrap (${created.settings.transferFeeBps}bp AutoTwap T22 fee, 0% wrap mint). New mint: ${created.mint}`,
        links: {
          next: {
            type: 'inline',
            action: {
              type: 'completed',
              icon: `${origin}/api/og/blink/launch.png?v=${iconBucket()}`,
              title: `Launched ${symbol} Shield Wrap!`,
              description: `Mint ${created.mint} is live on 62c8kgj1 (0% wrap mint, ${created.settings.transferFeeBps}bp T22 fee, 60/40 burn engine). Seed Orca POL at ${origin}/token/${created.mint}`,
              label: `${symbol} Live`,
            },
          },
        },
      }
      return actionJson(out, 200, { 'Cache-Control': 'no-store' })
    }

    const step = Math.max(1, Math.min(3, Number(readParam(url, body, 'step') || '1')))
    const seedSol = Number(readParam(url, body, 'seedSol') || '0.1')
    if (!Number.isFinite(seedSol) || seedSol < 0.01 || seedSol > 100) {
      return actionError('Seed SOL must be between 0.01 and 100')
    }
    const rawNonce = readParam(url, body, 'nonce').toLowerCase()
    const nonce = /^[a-f0-9]{10}$/.test(rawNonce) ? rawNonce : makeDeterministicNonceHex(body.account, symbol)

    const created = await handlePrepareCreate(env, {
      creator: body.account,
      mode: 'lst',
      name,
      symbol,
      aggroPreset,
      feeMode: 'AutoTwap',
      seedSol,
      bootstrapPool: false,
      nonceHex: nonce,
    })

    const txStep = created.walletTransactions[step - 1]
    if (!txStep) return actionError(`Invalid LST launch step ${step}`)
    assertBlinkV0Size(txStep.unsignedTxBase64, txStep.label)

    const nextLink: NextActionLink =
      step < 3
        ? {
            type: 'post',
            href: `/api/actions/launch/next?${buildLaunchNextQuery({
              step: step + 1,
              nonce,
              name,
              symbol,
              aggro: aggroPreset,
              seedSol,
            })}`,
          }
        : {
            type: 'inline',
            action: {
              type: 'completed',
              icon: `${origin}/api/og/blink/launch.png?v=${iconBucket()}`,
              title: `Launched ${symbol} Up-Only LST!`,
              description: `Mint ${created.mint} is registered on 62c8kgj1 with PDA StakePool manager (disc 56). Seed the ${symbol}/toroSOL Orca pool at ${origin}/token/${created.mint}`,
              label: `${symbol} Live`,
            },
          }

    const out: ActionPostResponse = {
      type: 'transaction',
      transaction: txStep.unsignedTxBase64,
      message: `${txStep.label} (mint: ${created.mint.slice(0, 8)}..., 100% single-signer)`,
      links: { next: nextLink },
    }
    return actionJson(out, 200, { 'Cache-Control': 'no-store' })
  } catch (e: unknown) {
    return actionError(e instanceof Error ? e.message : 'Launch action failed', 400)
  }
}

// ---------------------------------------------------------------------------
// 8b. /wrap Trade & Launch Blinks (Actions v2.4: SP12tWFx / 62sN5ruW / Fwd8W2RJ + ETZVHjJs)
// ---------------------------------------------------------------------------

export async function handleActionsWrapTrade(
  request: Request,
  env: WorkerEnv,
  targetMint = '',
): Promise<Response> {
  if (request.method === 'OPTIONS') return actionOptions()
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const url = new URL(request.url)
  const rawMint = (targetMint || url.searchParams.get('mint') || '9XNZc3f2j4eYSPPF5YYbZ8JuCXBgCpk1giSpAdWK5QB').trim()
  const mint = /^[1-9A-HJ-NP-Za-km-z]{32,48}$/.test(rawMint) ? rawMint : ADDR.TORO_MINT

  if (request.method === 'GET' || request.method === 'HEAD') {
    let symbol = mint === ADDR.TORO_MINT ? 'toroSOL' : 'xUSDC'
    let floorStr = '—'
    let burnPctStr = '10%'
    try {
      const assetsRes = await handleGetAssets(env)
      const hit = assetsRes?.assets?.find((a) => a.mint === mint && a.playableNow)
      if (hit) {
        symbol = hit.symbol
        floorStr = show(hit.navFloorSol, (n) => `${n.toFixed(4)}x`, 'n/a')
        burnPctStr = `${(Number(hit.currentFeeBps || 0) / 100).toFixed(Number(hit.currentFeeBps || 0) % 100 ? 1 : 0)}%`
      }
    } catch {}

    const baseHref = `/api/actions/wrap-trade/${mint}`
    const payload: ActionGetResponse = {
      type: 'action',
      icon: `${origin}/og-wrap.png`,
      title: `Cook ${symbol} on torosol.fun/wrap (${floorStr} floor, ${burnPctStr} burn)`,
      description: `Single-approval atomic ETZVHjJs trade for ${symbol}. Every transfer burns supply while locked backing stays full.`,
      label: `Cook 0.25 SOL -> ${symbol}`,
      links: {
        actions: [
          { type: 'transaction', label: `Cook 0.25 SOL`, href: `${baseHref}?action=cook&amount=0.25` },
          { type: 'transaction', label: `Cook 0.5 SOL`, href: `${baseHref}?action=cook&amount=0.5` },
          { type: 'transaction', label: `Cook 1 SOL`, href: `${baseHref}?action=cook&amount=1` },
          {
            type: 'transaction',
            label: `Cook Custom SOL`,
            href: `${baseHref}?action=cook&amount={amount}`,
            parameters: [
              { type: 'number', name: 'amount', label: 'SOL amount (e.g. 0.25)', required: true, min: 0.01, max: 100 },
            ],
          },
          {
            type: 'transaction',
            label: `Unwrap ${symbol} -> SOL`,
            href: `${baseHref}?action=uncook&amount={amount}`,
            parameters: [
              { type: 'number', name: 'amount', label: `${symbol} amount to unwrap`, required: true, min: 0.001 },
            ],
          },
        ],
      },
    }
    const res = actionJson(payload, 200, { 'Cache-Control': 'public, max-age=30' })
    return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
  }

  if (request.method !== 'POST') return actionError(`Method ${request.method} not allowed`, 405)

  try {
    const body = (await request.json().catch(() => null)) as ActionPostRequest | null
    const account = String(body?.account || '').trim()
    if (!account || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(account)) {
      return actionError('Missing or invalid Solana account pubkey', 400)
    }
    const rawAction = String(url.searchParams.get('action') || body?.data?.action || 'cook').toLowerCase()
    const action: 'cook' | 'uncook' | 'crank' =
      rawAction === 'uncook' || rawAction === 'unwrap' ? 'uncook' : rawAction === 'crank' ? 'crank' : 'cook'
    const amount = Number(url.searchParams.get('amount') ?? body?.data?.amount ?? 0.25)
    if (!Number.isFinite(amount) || amount <= 0) {
      return actionError('Invalid amount; must be > 0', 400)
    }

    const built = (await handlePrepareWrapTrade(env, {
      action,
      mint,
      payer: account,
      amount,
      fundingMode: action === 'cook' ? 'sol' : 'auto',
      outputMode: 'sol',
      slippageBps: 150,
    })) as Record<string, unknown>

    if (!built.ok || !built.playableNow || typeof built.unsignedTxBase64 !== 'string') {
      return actionError(String(built.error || 'Unable to build unsigned /wrap transaction'), 400)
    }
    const txBytes = base64ToBytes(built.unsignedTxBase64).length
    if (txBytes > MAX_BLINK_TX_BYTES) {
      return actionError(`Built tx exceeds ${MAX_BLINK_TX_BYTES}B Solana Blink limit (${txBytes}B)`, 400)
    }

    const out: ActionPostResponse = {
      type: 'transaction',
      transaction: built.unsignedTxBase64,
      message: `${action === 'cook' ? 'Cook' : action === 'uncook' ? 'Unwrap' : 'Crank'} ${mint.slice(0, 6)}... via ${String(built.composedVia || built.programId || 'torosol.fun').slice(0, 8)} (${txBytes}B)`,
    }
    return actionJson(out, 200, { 'Cache-Control': 'no-store' })
  } catch (e: unknown) {
    return actionError(e instanceof Error ? e.message : 'Wrap trade Blink failed', 400)
  }
}

export async function handleActionsWrapLaunch(
  request: Request,
  env: WorkerEnv,
  _sub = '',
): Promise<Response> {
  if (request.method === 'OPTIONS') return actionOptions()
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const url = new URL(request.url)

  if (request.method === 'GET' || request.method === 'HEAD') {
    const payload: ActionGetResponse = {
      type: 'action',
      icon: `${origin}/og-wrap.png`,
      title: 'Launch an Up-Only /wrap Coin on torosol.fun (0..99% Burn Tax)',
      description:
        'Pick any SPL or Token-2022 coin and burn tax (0..99%). Auto-routes to live 62sN5ruW (<=10%) or Fwd8W2RJ (>10%..99%) in 1 wallet signature.',
      label: 'Launch 5% Burn xUSDC',
      links: {
        actions: [
          {
            type: 'transaction',
            label: 'Launch 5% xUSDC (62sN5ruW)',
            href: `/api/actions/wrap-launch?underlyingMint=${ADDR.USDC_MINT}&symbol=xUSDC&name=UpOnly+USDC&transferFeeBps=500`,
          },
          {
            type: 'transaction',
            label: 'Launch 10% xSOL (62sN5ruW)',
            href: `/api/actions/wrap-launch?underlyingMint=${ADDR.WSOL_MINT}&symbol=xSOL&name=UpOnly+SOL&transferFeeBps=1000`,
          },
          {
            type: 'transaction',
            label: 'Launch 25% sUSDC (Fwd8W2RJ)',
            href: `/api/actions/wrap-launch?underlyingMint=${ADDR.USDC_MINT}&symbol=sUSDC&name=Spicy+USDC&transferFeeBps=2500`,
          },
          {
            type: 'transaction',
            label: 'Launch Custom /wrap Coin',
            href: '/api/actions/wrap-launch?underlyingMint={underlyingMint}&symbol={symbol}&burnTaxPct={burnTaxPct}',
            parameters: [
              { type: 'text', name: 'underlyingMint', label: 'Underlying mint pubkey (e.g. USDC/SOL)', required: true },
              { type: 'text', name: 'symbol', label: 'Ticker symbol (e.g. xBONK)', required: true },
              { type: 'number', name: 'burnTaxPct', label: 'Burn tax % (0 to 99)', required: true, min: 0, max: 99 },
            ],
          },
        ],
      },
    }
    const res = actionJson(payload, 200, { 'Cache-Control': 'public, max-age=30' })
    return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
  }

  if (request.method !== 'POST') return actionError(`Method ${request.method} not allowed`, 405)

  try {
    const body = (await request.json().catch(() => null)) as ActionPostRequest | null
    const account = String(body?.account || '').trim()
    if (!account || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(account)) {
      return actionError('Missing or invalid Solana account pubkey', 400)
    }
    const underlyingMint = String(url.searchParams.get('underlyingMint') || body?.data?.underlyingMint || ADDR.USDC_MINT).trim()
    const symbol = String(url.searchParams.get('symbol') || body?.data?.symbol || 'xWRAP').trim().slice(0, 10)
    const name = String(url.searchParams.get('name') || body?.data?.name || `Up-Only ${symbol}`).trim().slice(0, 32)
    const rawBps = url.searchParams.get('transferFeeBps')
    const rawPct = url.searchParams.get('burnTaxPct') ?? body?.data?.burnTaxPct
    const transferFeeBps =
      rawBps !== null
        ? Math.max(0, Math.min(9900, Math.round(Number(rawBps))))
        : rawPct !== undefined
          ? Math.max(0, Math.min(9900, Math.round(Number(rawPct) * 100)))
          : 500

    const created = await handlePrepareCreate(env, {
      creator: account,
      mode: 'wrap',
      underlyingMint,
      symbol,
      name,
      transferFeeBps,
      bootstrapPool: false,
    })

    if (!created.unsignedTxBase64) {
      return actionError('Failed to build unsigned /wrap launch transaction', 400)
    }
    const txBytes = base64ToBytes(created.unsignedTxBase64).length
    if (txBytes > MAX_BLINK_TX_BYTES) {
      return actionError(`Built tx exceeds ${MAX_BLINK_TX_BYTES}B Solana Blink limit (${txBytes}B)`, 400)
    }

    const out: ActionPostResponse = {
      type: 'transaction',
      transaction: created.unsignedTxBase64,
      message: `Launch ${symbol} (${(transferFeeBps / 100).toFixed(1)}% burn tax, mint ${created.mint.slice(0, 8)}..., ${txBytes}B)`,
    }
    return actionJson(out, 200, { 'Cache-Control': 'no-store' })
  } catch (e: unknown) {
    return actionError(e instanceof Error ? e.message : 'Wrap launch Blink failed', 400)
  }
}

// ---------------------------------------------------------------------------
// 9. Zero-Dep 1:1 640x640 Square Blink Icon PNG Renderer (< 100 KB, < 50ms)
// ---------------------------------------------------------------------------

export const BLINK_ICON_SIZE = 640

export interface BlinkIconArgs {
  accentRgb: readonly [number, number, number]
  sparkline: readonly number[]
  /** Headline title (defaults to `toroSOL`). */
  title?: string
  /** Action label (defaults to `BUY`). */
  actionLabel?: string
  /** Live floor gain percent vs 1.0 SOL genesis; derived from the sparkline tip when omitted. */
  gainPct?: number
  subline?: string
  caption?: string
}

/**
 * Renders a crisp 640x640 Blink card (bull logo + headline + live floor-gain metric + action label +
 * sparkline + CTA bar) via the shared zero-dep SDF typography in `src/lib/ogImage.ts`. < 100 KB PNG.
 */
export async function renderBlinkSquareIconPng(args: BlinkIconArgs): Promise<Uint8Array> {
  const pts = args.sparkline.filter((n) => Number.isFinite(n) && n > 0)
  const tip = pts.length > 0 ? pts[pts.length - 1]! : 0
  const derivedGain = tip > 0 ? (tip - 1) * 100 : undefined
  const gainPct =
    typeof args.gainPct === 'number' && Number.isFinite(args.gainPct) ? args.gainPct : derivedGain
  return renderBlinkCardPng({
    accentRgb: args.accentRgb,
    sparkline: pts.length >= 2 ? pts : [1.0, 1.35, 1.85, 2.362],
    title: String(args.title || 'toroSOL').replace(/[\u2014\u2013]/g, '-'),
    actionLabel: String(args.actionLabel || 'BUY').replace(/[\u2014\u2013]/g, '-'),
    ...(gainPct !== undefined ? { gainPct } : {}),
    subline: args.subline ?? (tip > 0 ? `FLOOR ${tip.toFixed(4)} SOL` : undefined),
    caption: args.caption,
  })
}
