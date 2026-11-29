import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  StakeProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js'
import { CHAIN } from './constants'
import type { BurnNavImpact, PrepareBurnResponse } from './types'

export function computeBurnNavImpact(args: {
  burnToro: number
  tvlSol: number
  poolTokenSupply: number
  mintSupply: number
  solUsd: number
}): BurnNavImpact {
  const burn = Number.isFinite(args.burnToro) && args.burnToro > 0 ? args.burnToro : 0
  const tvlSol = Math.max(0, args.tvlSol)
  const supplyBefore = Math.max(1e-9, args.poolTokenSupply)
  const mintSupply = Math.max(1e-9, args.mintSupply)
  const clampedBurn = Math.min(burn, mintSupply * 0.999)
  const supplyAfter = Math.max(1e-9, mintSupply - clampedBurn)
  const navBefore = tvlSol / supplyBefore
  const navAfter = tvlSol / supplyAfter
  const deltaSolPerToro = Math.max(0, navAfter - navBefore)
  const deltaPct = navBefore > 0 ? (navAfter / navBefore - 1) * 100 : 0
  const deltaBps = deltaPct * 100
  const floorBeforePct = (navBefore - 1) * 100
  const floorAfterPct = (navAfter - 1) * 100
  const floorDeltaPp = floorAfterPct - floorBeforePct
  const supplyBurnedPct = mintSupply > 0 ? (clampedBurn / mintSupply) * 100 : 0
  const burnAtoms = BigInt(Math.max(0, Math.round(clampedBurn * 1e9)))

  return {
    burnToro: clampedBurn,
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
    valueDonatedUsd: clampedBurn * navBefore * args.solUsd,
  }
}

function u64le(v: bigint): Uint8Array {
  const out = new Uint8Array(8)
  let x = v
  for (let i = 0; i < 8; i++) {
    out[i] = Number(x & 0xffn)
    x >>= 8n
  }
  return out
}

function u32le(v: number): Uint8Array {
  const out = new Uint8Array(4)
  out[0] = v & 0xff
  out[1] = (v >>> 8) & 0xff
  out[2] = (v >>> 16) & 0xff
  out[3] = (v >>> 24) & 0xff
  return out
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
  return btoa(bin)
}

/**
 * Client-side fallback builder for atomic Token-2022 BurnChecked + Sanctum StakePool crank
 * in case /api/prepare-burn is unreachable in a static deployment.
 */
export async function prepareBurnClientFallback(args: {
  payer: string
  toroAmount: number
  includeCrank: boolean
  tvlSol: number
  poolTokenSupply: number
  mintSupply: number
  solUsd: number
  rpcEndpoint?: string
}): Promise<PrepareBurnResponse> {
  const conn = new Connection(args.rpcEndpoint || 'https://api.mainnet-beta.solana.com', 'confirmed')
  const payerPk = new PublicKey(args.payer)
  const mintPk = new PublicKey(CHAIN.TORO_MINT)
  const token22Pk = new PublicKey(CHAIN.TOKEN_2022_PROGRAM)
  const stakePoolPk = new PublicKey(CHAIN.STAKE_POOL)
  const spProgPk = new PublicKey(CHAIN.STAKE_POOL_PROGRAM)
  const withdrawAuthPk = new PublicKey(CHAIN.WITHDRAW_AUTH)
  const validatorListPk = new PublicKey(CHAIN.VALIDATOR_LIST)
  const reserveStakePk = new PublicKey(CHAIN.RESERVE_STAKE)
  const managerFeeAtaPk = new PublicKey(CHAIN.MANAGER_FEE_ATA)

  const [userAta] = PublicKey.findProgramAddressSync(
    [payerPk.toBuffer(), token22Pk.toBuffer(), mintPk.toBuffer()],
    new PublicKey(CHAIN.ATA_PROGRAM),
  )

  const burnAtoms = BigInt(Math.round(args.toroAmount * 1e9))
  const impact = computeBurnNavImpact({
    burnToro: args.toroAmount,
    tvlSol: args.tvlSol,
    poolTokenSupply: args.poolTokenSupply,
    mintSupply: args.mintSupply,
    solUsd: args.solUsd,
  })

  const { blockhash } = await conn.getLatestBlockhash('confirmed')
  const tx = new Transaction({ feePayer: payerPk, recentBlockhash: blockhash })

  const burnData = new Uint8Array(10)
  burnData[0] = 15 // Token-2022 BurnChecked
  burnData.set(u64le(burnAtoms), 1)
  burnData[9] = CHAIN.TORO_DECIMALS

  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 4_000 }),
    new TransactionInstruction({
      programId: token22Pk,
      keys: [
        { pubkey: userAta, isSigner: false, isWritable: true },
        { pubkey: mintPk, isSigner: false, isWritable: true },
        { pubkey: payerPk, isSigner: true, isWritable: false },
      ],
      data: Buffer.from(burnData),
    }),
  )

  if (args.includeCrank) {
    const vlData = new Uint8Array(6)
    vlData[0] = 6
    vlData.set(u32le(0), 1)
    vlData[5] = 0

    tx.add(
      new TransactionInstruction({
        programId: spProgPk,
        keys: [
          { pubkey: stakePoolPk, isSigner: false, isWritable: false },
          { pubkey: withdrawAuthPk, isSigner: false, isWritable: false },
          { pubkey: validatorListPk, isSigner: false, isWritable: true },
          { pubkey: reserveStakePk, isSigner: false, isWritable: true },
          { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
          { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
          { pubkey: new PublicKey(CHAIN.HOLOSOL_VSA), isSigner: false, isWritable: true },
          { pubkey: new PublicKey(CHAIN.HOLOSOL_TSA), isSigner: false, isWritable: true },
        ],
        data: Buffer.from(vlData),
      }),
      new TransactionInstruction({
        programId: spProgPk,
        keys: [
          { pubkey: stakePoolPk, isSigner: false, isWritable: true },
          { pubkey: withdrawAuthPk, isSigner: false, isWritable: false },
          { pubkey: validatorListPk, isSigner: false, isWritable: true },
          { pubkey: reserveStakePk, isSigner: false, isWritable: false },
          { pubkey: managerFeeAtaPk, isSigner: false, isWritable: true },
          { pubkey: mintPk, isSigner: false, isWritable: true },
          { pubkey: token22Pk, isSigner: false, isWritable: false },
        ],
        data: Buffer.from([7]),
      }),
    )
  }

  const unsignedBytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
  const unsignedTxBase64 = bytesToBase64(unsignedBytes)
  const sim = await conn.simulateTransaction(tx)

  return {
    unsignedTxBase64,
    userAta: userAta.toBase58(),
    includeCrank: args.includeCrank,
    impact,
    simulation: {
      ok: sim.value.err === null,
      err: sim.value.err,
      unitsConsumed: sim.value.unitsConsumed ?? 0,
      logs: sim.value.logs ?? [],
    },
  }
}
