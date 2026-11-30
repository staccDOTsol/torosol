#!/usr/bin/env bun
/**
 * 23_rebalance_stake_20pct.ts — Rebalance Holosol Stake to ~20% Active / ~80% Liquid Exit Reserve
 *
 * Uses Sanctum SP12tWFx DecreaseValidatorStakeWithReserve (variant 21) to split excess active
 * Holosol stake above TARGET_STAKE_RATIO (default 20%) into Holosol's deactivating transient stake
 * account so it cools down at the next epoch boundary and merges into liquid ReserveStake for
 * instant WithdrawSol holder exits.
 *
 * Zero SOL leaves the stake pool; 0.0000bp NAV dilution.
 *
 * Usage:
 *   bun run src/23_rebalance_stake_20pct.ts --dry-run
 *   bun run src/23_rebalance_stake_20pct.ts --execute
 */

import { Connection, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'
import { loadDeployment, loadManagerKeypair, RPC_URL } from './config'
import {
  fetchStakePoolState,
  ixDecreaseValidatorStakeWithReserve,
  parseValidatorListData,
} from './sanctum'
import { simulateOrSendTx } from './tx'

const TARGET_STAKE_RATIO = Number(process.env.TARGET_STAKE_RATIO ?? '0.20')
const MIN_ACTIVE_STAKE_LAM = 1_550_000_000n // >= 1.55 SOL (safely above 1.00228 SOL Solana min delegation + rent!)
const MIN_DEACTIVATE_LAM = 1_010_000_000n // >= 1.01 SOL (Solana Stake111::Split requires >= 1.00 SOL delegation!)
const MIN_OPERATOR_SOL = 0.185
const PRIO_FEE = Number(process.env.PRIO_FEE ?? '4000')

// --dry-run always overrides --execute
const DRY_RUN = process.argv.includes('--dry-run') || !process.argv.includes('--execute')

async function main() {
  const dep = loadDeployment()
  if (!dep) throw new Error('Missing state/deployment.json')
  const conn = new Connection(RPC_URL, 'confirmed')
  const manager = loadManagerKeypair()
  const stakePool = new PublicKey(dep.stakePool)
  const validatorListPk = new PublicKey(dep.validatorList)
  const reserveStakePk = new PublicKey(dep.reserveStake)

  const [psBefore, vlAccBefore, resBalBefore, mgrBalBefore] = await Promise.all([
    fetchStakePoolState(conn, stakePool),
    conn.getAccountInfo(validatorListPk, 'confirmed'),
    conn.getBalance(reserveStakePk, 'confirmed'),
    conn.getBalance(manager.publicKey, 'confirmed'),
  ])
  if (!vlAccBefore) throw new Error('Missing validatorList account')
  const valsBefore = parseValidatorListData(vlAccBefore.data)
  if (valsBefore.length === 0) throw new Error('No validators in stake pool')
  const v = valsBefore[0]

  const mgrSolBefore = mgrBalBefore / LAMPORTS_PER_SOL
  if (mgrSolBefore < MIN_OPERATOR_SOL) {
    throw new Error(`Operator native SOL ${mgrSolBefore.toFixed(4)} < ${MIN_OPERATOR_SOL} floor`)
  }
  if (!psBefore.staker.equals(manager.publicKey)) {
    throw new Error(`Manager ${manager.publicKey.toBase58()} is not pool staker ${psBefore.staker.toBase58()}`)
  }
  if (v.transientStakeLamports > 0n) {
    throw new Error(
      `Validator already has ${(Number(v.transientStakeLamports) / 1e9).toFixed(4)} SOL transient stake in flight (wait for epoch crank or use DecreaseAdditional)`,
    )
  }

  const rawTargetActive = BigInt(Math.floor(Number(psBefore.totalLamports) * TARGET_STAKE_RATIO))
  const targetActiveLam = rawTargetActive > MIN_ACTIVE_STAKE_LAM ? rawTargetActive : MIN_ACTIVE_STAKE_LAM
  const deactivateLam = v.activeStakeLamports > targetActiveLam ? v.activeStakeLamports - targetActiveLam : 0n
  const nextTransientSeed = v.transientSeedSuffix + 1n

  console.log('=== BEFORE 20% STAKE REBALANCE ===', {
    mode: DRY_RUN ? 'DRY-RUN' : 'EXECUTE',
    tvlSol: +(Number(psBefore.totalLamports) / 1e9).toFixed(6),
    navBefore: +psBefore.navSolPerToken.toFixed(9),
    reserveSolBefore: +(resBalBefore / 1e9).toFixed(6),
    activeSolBefore: +(Number(v.activeStakeLamports) / 1e9).toFixed(6),
    activePctBefore: +((Number(v.activeStakeLamports) / Number(psBefore.totalLamports)) * 100).toFixed(2),
    transientSolBefore: +(Number(v.transientStakeLamports) / 1e9).toFixed(6),
    targetActiveSol: +(Number(targetActiveLam) / 1e9).toFixed(6),
    deactivateSol: +(Number(deactivateLam) / 1e9).toFixed(6),
    projectedActivePct: +((Number(v.activeStakeLamports - deactivateLam) / Number(psBefore.totalLamports)) * 100).toFixed(2),
    projectedLiquidNextEpochPct: +(
      ((Number(psBefore.totalLamports) - Number(v.activeStakeLamports - deactivateLam)) / Number(psBefore.totalLamports)) *
      100
    ).toFixed(2),
    nextTransientSeed: nextTransientSeed.toString(),
    operatorSolBefore: +mgrSolBefore.toFixed(6),
  })

  if (deactivateLam < MIN_DEACTIVATE_LAM) {
    console.log(
      `No rebalance needed: deactivateLam=${(Number(deactivateLam) / 1e9).toFixed(4)} SOL < min ${(Number(MIN_DEACTIVATE_LAM) / 1e9).toFixed(2)} SOL`,
    )
    return
  }

  const ix = ixDecreaseValidatorStakeWithReserve({
    stakePool,
    staker: manager.publicKey,
    validatorList: validatorListPk,
    reserveStake: reserveStakePk,
    voteAccount: v.voteAccount,
    lamports: deactivateLam,
    transientStakeSeed: nextTransientSeed,
    validatorSeed: v.validatorSeedSuffix,
  })

  const res = await simulateOrSendTx(conn, [ix], manager, [], {
    cuLimit: 200_000,
    cuPriceMicroLamports: PRIO_FEE,
    dryRun: DRY_RUN,
    label: `rebalance:decrease-holosol-${(Number(deactivateLam) / 1e9).toFixed(2)}SOL`,
  })

  if (DRY_RUN) {
    console.log('DRY-RUN COMPLETE — simulation passed with sigVerify: true (no tx sent)')
    return
  }

  const [psAfter, vlAccAfter, resBalAfter, mgrBalAfter] = await Promise.all([
    fetchStakePoolState(conn, stakePool),
    conn.getAccountInfo(validatorListPk, 'confirmed'),
    conn.getBalance(reserveStakePk, 'confirmed'),
    conn.getBalance(manager.publicKey, 'confirmed'),
  ])
  const vAfter = parseValidatorListData(vlAccAfter!.data)[0]

  console.log('=== AFTER 20% STAKE REBALANCE ===', {
    txSig: res.sig,
    unitsConsumed: res.unitsConsumed,
    tvlSolAfter: +(Number(psAfter.totalLamports) / 1e9).toFixed(6),
    navBefore: +psBefore.navSolPerToken.toFixed(9),
    navAfter: +psAfter.navSolPerToken.toFixed(9),
    navDeltaBp: +((psAfter.navSolPerToken / psBefore.navSolPerToken - 1) * 10_000).toFixed(6),
    activeSolAfter: +(Number(vAfter.activeStakeLamports) / 1e9).toFixed(6),
    activePctAfter: +((Number(vAfter.activeStakeLamports) / Number(psAfter.totalLamports)) * 100).toFixed(2),
    transientCoolingSolAfter: +(Number(vAfter.transientStakeLamports) / 1e9).toFixed(6),
    reserveSolAfter: +(resBalAfter / 1e9).toFixed(6),
    operatorSolAfter: +(mgrBalAfter / 1e9).toFixed(6),
  })
}

main().catch((e) => {
  console.error('FATAL:', e)
  process.exit(1)
})
