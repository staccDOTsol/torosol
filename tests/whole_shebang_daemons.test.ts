import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'bun:test'
import {
  DEADZONE_MIN_SPENDABLE_LAM,
  DEADZONE_PRESIM_MIN_GROSS_LAM,
  DEADZONE_TEMP_RENT_BUFFER_LAM,
  applyCalibratedVirtualPriceQ64,
  computeAdaptiveDeadzoneSizing,
  computeCalibratedPreClaimAmounts,
  computeSafePreClaimStableSweepAtoms,
  evaluateDeadzonePreSimFilter,
} from '../src/lib/deadzone_math'
import {
  FLEET_BATCH_MIN_POOL_USD,
  FLEET_BATCH_MIN_TOTAL_USD,
  FLEET_HARVEST_MIN_SOL_GUARD,
  FLEET_SINGLE_MIN_HARVEST_USD,
  packZeroRentHarvestBatches,
} from '../src/lib/fleet_harvest_math'
import {
  capEmergencyRedeemTokens,
  computeSolReplenishPolicy,
} from '../src/lib/keeper_inventory_math'
import {
  computeRecenterSolWrapPlan,
  computeRecenterToroBudgetBps,
  shouldHoldForPendingT22Activation,
} from '../src/lib_protocol_dials'
import {
  DEFAULT_HELIUS_REBATE_ADDRESS,
  buildHeliusRebateRpcUrl,
  computeTightenedCuLimit,
  resolveEffectiveCuPriceMicroLamports,
} from '../src/tx'

describe('Whole-Shebang TS Daemon Upgrades (#1092/#1145/#1149/#1151/#1155)', () => {
  test('1. Deadzone adaptive headroom sizing, pre-sim 75k lamports filter & $0.01 sweep cushion', () => {
    // Low 331n balance (0.256 SOL, below 0.255 + tempRent + minHeadroom) -> blocked fail-closed
    const low = computeAdaptiveDeadzoneSizing({
      live331Lamports: 256_000_000n,
      minMidLamports: 255_000_000n,
      tempRentBufferLamports: DEADZONE_TEMP_RENT_BUFFER_LAM,
      exactOptimalUsd: 12.0,
      minUsd: 0.75,
      maxUsd: 25.0,
      overrideUsd: null,
      jupMidUsdPerSol: 72.0,
      execute: true,
    })
    expect(low.belowMinHeadroom).toBe(true)

    // Mid 331n balance (0.295 SOL) -> uses 90% of safe headroom strictly preserving >= 0.255 mid-tx!
    const mid = computeAdaptiveDeadzoneSizing({
      live331Lamports: 295_000_000n,
      minMidLamports: 255_000_000n,
      tempRentBufferLamports: DEADZONE_TEMP_RENT_BUFFER_LAM,
      exactOptimalUsd: 15.0,
      minUsd: 0.75,
      maxUsd: 25.0,
      overrideUsd: null,
      jupMidUsdPerSol: 72.0,
      execute: true,
    })
    expect(mid.belowMinHeadroom).toBe(false)
    expect(mid.chosenTradeLamports).toBeGreaterThanOrEqual(DEADZONE_MIN_SPENDABLE_LAM)
    expect(295_000_000n - mid.chosenTradeLamports - DEADZONE_TEMP_RENT_BUFFER_LAM).toBeGreaterThanOrEqual(255_000_000n)

    // Pre-sim realizable-SOL filter: blocks tiny dust (< 75k lam), passes meaningful arb or preClaim
    const dust = evaluateDeadzonePreSimFilter({
      execute: true,
      loop: true,
      chosenTradeLamports: 20_000_000n,
      marginalArbGrossLamports: 12_000n,
      preExistingClaimSolLamports: 5_000n,
      sweptPreClaimStableAtoms: 0n,
      jupMidUsdPerSol: 72.0,
      minProfitLamports: 50_000n,
      estTxFeeLamports: 25_000n,
    })
    expect(dust.skip).toBe(true)

    const good = evaluateDeadzonePreSimFilter({
      execute: true,
      loop: true,
      chosenTradeLamports: 60_000_000n,
      marginalArbGrossLamports: 80_000n,
      preExistingClaimSolLamports: 10_000n,
      sweptPreClaimStableAtoms: 0n,
      jupMidUsdPerSol: 72.0,
      minProfitLamports: 50_000n,
      estTxFeeLamports: 25_000n,
    })
    expect(good.skip).toBe(false)
    expect(good.estRealizableGrossLamports).toBeGreaterThanOrEqual(DEADZONE_PRESIM_MIN_GROSS_LAM)

    // $0.01 cushion on SELL_SOL_ON_METEORA preClaim stable sweep
    expect(computeSafePreClaimStableSweepAtoms(8_000n, 'SELL_SOL_ON_METEORA')).toBe(0n)
    expect(computeSafePreClaimStableSweepAtoms(35_000n, 'SELL_SOL_ON_METEORA')).toBe((25_000n * 920n) / 1000n)
    expect(computeSafePreClaimStableSweepAtoms(40_000n, 'BUY_SOL_ON_METEORA')).toBe(0n)

    // #1182 vpCalibScale: uncalibrated fails closed to 0n (no phantom STABLE_ATA_DRAWDOWN or pre-sim bypass);
    // calibrated scales rawCurVpQ64 accurately to <10 LP precision!
    const rawVp = 10_000_000_000_000_000_000n
    const escrowVp = 9_990_000_000_000_000_000n
    const uncal = computeCalibratedPreClaimAmounts({
      rawCurVpQ64: rawVp,
      escrowLpPerTokenQ64: escrowVp,
      escrowLockedLp: 1_000_000_000n,
      reserveStableAtoms: 100_000_000n,
      reserveSolLamports: 1_400_000_000n,
      poolLpSupply: 1_000_000_000n,
      calib: null,
    })
    expect(uncal.calibrated).toBe(false)
    expect(uncal.claimableLp).toBe(0n)
    expect(uncal.claimStableAtoms).toBe(0n)
    expect(uncal.claimSolLamports).toBe(0n)

    // Calibrated with trueVp = 9_991_000_000_000_000_000n (10x smaller real claim than raw phantom)
    const trueVp = 9_991_000_000_000_000_000n
    expect(applyCalibratedVirtualPriceQ64(rawVp, { num: trueVp, den: rawVp })).toBe(trueVp)
    const cal = computeCalibratedPreClaimAmounts({
      rawCurVpQ64: rawVp,
      escrowLpPerTokenQ64: escrowVp,
      escrowLockedLp: 1_000_000_000n,
      reserveStableAtoms: 100_000_000n,
      reserveSolLamports: 1_400_000_000n,
      poolLpSupply: 1_000_000_000n,
      calib: { num: trueVp, den: rawVp },
    })
    expect(cal.calibrated).toBe(true)
    expect(cal.claimableLp).toBeGreaterThan(0n)
    expect(cal.claimStableAtoms).toBeLessThan(15_000n) // real ~10k vs phantom ~100k
  })

  test('2. Fleet multi-pool zero-rent harvest batch packer ($0.005/pool, $0.04/batch, $0.03/single)', () => {
    expect(FLEET_HARVEST_MIN_SOL_GUARD).toBe(0.255)
    expect(FLEET_BATCH_MIN_POOL_USD).toBe(0.005)
    expect(FLEET_BATCH_MIN_TOTAL_USD).toBe(0.04)
    expect(FLEET_SINGLE_MIN_HARVEST_USD).toBe(0.03)

    const batches = packZeroRentHarvestBatches([
      { pool: 'p1', owedUsd: 0.018 },
      { pool: 'p2', owedUsd: 0.015 },
      { pool: 'p3', owedUsd: 0.012 },
      { pool: 'p4', owedUsd: 0.004 }, // below $0.005 -> dropped
      { pool: 'pLp1', owedUsd: 0.05, collectLp: true },
      { pool: 'pLpSmall', owedUsd: 0.015, collectLp: true }, // below $0.03 -> dropped
    ])
    expect(batches.length).toBe(2)
    expect(batches[0]!.items.map((x) => x.pool)).toEqual(['pLp1'])
    expect(batches[0]!.isBatched).toBe(false)
    expect(batches[1]!.items.map((x) => x.pool)).toEqual(['p1', 'p2', 'p3'])
    expect(batches[1]!.isBatched).toBe(true)
    expect(batches[1]!.totalOwedUsd).toBeCloseTo(0.045, 5)

    // Batch totaling < $0.04 across 2 pools is rejected
    const tooSmall = packZeroRentHarvestBatches([
      { pool: 'a', owedUsd: 0.015 },
      { pool: 'b', owedUsd: 0.015 },
    ])
    expect(tooSmall.length).toBe(0)
  })

  test('3. Epoch 1103 Zeno activation-starvation lockout guard in lib_protocol_dials.ts (#1145/#1155)', () => {
    // Live toroSOL Epoch 1103 scenario: pendingChange=true, newerEpoch=1104 -> MUST hold in Epoch 1102 and Epoch 1103!
    expect(shouldHoldForPendingT22Activation({ pendingChange: true, newerEpoch: 1104 }, 1102)).toBe(true)
    expect(shouldHoldForPendingT22Activation({ pendingChange: true, newerEpoch: 1104 }, 1103)).toBe(true)
    // Once Epoch 1104 activates (currentEpoch === newerEpoch) or no pendingChange -> released cleanly
    expect(shouldHoldForPendingT22Activation({ pendingChange: true, newerEpoch: 1104 }, 1104)).toBe(false)
    expect(shouldHoldForPendingT22Activation({ pendingChange: false, newerEpoch: 1104 }, 1103)).toBe(false)
  })

  test('4. Keeper compactEmergency pulledSol cap strictly holds < 0.400 SOL across all NAVs & walletOnlyRelief disjointness (#1149/#1160)', () => {
    const COMPACT_FLOOR = 400_000_000n
    for (const navMul of [2_365_000_000n, 15_000_000_000n, 25_000_000_000n]) {
      for (const pulledSol of [0n, 45_000_000n, 110_000_000n, 150_000_000n]) {
        const nativeNow = 260_000_000n
        const redeem = capEmergencyRedeemTokens({
          compactEmergency: true,
          nativeNowLam: nativeNow,
          pulledSolLam: pulledSol,
          compactAskMinNativeLam: COMPACT_FLOOR,
          totalLamports: navMul,
          poolTokenSupply: 1_000_000_000n,
          rawRedeemTokens: 200_000_000n,
          maxResTokens: 500_000_000n,
        })
        const redeemedSol = (redeem * navMul) / 1_000_000_000n
        if (nativeNow + pulledSol >= COMPACT_FLOOR - 1_000_000n) {
          // If pulled LP SOL alone would reach >= 0.399 SOL, cap returns 0n so replenish cleanly aborts!
          expect(redeem).toBe(0n)
        } else {
          expect(nativeNow + redeemedSol + pulledSol).toBeLessThan(COMPACT_FLOOR)
        }
      }
    }

    // Disjointness from Tier-1A: when nativeNow >= 0.40 SOL, walletOnlyRelief MUST NOT fire even if estMuletaSolAvail is low
    const dec = computeSolReplenishPolicy({
      solIsA: true,
      epochFreshForWithdraw: true,
      nowMs: 1_000_000,
      lastSolReplenishMs: 0,
      solReplenishCooldownMs: 45_000,
      nativeNowLam: 420_000_000n,
      lpSolLam: 0n,
      lpToroAtoms: 40_000_000n,
      walletToroAtoms: 50_000_000n,
      estMuletaSolAvailLam: 0n,
      minWaveSolBidLam: 80_000_000n,
      solReplenishTargetLam: 650_000_000n,
      compactAskMinNativeLam: 400_000_000n,
      maxResTokens: 500_000_000n,
      totalLamports: 2_365_000_000n,
      poolTokenSupply: 1_000_000_000n,
    })
    expect(dec.eligible).toBe(false)
    expect(dec.reason).toBe('toro_inventory_below_min')
  })

  test('5. tx.ts Helius backrun rebate URL, sim-driven CU tightening & priority tiers (#1151)', () => {
    const heliusUrl = 'https://mainnet.helius-rpc.com/?api-key=test-key'
    const rebated = buildHeliusRebateRpcUrl(heliusUrl, DEFAULT_HELIUS_REBATE_ADDRESS, true)
    expect(rebated).toContain(`rebate-address=${DEFAULT_HELIUS_REBATE_ADDRESS}`)
    expect(rebated).toContain('api-key=test-key')
    // Masked proxy / non-Helius / disabled MUST return null
    expect(buildHeliusRebateRpcUrl('https://jobye-vi7aqn-fast-mainnet.helius-rpc.com/', DEFAULT_HELIUS_REBATE_ADDRESS, true)).toBeNull()
    expect(buildHeliusRebateRpcUrl('https://rpc.example.com/', DEFAULT_HELIUS_REBATE_ADDRESS, true)).toBeNull()
    expect(buildHeliusRebateRpcUrl(heliusUrl, DEFAULT_HELIUS_REBATE_ADDRESS, false)).toBeNull()

    // Sim-driven CU tightening: ceil(u * 1.15) + 3000, strictly <= requestedCu, >= u + 3000
    expect(computeTightenedCuLimit(280_000, 190_000)).toBe(221_500)
    expect(computeTightenedCuLimit(100_000, 14_200)).toBe(19_330)
    expect(computeTightenedCuLimit(50_000, 49_000)).toBe(50_000) // never inflates above requested
    expect(computeTightenedCuLimit(undefined, 50_000)).toBeUndefined()

    // Priority tiers: waves capped at 1500, housekeeping capped at 250, exact passthrough
    expect(resolveEffectiveCuPriceMicroLamports('muleta:1tx-walk+anchor', 4_000)).toBe(1_500)
    expect(resolveEffectiveCuPriceMicroLamports('burn:atomic-sweep-60burn-40sol-crank', 4_000)).toBe(250)
    expect(resolveEffectiveCuPriceMicroLamports('rebalance:compact-lp-ask-restock', 4_000)).toBe(250)
    expect(resolveEffectiveCuPriceMicroLamports('kingmaker:setFee(3 rigs)', 3_000)).toBe(250)
    expect(resolveEffectiveCuPriceMicroLamports('8DBGSY:bot-wakeup-ping(0.00005SOL)', 1_500)).toBe(250)
    expect(resolveEffectiveCuPriceMicroLamports('muleta:1tx-walk+anchor', 4_000, 'exact')).toBe(4_000)
  })

  test('6. Source-level safety invariants across all 4 live TS daemons (SEV-1, Epoch 1104, DrfWXM7a, USDT oracle, 1-sig 12N)', () => {
    const keeperSrc = fs.readFileSync(path.resolve(__dirname, '../src/03_keeper_service.ts'), 'utf8')
    const fleetSrc = fs.readFileSync(path.resolve(__dirname, '../src/08_fleet_inducer.ts'), 'utf8')
    const deadzoneSrc = fs.readFileSync(path.resolve(__dirname, '../src/27_meteora_deadzone_arber.ts'), 'utf8')
    const launchSrc = fs.readFileSync(path.resolve(__dirname, '../src/59_launch_muleta_waver.ts'), 'utf8')

    // Keeper iron laws + SEV-1 mintWithheldEff conservation + dynamic Epoch 1104 reposition
    expect(keeperSrc).toContain("const MULETA_IDLE_MS = Number(process.env.MULETA_IDLE_MS ?? '12000')")
    expect(keeperSrc).toContain('const RECOUP_MAX_PCT = BigInt(process.env.RECOUP_MAX_PCT ?? String(REDEEM_RATIO_PCT))')
    expect(keeperSrc).not.toContain('if (withheldInMint >= 100_000n)')
    expect(keeperSrc).not.toContain('if (withheldInMint >= MIN_CLAIM_ATOMS)')
    expect(keeperSrc).toContain('if (mintWithheldEff > 0n)')
    expect(keeperSrc).not.toContain('(toroState.spendable * 975n) / 1000n')
    expect(keeperSrc).toContain('const netT22FactorBps =')

    // Fleet 1-sig 12N feePayer + ephemeral WSOL createAccountWithSeed + recursive wrap hurdle + Graph Bridge Keeper protection (#1182)
    expect(fleetSrc).toContain('const use12nFeePayer = orcaAuthSolBal >= ORCA_AUTH_MIN_PAYER_SOL')
    expect(fleetSrc).toContain('SystemProgram.createAccountWithSeed')
    expect(fleetSrc).toContain('collectRecursiveTaus')
    expect(fleetSrc).toContain('packZeroRentHarvestBatches')
    expect(fleetSrc).not.toContain('!spec.isProtocolKingmaker &&\n      !spec.isGraphBridge &&')

    // Deadzone canonical Orca SOL/USDT oracle + rebate URL + vpCalibScale + idempotent ataStable (#1182)
    expect(deadzoneSrc).toContain('FwewVm8u6tFPGewAyHmWAqad9hmF7mvqxK4mJ7iNqqGC')
    expect(deadzoneSrc).toContain('buildHeliusRebateRpcUrl')
    expect(deadzoneSrc).toContain('calibrateMeteoraVirtualPrices')
    expect(deadzoneSrc).toContain('ixCreateAtaIdempotent(SAFE_RECIPIENT_331, ataStable, SAFE_RECIPIENT_331, stableMint)')

    // Launch-Muleta monotonic fee-drop + post-wave ping skip
    expect(launchSrc).toContain('if (solWp.feeRate > targetSolFeeRate)')
    expect(launchSrc).toContain('Skipping bot-wakeup-ping: already sniped post-wave')
  })

  test('7. Side-rig recenter SOL wrap plan & dynamic T22 headroom prevent Custom:1 insufficient funds', () => {
    // Regression: sol-toro-funnel needed 15.037M lam WSOL with 3.789M released & 12.039M extraSolLam.
    // Old +1M topUpLam check overflowed extraSolLam and silently skipped wrapping, causing Custom:1.
    const funnelPlan = computeRecenterSolWrapPlan({
      neededSol: 15_036_726n,
      releasedSol: 3_789_134n,
      existingWsol: 0n,
      extraSolLam: 12_039_047n,
    })
    expect(funnelPlan.sufficient).toBe(true)
    expect(funnelPlan.rawShortfall).toBe(11_247_592n)
    expect(funnelPlan.topUpLam).toBe(11_747_592n)
    expect(funnelPlan.topUpLam).toBeLessThanOrEqual(12_039_047n)

    // Tight headroom: rawShortfall fits inside extraSolLam, cushion capped cleanly to extraSolLam
    const tightPlan = computeRecenterSolWrapPlan({
      neededSol: 15_700_000n,
      releasedSol: 3_789_134n,
      existingWsol: 0n,
      extraSolLam: 12_039_047n,
    })
    expect(tightPlan.sufficient).toBe(true)
    expect(tightPlan.topUpLam).toBe(12_039_047n)

    // Genuine shortfall: never emit an unbacked reposition tx
    const shortPlan = computeRecenterSolWrapPlan({
      neededSol: 20_000_000n,
      releasedSol: 3_789_134n,
      existingWsol: 0n,
      extraSolLam: 12_039_047n,
    })
    expect(shortPlan.sufficient).toBe(false)
    expect(shortPlan.topUpLam).toBe(0n)

    // Zero shortfall: skip wrap cleanly
    const zeroPlan = computeRecenterSolWrapPlan({
      neededSol: 3_000_000n,
      releasedSol: 3_789_134n,
      existingWsol: 0n,
      extraSolLam: 0n,
    })
    expect(zeroPlan.sufficient).toBe(true)
    expect(zeroPlan.topUpLam).toBe(0n)

    // Dynamic T22 headroom stays strictly below 10000 - t22Bps across 200bp, 500bp, and 1000bp
    expect(computeRecenterToroBudgetBps(200)).toBe(9500n)
    expect(computeRecenterToroBudgetBps(500)).toBe(9200n)
    expect(computeRecenterToroBudgetBps(1000)).toBe(8700n)
  })
})
