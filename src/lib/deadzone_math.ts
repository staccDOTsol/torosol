/**
 * Pure, side-effect-free adaptive sizing & pre-simulation profitability helpers for
 * `src/27_meteora_deadzone_arber.ts`.
 *
 * Exact integer invariants (matching Lean 4 theorem `deadzone_headroom_and_presim_necessity`):
 * - `DEADZONE_HARD_MIN_FLOOR_LAM = 250_000_000n` (0.25 SOL hard post-tx & mid-tx floor)
 * - `DEADZONE_SAFE_MID_BASE_LAM = 255_000_000n` (0.255 SOL safe mid-tx base = +5M lamports above 0.25 SOL)
 * - `DEADZONE_TEMP_RENT_BUFFER_LAM = 5_000_000n` (WSOL ATA + 89VB temp LP ATA + tx fees)
 * - `headroom = max(0n, live331Lam - safeMidBase - tempRentBuffer)`
 * - `safeTradeMax = (headroom * 90n) / 100n` (10% concurrent-Keeper race cushion -> guarantees
 *   `live331 - trade - tempRent >= safeMidBase + headroom/10 >= 255M >> 250M`!)
 * - Pre-sim gross necessity gate: skip RPC simulation whenever realizable SOL gross
 *   (`marginalArbGross + preClaimSol + sweptStableSol`) < `max(75_000n, minProfit + estTxFee)`.
 */

export const DEADZONE_HARD_MIN_FLOOR_LAM = 250_000_000n
export const DEADZONE_SAFE_MID_BASE_LAM = 255_000_000n
export const DEADZONE_TEMP_RENT_BUFFER_LAM = 5_000_000n
export const DEADZONE_HEADROOM_UTIL_PCT = 90n
export const DEADZONE_MIN_SPENDABLE_LAM = 2_000_000n // 0.002 SOL minimum viable trade leg
export const DEADZONE_PRESIM_MIN_GROSS_LAM = 75_000n // 50k min profit + 25k tx/slippage buffer
export const DEADZONE_SELL_PRECLAIM_STABLE_CUSHION_ATOMS = 10_000n // $0.01 rounding cushion on piggybacked SELL_SOL sweep
export const DEADZONE_BUY_PRECLAIM_STABLE_CUSHION_ATOMS = 50_000n // $0.05 cushion for standalone BUY_SOL sweep ix

export interface VpCalibrationRatio {
  num: bigint
  den: bigint
}

/**
 * Scales raw Meteora virtual price Q64 by the startup on-chain `dual_claim` calibration ratio
 * (`truePostClaimLpPerTokenQ64 / rawCurVpQ64`) so phantom constant-offset pre-claim inflation
 * (e.g. 16x inflated USDT-SOL preClaim) is eliminated to <10 LP accuracy (#1165/#1182).
 */
export function applyCalibratedVirtualPriceQ64(
  rawVpQ64: bigint,
  calib?: VpCalibrationRatio | null,
): bigint {
  if (!calib || calib.num <= 0n || calib.den <= 0n || rawVpQ64 <= 0n) return rawVpQ64
  return (rawVpQ64 * calib.num) / calib.den
}

/**
 * Computes fail-closed pre-existing claimable LP/stable/SOL amounts:
 * returns strictly 0n if virtual-price calibration has not succeeded (prevents phantom
 * `STABLE_ATA_DRAWDOWN` on SELL_SOL_ON_METEORA and phantom pre-sim filter bypass!).
 */
export function computeCalibratedPreClaimAmounts(input: {
  rawCurVpQ64: bigint
  escrowLpPerTokenQ64: bigint
  escrowLockedLp: bigint
  reserveStableAtoms: bigint
  reserveSolLamports: bigint
  poolLpSupply: bigint
  calib?: VpCalibrationRatio | null
}): {
  calibrated: boolean
  curVpQ64: bigint
  claimableLp: bigint
  claimStableAtoms: bigint
  claimSolLamports: bigint
} {
  const calibrated = Boolean(input.calib && input.calib.num > 0n && input.calib.den > 0n)
  const curVpQ64 = applyCalibratedVirtualPriceQ64(input.rawCurVpQ64, input.calib)
  if (!calibrated || input.poolLpSupply <= 0n || curVpQ64 <= input.escrowLpPerTokenQ64) {
    return {
      calibrated,
      curVpQ64,
      claimableLp: 0n,
      claimStableAtoms: 0n,
      claimSolLamports: 0n,
    }
  }
  const claimableLp =
    input.escrowLockedLp - (input.escrowLockedLp * input.escrowLpPerTokenQ64) / curVpQ64
  const claimStableAtoms = (claimableLp * input.reserveStableAtoms) / input.poolLpSupply
  const claimSolLamports = (claimableLp * input.reserveSolLamports) / input.poolLpSupply
  return {
    calibrated: true,
    curVpQ64,
    claimableLp,
    claimStableAtoms,
    claimSolLamports,
  }
}

export interface AdaptiveDeadzoneSizingInput {
  live331Lamports: bigint
  minMidLamports: bigint
  tempRentBufferLamports?: bigint
  exactOptimalUsd: number
  minUsd: number
  maxUsd: number
  overrideUsd: number | null
  jupMidUsdPerSol: number
  execute: boolean
}

export interface AdaptiveDeadzoneSizingResult {
  safeMidBaseLamports: bigint
  rawHeadroomLamports: bigint
  safeMaxTradeLamports: bigint
  chosenTradeUsd: number
  chosenTradeSol: number
  chosenTradeLamports: bigint
  belowMinHeadroom: boolean
}

export function computeAdaptiveDeadzoneSizing(
  input: AdaptiveDeadzoneSizingInput,
): AdaptiveDeadzoneSizingResult {
  const tempRent = input.tempRentBufferLamports ?? DEADZONE_TEMP_RENT_BUFFER_LAM
  const safeMidBaseLamports =
    input.minMidLamports >= DEADZONE_SAFE_MID_BASE_LAM
      ? input.minMidLamports
      : DEADZONE_SAFE_MID_BASE_LAM
  const reserveFloor = safeMidBaseLamports + tempRent
  const rawHeadroomLamports =
    input.live331Lamports > reserveFloor ? input.live331Lamports - reserveFloor : 0n
  const safeMaxTradeLamports = (rawHeadroomLamports * DEADZONE_HEADROOM_UTIL_PCT) / 100n
  const belowMinHeadroom = input.execute && safeMaxTradeLamports < DEADZONE_MIN_SPENDABLE_LAM

  let desiredUsd: number
  if (input.overrideUsd !== null) {
    desiredUsd = input.overrideUsd
  } else if (input.exactOptimalUsd >= input.minUsd) {
    desiredUsd = Math.min(input.maxUsd, input.exactOptimalUsd)
  } else {
    desiredUsd = Math.max(1.0, input.exactOptimalUsd)
  }

  const safeJupMid = Number.isFinite(input.jupMidUsdPerSol) && input.jupMidUsdPerSol > 1 ? input.jupMidUsdPerSol : 70
  const maxSpendableUsd = (Number(safeMaxTradeLamports) / 1e9) * safeJupMid

  let chosenTradeUsd = desiredUsd
  if (input.execute && maxSpendableUsd < chosenTradeUsd) {
    chosenTradeUsd = maxSpendableUsd
  }
  const chosenTradeSol = chosenTradeUsd > 0 ? chosenTradeUsd / safeJupMid : 0
  const rawTradeLam = BigInt(Math.max(0, Math.floor(chosenTradeSol * 1e9)))
  const chosenTradeLamports = input.execute
    ? rawTradeLam > safeMaxTradeLamports
      ? safeMaxTradeLamports
      : rawTradeLam
    : rawTradeLam > 1_000_000n
      ? rawTradeLam
      : 1_000_000n

  return {
    safeMidBaseLamports,
    rawHeadroomLamports,
    safeMaxTradeLamports,
    chosenTradeUsd: (Number(chosenTradeLamports) / 1e9) * safeJupMid,
    chosenTradeSol: Number(chosenTradeLamports) / 1e9,
    chosenTradeLamports,
    belowMinHeadroom,
  }
}

export function computeSafePreClaimStableSweepAtoms(
  preExistingClaimStableAtoms: bigint,
  direction: 'BUY_SOL_ON_METEORA' | 'SELL_SOL_ON_METEORA',
): bigint {
  const cushion =
    direction === 'SELL_SOL_ON_METEORA'
      ? DEADZONE_SELL_PRECLAIM_STABLE_CUSHION_ATOMS
      : DEADZONE_BUY_PRECLAIM_STABLE_CUSHION_ATOMS
  if (preExistingClaimStableAtoms <= cushion) return 0n
  const keepNum = direction === 'SELL_SOL_ON_METEORA' ? 920n : 950n
  return ((preExistingClaimStableAtoms - cushion) * keepNum) / 1000n
}

export interface DeadzonePreSimFilterInput {
  execute: boolean
  loop: boolean
  chosenTradeLamports: bigint
  marginalArbGrossLamports: bigint
  preExistingClaimSolLamports: bigint
  sweptPreClaimStableAtoms: bigint
  jupMidUsdPerSol: number
  minProfitLamports: bigint
  estTxFeeLamports: bigint
}

export interface DeadzonePreSimFilterResult {
  skip: boolean
  estRealizableGrossLamports: bigint
  minRequiredGrossLamports: bigint
  reason: string
}

export function evaluateDeadzonePreSimFilter(
  input: DeadzonePreSimFilterInput,
): DeadzonePreSimFilterResult {
  const safeJupMid = Number.isFinite(input.jupMidUsdPerSol) && input.jupMidUsdPerSol > 1 ? input.jupMidUsdPerSol : 70
  const sweptStableSolLamports =
    input.sweptPreClaimStableAtoms > 0n
      ? BigInt(Math.floor((Number(input.sweptPreClaimStableAtoms) / 1e6 / safeJupMid) * 1e9))
      : 0n
  const estRealizableGrossLamports =
    input.marginalArbGrossLamports + input.preExistingClaimSolLamports + sweptStableSolLamports
  const feePlusProfit = input.minProfitLamports + input.estTxFeeLamports
  const minRequiredGrossLamports =
    feePlusProfit > DEADZONE_PRESIM_MIN_GROSS_LAM ? feePlusProfit : DEADZONE_PRESIM_MIN_GROSS_LAM

  if (!input.execute || !input.loop) {
    return {
      skip: false,
      estRealizableGrossLamports,
      minRequiredGrossLamports,
      reason: 'non_live_loop',
    }
  }
  if (input.chosenTradeLamports < DEADZONE_MIN_SPENDABLE_LAM) {
    return {
      skip: true,
      estRealizableGrossLamports,
      minRequiredGrossLamports,
      reason: 'trade_below_min_spendable',
    }
  }
  if (input.marginalArbGrossLamports <= 0n) {
    return {
      skip: true,
      estRealizableGrossLamports,
      minRequiredGrossLamports,
      reason: 'marginal_arb_non_positive',
    }
  }
  if (estRealizableGrossLamports < minRequiredGrossLamports) {
    return {
      skip: true,
      estRealizableGrossLamports,
      minRequiredGrossLamports,
      reason: 'realizable_gross_below_floor',
    }
  }
  return {
    skip: false,
    estRealizableGrossLamports,
    minRequiredGrossLamports,
    reason: 'ok',
  }
}
