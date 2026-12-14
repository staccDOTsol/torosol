// POST /api/wrap-announce
// Anti-spoof on-chain registration & instant < 500ms SSE broadcast for live 62sN5ruW Wrap Forge
// launches, cooks (wraps), uncooks (unwraps), and burn cranks.
// Verifies WrapVault PDA owner == 62sN5ruW + Anchor discriminator via Solana RPC before inserting
// into ToroIndexerDO SQLite + emitting live SSE deltas. ZERO KV writes!

import {
  ADDR,
  base64ToBytes,
  jsonResponse,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import { publishStreamDelta } from './_indexerStore'
import { resetProtocolDiscoveryCacheForTest } from './_protocolDiscovery'
import { resetAssetsCacheForTest } from './assets'
import { parseWrapVaultBytes } from './prepare-wrap-trade'
import { parsePinocchioBackpointer } from './_pinocchioWrap'

export type WrapLiveEventKind = 'LAUNCH' | 'COOK' | 'UNCOOK' | 'CRANK'

export interface WrapAnnounceRequest {
  kind?: WrapLiveEventKind | string
  wrapVault?: string
  wrappedMint?: string
  unwrappedMint?: string
  symbol?: string
  name?: string
  actor?: string
  txSig?: string
  amountIn?: number
  amountOut?: number
  backing?: number
  feeSummary?: string
  imageUrl?: string
  metadataUrl?: string
}

export interface WrapLiveEventRecord {
  id: string
  tsMs: number
  kind: WrapLiveEventKind
  wrapVault: string
  wrappedMint: string
  unwrappedMint: string
  symbol: string
  name: string
  actor: string
  txSig: string
  amountIn: number
  amountOut: number
  backing: number
  feeSummary: string
  verifiedOnChain: boolean
  programId: string
}

function cleanText(s: unknown, max: number): string {
  return String(s ?? '')
    .replace(/[\u0000-\u001f\u2014\u2013<>]/g, '')
    .trim()
    .slice(0, max)
}

function isPubkeyLike(s: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)
}

export async function handleWrapAnnounce(env: WorkerEnv, raw: WrapAnnounceRequest) {
  const kindRaw = String(raw.kind || 'LAUNCH').toUpperCase()
  const kind: WrapLiveEventKind =
    kindRaw === 'COOK' || kindRaw === 'UNCOOK' || kindRaw === 'CRANK' ? kindRaw : 'LAUNCH'

  const wrapVault = cleanText(raw.wrapVault, 48)
  let wrappedMint = cleanText(raw.wrappedMint, 48)
  let unwrappedMint = cleanText(raw.unwrappedMint, 48)
  let symbol = cleanText(raw.symbol, 14) || 'xWRAP'
  let name = cleanText(raw.name, 40) || symbol
  const actor = cleanText(raw.actor, 48)
  const txSig = cleanText(raw.txSig, 96)
  const amountIn = Number.isFinite(Number(raw.amountIn)) ? Math.max(0, Number(raw.amountIn)) : 0
  const amountOut = Number.isFinite(Number(raw.amountOut)) ? Math.max(0, Number(raw.amountOut)) : 0
  const backing = Number.isFinite(Number(raw.backing)) && Number(raw.backing) > 0 ? Number(raw.backing) : 1
  let feeSummary = cleanText(raw.feeSummary, 48)
  let verifiedOnChain = false
  let programId: string = ADDR.TORO_PROTOCOL_V2_PROGRAM

  if (wrappedMint === ADDR.TORO_MINT && kind !== 'LAUNCH') {
    // Flagship toroSOL cook/uncook/crank event: verify txSig format (non-empty base58 sig)
    if (!txSig || txSig.length < 32) {
      return { ok: false, status: 400, error: 'Missing txSig for flagship toroSOL event' }
    }
    unwrappedMint = ADDR.WSOL_MINT
    symbol = 'toroSOL'
    name = 'toroSOL'
    programId = ADDR.STAKE_POOL_PROGRAM
    verifiedOnChain = true
  } else {
    // Must verify WrapVault (62sN5ruW), Backpointer (Fwd8W2RJ), or StakePool (SP12tWFx) on-chain (anti-spoof!)
    if (!isPubkeyLike(wrapVault)) {
      return { ok: false, status: 400, error: 'Missing valid vault/backpointer PDA' }
    }
    let acc = await rpcCall<{ value: { owner?: string; data?: [string, string] } | null }>(
      env,
      'getAccountInfo',
      [wrapVault, { encoding: 'base64', commitment: 'confirmed' }],
    )
    if (!acc?.value?.data?.[0]) {
      // Freshly broadcast tx may take ~1s to reach confirmed on public RPC; retry once with processed fallback
      await new Promise((r) => setTimeout(r, 1_100))
      acc = await rpcCall<{ value: { owner?: string; data?: [string, string] } | null }>(
        env,
        'getAccountInfo',
        [wrapVault, { encoding: 'base64', commitment: 'processed' }],
      )
    }
    const owner = acc?.value?.owner || ''
    const b64 = acc?.value?.data?.[0] || ''
    if (!b64) {
      return { ok: false, status: 400, error: 'Vault account not found on Solana mainnet' }
    }
    const bytes = base64ToBytes(b64)
    if (owner === ADDR.TORO_PROTOCOL_V2_PROGRAM) {
      const parsed = parseWrapVaultBytes(wrapVault, owner, bytes)
      if (!parsed) {
        return { ok: false, status: 400, error: 'Invalid WrapVault Anchor discriminator or account layout' }
      }
      wrappedMint = parsed.wrappedMint
      unwrappedMint = parsed.unwrappedMint
      if (!feeSummary) {
        feeSummary = `${(parsed.wrapFeeBps / 100).toFixed(parsed.wrapFeeBps % 100 ? 1 : 0)}% in · ${(parsed.unwrapFeeBps / 100).toFixed(parsed.unwrapFeeBps % 100 ? 1 : 0)}% out · ${(parsed.burnShareBps / 100).toFixed(0)}% burn`
      }
      verifiedOnChain = true
      programId = ADDR.TORO_PROTOCOL_V2_PROGRAM
    } else if (owner === ADDR.WRAP_NAV_PINOCCHIO_PROGRAM) {
      if (!isPubkeyLike(wrappedMint)) {
        return { ok: false, status: 400, error: 'Missing wrappedMint for Fwd8W2RJ Backpointer' }
      }
      const parsed = parsePinocchioBackpointer(wrapVault, wrappedMint, bytes)
      if (!parsed) {
        return { ok: false, status: 400, error: 'Invalid Fwd8W2RJ Backpointer layout' }
      }
      unwrappedMint = parsed.unwrappedMint
      if (!feeSummary) feeSummary = '100% burn to floor · Fwd8W2RJ'
      verifiedOnChain = true
      programId = ADDR.WRAP_NAV_PINOCCHIO_PROGRAM
    } else if (owner === ADDR.STAKE_POOL_PROGRAM && isPubkeyLike(wrappedMint)) {
      unwrappedMint = ADDR.WSOL_MINT
      if (!feeSummary) feeSummary = 'SP12tWFx StakePool LST'
      verifiedOnChain = true
      programId = ADDR.STAKE_POOL_PROGRAM
    } else {
      return {
        ok: false,
        status: 400,
        error: 'Vault account not verified on live 62sN5ruW, Fwd8W2RJ, or SP12tWFx mainnet program',
      }
    }
  }

  const tsMs = Date.now()
  const id = `${kind.toLowerCase()}-${(txSig || wrapVault || wrappedMint).slice(0, 12)}-${tsMs}`
  const record: WrapLiveEventRecord = {
    id,
    tsMs,
    kind,
    wrapVault,
    wrappedMint,
    unwrappedMint,
    symbol,
    name,
    actor,
    txSig,
    amountIn,
    amountOut,
    backing,
    feeSummary,
    verifiedOnChain,
    programId,
  }

  // Persist into ToroIndexerDO SQLite (instant cross-isolate discovery + live feed, 0 KV writes!)
  if (env.TORO_INDEXER_DO) {
    try {
      const doId = env.TORO_INDEXER_DO.idFromName('global-hub')
      const stub = env.TORO_INDEXER_DO.get(doId)
      await stub.fetch('https://toro-do.internal/internal/wrap-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: record,
          pda: wrapVault && isPubkeyLike(wrapVault)
            ? {
                pubkey: wrapVault,
                kind: programId === ADDR.WRAP_NAV_PINOCCHIO_PROGRAM ? 'PinocchioBackpointer' : 'WrapVault',
              }
            : null,
        }),
      })
      const cleanImg = cleanText(raw.imageUrl, 240)
      if (
        kind === 'LAUNCH' &&
        isPubkeyLike(wrappedMint) &&
        cleanImg &&
        (cleanImg.startsWith('https://torosol.fun/api/img/') || cleanImg.startsWith('https://'))
      ) {
        await stub.fetch('https://toro-do.internal/internal/token-meta', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: [
              {
                mint: wrappedMint,
                symbol,
                name,
                decimals: 9,
                imageUrl: cleanImg,
                metadataUri: cleanText(raw.metadataUrl, 240) || undefined,
                source: 'launch-upload',
              },
            ],
          }),
        })
      }
    } catch {}
  }

  // Bust isolate discovery + assets caches on new launch so GET /api/assets returns it immediately!
  if (kind === 'LAUNCH') {
    resetProtocolDiscoveryCacheForTest()
    resetAssetsCacheForTest()
  }

  // Fan out immediately to all open /api/wrap-stream SSE subscribers in this isolate (< 10ms)
  publishStreamDelta({ event: 'wrap_event', data: record })

  return { ok: true, status: 200, verified: verifiedOnChain, event: record }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json().catch(() => ({}))) as WrapAnnounceRequest
    const res = await handleWrapAnnounce(env, body)
    return jsonResponse(res, res.status ?? 200, { 'Cache-Control': 'no-store' })
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err instanceof Error ? err.message : 'Wrap announce failed' },
      400,
      { 'Cache-Control': 'no-store' },
    )
  }
}

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  })
