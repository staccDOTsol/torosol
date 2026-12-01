import {
  buildUnsignedV1Transaction,
  ComputeBudgetProgram,
  PublicKey,
  Transaction,
  V1_MAX_TX_BYTES,
} from './_sol'
import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  deriveAta,
  deriveTransientStakeAccount,
  deriveValidatorStakeAccount,
  fetchSolUsd,
  ixBurnChecked2022,
  ixUpdateStakePoolBalance,
  jsonResponse,
  parseMintT22,
  parseStakePool,
  parseValidatorList,
  readU64LE,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import {
  handlePrepareRedeem,
  ixCleanupRemovedValidatorEntries,
  ixUpdateValidatorListBalanceOpt,
  type InstantExitRoute,
  type PrepareRedeemRequest,
  type PrepareRedeemResponse,
} from './_sanctumReserve'

export { handlePrepareRedeem, type InstantExitRoute, type PrepareRedeemRequest, type PrepareRedeemResponse }

export interface PrepareBurnRequest {
  mode?: 'burn' | 'redeem'
  action?: 'burn' | 'redeem'
  payer?: string
  toroAmount?: number
  includeCrank?: boolean
  preferredRoute?: 'auto' | InstantExitRoute
  quoteOnly?: boolean
  txVersion?: 'legacy' | 'v1'
}

export async function handlePrepareBurn(
  env: WorkerEnv,
  body: PrepareBurnRequest,
) {
  // 2-Way Infinite-Size Instant Exit Router (Route A: ReserveStake WithdrawSol,
  // Route B: 1-tx atomic createAccountWithSeed + WithdrawStake + SanctumReserve::Unstake)
  if (body.mode === 'redeem' || body.action === 'redeem') {
    return handlePrepareRedeem(env, {
      payer: body.payer,
      toroAmount: body.toroAmount,
      preferredRoute: body.preferredRoute,
      quoteOnly: body.quoteOnly,
    })
  }

  // Default: 100% backward-compatible Burn-to-NAV (ixBurnChecked2022 + optional crank)
  const payerStr = String(body.payer || '').trim()
  const toroAmount = Number(body.toroAmount)
  const includeCrank = body.includeCrank !== false

  if (!payerStr) throw new Error('Missing payer wallet address')
  if (!Number.isFinite(toroAmount) || toroAmount <= 0) {
    throw new Error('toroAmount must be a positive number')
  }

  const burnAtoms = BigInt(Math.round(toroAmount * 1e9))
  if (burnAtoms <= 0n) throw new Error('Burn amount too small (< 1 lamport atom)')

  const payer = new PublicKey(payerStr)
  const stakePoolPk = new PublicKey(ADDR.STAKE_POOL)
  const mintPk = new PublicKey(ADDR.TORO_MINT)
  const token22Pk = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
  const userAta = deriveAta(payer, mintPk, token22Pk)

  const [multiAccs, epochInfo, bhRes, solUsd] = await Promise.all([
    rpcCall<{ value: Array<{ data: [string, string] } | null> }>(env, 'getMultipleAccounts', [
      [ADDR.STAKE_POOL, ADDR.TORO_MINT, ADDR.VALIDATOR_LIST, userAta.toBase58()],
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
    fetchSolUsd(),
  ])

  const accs = multiAccs?.value ?? []
  if (!accs[0]?.data?.[0]) throw new Error('StakePool account not found')
  if (!accs[1]?.data?.[0]) throw new Error('toroSOL mint account not found')
  if (!accs[2]?.data?.[0]) throw new Error('ValidatorList account not found')

  const sp = parseStakePool(base64ToBytes(accs[0].data[0]))
  const mint = parseMintT22(base64ToBytes(accs[1].data[0]), epochInfo.epoch)
  const validators = parseValidatorList(base64ToBytes(accs[2].data[0]))

  const userAtaBytes = accs[3]?.data?.[0] ? base64ToBytes(accs[3].data[0]) : null
  const userBalanceAtoms = userAtaBytes && userAtaBytes.length >= 72 ? readU64LE(userAtaBytes, 64) : 0n
  if (userBalanceAtoms < burnAtoms) {
    throw new Error(
      `Insufficient toroSOL balance: have ${(Number(userBalanceAtoms) / 1e9).toFixed(6)}, requested ${toroAmount.toFixed(6)}`,
    )
  }
  if (burnAtoms >= mint.supply) {
    throw new Error('Cannot burn 100% of circulating toroSOL supply')
  }

  const tvlSol = Number(sp.totalLamports) / 1e9
  const supplyBefore = Number(sp.poolTokenSupply) / 1e9
  const mintSupplyNum = Number(mint.supply) / 1e9
  const burnToro = Number(burnAtoms) / 1e9
  const supplyAfter = Math.max(1e-9, mintSupplyNum - burnToro)
  const navBefore = supplyBefore > 0 ? tvlSol / supplyBefore : 1
  const navAfter = tvlSol / supplyAfter
  const deltaSolPerToro = navAfter - navBefore
  const deltaPct = navBefore > 0 ? (navAfter / navBefore - 1) * 100 : 0
  const deltaBps = deltaPct * 100
  const floorBeforePct = (navBefore - 1) * 100
  const floorAfterPct = (navAfter - 1) * 100
  const floorDeltaPp = floorAfterPct - floorBeforePct
  const supplyBurnedPct = mintSupplyNum > 0 ? (burnToro / mintSupplyNum) * 100 : 0
  const needsEpochCrank = sp.lastUpdateEpoch < epochInfo.epoch

  const tx = new Transaction({
    feePayer: payer,
    recentBlockhash: bhRes.value.blockhash,
  })
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 4_000 }),
    ixBurnChecked2022({
      account: userAta,
      mint: mintPk,
      authority: payer,
      amount: burnAtoms,
      decimals: 9,
    }),
  )

  if (includeCrank) {
    const valPairs = validators.map((v) => ({
      validatorStake: deriveValidatorStakeAccount(v.voteAccount, stakePoolPk, v.validatorSeedSuffix),
      transientStake: deriveTransientStakeAccount(v.voteAccount, stakePoolPk, v.transientSeedSuffix),
    }))
    // Pass noMerge: true on same-epoch cranks so active/cooling transient stake never triggers Custom 0x5!
    tx.add(
      ixUpdateValidatorListBalanceOpt({
        stakePool: stakePoolPk,
        validatorList: sp.validatorList,
        reserveStake: sp.reserveStake,
        noMerge: !needsEpochCrank,
        validatorPairs: valPairs,
      }),
      ixUpdateStakePoolBalance({
        stakePool: stakePoolPk,
        validatorList: sp.validatorList,
        reserveStake: sp.reserveStake,
        managerFeeAccount: sp.managerFeeAccount,
        poolMint: mintPk,
      }),
    )
    if (needsEpochCrank) {
      tx.add(
        ixCleanupRemovedValidatorEntries({
          stakePool: stakePoolPk,
          validatorList: sp.validatorList,
        }),
      )
    }
  }

  const legacyBytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
  const unsignedTxLegacyBase64 = bytesToBase64(legacyBytes)
  // Canonical 1x atomic <= 4,096 B Solana TransactionV1 (0x81) — strip ComputeBudget ixs since v1 carries CU & priority fee in config header!
  const v1CoreIxs = tx.instructions.filter(
    (ix) => !ix.programId.equals(ComputeBudgetProgram.programId),
  )
  const compiledV1 = buildUnsignedV1Transaction({
    feePayer: payer,
    recentBlockhash: bhRes.value.blockhash,
    instructions: v1CoreIxs,
    config: {
      computeUnitLimit: 200_000,
      priorityFeeLamports: 1_000,
    },
  })
  const unsignedTxV1Base64 = bytesToBase64(compiledV1.serializedTx)
  const preferV1 = body.txVersion === 'v1'
  const unsignedTxBase64 = preferV1 ? unsignedTxV1Base64 : unsignedTxLegacyBase64

  const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
    env,
    'simulateTransaction',
    [unsignedTxLegacyBase64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
  )

  return {
    unsignedTxBase64,
    unsignedTxV1Base64,
    unsignedTxLegacyBase64,
    txVersion: preferV1 ? 'v1' : 'legacy',
    txCount: 1,
    txBytes: compiledV1.txBytesLength,
    maxTxBytes: V1_MAX_TX_BYTES,
    userAta: userAta.toBase58(),
    includeCrank,
    impact: {
      burnToro,
      burnAtoms: burnAtoms.toString(),
      tvlSol,
      supplyBefore,
      supplyAfter,
      supplyBurnedPct,
      navBefore,
      navAfter,
      deltaSolPerToro,
      deltaPct,
      deltaBps,
      floorBeforePct,
      floorAfterPct,
      floorDeltaPp,
      valueDonatedUsd: burnToro * navBefore * solUsd,
    },
    simulation: {
      ok: sim?.value?.err === null,
      err: sim?.value?.err ?? null,
      unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
      logs: sim?.value?.logs ?? [],
    },
  }
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const url = new URL(request.url)
    const toroAmount = Number(url.searchParams.get('toroAmount') || '0.05')
    const payer = url.searchParams.get('payer') || undefined
    const preferredRoute = (url.searchParams.get('preferredRoute') || 'auto') as
      | 'auto'
      | InstantExitRoute
    const result = await handlePrepareRedeem(env, {
      payer,
      toroAmount,
      preferredRoute,
      quoteOnly: true,
    })
    return jsonResponse(result, 200, { 'Cache-Control': 'public, max-age=5' })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'redeem quote failed' }, 400)
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as PrepareBurnRequest
    const result = await handlePrepareBurn(env, body)
    return jsonResponse(result, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-burn failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
