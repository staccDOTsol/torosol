import { derive } from '../../src/lib/nullable'
import {
  buildUnsignedV1Transaction,
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  V1_MAX_TX_BYTES,
} from './_sol'
import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  deriveAta,
  deriveTransientStakeAccount,
  deriveValidatorStakeAccount,
  fetchSolUsd,
  ixCreateAtaIdempotent,
  ixDepositSol,
  ixUpdateStakePoolBalance,
  jsonResponse,
  parseMintT22,
  parseStakePool,
  parseValidatorList,
  readU64LE,
  rpcCall,
  writeU64LE,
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

const TORO_PROTOCOL_PK = new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM)
const utf8 = (s: string) => new TextEncoder().encode(s)

const ROUTER_CONFIG_PK = PublicKey.findProgramAddressSync([utf8('router-config')], TORO_PROTOCOL_PK)[0]

function ixT22BurnChecked(args: {
  authority: PublicKey
  sourceTorosolAta: PublicKey
  amount: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.TOKEN_2022_PROGRAM),
    keys: [
      { pubkey: args.sourceTorosolAta, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ADDR.TORO_MINT), isSigner: false, isWritable: true },
      { pubkey: args.authority, isSigner: true, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(15), writeU64LE(args.amount), Uint8Array.of(9)),
  })
}

function ixBurnToroSolSink(args: {
  authority: PublicKey
  sourceTorosolAta: PublicKey
  amount: bigint
}): TransactionInstruction {
  const [configPda] = PublicKey.findProgramAddressSync([utf8('protocol-config')], TORO_PROTOCOL_PK)
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], TORO_PROTOCOL_PK)
  return new TransactionInstruction({
    programId: TORO_PROTOCOL_PK,
    keys: [
      { pubkey: args.authority, isSigner: true, isWritable: false },
      { pubkey: configPda, isSigner: false, isWritable: true },
      { pubkey: args.sourceTorosolAta, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ADDR.TORO_MINT), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ADDR.TOKEN_2022_PROGRAM), isSigner: false, isWritable: false },
      { pubkey: eventAuth, isSigner: false, isWritable: false },
      { pubkey: TORO_PROTOCOL_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(4), writeU64LE(args.amount)),
  })
}

function ixBurnSolToToroSolSink(args: {
  funder: PublicKey
  reserveStake: PublicKey
  managerFeeAccount: PublicKey
  lamports: bigint
  minTorosolBurned: bigint
}): TransactionInstruction {
  const [configPda] = PublicKey.findProgramAddressSync([utf8('protocol-config')], TORO_PROTOCOL_PK)
  const [sinkPda] = PublicKey.findProgramAddressSync([utf8('torosol-sink')], TORO_PROTOCOL_PK)
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], TORO_PROTOCOL_PK)
  const token22Pk = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
  const toroMintPk = new PublicKey(ADDR.TORO_MINT)
  const sinkTorosolAta = deriveAta(sinkPda, toroMintPk, token22Pk)
  return new TransactionInstruction({
    programId: TORO_PROTOCOL_PK,
    keys: [
      { pubkey: args.funder, isSigner: true, isWritable: true },
      { pubkey: configPda, isSigner: false, isWritable: true },
      { pubkey: sinkPda, isSigner: false, isWritable: true },
      { pubkey: sinkTorosolAta, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ADDR.STAKE_POOL_PROGRAM), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(ADDR.STAKE_POOL), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ADDR.WITHDRAW_AUTH), isSigner: false, isWritable: false },
      { pubkey: args.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: sinkTorosolAta, isSigner: false, isWritable: true },
      { pubkey: toroMintPk, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: token22Pk, isSigner: false, isWritable: false },
      { pubkey: eventAuth, isSigner: false, isWritable: false },
      { pubkey: TORO_PROTOCOL_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(3), writeU64LE(args.lamports), writeU64LE(args.minTorosolBurned)),
  })
}

export interface PrepareBurnRequest {
  mode?: 'burn' | 'burn_sol' | 'redeem'
  action?: 'burn' | 'burn_sol' | 'redeem'
  payer?: string
  toroAmount?: number
  solAmount?: number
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

  // Direct SOL -> burnt-toroSOL protocol sink via 62c8kgj1::burn_to_torosol_sink (disc 3)
  if (body.mode === 'burn_sol' || body.action === 'burn_sol') {
    const payerStr = String(body.payer || '').trim()
    const solAmt = Number(body.solAmount ?? body.toroAmount)
    if (!payerStr) throw new Error('Missing payer wallet address')
    if (!Number.isFinite(solAmt) || solAmt < 0.0001 || solAmt > 500) {
      throw new Error('solAmount must be between 0.0001 and 500 SOL')
    }
    const payer = new PublicKey(payerStr)
    const lamports = BigInt(Math.round(solAmt * 1e9))
    const [multiBurnSol, bhRes, solUsd] = await Promise.all([
      rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(env, 'getMultipleAccounts', [
        [ADDR.STAKE_POOL, ROUTER_CONFIG_PK.toBase58()],
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
      rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
      fetchSolUsd(env).catch(() => null),
    ])
    const spRaw = multiBurnSol?.value?.[0]?.data?.[0]
    if (!spRaw) throw new Error('StakePool account not found')
    const routerCfgAcc = multiBurnSol?.value?.[1]
    const routerCfgActive = Boolean(
      routerCfgAcc && routerCfgAcc.owner === ADDR.TORO_PROTOCOL_PROGRAM && routerCfgAcc.data?.[0],
    )
    const sp = parseStakePool(base64ToBytes(spRaw))
    const estToroBurned = sp.navSol > 0 ? solAmt / sp.navSol : solAmt
    const tx = new Transaction({ feePayer: payer, recentBlockhash: bhRes.value.blockhash })
    if (routerCfgActive) {
      tx.add(
        ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 4_000 }),
        ixBurnSolToToroSolSink({
          funder: payer,
          reserveStake: sp.reserveStake,
          managerFeeAccount: sp.managerFeeAccount,
          lamports,
          minTorosolBurned: 1n,
        }),
      )
    } else {
      const stakePoolPk = new PublicKey(ADDR.STAKE_POOL)
      const mintPk = new PublicKey(ADDR.TORO_MINT)
      const token22Pk = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
      const userAta = deriveAta(payer, mintPk, token22Pk)
      const mintedAtoms = sp.totalLamports > 0n ? (lamports * sp.poolTokenSupply) / sp.totalLamports : lamports
      const safeBurnAtoms = (mintedAtoms * 9_950n) / 10_000n || 1n
      tx.add(
        ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 4_000 }),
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
        ixT22BurnChecked({ authority: payer, sourceTorosolAta: userAta, amount: safeBurnAtoms }),
      )
    }
    const legacyBytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
    const unsignedTxLegacyBase64 = bytesToBase64(legacyBytes)
    const v1CoreIxs = tx.instructions.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId))
    const compiledV1 = buildUnsignedV1Transaction({
      feePayer: payer,
      recentBlockhash: bhRes.value.blockhash,
      instructions: v1CoreIxs,
      config: { computeUnitLimit: 200_000, priorityFeeLamports: 1_000 },
    })
    const unsignedTxV1Base64 = bytesToBase64(compiledV1.serializedTx)
    const preferV1 = body.txVersion === 'v1'
    const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
      env,
      'simulateTransaction',
      [unsignedTxLegacyBase64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
    )
    return {
      unsignedTxBase64: preferV1 ? unsignedTxV1Base64 : unsignedTxLegacyBase64,
      unsignedTxV1Base64,
      unsignedTxLegacyBase64,
      txVersion: preferV1 ? 'v1' : 'legacy',
      txCount: 1,
      txBytes: preferV1 ? compiledV1.txBytesLength : legacyBytes.length,
      maxTxBytes: preferV1 ? V1_MAX_TX_BYTES : 1232,
      programId: ADDR.TORO_PROTOCOL_PROGRAM,
      disc: 3,
      impact: {
        solAmount: solAmt,
        estToroBurned,
        valueDonatedUsd: derive([solUsd], (p) => solAmt * p),
      },
      simulation: {
        ok: sim?.value?.err === null,
        err: sim?.value?.err ?? null,
        unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
        logs: sim?.value?.logs ?? [],
      },
    }
  }

  // Default: Protocol-accounted Burn-to-NAV via 62c8kgj1::burn_torosol_sink (disc 4, emits ToroSolBurnedToSink!)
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
    rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(env, 'getMultipleAccounts', [
      [ADDR.STAKE_POOL, ADDR.TORO_MINT, ADDR.VALIDATOR_LIST, userAta.toBase58(), ROUTER_CONFIG_PK.toBase58()],
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
    fetchSolUsd(env).catch(() => null),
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
    (accs[4] && accs[4].owner === ADDR.TORO_PROTOCOL_PROGRAM && accs[4].data?.[0]
      ? ixBurnToroSolSink({
          authority: payer,
          sourceTorosolAta: userAta,
          amount: burnAtoms,
        })
      : ixT22BurnChecked({
          authority: payer,
          sourceTorosolAta: userAta,
          amount: burnAtoms,
        })),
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
  // Canonical 1x atomic <= 4,096 B Solana TransactionV1 (0x81) - strip ComputeBudget ixs since v1 carries CU & priority fee in config header!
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
      valueDonatedUsd: derive([solUsd], (p) => burnToro * navBefore * p),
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
