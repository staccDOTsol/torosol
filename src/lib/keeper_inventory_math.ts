export interface SolReplenishPolicyInput {
  solIsA: boolean
  epochFreshForWithdraw: boolean
  nowMs: number
  lastSolReplenishMs: number
  solReplenishCooldownMs: number
  nativeNowLam: bigint
  lpSolLam: bigint
  lpToroAtoms: bigint
  walletToroAtoms: bigint
  estMuletaSolAvailLam: bigint
  minWaveSolBidLam: bigint
  solReplenishTargetLam: bigint
  compactAskMinNativeLam: bigint
  maxResTokens: bigint
  totalLamports: bigint
  poolTokenSupply: bigint
  pulledSolLam?: bigint
}

export interface CapEmergencyRedeemInput {
  compactEmergency: boolean
  nativeNowLam: bigint
  pulledSolLam: bigint
  compactAskMinNativeLam: bigint
  totalLamports: bigint
  poolTokenSupply: bigint
  rawRedeemTokens: bigint
  maxResTokens: bigint
  capBufferLam?: bigint
}

export const REPLENISH_EMERGENCY_STRICT_MARGIN_LAM = 1_000_000n // strictly <= 0.399 SOL < 0.400 SOL Tier-1A floor

/**
 * Caps WithdrawSol pool tokens in compactEmergency mode so
 * nativeNow + redeemedSol + pulledSol stays strictly below compactAskMinNativeLam
 * across all NAV values and any LP SOL pulled during reposition.
 */
export function capEmergencyRedeemTokens(input: CapEmergencyRedeemInput): bigint {
  const capped = input.rawRedeemTokens < input.maxResTokens ? input.rawRedeemTokens : input.maxResTokens
  if (capped <= 0n || input.totalLamports <= 0n || input.poolTokenSupply <= 0n) return 0n
  if (!input.compactEmergency) return capped
  const marginLam = input.capBufferLam ?? REPLENISH_EMERGENCY_STRICT_MARGIN_LAM
  const strictMaxNativeLam =
    input.compactAskMinNativeLam > marginLam ? input.compactAskMinNativeLam - marginLam : 0n
  const alreadyNativeLam = input.nativeNowLam + (input.pulledSolLam > 0n ? input.pulledSolLam : 0n)
  const remainingSolLam = strictMaxNativeLam > alreadyNativeLam ? strictMaxNativeLam - alreadyNativeLam : 0n
  const maxRedeemByCap = (remainingSolLam * input.poolTokenSupply) / input.totalLamports
  return capped < maxRedeemByCap ? capped : maxRedeemByCap
}

export interface SolReplenishPolicyDecision {
  eligible: boolean
  compactEmergency: boolean
  targetSolLam: bigint
  minToroForReplenish: bigint
  minAskToro: bigint
  keepWalletToro: bigint
  walletExcessToro: bigint
  needToroTotal: bigint
  needFromLp: bigint
  maxFromLp: bigint
  wantFromLp: bigint
  reason: string
}

export const REPLENISH_KEEP_WALLET_TORO_ATOMS = 10_000_000n // 0.010 toroSOL
export const REPLENISH_MIN_STEP_TORO_ATOMS = 10_000_000n // 0.010 toroSOL (~0.0235 SOL, >4000x tx fee)
export const REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS = 120_000_000n // 0.120 toroSOL (disjoint from Tier-1A < 0.120)
export const REPLENISH_EMERGENCY_ASK_MIN_TORO_ATOMS = 40_000_000n // 0.040 toroSOL (matches watchdog ask floor; L=49.5B, 25t ask span at 0.08 SOL bid; post-native capped <= 0.37 SOL)
export const REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM = 30_000_000n // keep compact emergency post-native <= 0.370 SOL (< 0.400 Tier-1A floor)
export const ANTI_PINGPONG_CROSS_COOLDOWN_MS = 120_000 // 120s cooldown between WithdrawSol replenish and DepositSol ask-restock

export function computeSolReplenishPolicy(input: SolReplenishPolicyInput): SolReplenishPolicyDecision {
  const availToroInventory = input.lpToroAtoms + input.walletToroAtoms
  const keepWalletToro = REPLENISH_KEEP_WALLET_TORO_ATOMS
  const walletExcessToro =
    input.walletToroAtoms > keepWalletToro ? input.walletToroAtoms - keepWalletToro : 0n

  const criticallyStarved = input.estMuletaSolAvailLam < input.minWaveSolBidLam * 3n
  const moderatelyTight = input.estMuletaSolAvailLam < input.minWaveSolBidLam * 6n
  const solInventoryTight =
    input.estMuletaSolAvailLam < 220_000_000n ||
    (input.nativeNowLam < 450_000_000n && input.lpSolLam < 150_000_000n)

  // Compact emergency mode: SOL is critically starved (< 3x MIN_WAVE_SOL_BID), native < 0.30 SOL,
  // and Flagship LP ask is compact (< 0.14 toroSOL). Cap post-redeem native strictly below Tier-1A
  // DepositSol floor (<= 0.370 SOL < 0.400 SOL) so ask-restock can never ping-pong back.
  const compactEmergency =
    criticallyStarved &&
    input.nativeNowLam < 300_000_000n &&
    input.lpToroAtoms < 140_000_000n

  const emergencyTargetCap =
    input.compactAskMinNativeLam > REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM
      ? input.compactAskMinNativeLam - REPLENISH_EMERGENCY_NATIVE_CAP_BUFFER_LAM
      : input.solReplenishTargetLam
  const targetSolLam =
    compactEmergency && emergencyTargetCap < input.solReplenishTargetLam
      ? emergencyTargetCap
      : input.solReplenishTargetLam

  const pct35Ask = (input.lpToroAtoms * 35n) / 100n
  const minAskToro =
    input.lpToroAtoms >= 700_000_000n
      ? 500_000_000n
      : input.lpToroAtoms >= 300_000_000n
        ? pct35Ask > REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS
          ? pct35Ask
          : REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS
        : compactEmergency
          ? REPLENISH_EMERGENCY_ASK_MIN_TORO_ATOMS
          : REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS

  const minToroForReplenish = compactEmergency
    ? 55_000_000n
    : criticallyStarved
      ? 135_000_000n
      : moderatelyTight
        ? 150_000_000n
        : 250_000_000n

  const walletOnlyRelief =
    criticallyStarved &&
    input.nativeNowLam < input.compactAskMinNativeLam &&
    walletExcessToro >= REPLENISH_MIN_STEP_TORO_ATOMS &&
    availToroInventory >= 50_000_000n

  const baseFail = (reason: string): SolReplenishPolicyDecision => ({
    eligible: false,
    compactEmergency,
    targetSolLam,
    minToroForReplenish,
    minAskToro,
    keepWalletToro,
    walletExcessToro,
    needToroTotal: 0n,
    needFromLp: 0n,
    maxFromLp: 0n,
    wantFromLp: 0n,
    reason,
  })

  if (!input.solIsA) return baseFail('sol_not_token_a')
  if (!input.epochFreshForWithdraw) return baseFail('epoch_stale')
  if (input.nowMs - input.lastSolReplenishMs < input.solReplenishCooldownMs) return baseFail('cooldown')
  if (input.nativeNowLam + 50_000_000n >= targetSolLam) return baseFail('native_above_target')
  if (!solInventoryTight) return baseFail('sol_not_tight')
  if (availToroInventory < minToroForReplenish && !walletOnlyRelief) return baseFail('toro_inventory_below_min')
  if (input.maxResTokens < REPLENISH_MIN_STEP_TORO_ATOMS) return baseFail('reserve_stake_cap_too_low')
  if (input.totalLamports <= 0n || input.poolTokenSupply <= 0n) return baseFail('invalid_pool_nav')

  const pulledSolLam = input.pulledSolLam && input.pulledSolLam > 0n ? input.pulledSolLam : 0n
  const effNativeLam = input.nativeNowLam + (compactEmergency ? pulledSolLam : 0n)
  const needSolLam = targetSolLam > effNativeLam ? targetSolLam - effNativeLam : 0n
  const rawNeedToro = (needSolLam * input.poolTokenSupply) / input.totalLamports + 2_000_000n
  const needToroTotal = compactEmergency
    ? capEmergencyRedeemTokens({
        compactEmergency: true,
        nativeNowLam: input.nativeNowLam,
        pulledSolLam,
        compactAskMinNativeLam: input.compactAskMinNativeLam,
        totalLamports: input.totalLamports,
        poolTokenSupply: input.poolTokenSupply,
        rawRedeemTokens: rawNeedToro,
        maxResTokens: input.maxResTokens,
      })
    : rawNeedToro
  const needFromLp = needToroTotal > walletExcessToro ? needToroTotal - walletExcessToro : 0n
  const maxFromLp = input.lpToroAtoms > minAskToro ? input.lpToroAtoms - minAskToro : 0n
  const wantFromLp = needFromLp < maxFromLp ? needFromLp : maxFromLp

  const canRunWalletOnly =
    (needFromLp === 0n || wantFromLp < REPLENISH_MIN_STEP_TORO_ATOMS) &&
    walletExcessToro >= REPLENISH_MIN_STEP_TORO_ATOMS
  const canRunLpAndWallet = wantFromLp >= REPLENISH_MIN_STEP_TORO_ATOMS

  if (!canRunWalletOnly && !canRunLpAndWallet) {
    return {
      eligible: false,
      compactEmergency,
      targetSolLam,
      minToroForReplenish,
      minAskToro,
      keepWalletToro,
      walletExcessToro,
      needToroTotal,
      needFromLp,
      maxFromLp,
      wantFromLp,
      reason: 'rebalance_step_below_min',
    }
  }

  return {
    eligible: true,
    compactEmergency,
    targetSolLam,
    minToroForReplenish,
    minAskToro,
    keepWalletToro,
    walletExcessToro,
    needToroTotal,
    needFromLp,
    maxFromLp,
    wantFromLp,
    reason: canRunWalletOnly ? 'wallet_only' : compactEmergency ? 'compact_emergency_lp' : 'lp_and_wallet',
  }
}

export interface CompactAskRestockPolicyInput {
  solIsA: boolean
  epochFreshForWithdraw: boolean
  nowMs: number
  lastCompactAskRestockMs: number
  lastSolReplenishMs: number
  compactAskCooldownMs: number
  crossCooldownMs?: number
  nativeNowLam: bigint
  compactAskMinNativeLam: bigint
  availToroInventoryAtoms: bigint
  compactAskMinToroAtoms: bigint
  totalLamports: bigint
  poolTokenSupply: bigint
}

export function shouldRunCompactAskRestock(input: CompactAskRestockPolicyInput): {
  eligible: boolean
  reason: string
} {
  const crossCooldownMs = input.crossCooldownMs ?? ANTI_PINGPONG_CROSS_COOLDOWN_MS
  if (!input.solIsA) return { eligible: false, reason: 'sol_not_token_a' }
  if (!input.epochFreshForWithdraw) return { eligible: false, reason: 'epoch_stale' }
  if (input.nowMs - input.lastCompactAskRestockMs < input.compactAskCooldownMs) {
    return { eligible: false, reason: 'ask_restock_cooldown' }
  }
  if (input.nowMs - input.lastSolReplenishMs < crossCooldownMs) {
    return { eligible: false, reason: 'anti_pingpong_cross_cooldown' }
  }
  if (input.nativeNowLam < input.compactAskMinNativeLam) {
    return { eligible: false, reason: 'native_below_min' }
  }
  if (input.availToroInventoryAtoms >= input.compactAskMinToroAtoms) {
    return { eligible: false, reason: 'ask_inventory_sufficient' }
  }
  if (input.totalLamports <= 0n || input.poolTokenSupply <= 0n) {
    return { eligible: false, reason: 'invalid_pool_nav' }
  }
  return { eligible: true, reason: 'ask_dry_with_liquid_sol' }
}
