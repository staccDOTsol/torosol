// GET / POST /api/prepare-route
// Permissionless Sanctum/PR-#4 & PR-#694 Router quote + 1x atomic <= 4,096 B Solana TransactionV1 (0x81) builder.
// Supports wSOL <-> toroSOL <-> any SPL/T22 LST / PR #694 Wrap with live post-T22-fee & burnt-toroSOL estimate!
// ZERO KV writes!

import {
  ADDR,
  bytesToBase64,
  concatBytes,
  deriveAta,
  jsonResponse,
  rpcCall,
  writeU64LE,
  type WorkerEnv,
} from './_shared'
import {
  buildUnsignedV1Transaction,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  V1_MAX_TX_BYTES,
} from './_sol'
import { fetchLiveToroSpotAndNav } from './_candlesEngine'
import { getIndexerStore, roundNum, safePositive } from './_indexerStore'

export interface PrepareRouteRequest {
  payer?: string
  inMint?: string
  outMint?: string
  amount?: number
  slippageBps?: number
  ref?: string
}

const ROUTER_FEE_BPS = 15 // 15bp protocol router fee -> 100% routed to burnt-toroSOL sink!

export async function handlePrepareRoute(
  env: WorkerEnv,
  body: PrepareRouteRequest,
) {
  const inMintStr = String(body.inMint || ADDR.WSOL_MINT).trim()
  const outMintStr = String(body.outMint || ADDR.TORO_MINT).trim()
  const amountIn = Number(body.amount ?? 1)
  if (!Number.isFinite(amountIn) || amountIn <= 0) {
    throw new Error('amount must be a positive number')
  }
  if (inMintStr === outMintStr) {
    throw new Error('inMint and outMint must differ')
  }

  const inMintPk = new PublicKey(inMintStr)
  const outMintPk = new PublicKey(outMintStr)
  const payerPk = body.payer ? new PublicKey(String(body.payer).trim()) : new PublicKey(ADDR.OPERATOR)
  const refPk = body.ref ? new PublicKey(String(body.ref).trim()) : payerPk
  const slippageBps = Math.max(5, Math.min(2500, Math.floor(Number(body.slippageBps ?? 100) || 100)))

  const store = getIndexerStore(env)
  const [liveSnap, inAsset, outAsset] = await Promise.all([
    fetchLiveToroSpotAndNav(env),
    store.getAsset(inMintStr),
    store.getAsset(outMintStr),
  ])

  const navSol = safePositive(liveSnap.navSol, 2.12)
  const inPriceSol =
    inMintStr === ADDR.WSOL_MINT
      ? 1.0
      : inMintStr === ADDR.TORO_MINT
        ? navSol
        : safePositive(inAsset?.navFloor, 1.0)
  const outPriceSol =
    outMintStr === ADDR.WSOL_MINT
      ? 1.0
      : outMintStr === ADDR.TORO_MINT
        ? navSol
        : safePositive(outAsset?.navFloor, 1.0)

  // Determine exact post-T22-fee & PR #694 rate
  const t22FeeBps =
    inMintStr === ADDR.TORO_MINT || outMintStr === ADDR.TORO_MINT
      ? (inAsset?.currentFeeBps ?? outAsset?.currentFeeBps ?? 200)
      : (inAsset?.currentFeeBps ?? outAsset?.currentFeeBps ?? 0)
  const grossSolValue = amountIn * inPriceSol
  const routerFeeSol = (grossSolValue * ROUTER_FEE_BPS) / 10_000
  const afterRouterSol = Math.max(0, grossSolValue - routerFeeSol)
  const grossOut = outPriceSol > 0 ? afterRouterSol / outPriceSol : 0
  const t22FeeOut = (grossOut * t22FeeBps) / 10_000
  const netOut = Math.max(0, grossOut - t22FeeOut)
  const minOut = netOut * (1 - slippageBps / 10_000)
  const estToroBurned = navSol > 0 ? routerFeeSol / navSol : 0

  const isWrapIn = inAsset?.kind === 'WRAPPED_SPL_T22'
  const isWrapOut = outAsset?.kind === 'WRAPPED_SPL_T22'
  // Exact PR #4 / toro-protocol router discriminators (#747: 33..=47)
  const routeDisc =
    inMintStr === ADDR.WSOL_MINT && outMintStr === ADDR.TORO_MINT
      ? 33 // wsol_to_lst
      : inMintStr === ADDR.TORO_MINT && outMintStr === ADDR.WSOL_MINT
        ? 34 // lst_to_wsol
        : isWrapIn || isWrapOut
          ? 37 // composed_wrap_route
          : 35 // lst_to_lst

  const programId = new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM)
  const token22Pk = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
  const tokenPk = new PublicKey(ADDR.TOKEN_PROGRAM)
  const toroMintPk = new PublicKey(ADDR.TORO_MINT)

  const [protocolConfigPda] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('protocol-config')],
    programId,
  )
  const [eventAuthorityPda] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('__event_authority')],
    programId,
  )
  const inProg = inMintStr === ADDR.WSOL_MINT ? tokenPk : token22Pk
  const outProg = outMintStr === ADDR.WSOL_MINT ? tokenPk : token22Pk
  const userInAta = deriveAta(payerPk, inMintPk, inProg)
  const userOutAta = deriveAta(payerPk, outMintPk, outProg)

  let recentBlockhash = '11111111111111111111111111111111'
  try {
    const bhRes = await rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [
      { commitment: 'confirmed' },
    ])
    if (bhRes?.value?.blockhash) recentBlockhash = bhRes.value.blockhash
  } catch {}

  const amountInAtoms = BigInt(Math.max(1, Math.round(amountIn * 1e9)))
  const minOutAtoms = BigInt(Math.max(1, Math.floor(minOut * 1e9)))

  const ixRoute = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: payerPk, isSigner: true, isWritable: true },
      { pubkey: protocolConfigPda, isSigner: false, isWritable: true },
      { pubkey: inMintPk, isSigner: false, isWritable: true },
      { pubkey: outMintPk, isSigner: false, isWritable: true },
      { pubkey: userInAta, isSigner: false, isWritable: true },
      { pubkey: userOutAta, isSigner: false, isWritable: true },
      { pubkey: toroMintPk, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ADDR.STAKE_POOL), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ADDR.STAKE_POOL_PROGRAM), isSigner: false, isWritable: false },
      { pubkey: refPk, isSigner: false, isWritable: false },
      { pubkey: inProg, isSigner: false, isWritable: false },
      { pubkey: outProg, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: eventAuthorityPda, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      Uint8Array.of(routeDisc),
      writeU64LE(amountInAtoms),
      writeU64LE(minOutAtoms),
    ),
  })

  const compiledV1 = buildUnsignedV1Transaction({
    feePayer: payerPk,
    recentBlockhash,
    instructions: [ixRoute],
    config: {
      computeUnitLimit: 450_000,
      priorityFeeLamports: 5_000,
    },
  })

  const unsignedTxV1Base64 = bytesToBase64(compiledV1.serializedTx)
  return {
    ok: true,
    txVersion: 'v1' as const,
    txCount: 1 as const,
    txBytes: compiledV1.txBytesLength,
    maxTxBytes: V1_MAX_TX_BYTES,
    unsignedTxV1Base64,
    unsignedTxBase64: unsignedTxV1Base64,
    quote: {
      inMint: inMintStr,
      outMint: outMintStr,
      amountIn: roundNum(amountIn, 8),
      grossOut: roundNum(grossOut, 8),
      netOutPostT22: roundNum(netOut, 8),
      minOut: roundNum(minOut, 8),
      t22FeeBps,
      routerFeeBps: ROUTER_FEE_BPS,
      estToroSolBurned: roundNum(estToroBurned, 8),
      effectiveRate: amountIn > 0 ? roundNum(netOut / amountIn, 8) : 0,
      pr694FloorRatio: roundNum(outPriceSol, 6),
      routeKind:
        routeDisc === 33
          ? 'WSOL_TO_LST'
          : routeDisc === 34
            ? 'LST_TO_WSOL'
            : routeDisc === 37
              ? 'COMPOSED_PR694_WRAP'
              : 'LST_TO_LST',
    },
  }
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const u = new URL(request.url)
    const data = await handlePrepareRoute(env, {
      payer: u.searchParams.get('payer') || undefined,
      inMint: u.searchParams.get('inMint') || u.searchParams.get('in') || undefined,
      outMint: u.searchParams.get('outMint') || u.searchParams.get('out') || undefined,
      amount: Number(u.searchParams.get('amount') || '1'),
      slippageBps: Number(u.searchParams.get('slippageBps') || '100'),
      ref: u.searchParams.get('ref') || undefined,
    })
    return jsonResponse(data, 200, { 'Cache-Control': 'public, max-age=5' })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-route quote failed' }, 400)
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as PrepareRouteRequest
    const data = await handlePrepareRoute(env, body)
    return jsonResponse(data, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-route failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
