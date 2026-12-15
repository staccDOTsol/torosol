import { assertFeesAsQuoted } from '../../src/lib/nullable'
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from './_sol'
import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  deriveAta,
  ixCreateAtaIdempotent,
  ixDepositSol,
  jsonResponse,
  parseStakePool,
  readU64LE,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import {
  derivePositionPda,
  deriveTickArrayPda,
  getFullRangeTicks,
  getStartTickIndex,
  isSplashPool,
  ixCloseAccountEdge,
  ixClosePositionEdge,
  ixCollectFeesV2Edge,
  ixDecreaseLiquidityV2Edge,
  ixIncreaseLiquidityV2Edge,
  ixInitDynamicTickArrayEdge,
  ixOpenPositionT22Edge,
  ixSyncNativeEdge,
  ixUpdateFeesAndRewardsEdge,
  parseMintEdge,
  parsePositionEdge,
  parseWhirlpoolEdge,
  STAKE_POOL_PK,
  TOKEN_2022_PROGRAM_PK,
  TORO_MINT_PK,
  WSOL_MINT_PK,
} from './_orca'

type RpcAccountInfo = { data: [string, string]; owner: string } | null

export interface PrepareLpBody {
  action: 'open_and_deposit' | 'collect_fees' | 'close_position'
  payer: string
  poolAddress: string
  positionMint?: string
  positionPda?: string
  positionTokenAccount?: string
  positionTokenProgram?: string
  tickLower?: number
  tickUpper?: number
  liquidity?: string
  tokenMaxA?: string
  tokenMaxB?: string
  wrapSolLamports?: string
  autoMintSolLamports?: string
  /** Transfer fees the amounts above were sized with. */
  quotedFeeBpsA?: number | null
  quotedFeeBpsB?: number | null
}

export async function handlePrepareLp(env: WorkerEnv, body: PrepareLpBody) {
  const action = body.action
  if (!action || !['open_and_deposit', 'collect_fees', 'close_position'].includes(action)) {
    throw new Error('Invalid action: expected open_and_deposit, collect_fees, or close_position')
  }
  const payer = new PublicKey(String(body.payer || '').trim())
  const poolPk = new PublicKey(String(body.poolAddress || '').trim())

  const [wpRes, epochInfo, bhRes] = await Promise.all([
    rpcCall<{ value: RpcAccountInfo }>(env, 'getAccountInfo', [
      poolPk.toBase58(),
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
  ])
  if (!wpRes?.value?.data?.[0]) throw new Error(`Whirlpool not found: ${poolPk.toBase58()}`)
  const wp = parseWhirlpoolEdge(base64ToBytes(wpRes.value.data[0]))

  const mintRes = await rpcCall<{ value: RpcAccountInfo[] }>(env, 'getMultipleAccounts', [
    [wp.tokenMintA.toBase58(), wp.tokenMintB.toBase58()],
    { encoding: 'base64', commitment: 'confirmed' },
  ])
  const mAccA = mintRes?.value?.[0]
  const mAccB = mintRes?.value?.[1]
  if (!mAccA?.data?.[0] || !mAccB?.data?.[0]) throw new Error('Failed to load mint accounts')
  const mintA = parseMintEdge(mAccA.owner, base64ToBytes(mAccA.data[0]), epochInfo.epoch)
  const mintB = parseMintEdge(mAccB.owner, base64ToBytes(mAccB.data[0]), epochInfo.epoch)
  if (action === 'open_and_deposit') assertFeesAsQuoted([body.quotedFeeBpsA, body.quotedFeeBpsB], [mintA.transferFeeBps, mintB.transferFeeBps])

  const userAtaA = deriveAta(payer, wp.tokenMintA, mintA.tokenProgram)
  const userAtaB = deriveAta(payer, wp.tokenMintB, mintB.tokenProgram)
  const hasWsolA = wp.tokenMintA.equals(WSOL_MINT_PK)
  const hasWsolB = wp.tokenMintB.equals(WSOL_MINT_PK)
  const wsolAta = hasWsolA ? userAtaA : hasWsolB ? userAtaB : null

  const ixs: TransactionInstruction[] = []
  let dynamicTickArraysCreated = 0
  let positionPdaStr = body.positionPda

  // Check existing user ATAs + WSOL balance
  const userCheckRes = await rpcCall<{ value: RpcAccountInfo[] }>(env, 'getMultipleAccounts', [
    [userAtaA.toBase58(), userAtaB.toBase58()],
    { encoding: 'base64', commitment: 'confirmed' },
  ])
  const ataAAcc = userCheckRes?.value?.[0] ?? null
  const ataBAcc = userCheckRes?.value?.[1] ?? null
  const wsolAcc = hasWsolA ? ataAAcc : hasWsolB ? ataBAcc : null
  const existingWsolBal =
    wsolAcc?.data?.[0]
      ? (() => {
          const b = base64ToBytes(wsolAcc.data[0])
          return b.length >= 72 ? readU64LE(b, 64) : 0n
        })()
      : 0n
  const shouldUnwrapWsol = Boolean(wsolAta && existingWsolBal === 0n)

  if (action === 'open_and_deposit') {
    if (!body.positionMint) throw new Error('Missing client-generated positionMint public key')
    const positionMint = new PublicKey(body.positionMint)
    const positionPda = derivePositionPda(positionMint)
    positionPdaStr = positionPda.toBase58()
    const posTokenAta = deriveAta(payer, positionMint, TOKEN_2022_PROGRAM_PK)

    const liquidity = BigInt(body.liquidity || '0')
    if (liquidity <= 0n) throw new Error('liquidity must be > 0')
    const tokenMaxA = BigInt(body.tokenMaxA || '0')
    const tokenMaxB = BigInt(body.tokenMaxB || '0')

    const tickLower = isSplashPool(wp.tickSpacing)
      ? getFullRangeTicks(wp.tickSpacing).tickLower
      : Math.trunc(Number(body.tickLower))
    const tickUpper = isSplashPool(wp.tickSpacing)
      ? getFullRangeTicks(wp.tickSpacing).tickUpper
      : Math.trunc(Number(body.tickUpper))
    if (!Number.isFinite(tickLower) || !Number.isFinite(tickUpper) || tickLower >= tickUpper) {
      throw new Error(`Invalid tick range [${tickLower}, ${tickUpper}]`)
    }

    const startLow = getStartTickIndex(tickLower, wp.tickSpacing)
    const startUp = getStartTickIndex(tickUpper, wp.tickSpacing)
    const taLow = deriveTickArrayPda(poolPk, startLow)
    const taUp = deriveTickArrayPda(poolPk, startUp)

    const taRes = await rpcCall<{ value: RpcAccountInfo[] }>(env, 'getMultipleAccounts', [
      [taLow.toBase58(), taUp.toBase58()],
      { encoding: 'base64', commitment: 'confirmed' },
    ])
    const taLowExists = Boolean(taRes?.value?.[0])
    const taUpExists = Boolean(taRes?.value?.[1])

    if (!ataAAcc || hasWsolA) {
      ixs.push(ixCreateAtaIdempotent(payer, userAtaA, payer, wp.tokenMintA, mintA.tokenProgram))
    }
    if (!ataBAcc || hasWsolB) {
      ixs.push(ixCreateAtaIdempotent(payer, userAtaB, payer, wp.tokenMintB, mintB.tokenProgram))
    }

    // Optional 1-click Sanctum 0%-fee DepositSol to mint exact toroSOL leg atomically (supports toroSOL as mintA OR mintB)!
    const autoMintLam = BigInt(body.autoMintSolLamports || '0')
    const toroAtaTarget = wp.tokenMintA.equals(TORO_MINT_PK)
      ? userAtaA
      : wp.tokenMintB.equals(TORO_MINT_PK)
        ? userAtaB
        : null
    if (autoMintLam > 0n && toroAtaTarget) {
      const spRes = await rpcCall<{ value: RpcAccountInfo }>(env, 'getAccountInfo', [
        ADDR.STAKE_POOL,
        { encoding: 'base64', commitment: 'confirmed' },
      ])
      if (!spRes?.value?.data?.[0]) throw new Error('Sanctum StakePool not found')
      const sp = parseStakePool(base64ToBytes(spRes.value.data[0]))
      ixs.push(
        ixDepositSol({
          stakePool: STAKE_POOL_PK,
          reserveStake: sp.reserveStake,
          funder: payer,
          destinationTokenAccount: toroAtaTarget,
          managerFeeAccount: sp.managerFeeAccount,
          referrerTokenAccount: toroAtaTarget,
          poolMint: TORO_MINT_PK,
          lamports: autoMintLam,
        }),
      )
    }

    // Wrap exact needed WSOL shortfall
    const desiredWrap = BigInt(body.wrapSolLamports || '0')
    if (wsolAta && desiredWrap > existingWsolBal) {
      const topUp = desiredWrap - existingWsolBal
      if (topUp > 0n) {
        ixs.push(SystemProgram.transfer({ fromPubkey: payer, toPubkey: wsolAta, lamports: topUp }))
        ixs.push(ixSyncNativeEdge(wsolAta))
      }
    }

    // Initialize missing dynamic tick arrays (148 B rent each, idempotent)
    if (!taLowExists) {
      ixs.push(ixInitDynamicTickArrayEdge(poolPk, payer, startLow))
      dynamicTickArraysCreated++
    }
    if (!taUpExists && !taUp.equals(taLow)) {
      ixs.push(ixInitDynamicTickArrayEdge(poolPk, payer, startUp))
      dynamicTickArraysCreated++
    }

    ixs.push(
      ixOpenPositionT22Edge({
        funder: payer,
        owner: payer,
        positionMint,
        positionTokenAccount: posTokenAta,
        whirlpool: poolPk,
        tickLower,
        tickUpper,
      }),
      ixIncreaseLiquidityV2Edge({
        whirlpool: poolPk,
        tokenProgramA: mintA.tokenProgram,
        tokenProgramB: mintB.tokenProgram,
        positionAuthority: payer,
        position: positionPda,
        positionTokenAccount: posTokenAta,
        tokenMintA: wp.tokenMintA,
        tokenMintB: wp.tokenMintB,
        tokenOwnerAccountA: userAtaA,
        tokenOwnerAccountB: userAtaB,
        tokenVaultA: wp.tokenVaultA,
        tokenVaultB: wp.tokenVaultB,
        tickArrayLower: taLow,
        tickArrayUpper: taUp,
        liquidity,
        tokenMaxA,
        tokenMaxB,
      }),
    )

    if (shouldUnwrapWsol && wsolAta) {
      ixs.push(ixCloseAccountEdge(wsolAta, payer, payer))
    }
  } else {
    // collect_fees or close_position
    if (!body.positionPda || !body.positionMint || !body.positionTokenAccount) {
      throw new Error('Missing positionPda, positionMint, or positionTokenAccount')
    }
    const posPda = new PublicKey(body.positionPda)
    const posMint = new PublicKey(body.positionMint)
    const posTokenAta = new PublicKey(body.positionTokenAccount)
    const isToken2022Pos = body.positionTokenProgram === ADDR.TOKEN_2022_PROGRAM
    positionPdaStr = posPda.toBase58()

    const posRes = await rpcCall<{ value: RpcAccountInfo }>(env, 'getAccountInfo', [
      posPda.toBase58(),
      { encoding: 'base64', commitment: 'confirmed' },
    ])
    if (!posRes?.value?.data?.[0]) throw new Error(`Position account not found: ${posPda.toBase58()}`)
    const pos = parsePositionEdge(base64ToBytes(posRes.value.data[0]))

    const taLow = deriveTickArrayPda(poolPk, getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing))
    const taUp = deriveTickArrayPda(poolPk, getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing))

    ixs.push(
      ixCreateAtaIdempotent(payer, userAtaA, payer, wp.tokenMintA, mintA.tokenProgram),
      ixCreateAtaIdempotent(payer, userAtaB, payer, wp.tokenMintB, mintB.tokenProgram),
    )

    if (pos.liquidity > 0n) {
      ixs.push(ixUpdateFeesAndRewardsEdge(poolPk, posPda, taLow, taUp))
    }

    if (action === 'close_position' && pos.liquidity > 0n) {
      ixs.push(
        ixDecreaseLiquidityV2Edge({
          whirlpool: poolPk,
          tokenProgramA: mintA.tokenProgram,
          tokenProgramB: mintB.tokenProgram,
          positionAuthority: payer,
          position: posPda,
          positionTokenAccount: posTokenAta,
          tokenMintA: wp.tokenMintA,
          tokenMintB: wp.tokenMintB,
          tokenOwnerAccountA: userAtaA,
          tokenOwnerAccountB: userAtaB,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          tickArrayLower: taLow,
          tickArrayUpper: taUp,
          liquidity: pos.liquidity,
          tokenMinA: 0n,
          tokenMinB: 0n,
        }),
      )
    }

    ixs.push(
      ixCollectFeesV2Edge({
        whirlpool: poolPk,
        positionAuthority: payer,
        position: posPda,
        positionTokenAccount: posTokenAta,
        tokenMintA: wp.tokenMintA,
        tokenMintB: wp.tokenMintB,
        tokenOwnerAccountA: userAtaA,
        tokenVaultA: wp.tokenVaultA,
        tokenOwnerAccountB: userAtaB,
        tokenVaultB: wp.tokenVaultB,
        tokenProgramA: mintA.tokenProgram,
        tokenProgramB: mintB.tokenProgram,
      }),
    )

    if (action === 'close_position') {
      ixs.push(
        ixClosePositionEdge({
          positionAuthority: payer,
          receiver: payer,
          position: posPda,
          positionMint: posMint,
          positionTokenAccount: posTokenAta,
          isToken2022: isToken2022Pos,
        }),
      )
    }

    if (shouldUnwrapWsol && wsolAta) {
      ixs.push(ixCloseAccountEdge(wsolAta, payer, payer))
    }
  }

  // Build v0 transaction; drop explicit CU limit if adding it would push over 1232 B
  const withCu = [ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }), ...ixs]
  let msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: bhRes.value.blockhash,
    instructions: withCu,
  }).compileToV0Message()
  let vtx = new VersionedTransaction(msg)
  let raw = vtx.serialize()
  if (raw.length > 1232) {
    msg = new TransactionMessage({
      payerKey: payer,
      recentBlockhash: bhRes.value.blockhash,
      instructions: ixs,
    }).compileToV0Message()
    vtx = new VersionedTransaction(msg)
    raw = vtx.serialize()
  }

  const unsignedTxBase64 = bytesToBase64(raw)
  const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
    env,
    'simulateTransaction',
    [unsignedTxBase64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
  )

  return {
    unsignedTxBase64,
    positionPda: positionPdaStr,
    positionMint: body.positionMint,
    byteLength: raw.length,
    dynamicTickArraysCreated,
    simulation: {
      ok: sim?.value?.err === null,
      err: sim?.value?.err ?? null,
      unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
      logs: (sim?.value?.logs ?? []).slice(-18),
    },
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as PrepareLpBody
    const result = await handlePrepareLp(env, body)
    return jsonResponse(result, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-lp failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
