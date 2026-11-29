import { PublicKey, Transaction } from '@solana/web3.js'
import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  deriveAta,
  ixCreateAtaIdempotent,
  ixDepositSol,
  jsonResponse,
  parseStakePool,
  rpcCall,
  type WorkerEnv,
} from './_shared'

export async function handlePrepareMint(env: WorkerEnv, body: { payer?: string; solAmount?: number }) {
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

  const [spAcc, epochInfo, bhRes] = await Promise.all([
    rpcCall<{ value: { data: [string, string] } | null }>(env, 'getAccountInfo', [
      ADDR.STAKE_POOL,
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
  ])

  if (!spAcc?.value?.data?.[0]) throw new Error('StakePool account not found')
  const sp = parseStakePool(base64ToBytes(spAcc.value.data[0]))
  const lamports = BigInt(Math.round(solAmount * 1e9))
  const estimatedToroOut = sp.navSol > 0 ? solAmount / sp.navSol : solAmount

  const tx = new Transaction({
    feePayer: payer,
    recentBlockhash: bhRes.value.blockhash,
  })
  tx.add(
    ixCreateAtaIdempotent(payer, userAta, payer, mintPk, token22Pk),
    ixDepositSol({
      stakePool: stakePoolPk,
      reserveStake: sp.reserveStake,
      funder: payer,
      destinationTokenAccount: userAta,
      managerFeeAccount: sp.managerFeeAccount,
      referrerTokenAccount: userAta,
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
    needsEpochCrank: sp.lastUpdateEpoch < epochInfo.epoch,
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
    const body = (await request.json()) as { payer?: string; solAmount?: number }
    const result = await handlePrepareMint(env, body)
    return jsonResponse(result, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-mint failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
