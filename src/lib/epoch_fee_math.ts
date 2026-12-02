/**
 * Pure, side-effect-free Epoch Rollover Fee Math helpers shared by:
 *   - src/03_keeper_service.ts (Flagship dynamic band bounds & surge fee-surf thresholds)
 *   - src/lib_protocol_dials.ts (AggroPreset Graph Bridge dynamic trigger scaling)
 *   - src/08_fleet_inducer.ts (Side-rig clearing bps, bandit eligibility, surge/detonator thresholds, cached fee lookup)
 *   - tests/epoch1103_rollover.test.ts (unit verification across 200bp / 300bp / 150bp / double-T22)
 *
 * Design invariant (#974/#975):
 *   At Epoch 1102 (t22Bps = 200), every threshold preserves exact behavioral equivalence
 *   with live production constants, while dynamically adapting when Epoch 1103 rolls
 *   toroSOL 200 -> 300 bps and toroUSDC / toro2USDC / toroLST-ARpP -> 150 bps (Epoch 1104 stacc -> 150 bps).
 */

export type KeeperBandMode = 'tight-max-L' | 'wide-organic'

export interface KeeperBandBounds {
  bandLowMult: number
  bandHighMult: number
  bandMode: KeeperBandMode
  breakEvenMult: number
}

function roundTo(n: number, dp: number): number {
  const f = 10 ** dp
  return Math.round(n * f) / f
}

/**
 * Validate & clamp Token-2022 transfer fee bps to a safe finite domain [0, 9900].
 * Defaults to 200bp ONLY when an explicit non-finite value is supplied.
 */
export function sanitizeTransferFeeBps(t22Bps: number, fallback = 200): number {
  if (!Number.isFinite(t22Bps)) return fallback
  return Math.max(0, Math.min(9900, t22Bps))
}

/**
 * Exact mint-arb break-even multiplier for a Token-2022 transfer fee in basis points:
 *   be = 1 / (1 - t22Bps / 10_000)
 * Examples:
 *   - 200 bp -> 1.020408163...
 *   - 300 bp -> 1.030927835...
 *   - 375 bp -> 1.038961039...
 *   - 450 bp -> 1.047120419...
 *   - 500 bp -> 1.052631579...
 *   - 150 bp -> 1.015228426...
 */
export function computeT22BreakEvenMult(t22Bps: number): number {
  const safeBps = sanitizeTransferFeeBps(t22Bps)
  return 1 / (1 - safeBps / 10_000)
}

/**
 * Exact multiplicative multi-leg T22 break-even excess in basis points:
 *   (prod_i (1 / (1 - tau_i / 10_000)) - 1) * 10_000.
 * Prevents the 13..80 bp Epoch 1104 (375..500 bp) linear undershoot bug where `sum(tau_i)`
 * falls strictly below true multiplicative break-even and triggers false 2bp detonations.
 */
export function computeMultiLegT22BreakEvenBps(tausBps: readonly number[]): number {
  let mult = 1
  for (const raw of tausBps) {
    const safe = sanitizeTransferFeeBps(raw, 0)
    if (safe > 0) {
      mult /= 1 - safe / 10_000
    }
  }
  return roundTo((mult - 1) * 10_000, 2)
}

/**
 * Dynamic Flagship LP band bounds anchored strictly above live T22 mint-arb break-even:
 *   Tight (calm cruise max-L): [be * 1.0028, be * 1.0080]
 *   Wide  (organic turbo):     [be * 1.0020, be * 1.0128]
 *
 * At 200 bp: Tight [1.023265, 1.028571] (~[1.0233, 1.0285]), Wide [1.022449, 1.033469] (~[1.0225, 1.0335]).
 * At 300 bp: Tight [1.033814, 1.039175] (strictly > 1.030928 break-even), Wide [1.032990, 1.044124].
 * At 150 bp: Tight [1.018071, 1.023350], Wide [1.017259, 1.028223].
 */
export function computeKeeperBandBounds(args: {
  organicTurboActive: boolean
  t22Bps: number
  lowOverride?: number | null
  highOverride?: number | null
}): KeeperBandBounds {
  const breakEvenMult = computeT22BreakEvenMult(args.t22Bps)
  const bandMode: KeeperBandMode = args.organicTurboActive ? 'wide-organic' : 'tight-max-L'
  const defaultLow = roundTo(breakEvenMult * (args.organicTurboActive ? 1.002 : 1.0028), 6)
  const defaultHigh = roundTo(breakEvenMult * (args.organicTurboActive ? 1.0128 : 1.008), 6)
  return {
    bandLowMult: args.lowOverride ?? defaultLow,
    bandHighMult: args.highOverride ?? defaultHigh,
    bandMode,
    breakEvenMult: roundTo(breakEvenMult, 6),
  }
}

/**
 * Dynamic Flagship fee-surf surge thresholds (in % premium above NAV), shifted by live T22 break-even
 * relative to the 200bp baseline so resting spot inside Tight [be*1.0028, be*1.0080] stays at normal 30bp
 * across Epoch 1102 (200bp), Epoch 1103 (300bp), and 150bp regimes.
 *
 * At 200 bp: exact { dipInvitePct: -1.2, chasePct: 2.55, midPct: 3.4, highPct: 6.0 }.
 * At 300 bp: { dipInvitePct: -1.2, chasePct: 3.602, midPct: 4.452, highPct: 7.052 }.
 * At 150 bp: { dipInvitePct: -1.2, chasePct: 2.032, midPct: 2.882, highPct: 5.482 }.
 */
export function computeKeeperSurgeThresholdsPct(t22Bps: number): {
  dipInvitePct: number
  chasePct: number
  midPct: number
  highPct: number
} {
  const beBase = computeT22BreakEvenMult(200)
  const beLive = computeT22BreakEvenMult(t22Bps)
  const shiftPct = (beLive - beBase) * 100
  return {
    dipInvitePct: -1.2,
    chasePct: roundTo(2.55 + shiftPct, 4),
    midPct: roundTo(3.4 + shiftPct, 4),
    highPct: roundTo(6.0 + shiftPct, 4),
  }
}

/**
 * Side-rig double-burn cross-pool and single-burn Sanctum redeem clearing thresholds in bps.
 * Uses exact multiplicative T22 break-even (`computeMultiLegT22BreakEvenBps`) so Epoch 1104
 * fees (375 / 386 / 450 / 500 bp) never fire below true arbitrage break-even.
 */
export function computeSideRigClearingBps(args: {
  toroT22Bps: number
  quoteT22Bps?: number
  flagshipFeeBp: number
  quoteLegFeeBp: number
  detonFeeBp: number
  adaptMarginBp: number
}): { otherLegFeeBp: number; crossClearingBp: number; navClearingBp: number } {
  const toroTau = sanitizeTransferFeeBps(args.toroT22Bps)
  const quoteTau = sanitizeTransferFeeBps(args.quoteT22Bps ?? 0, 0)
  const flagshipBeBp = computeMultiLegT22BreakEvenBps([toroTau])
  const crossT22BeBp = computeMultiLegT22BreakEvenBps([toroTau, toroTau, quoteTau])
  const singleT22BeBp = computeMultiLegT22BreakEvenBps([toroTau, quoteTau])
  // Double-burn cross-pool path: exact multiplicative T22 break-even + flagship AMM fee + quote leg fee + adaptMarginBp
  const otherLegFeeBp = roundTo(flagshipBeBp + Math.max(0, args.flagshipFeeBp) + args.quoteLegFeeBp, 1)
  const crossClearingBp = roundTo(
    crossT22BeBp + Math.max(0, args.flagshipFeeBp) + args.quoteLegFeeBp + args.adaptMarginBp,
    1,
  )
  // Single-burn Sanctum redeem path: -(exact multiplicative single-leg T22 break-even + quoteLegFeeBp + detonFeeBp + adaptMarginBp)
  const navClearingBp = roundTo(-(singleT22BeBp + args.quoteLegFeeBp + args.detonFeeBp + args.adaptMarginBp), 1)
  return { otherLegFeeBp, crossClearingBp, navClearingBp }
}

/**
 * Bandit pool eligibility guard against extreme meme-tax tokens (>500bp),
 * while ensuring toroSOL (up to 500bp cap) and protocol mint pairs
 * are NEVER erroneously excluded from bandit optimization.
 */
export function isBanditTransferFeeEligible(args: {
  transferFeeBps: number
  isProtocolMintPair?: boolean
}): boolean {
  if (args.isProtocolMintPair) return true
  return args.transferFeeBps <= 500
}

/**
 * Dynamic Tier-2 cascade detonator, Tier-0 funnel surge, Core positive surge, and radar thresholds,
 * anchored to exact single-leg multiplicative break-even `computeMultiLegT22BreakEvenBps([toroT22Bps])`.
 */
export function computeFleetSurgeThresholdsBps(toroT22Bps: number): {
  tier2DetonateBp: number
  flagshipRadarBp: number
  tier0UpperClearBp: number
  tier0SurgeBaseBp: number
  tier0SurgeTriggerBp: number
  tier0SurgeRestoreBp: number
  coreSurgeTriggerBp: number
  coreSurgeRestoreBp: number
} {
  const tau = sanitizeTransferFeeBps(toroT22Bps)
  const be1 = computeMultiLegT22BreakEvenBps([tau])
  return {
    tier2DetonateBp: roundTo(be1 + 100, 1),
    flagshipRadarBp: roundTo(be1 + 35, 1),
    tier0UpperClearBp: roundTo(be1 + 6, 1),
    tier0SurgeBaseBp: roundTo(be1 + 10, 1),
    tier0SurgeTriggerBp: roundTo(be1 + 60, 1),
    tier0SurgeRestoreBp: roundTo(be1 + 45, 1),
    coreSurgeTriggerBp: roundTo(be1 + 80, 1),
    coreSurgeRestoreBp: roundTo(be1 + 50, 1),
  }
}

/**
 * Dynamic Graph-Bridge flash-detonator thresholds for any AggroPreset using exact multiplicative break-even:
 *   - trigBp      = be([toroT22Bps, quoteT22Bps]) + marginBp
 *   - crossTrigBp = be([toroT22Bps, toroT22Bps, quoteT22Bps]) + crossMarginBp
 *   - clearTrigBp = max(0, trigBp - 30)
 *   - clearCrossBp = max(0, crossTrigBp - 45)
 */
export function computeGraphBridgeTriggerBps(args: {
  toroT22Bps: number
  quoteT22Bps?: number
  triggerMarginBp: number
  crossMarginBp: number
}): {
  trigBp: number
  crossTrigBp: number
  clearTrigBp: number
  clearCrossBp: number
} {
  const toroTau = sanitizeTransferFeeBps(args.toroT22Bps)
  const quoteTau = sanitizeTransferFeeBps(args.quoteT22Bps ?? 0, 0)
  const beSingle = computeMultiLegT22BreakEvenBps([toroTau, quoteTau])
  const beCross = computeMultiLegT22BreakEvenBps([toroTau, toroTau, quoteTau])
  const trigBp = roundTo(beSingle + args.triggerMarginBp, 1)
  const crossTrigBp = roundTo(beCross + args.crossMarginBp, 1)
  const clearTrigBp = roundTo(Math.max(0, trigBp - 30), 1)
  const clearCrossBp = roundTo(Math.max(0, crossTrigBp - 45), 1)
  return { trigBp, crossTrigBp, clearTrigBp, clearCrossBp }
}

/**
 * Lookup last-known live epoch-aware transferFeeBps from primary protocol cache and secondary mint metadata cache,
 * retaining the last-known on-chain value across transient RPC 429 failures instead of silently reverting to 200bp.
 * Returns null only when neither cache has ever resolved the mint.
 */
export function lookupCachedTransferFeeBps(
  mint: string,
  protocolT22BpsByMint: ReadonlyMap<string, number>,
  mintMetaByMint?: ReadonlyMap<string, { transferFeeBps?: number | null }>,
): number | null {
  const direct = protocolT22BpsByMint.get(mint)
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct
  const metaVal = mintMetaByMint?.get(mint)?.transferFeeBps
  if (typeof metaVal === 'number' && Number.isFinite(metaVal)) return metaVal
  return null
}

/**
 * Decode Token-2022 TransferFeeConfig extension body (>= 108 bytes) for a given Solana epoch,
 * returning both the epoch-active rate and the scheduled newer rate + epoch.
 */
export function decodeTransferFeeBodyForEpoch(
  body: Uint8Array,
  currentEpoch: number,
): { activeFeeBps: number; olderFeeBps: number; scheduledFeeBps: number; newerEpoch: bigint } {
  const buf = Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  if (buf.length < 108) {
    throw new Error(`Invalid TransferFeeConfig body length ${buf.length} < 108`)
  }
  const olderFeeBps = buf.readUInt16LE(88)
  const newerEpoch = buf.readBigUInt64LE(90)
  const scheduledFeeBps = buf.readUInt16LE(106)
  const activeFeeBps = BigInt(currentEpoch) >= newerEpoch ? scheduledFeeBps : olderFeeBps
  return { activeFeeBps, olderFeeBps, scheduledFeeBps, newerEpoch }
}
