import { describe, expect, test } from 'bun:test'
import {
  ANTI_PINGPONG_CROSS_COOLDOWN_MS,
  computeSolReplenishPolicy,
  REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS,
  shouldRunCompactAskRestock,
} from '../src/lib/keeper_inventory_math'

const NAV_TOTAL_LAM = 23_309_694_560n // 23.3097 SOL
const NAV_SUPPLY = 10_000_000_000n // 10.0 toroSOL -> NAV = 2.330969 SOL
const BASE_NOW = 1_796_161_500_000

describe('keeper_inventory_math (anti-deadlock & zero ping-pong)', () => {
  test('unblocks the exact 2026-12-01 21:21 UTC deadlock (availToro=0.1786 < 0.18, availSol=0.0151)', () => {
    const res = computeSolReplenishPolicy({
      solIsA: true,
      epochFreshForWithdraw: true,
      nowMs: BASE_NOW,
      lastSolReplenishMs: BASE_NOW - 600_000,
      solReplenishCooldownMs: 45_000,
      nativeNowLam: 252_100_000n,
      lpSolLam: 15_100_000n,
      lpToroAtoms: 140_700_000n,
      walletToroAtoms: 37_900_000n,
      estMuletaSolAvailLam: 15_200_000n,
      minWaveSolBidLam: 10_000_000n,
      solReplenishTargetLam: 650_000_000n,
      compactAskMinNativeLam: 400_000_000n,
      maxResTokens: 7_250_000_000n,
      totalLamports: NAV_TOTAL_LAM,
      poolTokenSupply: NAV_SUPPLY,
    })

    expect(res.eligible).toBe(true)
    expect(res.compactEmergency).toBe(false)
    expect(res.minAskToro).toBe(REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS)
    expect(res.walletExcessToro).toBe(27_900_000n)
    expect(res.wantFromLp).toBe(20_700_000n)

    // Verify post-replenish state NEVER triggers Tier-1A DepositSol ping-pong!
    const redeemedToro = res.wantFromLp + res.walletExcessToro // 0.0486 toroSOL
    const redeemedSol = (redeemedToro * NAV_TOTAL_LAM) / NAV_SUPPLY // ~0.1133 SOL
    const postNative = 252_100_000n + redeemedSol
    const postAvailToro = 140_700_000n - res.wantFromLp + 10_000_000n // 0.1300 toroSOL
    expect(postNative).toBeGreaterThan(350_000_000n)
    expect(postNative).toBeLessThan(400_000_000n)
    expect(postAvailToro).toBeGreaterThanOrEqual(REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS)

    const tier1a = shouldRunCompactAskRestock({
      solIsA: true,
      epochFreshForWithdraw: true,
      nowMs: BASE_NOW + 4_000,
      lastCompactAskRestockMs: BASE_NOW - 600_000,
      lastSolReplenishMs: BASE_NOW,
      compactAskCooldownMs: 45_000,
      nativeNowLam: postNative,
      compactAskMinNativeLam: 400_000_000n,
      availToroInventoryAtoms: postAvailToro,
      compactAskMinToroAtoms: REPLENISH_COMPACT_ASK_MIN_TORO_ATOMS,
      totalLamports: NAV_TOTAL_LAM,
      poolTokenSupply: NAV_SUPPLY,
    })
    expect(tier1a.eligible).toBe(false)
  })

  test('even after deep replenish pushes native > 0.40 SOL, post-replenish ask >= 0.130 prevents Tier-1A ping-pong forever', () => {
    const res = computeSolReplenishPolicy({
      solIsA: true,
      epochFreshForWithdraw: true,
      nowMs: BASE_NOW,
      lastSolReplenishMs: BASE_NOW - 600_000,
      solReplenishCooldownMs: 45_000,
      nativeNowLam: 252_000_000n,
      lpSolLam: 12_000_000n,
      lpToroAtoms: 240_000_000n,
      walletToroAtoms: 10_000_000n,
      estMuletaSolAvailLam: 12_000_000n,
      minWaveSolBidLam: 10_000_000n,
      solReplenishTargetLam: 650_000_000n,
      compactAskMinNativeLam: 400_000_000n,
      maxResTokens: 7_250_000_000n,
      totalLamports: NAV_TOTAL_LAM,
      poolTokenSupply: NAV_SUPPLY,
    })

    expect(res.eligible).toBe(true)
    expect(res.minAskToro).toBe(120_000_000n)
    const postLpToro = 240_000_000n - res.wantFromLp
    const postAvailToro = postLpToro + 10_000_000n
    expect(postLpToro).toBeGreaterThanOrEqual(120_000_000n)
    expect(postAvailToro).toBeGreaterThanOrEqual(130_000_000n)

    // Even AFTER the 120s cross-cooldown expires, Tier-1A stays disabled because availToro >= 0.120!
    const tier1aAfterCooldown = shouldRunCompactAskRestock({
      solIsA: true,
      epochFreshForWithdraw: true,
      nowMs: BASE_NOW + ANTI_PINGPONG_CROSS_COOLDOWN_MS + 10_000,
      lastCompactAskRestockMs: 0,
      lastSolReplenishMs: BASE_NOW,
      compactAskCooldownMs: 45_000,
      nativeNowLam: 530_000_000n,
      compactAskMinNativeLam: 400_000_000n,
      availToroInventoryAtoms: postAvailToro,
      compactAskMinToroAtoms: 120_000_000n,
      totalLamports: NAV_TOTAL_LAM,
      poolTokenSupply: NAV_SUPPLY,
    })
    expect(tier1aAfterCooldown.eligible).toBe(false)
    expect(tier1aAfterCooldown.reason).toBe('ask_inventory_sufficient')
  })

  test('compact emergency mode unblocks lpToro=0.0949 & 0.060 while capping postNative <= 0.370 < 0.400', () => {
    const res = computeSolReplenishPolicy({
      solIsA: true,
      epochFreshForWithdraw: true,
      nowMs: BASE_NOW,
      lastSolReplenishMs: 0,
      solReplenishCooldownMs: 45_000,
      nativeNowLam: 253_000_000n,
      lpSolLam: 15_500_000n,
      lpToroAtoms: 94_900_000n,
      walletToroAtoms: 10_000_000n,
      estMuletaSolAvailLam: 15_500_000n,
      minWaveSolBidLam: 10_000_000n,
      solReplenishTargetLam: 650_000_000n,
      compactAskMinNativeLam: 400_000_000n,
      maxResTokens: 7_250_000_000n,
      totalLamports: NAV_TOTAL_LAM,
      poolTokenSupply: NAV_SUPPLY,
    })

    expect(res.eligible).toBe(true)
    expect(res.compactEmergency).toBe(true)
    expect(res.minAskToro).toBe(40_000_000n)
    expect(res.targetSolLam).toBe(370_000_000n)
    expect(res.wantFromLp).toBeGreaterThanOrEqual(50_000_000n)

    const redeemedSol = (res.wantFromLp * NAV_TOTAL_LAM) / NAV_SUPPLY
    const postNative = 253_000_000n + redeemedSol
    expect(postNative).toBeLessThan(400_000_000n)

    const deeper = computeSolReplenishPolicy({
      solIsA: true,
      epochFreshForWithdraw: true,
      nowMs: BASE_NOW,
      lastSolReplenishMs: 0,
      solReplenishCooldownMs: 45_000,
      nativeNowLam: 253_000_000n,
      lpSolLam: 14_000_000n,
      lpToroAtoms: 60_000_000n,
      walletToroAtoms: 10_000_000n,
      estMuletaSolAvailLam: 14_000_000n,
      minWaveSolBidLam: 10_000_000n,
      solReplenishTargetLam: 650_000_000n,
      compactAskMinNativeLam: 400_000_000n,
      maxResTokens: 7_250_000_000n,
      totalLamports: NAV_TOTAL_LAM,
      poolTokenSupply: NAV_SUPPLY,
    })
    expect(deeper.eligible).toBe(true)
    expect(deeper.wantFromLp).toBe(20_000_000n)

    const tier1aAfterCooldown = shouldRunCompactAskRestock({
      solIsA: true,
      epochFreshForWithdraw: true,
      nowMs: BASE_NOW + ANTI_PINGPONG_CROSS_COOLDOWN_MS + 10_000,
      lastCompactAskRestockMs: 0,
      lastSolReplenishMs: BASE_NOW,
      compactAskCooldownMs: 45_000,
      nativeNowLam: postNative,
      compactAskMinNativeLam: 400_000_000n,
      availToroInventoryAtoms: 50_000_000n,
      compactAskMinToroAtoms: 120_000_000n,
      totalLamports: NAV_TOTAL_LAM,
      poolTokenSupply: NAV_SUPPLY,
    })
    expect(tier1aAfterCooldown.eligible).toBe(false)
    expect(tier1aAfterCooldown.reason).toBe('native_below_min')
  })

  test('wallet-only relief works with zero LP touch when wallet holds excess toroSOL and LP is at floor', () => {
    const res = computeSolReplenishPolicy({
      solIsA: true,
      epochFreshForWithdraw: true,
      nowMs: BASE_NOW,
      lastSolReplenishMs: 0,
      solReplenishCooldownMs: 45_000,
      nativeNowLam: 252_000_000n,
      lpSolLam: 12_000_000n,
      lpToroAtoms: 40_000_000n,
      walletToroAtoms: 30_000_000n,
      estMuletaSolAvailLam: 12_000_000n,
      minWaveSolBidLam: 10_000_000n,
      solReplenishTargetLam: 650_000_000n,
      compactAskMinNativeLam: 400_000_000n,
      maxResTokens: 7_250_000_000n,
      totalLamports: NAV_TOTAL_LAM,
      poolTokenSupply: NAV_SUPPLY,
    })

    expect(res.eligible).toBe(true)
    expect(res.reason).toBe('wallet_only')
    expect(res.wantFromLp).toBe(0n)
    expect(res.walletExcessToro).toBe(20_000_000n)
  })

  test('Tier-1A legitimately fires when organic buys drain ask < 0.12 and native >= 0.40 after cross-cooldown', () => {
    const blockedByCross = shouldRunCompactAskRestock({
      solIsA: true,
      epochFreshForWithdraw: true,
      nowMs: BASE_NOW + 30_000,
      lastCompactAskRestockMs: 0,
      lastSolReplenishMs: BASE_NOW,
      compactAskCooldownMs: 45_000,
      nativeNowLam: 480_000_000n,
      compactAskMinNativeLam: 400_000_000n,
      availToroInventoryAtoms: 95_000_000n,
      compactAskMinToroAtoms: 120_000_000n,
      totalLamports: NAV_TOTAL_LAM,
      poolTokenSupply: NAV_SUPPLY,
    })
    expect(blockedByCross.eligible).toBe(false)
    expect(blockedByCross.reason).toBe('anti_pingpong_cross_cooldown')

    const allowed = shouldRunCompactAskRestock({
      solIsA: true,
      epochFreshForWithdraw: true,
      nowMs: BASE_NOW + ANTI_PINGPONG_CROSS_COOLDOWN_MS + 1_000,
      lastCompactAskRestockMs: 0,
      lastSolReplenishMs: BASE_NOW,
      compactAskCooldownMs: 45_000,
      nativeNowLam: 480_000_000n,
      compactAskMinNativeLam: 400_000_000n,
      availToroInventoryAtoms: 95_000_000n,
      compactAskMinToroAtoms: 120_000_000n,
      totalLamports: NAV_TOTAL_LAM,
      poolTokenSupply: NAV_SUPPLY,
    })
    expect(allowed.eligible).toBe(true)
  })
})
