import { PublicKey, Transaction } from './_sol'
import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  deriveAta,
  deriveTransientStakeAccount,
  deriveValidatorStakeAccount,
  ixCreateAtaIdempotent,
  ixDepositSol,
  ixUpdateStakePoolBalance,
  jsonResponse,
  parseStakePool,
  parseValidatorList,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import {
  ixCleanupRemovedValidatorEntries,
  ixUpdateValidatorListBalanceOpt,
} from './_sanctumReserve'

export async function handlePrepareMint(
  env: WorkerEnv,
  body: { payer?: string; solAmount?: number; referrer?: string },
) {
  const payerStr = String(body.payer || '').trim()
  const solAmount = Number(body.solAmount)
  if (!payerStr) throw new Error('Missing payer pubkey')
  if (!Number.isFinite(solAmount) || solAmount < 0.001 || solAmount > 500) {
    throw new Error('solAmount must be between 0.001 and 500 SOL')
  }

  const payer = new PublicKey(payerStr)
  const stakePoolPk = new PublicKey(ADDR.STAKE_POOL)
  const mintPk = new PublicKey(ADDR.TORO_MINT)
  const token22Pk = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
  const userAta = deriveAta(payer, mintPk, token22Pk)
  const refPk = body.referrer && body.referrer.trim().length >= 32 ? new PublicKey(body.referrer.trim()) : null
  const refAta = refPk ? deriveAta(refPk, mintPk, token22Pk) : null

  const keysToFetch: string[] = [ADDR.STAKE_POOL, ADDR.VALIDATOR_LIST]
  if (refAta) keysToFetch.push(refAta.toBase58())

  const [multiRes, epochInfo, bhRes] = await Promise.all([
    rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
      keysToFetch,
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
  ])

  const spRaw = multiRes?.value?.[0]?.data?.[0]
  if (!spRaw) throw new Error('StakePool account not found')
  const sp = parseStakePool(base64ToBytes(spRaw))
  const vListRaw = multiRes?.value?.[1]?.data?.[0]
  const refAtaExists = Boolean(refAta && multiRes?.value?.[2])
  const lamports = BigInt(Math.round(solAmount * 1e9))
  const estimatedToroOut = sp.navSol > 0 ? solAmount / sp.navSol : solAmount
  const needsEpochCrank = sp.lastUpdateEpoch < epochInfo.epoch

  const tx = new Transaction({
    feePayer: payer,
    recentBlockhash: bhRes.value.blockhash,
  })

  // Auto-prepend epoch sync whenever StakePool hasn't rolled into current epoch yet (#929 #1)
  if (needsEpochCrank && vListRaw) {
    const validators = parseValidatorList(base64ToBytes(vListRaw))
    const valPairs = validators.map((v) => ({
      validatorStake: deriveValidatorStakeAccount(v.voteAccount, stakePoolPk, v.validatorSeedSuffix),
      transientStake: deriveTransientStakeAccount(v.voteAccount, stakePoolPk, v.transientSeedSuffix),
    }))
    tx.add(
      ixUpdateValidatorListBalanceOpt({
        stakePool: stakePoolPk,
        validatorList: sp.validatorList,
        reserveStake: sp.reserveStake,
        noMerge: false,
        validatorPairs: valPairs,
      }),
      ixUpdateStakePoolBalance({
        stakePool: stakePoolPk,
        validatorList: sp.validatorList,
        reserveStake: sp.reserveStake,
        managerFeeAccount: sp.managerFeeAccount,
        poolMint: mintPk,
      }),
      ixCleanupRemovedValidatorEntries({
        stakePool: stakePoolPk,
        validatorList: sp.validatorList,
      }),
    )
  }

  tx.add(
    ixCreateAtaIdempotent(payer, userAta, payer, mintPk, token22Pk),
    ixDepositSol({
      stakePool: stakePoolPk,
      reserveStake: sp.reserveStake,
      funder: payer,
      destinationTokenAccount: userAta,
      managerFeeAccount: sp.managerFeeAccount,
      referrerTokenAccount: refAta && refAtaExists ? refAta : userAta,
      poolMint: mintPk,
      lamports,
    }),
  )

  const unsignedBytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
  const unsignedTxBase64 = bytesToBase64(unsignedBytes)

  const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
    env,
    'simulateTransaction',
    [unsignedTxBase64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
  )

  return {
    unsignedTxBase64,
    userAta: userAta.toBase58(),
    solAmount,
    estimatedToroOut,
    navSol: sp.navSol,
    needsEpochCrank,
    simulation: {
      ok: sim?.value?.err === null,
      err: sim?.value?.err ?? null,
      unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
      logs: sim?.value?.logs ?? [],
    },
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as { payer?: string; solAmount?: number; referrer?: string }
    const result = await handlePrepareMint(env, body)
    return jsonResponse(result, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-mint failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
