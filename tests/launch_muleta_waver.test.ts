import fs from 'fs'
import path from 'path'
import { describe, expect, test } from 'bun:test'
import {
  DEFAULT_STACC_MINT,
  MIN_WAVE_SOL_ATOMS,
  clampStakePoolWithdrawalStepBps,
  computeLaunchMuletaGeometry,
  computeRecoupPlan,
  parseMuletaWaverCli,
  shouldWaveMuleta,
} from '../src/59_launch_muleta_waver'
import { priceToSqrtPriceX64, priceToTickIndex } from '../src/whirlpool'

describe('59_launch_muleta_waver (#990/#1000 Generalized LaunchedLst Muleta)', () => {
  test('fail-closed CLI parser enforces DRY_RUN=0 + --execute, floors >= 0.25, finite numbers, and rejects unknown flags', () => {
    const def = parseMuletaWaverCli([], undefined)
    expect(def.execute).toBe(false)
    expect(def.mint.toBase58()).toBe(DEFAULT_STACC_MINT)
    expect(def.solPoolFeeBps).toBe(2)
    expect(def.toroPoolFeeBps).toBe(5)
    expect(def.solDepositFeeBps).toBe(50)
    expect(def.solWithdrawalFeeBps).toBe(15)
    expect(def.burnManagerFeeAtoms).toBe(0n)
    expect(def.floor331Sol).toBe(0.25)
    expect(def.floor12NSol).toBe(0.25)

    // --execute without DRY_RUN=0 MUST throw
    expect(() => parseMuletaWaverCli(['--execute'], undefined)).toThrow('DRY_RUN=0')
    expect(() => parseMuletaWaverCli(['--execute'], '1')).toThrow('DRY_RUN=0')
    expect(() => parseMuletaWaverCli(['--execute', '--dry-run'], '0')).toThrow('cannot pass both')

    // Valid live execute
    const live = parseMuletaWaverCli(
      ['--execute', '--sol-pool-fee-bps', '2', '--toro-pool-fee-bps', '10', '--sol-deposit-fee-bps', '50', '--sol-withdrawal-fee-bps', '15'],
      '0',
    )
    expect(live.execute).toBe(true)
    expect(live.solPoolFeeBps).toBe(2)
    expect(live.toroPoolFeeBps).toBe(10)
    expect(live.solDepositFeeBps).toBe(50)
    expect(live.solWithdrawalFeeBps).toBe(15)

    // Floor, fee & numeric bounds
    expect(() => parseMuletaWaverCli(['--floor-331', '0.20'], '1')).toThrow('hard min')
    expect(() => parseMuletaWaverCli(['--floor-12n', 'NaN'], '1')).toThrow('non-finite')
    expect(() => parseMuletaWaverCli(['--sol-pool-fee-bps', '100'], '1')).toThrow('[1, 30]')
    expect(() => parseMuletaWaverCli(['--sol-deposit-fee-bps', '600'], '1')).toThrow('[0, 500]')
    expect(() => parseMuletaWaverCli(['--sol-withdrawal-fee-bps', '12.5'], '1')).toThrow('integer')
    expect(() => parseMuletaWaverCli(['--burn-manager-fee-atoms', '-5'], '1')).toThrow('non-negative')
    expect(() => parseMuletaWaverCli(['--bogus-flag', '1'], '1')).toThrow('unrecognized')
    expect(() => parseMuletaWaverCli(['--mint', 'not-a-pubkey'], '1')).toThrow('invalid base58')
  })

  test('clampStakePoolWithdrawalStepBps respects SP12tWFx 0->15bp first-epoch cap and <=1.5x ramp (#1000/#1003)', () => {
    expect(clampStakePoolWithdrawalStepBps(0, 50)).toBe(15)
    expect(clampStakePoolWithdrawalStepBps(0, 10)).toBe(10)
    expect(clampStakePoolWithdrawalStepBps(15, 50)).toBe(22)
    expect(clampStakePoolWithdrawalStepBps(22, 50)).toBe(33)
    expect(clampStakePoolWithdrawalStepBps(33, 50)).toBe(49)
    expect(clampStakePoolWithdrawalStepBps(40, 50)).toBe(50)
    expect(clampStakePoolWithdrawalStepBps(50, 10)).toBe(10) // lowering is unbounded
  })

  test('combined SolDeposit=50bp + T22=200bp breakeven math lifts Muleta band strictly above total mint-and-sell cost', () => {
    const curSqrt = priceToSqrtPriceX64(1.0, 9, 9)
    const g = computeLaunchMuletaGeometry({
      navSol: 1.007606,
      t22Bps: 200,
      solDepositFeeBps: 50,
      solIsA: true,
      tickSpacing: 8,
      currentTick: 0,
      currentSqrtPrice: curSqrt,
      posTickLower: -624,
      posTickUpper: 392,
      posLiquidity: 4_443_063_968n,
    })
    expect(g.solDepositFeeBps).toBe(50)
    expect(g.breakEvenSol).toBeCloseTo(1.007606 / (0.995 * 0.98), 5)
    expect(g.bandLowSol).toBeCloseTo(g.breakEvenSol * 1.003, 5)
    expect(g.bandHighSol).toBeCloseTo(g.breakEvenSol * 1.009, 5)
    expect(g.walkSpotSol).toBeGreaterThan(g.breakEvenSol * 1.005)
    expect(g.anchorLow).toBeLessThan(g.walkTickExact)
    expect(g.anchorHigh).toBeGreaterThan(g.walkTickExact)
  })

  test('solIsA=true (SOL/stacc) computes exact [be*1.003, be*1.009] Muleta geometry @ 200bp and dynamically adapts @ 150bp & 300bp', () => {
    const curSqrt = priceToSqrtPriceX64(1.0, 9, 9) // spot = 1.0000 SOL/stacc (tick 0)
    const g200 = computeLaunchMuletaGeometry({
      navSol: 1.007606,
      t22Bps: 200,
      solIsA: true,
      tickSpacing: 8,
      currentTick: 0,
      currentSqrtPrice: curSqrt,
      posTickLower: -624,
      posTickUpper: 392,
      posLiquidity: 4_443_063_968n,
    })

    // Exact mint-and-sell breakeven = 1.007606 / 0.98 = 1.028169
    expect(g200.breakEvenSol).toBeCloseTo(1.028169, 5)
    expect(g200.bandLowSol).toBeCloseTo(1.031254, 4)
    expect(g200.bandHighSol).toBeCloseTo(1.037423, 4)
    expect(g200.walkSpotSol).toBeGreaterThan(g200.bandLowSol)
    expect(g200.walkSpotSol).toBeLessThan(g200.bandHighSol)
    // Walking SOL/stacc UP from 1.0000 -> 1.0343 means B/A decreases => tick moves negative => aToB = true!
    expect(g200.walkAToB).toBe(true)
    expect(g200.walkTickExact).toBeLessThan(0)
    // Park holds 100% B (stacc), strictly below BOTH currentTick and walkTickExact so walk crosses 0 liquidity!
    expect(g200.parkHigh).toBeLessThan(g200.walkTickExact)
    expect(g200.parkHigh).toBeLessThan(g200.currentTick)
    expect(g200.parkReqA).toBe(0n)
    expect(g200.parkReqB).toBeGreaterThan(0n)
    // Anchor straddles walkTickExact with real SOL bid + stacc ask!
    expect(g200.anchorLow).toBeLessThan(g200.walkTickExact)
    expect(g200.anchorHigh).toBeGreaterThan(g200.walkTickExact)
    expect(g200.anchorLiquidity).toBeGreaterThan(0n)
    expect(g200.anchorReqA).toBeGreaterThan(50_000_000n) // > 0.05 SOL bid
    expect(g200.anchorReqB).toBeGreaterThan(50_000_000n)

    // Dynamic adaptation at 150bp (lower breakeven) and 300bp (higher breakeven)
    const g150 = computeLaunchMuletaGeometry({
      navSol: 1.007606,
      t22Bps: 150,
      solIsA: true,
      tickSpacing: 8,
      currentTick: 0,
      currentSqrtPrice: curSqrt,
      posTickLower: -624,
      posTickUpper: 392,
      posLiquidity: 4_443_063_968n,
    })
    const g300 = computeLaunchMuletaGeometry({
      navSol: 1.007606,
      t22Bps: 300,
      solIsA: true,
      tickSpacing: 8,
      currentTick: 0,
      currentSqrtPrice: curSqrt,
      posTickLower: -624,
      posTickUpper: 392,
      posLiquidity: 4_443_063_968n,
    })
    expect(g150.breakEvenSol).toBeCloseTo(1.007606 / 0.985, 5)
    expect(g300.breakEvenSol).toBeCloseTo(1.007606 / 0.97, 5)
    expect(g150.walkSpotSol).toBeLessThan(g200.walkSpotSol)
    expect(g300.walkSpotSol).toBeGreaterThan(g200.walkSpotSol)
  })

  test('solIsA=false (LST < WSOL mint ordering, e.g. toroLST-ARpP) computes inverted park/walk/anchor safely', () => {
    const curPrice = 1.015 // B/A = SOL/LST
    const curTick = priceToTickIndex(curPrice, 9, 9)
    const curSqrt = priceToSqrtPriceX64(curPrice, 9, 9)
    const g = computeLaunchMuletaGeometry({
      navSol: 1.03,
      t22Bps: 150,
      solIsA: false,
      tickSpacing: 8,
      currentTick: curTick,
      currentSqrtPrice: curSqrt,
      posTickLower: curTick - 400,
      posTickUpper: curTick + 400,
      posLiquidity: 5_000_000_000n,
    })

    // B/A increases from 1.015 -> ~1.052 => walkAToB = false, park sits ABOVE walkTickExact (100% A = LST, 0 B = SOL)
    expect(g.walkAToB).toBe(false)
    expect(g.walkTickExact).toBeGreaterThan(curTick)
    expect(g.parkLow).toBeGreaterThan(g.walkTickExact)
    expect(g.parkReqB).toBe(0n)
    expect(g.parkReqA).toBeGreaterThan(0n)
    expect(g.anchorLow).toBeLessThan(g.walkTickExact)
    expect(g.anchorHigh).toBeGreaterThan(g.walkTickExact)
    expect(g.anchorLiquidity).toBeGreaterThan(0n)
    expect(g.anchorReqB).toBeGreaterThan(0n) // SOL bid
    expect(g.anchorReqA).toBeGreaterThan(0n) // LST ask
  })

  test('computeRecoupPlan enforces withdrawal fee cap, epoch freshness, reserve cushion, and wallet LST cap (#1027)', () => {
    // Pool already has sufficient SOL -> no recoup needed
    const okPool = computeRecoupPlan({
      navSol: 1.0106,
      existingSolAtoms: 80_000_000n,
      existingLstAtoms: 100_000_000n,
      walletLstAtoms: 100_000_000n,
      reserveLamports: 380_000_000n,
      solWithdrawalFeeBps: 0,
      spLastUpdateEpoch: 1102n,
      currentEpoch: 1102,
      maxRecoupSol: 0.08,
    })
    expect(okPool.canRecoup).toBe(false)
    expect(okPool.reason).toBe('POOL_HAS_SUFFICIENT_SOL')

    // Sniped stacc pool (0.0006 SOL left, 0.166 stacc in pool, 0.107 stacc in wallet, 0.377 SOL reserve) -> clean ~0.08 SOL recoup!
    const staccRecoup = computeRecoupPlan({
      navSol: 1.0106,
      existingSolAtoms: 601_237n,
      existingLstAtoms: 166_165_586n,
      walletLstAtoms: 107_406_334n,
      reserveLamports: 377_650_000n,
      solWithdrawalFeeBps: 0,
      spLastUpdateEpoch: 1102n,
      currentEpoch: 1102,
      maxRecoupSol: 0.08,
    })
    expect(staccRecoup.canRecoup).toBe(true)
    expect(staccRecoup.recoupLstAtoms).toBeGreaterThan(70_000_000n)
    expect(staccRecoup.recoupLstAtoms).toBeLessThanOrEqual(85_000_000n)
    expect(staccRecoup.expectedSolLamports).toBeGreaterThan(70_000_000n)

    // High withdrawal fee (>50bp) or stale epoch MUST block fail-closed!
    expect(
      computeRecoupPlan({
        navSol: 1.0106,
        existingSolAtoms: 0n,
        existingLstAtoms: 166_000_000n,
        walletLstAtoms: 107_000_000n,
        reserveLamports: 377_000_000n,
        solWithdrawalFeeBps: 75,
        spLastUpdateEpoch: 1102n,
        currentEpoch: 1102,
        maxRecoupSol: 0.08,
      }).canRecoup,
    ).toBe(false)
    expect(
      computeRecoupPlan({
        navSol: 1.0106,
        existingSolAtoms: 0n,
        existingLstAtoms: 166_000_000n,
        walletLstAtoms: 107_000_000n,
        reserveLamports: 377_000_000n,
        solWithdrawalFeeBps: 0,
        spLastUpdateEpoch: 1101n,
        currentEpoch: 1102,
        maxRecoupSol: 0.08,
      }).canRecoup,
    ).toBe(false)
  })

  test('shouldWaveMuleta skips already-loaded bands, enforces loop cooldown & daily cap, and triggers on snipe (#1027)', () => {
    const now = Date.UTC(2026, 11, 1, 8, 10, 0)
    // Already loaded in band -> skip
    expect(
      shouldWaveMuleta({
        existingSolAtoms: 80_000_000n,
        spotAlreadyInBand: true,
        posTickLower: -424,
        posTickUpper: -352,
        anchorLow: -424,
        anchorHigh: -352,
        tickSpacing: 8,
        nowMs: now,
        cooldownMs: 600_000,
        maxWavesPerDay: 24,
        enforceCooldown: true,
      }),
    ).toEqual({ shouldWave: false, reason: 'ALREADY_LOADED_IN_BAND' })

    // Sniped pool triggers wave when outside cooldown
    expect(
      shouldWaveMuleta({
        existingSolAtoms: 600_000n,
        spotAlreadyInBand: true,
        posTickLower: -424,
        posTickUpper: -352,
        anchorLow: -448,
        anchorHigh: -384,
        tickSpacing: 8,
        nowMs: now,
        cooldownMs: 600_000,
        maxWavesPerDay: 24,
        enforceCooldown: true,
        mintState: { lastWaveAtMs: now - 700_000, utcDay: '2026-12-01', wavesToday: 1, lastNavSol: 1.01, totalWaves: 1 },
      }),
    ).toEqual({ shouldWave: true, reason: 'SNIPED_NEEDS_RECOUP' })

    // Cooldown & daily cap enforced in loop mode
    expect(
      shouldWaveMuleta({
        existingSolAtoms: 600_000n,
        spotAlreadyInBand: false,
        posTickLower: -424,
        posTickUpper: -352,
        anchorLow: -448,
        anchorHigh: -384,
        tickSpacing: 8,
        nowMs: now,
        cooldownMs: 600_000,
        maxWavesPerDay: 24,
        enforceCooldown: true,
        mintState: { lastWaveAtMs: now - 60_000, utcDay: '2026-12-01', wavesToday: 1, lastNavSol: 1.01, totalWaves: 1 },
      }).shouldWave,
    ).toBe(false)
    expect(
      shouldWaveMuleta({
        existingSolAtoms: 600_000n,
        spotAlreadyInBand: false,
        posTickLower: -424,
        posTickUpper: -352,
        anchorLow: -448,
        anchorHigh: -384,
        tickSpacing: 8,
        nowMs: now,
        cooldownMs: 600_000,
        maxWavesPerDay: 24,
        enforceCooldown: true,
        mintState: { lastWaveAtMs: now - 700_000, utcDay: '2026-12-01', wavesToday: 24, lastNavSol: 1.01, totalWaves: 24 },
      }).shouldWave,
    ).toBe(false)

    // CLI fail-closed checks for --all + --mint conflict & loop bounds
    expect(() => parseMuletaWaverCli(['--all', '--mint', DEFAULT_STACC_MINT], '1')).toThrow('cannot pass both')
    expect(() => parseMuletaWaverCli(['--loop', '--interval-ms', '5000'], '1')).toThrow('[30000, 3600000]')
    expect(() => parseMuletaWaverCli(['--max-recoup-sol', '0.50'], '1')).toThrow('[0.01, 0.25]')
    const allLoop = parseMuletaWaverCli(['--all', '--loop', '--interval-ms', '180000', '--max-recoup-sol', '0.08'], '1')
    expect(allLoop.allLaunchedLsts).toBe(true)
    expect(allLoop.loop).toBe(true)
    expect(allLoop.autoRecoup).toBe(true)
  })

  test('wallet-LST recycling unblocks decayed ARpP8t & stacc pools, prevents geometric LP decay through Epoch 1104 (500bp), and blocks dust wallets (#1121/#1126/#1142)', () => {
    expect(MIN_WAVE_SOL_ATOMS).toBe(10_000_000n)

    // Live decayed ARpP8t snapshot (0.029 ARpP left in pool + 0.1621 ARpP idle in 331n wallet) ->
    // recycles idle wallet LST back into anchor and restores full ~0.08 SOL wave capacity!
    const arppRecoup = computeRecoupPlan({
      navSol: 1.043915,
      existingSolAtoms: 636_236n,
      existingLstAtoms: 29_000_000n,
      walletLstAtoms: 162_100_000n,
      reserveLamports: 456_300_000n,
      solWithdrawalFeeBps: 15,
      spLastUpdateEpoch: 1104n,
      currentEpoch: 1104,
      maxRecoupSol: 0.08,
      t22Bps: 500,
    })
    expect(arppRecoup.canRecoup).toBe(true)
    expect(arppRecoup.reason).toBe('OK_WITH_WALLET_LST_RECYCLE')
    expect(arppRecoup.expectedSolLamports).toBeGreaterThan(75_000_000n)
    expect(arppRecoup.extraLstToDepositAtoms).toBeGreaterThan(45_000_000n)
    // Solvency: gross LST pulled from wallet (recoup + deposit/(1-t22)) MUST leave >= 5M wallet dust cushion
    const grossExtraLst500 = (arppRecoup.extraLstToDepositAtoms * 10_000n + 9_499n) / 9_500n
    expect(arppRecoup.recoupLstAtoms + grossExtraLst500).toBeLessThanOrEqual(162_100_000n - 5_000_000n)

    // Geometry with recycled wallet LST jumps anchor liquidity > 2.4x vs pool-only!
    const curSqrt = priceToSqrtPriceX64(1.01, 9, 9)
    const curTick = priceToTickIndex(1.01, 9, 9)
    const gWithoutRecycle = computeLaunchMuletaGeometry({
      navSol: 1.043915,
      t22Bps: 500,
      solDepositFeeBps: 50,
      extraSolAtoms: arppRecoup.expectedSolLamports,
      extraLstAtoms: 0n,
      solIsA: false,
      tickSpacing: 8,
      currentTick: curTick,
      currentSqrtPrice: curSqrt,
      posTickLower: curTick - 400,
      posTickUpper: curTick + 400,
      posLiquidity: 800_000_000n,
    })
    const gWithRecycle = computeLaunchMuletaGeometry({
      navSol: 1.043915,
      t22Bps: 500,
      solDepositFeeBps: 50,
      extraSolAtoms: arppRecoup.expectedSolLamports,
      extraLstAtoms: arppRecoup.extraLstToDepositAtoms,
      solIsA: false,
      tickSpacing: 8,
      currentTick: curTick,
      currentSqrtPrice: curSqrt,
      posTickLower: curTick - 400,
      posTickUpper: curTick + 400,
      posLiquidity: 800_000_000n,
    })
    expect(gWithRecycle.anchorLiquidity).toBeGreaterThan(gWithoutRecycle.anchorLiquidity * 2n)
    expect(gWithRecycle.breakEvenSol).toBeCloseTo(1.043915 / (0.995 * 0.95), 5)

    // Balanced pool (plenty of existing pool LST) does NOT transfer unnecessary extra wallet LST (0 extra T22 fee!)
    const balancedRecoup = computeRecoupPlan({
      navSol: 1.0106,
      existingSolAtoms: 601_237n,
      existingLstAtoms: 166_165_586n,
      walletLstAtoms: 107_406_334n,
      reserveLamports: 377_650_000n,
      solWithdrawalFeeBps: 0,
      spLastUpdateEpoch: 1102n,
      currentEpoch: 1102,
      maxRecoupSol: 0.08,
      t22Bps: 386,
    })
    expect(balancedRecoup.canRecoup).toBe(true)
    expect(balancedRecoup.extraLstToDepositAtoms).toBe(0n)

    // Tiny dust pool + tiny wallet MUST still fail closed (never burn gas on sub-10M dust waves)
    const dustBlocked = computeRecoupPlan({
      navSol: 1.043915,
      existingSolAtoms: 0n,
      existingLstAtoms: 6_000_000n,
      walletLstAtoms: 12_000_000n, // usable=7M -> maxByWalletSol < 10M
      reserveLamports: 456_300_000n,
      solWithdrawalFeeBps: 0,
      spLastUpdateEpoch: 1102n,
      currentEpoch: 1102,
      maxRecoupSol: 0.08,
      t22Bps: 500,
    })
    expect(dustBlocked.canRecoup).toBe(false)
    expect(dustBlocked.reason).toContain('INSUFFICIENT_RECOUP_CAPACITY')

    // Guardrail: Flagship 03_keeper_service.ts constants (MULETA_IDLE_MS=12000, RECOUP_MAX_PCT=REDEEM_RATIO_PCT=40) MUST remain untouched
    const keeperSrc = fs.readFileSync(path.resolve(__dirname, '../src/03_keeper_service.ts'), 'utf8')
    expect(keeperSrc).toContain("const MULETA_IDLE_MS = Number(process.env.MULETA_IDLE_MS ?? '12000')")
    expect(keeperSrc).toContain('const RECOUP_MAX_PCT = BigInt(process.env.RECOUP_MAX_PCT ?? String(REDEEM_RATIO_PCT))')
  })
})
