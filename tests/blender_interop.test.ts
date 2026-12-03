import { describe, expect, it } from 'bun:test'
import {
  allocateDeployableEquity,
  binaryOptionNet4Quadrant,
  clmmBaseWeightBps,
  computeDeltaNeutralSplitBps,
  computeDeltaNeutralSplitWad,
  previewDeposit,
  previewMint,
  previewRedeem,
  previewWithdraw,
  simulateDeltaNeutralTorosolLp,
} from '../src/blender_interop_math'

// All 32 deterministic Lean 4.36.0 differential vectors from staccDOTsol/blender-vaults/formal/artifacts/math-vectors.json
const DELTA_NEUTRAL_VECTORS = [
  { leverage_bps: 10000, wb_bps: 10000, deployable: 1000000000, f_lp_bps: 5000, f_perp_bps: 5000, f_lp_wad: 500000000, f_perp_wad: 500000000, target_lp_equity: 500000000, target_perp_equity: 500000000 },
  { leverage_bps: 30000, wb_bps: 10000, deployable: 1000000000, f_lp_bps: 7500, f_perp_bps: 2500, f_lp_wad: 750000000, f_perp_wad: 250000000, target_lp_equity: 750000000, target_perp_equity: 250000000 },
  { leverage_bps: 10000, wb_bps: 5000, deployable: 1000000000, f_lp_bps: 6666, f_perp_bps: 3334, f_lp_wad: 666666666, f_perp_wad: 333333334, target_lp_equity: 666666666, target_perp_equity: 333333334 },
  { leverage_bps: 30000, wb_bps: 5000, deployable: 1000000000, f_lp_bps: 8571, f_perp_bps: 1429, f_lp_wad: 857142857, f_perp_wad: 142857143, target_lp_equity: 857142857, target_perp_equity: 142857143 },
  { leverage_bps: 50000, wb_bps: 5000, deployable: 2500000000, f_lp_bps: 9090, f_perp_bps: 910, f_lp_wad: 909090909, f_perp_wad: 90909091, target_lp_equity: 2272727272, target_perp_equity: 227272728 },
  { leverage_bps: 100000, wb_bps: 5000, deployable: 5000000000, f_lp_bps: 9523, f_perp_bps: 477, f_lp_wad: 952380952, f_perp_wad: 47619048, target_lp_equity: 4761904760, target_perp_equity: 238095240 },
  { leverage_bps: 200000, wb_bps: 7321, deployable: 1234567890, f_lp_bps: 9646, f_perp_bps: 354, f_lp_wad: 964687610, f_perp_wad: 35312390, target_lp_equity: 1190972347, target_perp_equity: 43595543 },
  { leverage_bps: 30000, wb_bps: 0, deployable: 1000000000, f_lp_bps: 10000, f_perp_bps: 0, f_lp_wad: 1000000000, f_perp_wad: 0, target_lp_equity: 1000000000, target_perp_equity: 0 },
  { leverage_bps: 15000, wb_bps: 3333, deployable: 999999999, f_lp_bps: 8181, f_perp_bps: 1819, f_lp_wad: 818196694, f_perp_wad: 181803306, target_lp_equity: 818196693, target_perp_equity: 181803306 },
  { leverage_bps: 1000000, wb_bps: 10000, deployable: 10000000000, f_lp_bps: 9900, f_perp_bps: 100, f_lp_wad: 990099009, f_perp_wad: 9900991, target_lp_equity: 9900990090, target_perp_equity: 99009910 },
] as const

const CLMM_BASE_WEIGHT_VECTORS = [
  { sqrt_x64: '1844674407370955161600', sqrt_lower_x64: '1844674407370955161600', sqrt_upper_x64: '2656331146614175432704', wb_bps: 10000 },
  { sqrt_x64: '2656331146614175432704', sqrt_lower_x64: '1844674407370955161600', sqrt_upper_x64: '2656331146614175432704', wb_bps: 0 },
  { sqrt_x64: '1475739525896764129280', sqrt_lower_x64: '1844674407370955161600', sqrt_upper_x64: '2656331146614175432704', wb_bps: 10000 },
  { sqrt_x64: '3689348814741910323200', sqrt_lower_x64: '1844674407370955161600', sqrt_upper_x64: '2656331146614175432704', wb_bps: 0 },
  { sqrt_x64: '2213609288845146193920', sqrt_lower_x64: '1844674407370955161600', sqrt_upper_x64: '2656331146614175432704', wb_bps: 5000 },
  { sqrt_x64: '2029141848108050677760', sqrt_lower_x64: '1844674407370955161600', sqrt_upper_x64: '2656331146614175432704', wb_bps: 7220 },
  { sqrt_x64: '2398076729582241710080', sqrt_lower_x64: '1844674407370955161600', sqrt_upper_x64: '2656331146614175432704', wb_bps: 2964 },
  { sqrt_x64: '1863121151444664713216', sqrt_lower_x64: '1844674407370955161600', sqrt_upper_x64: '2656331146614175432704', wb_bps: 9679 },
  { sqrt_x64: '2637884402540465881088', sqrt_lower_x64: '1844674407370955161600', sqrt_upper_x64: '2656331146614175432704', wb_bps: 225 },
] as const

const VAULT_SHARES_VECTORS = [
  { assets: 1000000, shares: 1000000000, total_assets: 0, total_shares: 0, preview_deposit: 1000000000, preview_redeem: 1000000, preview_withdraw: 1000000000, preview_mint: 1000000 },
  { assets: 1, shares: 1000, total_assets: 0, total_shares: 0, preview_deposit: 1000, preview_redeem: 1, preview_withdraw: 1000, preview_mint: 1 },
  { assets: 500000, shares: 500000000, total_assets: 1000000, total_shares: 1000000000, preview_deposit: 500000000, preview_redeem: 500000, preview_withdraw: 500000000, preview_mint: 500000 },
  { assets: 1000000, shares: 1000, total_assets: 1000000001, total_shares: 1000, preview_deposit: 1, preview_redeem: 500000001, preview_withdraw: 2, preview_mint: 500000001 },
  { assets: 1234567, shares: 777777, total_assets: 9876543, total_shares: 5555555555, preview_deposit: 694444006, preview_redeem: 1382, preview_withdraw: 694444007, preview_mint: 1383 },
  { assets: 0, shares: 0, total_assets: 5000000, total_shares: 2000000000, preview_deposit: 0, preview_redeem: 0, preview_withdraw: 0, preview_mint: 0 },
  { assets: 5000000, shares: 100000000, total_assets: 100, total_shares: 100000000, preview_deposit: 4950544554455, preview_redeem: 100, preview_withdraw: 4950544554456, preview_mint: 101 },
] as const

const BINARY_4QUAD_VECTORS = [
  { circulation: 100, unit_collateral: 1000000, buy_price: 600000, sell_price: 400000, size: 10, n_b: 15, n_s: 20, new_circulation: 90, new_escrow: 90000000 },
  { circulation: 100, unit_collateral: 1000000, buy_price: 600000, sell_price: 400000, size: 10, n_b: 2, n_s: 3, new_circulation: 105, new_escrow: 105000000 },
  { circulation: 100, unit_collateral: 1000000, buy_price: 600000, sell_price: 400000, size: 10, n_b: 6, n_s: 6, new_circulation: 98, new_escrow: 98000000 },
  { circulation: 100, unit_collateral: 1000000, buy_price: 350000, sell_price: 650000, size: 10, n_b: 12, n_s: 4, new_circulation: 96, new_escrow: 96000000 },
  { circulation: 100, unit_collateral: 1000000, buy_price: 750000, sell_price: 250000, size: 10, n_b: 3, n_s: 15, new_circulation: 97, new_escrow: 97000000 },
  { circulation: 50, unit_collateral: 1000000, buy_price: 500000, sell_price: 500000, size: 25, n_b: 0, n_s: 0, new_circulation: 75, new_escrow: 75000000 },
] as const

describe('BlenderVaults x toroSOL Interop Math (32/32 Lean 4.36 Differential Parity)', () => {
  it('matches all 10 deltaNeutralSplits Lean vectors bit-for-bit', () => {
    for (const v of DELTA_NEUTRAL_VECTORS) {
      const bps = computeDeltaNeutralSplitBps(v.leverage_bps, v.wb_bps)
      expect(bps.fLpBps).toBe(BigInt(v.f_lp_bps))
      expect(bps.fPerpBps).toBe(BigInt(v.f_perp_bps))
      const wad = computeDeltaNeutralSplitWad(v.leverage_bps, v.wb_bps)
      expect(wad.fLpWad).toBe(BigInt(v.f_lp_wad))
      expect(wad.fPerpWad).toBe(BigInt(v.f_perp_wad))
      const alloc = allocateDeployableEquity(BigInt(v.deployable), 0, v.leverage_bps, v.wb_bps)
      expect(alloc.targetLpEquity).toBe(BigInt(v.target_lp_equity))
      expect(alloc.targetPerpEquity).toBe(BigInt(v.target_perp_equity))
    }
  })

  it('matches all 9 clmmBaseWeights Q64.64 Lean vectors bit-for-bit', () => {
    for (const v of CLMM_BASE_WEIGHT_VECTORS) {
      const wb = clmmBaseWeightBps(BigInt(v.sqrt_x64), BigInt(v.sqrt_lower_x64), BigInt(v.sqrt_upper_x64))
      expect(wb).toBe(BigInt(v.wb_bps))
    }
  })

  it('matches all 7 ERC-4626 virtual-shares Lean vectors bit-for-bit', () => {
    for (const v of VAULT_SHARES_VECTORS) {
      expect(previewDeposit(BigInt(v.assets), BigInt(v.total_assets), BigInt(v.total_shares))).toBe(BigInt(v.preview_deposit))
      expect(previewRedeem(BigInt(v.shares), BigInt(v.total_assets), BigInt(v.total_shares))).toBe(BigInt(v.preview_redeem))
      expect(previewWithdraw(BigInt(v.assets), BigInt(v.total_assets), BigInt(v.total_shares))).toBe(BigInt(v.preview_withdraw))
      expect(previewMint(BigInt(v.shares), BigInt(v.total_assets), BigInt(v.total_shares))).toBe(BigInt(v.preview_mint))
    }
  })

  it('matches all 6 binaryOption4Quad Lean vectors bit-for-bit (incl. Case 2 n_b+n_s > n)', () => {
    for (const v of BINARY_4QUAD_VECTORS) {
      const res = binaryOptionNet4Quadrant(
        BigInt(v.size),
        BigInt(v.buy_price),
        BigInt(v.sell_price),
        BigInt(v.unit_collateral),
        BigInt(v.n_b),
        BigInt(v.n_s),
      )
      expect(BigInt(v.circulation) + res.circulationDelta).toBe(BigInt(v.new_circulation))
      expect(BigInt(v.circulation) * BigInt(v.unit_collateral) + res.escrowDelta).toBe(BigInt(v.new_escrow))
    }
  })

  it('simulates toroSOL Cash & Carry, CLMM DN, and Marginfi v2 HybridBorrowLpGamma (>100% LP) with T22 net delta', () => {
    const cc = simulateDeltaNeutralTorosolLp({ equityAmount: 10, leverage: 1, mode: 'cash_and_carry', torosolT22FeeBps: 200 })
    expect(cc.fLpPct).toBe(50)
    expect(cc.fPerpPct).toBe(50)
    expect(cc.t22InboundFeeCost).toBeGreaterThan(0)
    expect(cc.netDeltaBps).toBe(0)

    const hybrid = simulateDeltaNeutralTorosolLp({
      equityAmount: 10,
      leverage: 3,
      mode: 'marginfi_hybrid_gamma',
      marginfiBorrowBps: 4_000,
      torosolT22FeeBps: 100,
    })
    expect(hybrid.effectiveLpExposurePct).toBeGreaterThan(100)
    expect(hybrid.marginfiBorrowAmount).toBe(4)
    expect(hybrid.outOfRangeHedgeBudget).toBeGreaterThan(0)
    expect(hybrid.projectedNetAprPct).toBeGreaterThan(0)
    expect(hybrid.cluster).toBe('mainnet-beta')
    expect(hybrid.programs.blenderVaults).toBe('8gyrzcYivmXj4itFgTTbXbdnusVUQRQ6AyqhQvqo8XXQ')
    expect(hybrid.programs.blenderBinary).toBe('55U6wiXKCSjh8YzN1hmcaag2cEmRKW7NXGVpC15dKwen')
    expect(hybrid.programs.blenderVenue).toBe('9ENg28pf5XrzQb9syLZyb9VWmUT4widnNyR3aaCN43k7')
    expect(hybrid.mainnetAccounts.vault).toBe('DjZvjPiaZKgmfmgZoypAME6xJKPware2RTb1d62bxFon')
    expect(hybrid.mainnetAccounts.shortPool).toBe('GnsbrqxuWD2bgAow7DYxJAdnbEBFANmt2jjKBK7zWDJP')
    expect(hybrid.mainnetAccounts.venueMarket).toBe('FwX2X3iFyk41A6PwQAYnBfMCf313j4YbptgWWUbiyERi')
    expect(hybrid.mainnetAccounts.venueBank).toBe('DeNZ5P3ohEDJ4YjRKEMfTPYtDLVVF2BSyLrAYGQu3xuh')
    expect(hybrid.mainnetAccounts.binaryMarket).toBe('HnmDxSe9Bmn1cw6LkEhPa46w3avycMMVxjRVjLqCsdDJ')

    const neg = simulateDeltaNeutralTorosolLp({ equityAmount: 10, leverage: 2, fundingAprPct: -15 })
    expect(neg.regime).toBe('auto_flip_reverse_carry')
    expect(neg.componentsAprPct.perpFunding).toBeGreaterThan(0)
  })
})
