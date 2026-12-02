import { describe, expect, test } from 'bun:test'
import { Connection, PublicKey } from '@solana/web3.js'
import fs from 'node:fs'
import path from 'node:path'
import {
  computeFleetSurgeThresholdsBps,
  computeGraphBridgeTriggerBps,
  computeKeeperBandBounds,
  computeKeeperSurgeThresholdsPct,
  computeMultiLegT22BreakEvenBps,
  computeSideRigClearingBps,
  computeT22BreakEvenMult,
  decodeTransferFeeBodyForEpoch,
  isBanditTransferFeeEligible,
  lookupCachedTransferFeeBps,
} from '../src/lib/epoch_fee_math'
import {
  AGGRO_PRESET_PROFILES,
  computeBridgeTriggerBpsForPreset,
  computeFlagshipBandDial,
} from '../src/lib_protocol_dials'
import { requireLiveMintTransferFeeBps } from '../src/lib/auto_kingmaker_seeder'

const TOROSOL_MINT = 'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt'
const STACC_MINT = '8DBGSYB2m2Q6o6C3a2fM3d3uP9m2b8f5c7n9j1k2m3p4'

describe('Epoch 1103 Rollover Dynamic Fee Scaling (#974 / #975)', () => {
  describe('1. Keeper computeKeeperBandBounds & computeKeeperSurgeThresholdsPct (200 / 300 / 150 bp)', () => {
    test('Epoch 1102 (200 bp): exact behavioral equivalence with legacy Tight/Wide bounds & surge thresholds', () => {
      const be = computeT22BreakEvenMult(200)
      expect(be).toBeCloseTo(1 / 0.98, 10)

      const tight = computeKeeperBandBounds({ organicTurboActive: false, t22Bps: 200 })
      expect(tight.bandMode).toBe('tight-max-L')
      expect(tight.bandLowMult).toBeCloseTo(1.0233, 3)
      expect(tight.bandHighMult).toBeCloseTo(1.0286, 3)
      expect(tight.bandLowMult).toBeGreaterThan(be)

      const wide = computeKeeperBandBounds({ organicTurboActive: true, t22Bps: 200 })
      expect(wide.bandMode).toBe('wide-organic')
      expect(wide.bandLowMult).toBeCloseTo(1.0224, 3)
      expect(wide.bandHighMult).toBeCloseTo(1.0335, 3)
      expect(wide.bandLowMult).toBeGreaterThan(be)

      const surge = computeKeeperSurgeThresholdsPct(200)
      expect(surge.dipInvitePct).toBe(-1.2)
      expect(surge.chasePct).toBeCloseTo(2.55, 6)
      expect(surge.midPct).toBeCloseTo(3.4, 6)
      expect(surge.highPct).toBeCloseTo(6.0, 6)
    })

    test('Epoch 1103 toroSOL (300 bp): bands stay strictly above 1/0.97 break-even and resting spot stays at 30bp', () => {
      const be300 = computeT22BreakEvenMult(300)
      expect(be300).toBeCloseTo(1.030928, 5)

      const tight = computeKeeperBandBounds({ organicTurboActive: false, t22Bps: 300 })
      expect(tight.bandLowMult).toBeCloseTo(be300 * 1.0028, 5)
      expect(tight.bandHighMult).toBeCloseTo(be300 * 1.008, 5)
      expect(tight.bandLowMult).toBeGreaterThan(be300 + 0.0025)
      expect(tight.bandHighMult).toBeGreaterThan(1.039)

      const wide = computeKeeperBandBounds({ organicTurboActive: true, t22Bps: 300 })
      expect(wide.bandLowMult).toBeCloseTo(be300 * 1.002, 5)
      expect(wide.bandHighMult).toBeCloseTo(be300 * 1.0128, 5)
      expect(wide.bandLowMult).toBeGreaterThan(be300 + 0.0018)

      // Resting spot at tight.bandLowMult (+3.38% vs NAV) must NOT spuriously trigger chase-100bp or chase-180bp!
      const surge300 = computeKeeperSurgeThresholdsPct(300)
      const restingPremPct = (tight.bandLowMult - 1) * 100
      expect(restingPremPct).toBeLessThan(surge300.chasePct)
      expect(surge300.chasePct).toBeGreaterThan(3.55)
      expect(surge300.midPct).toBeGreaterThan(4.4)
      expect(surge300.highPct).toBeGreaterThan(7.0)
    })

    test('Epoch 1103/1104 wraps & stacc (150 bp): bands tighten cleanly above 1/0.985 break-even', () => {
      const be150 = computeT22BreakEvenMult(150)
      expect(be150).toBeCloseTo(1.015228, 5)

      const tight = computeKeeperBandBounds({ organicTurboActive: false, t22Bps: 150 })
      expect(tight.bandLowMult).toBeCloseTo(be150 * 1.0028, 5)
      expect(tight.bandHighMult).toBeCloseTo(be150 * 1.008, 5)
      expect(tight.bandLowMult).toBeGreaterThan(be150)

      const wide = computeKeeperBandBounds({ organicTurboActive: true, t22Bps: 150 })
      expect(wide.bandLowMult).toBeCloseTo(be150 * 1.002, 5)
      expect(wide.bandHighMult).toBeCloseTo(be150 * 1.0128, 5)

      const surge150 = computeKeeperSurgeThresholdsPct(150)
      const restingPremPct = (tight.bandLowMult - 1) * 100
      expect(restingPremPct).toBeLessThan(surge150.chasePct)
      expect(surge150.chasePct).toBeCloseTo(2.032, 2)
    })

    test('Honors explicit env overrides and computeFlagshipBandDial stays synchronized across 200/300/150bp', () => {
      const overridden = computeKeeperBandBounds({
        organicTurboActive: false,
        t22Bps: 300,
        lowOverride: 1.041,
        highOverride: 1.049,
      })
      expect(overridden.bandLowMult).toBe(1.041)
      expect(overridden.bandHighMult).toBe(1.049)

      // At 300bp, +340bp resting spot is calm (< 360bp wide trigger), NOT misclassified as organic burst
      const dial300Calm = computeFlagshipBandDial({
        organicTurboActive: false,
        lastOrganicEventMs: null,
        spotPremiumBps: 340,
        t22Bps: 300,
        nowMs: 1_000_000,
      })
      expect(dial300Calm.mode).toBe('calm-max-L')
      expect(dial300Calm.bandLowMult).toBeGreaterThan(1.033)

      const dial300Burst = computeFlagshipBandDial({
        organicTurboActive: false,
        lastOrganicEventMs: null,
        spotPremiumBps: 365,
        t22Bps: 300,
        nowMs: 1_000_000,
      })
      expect(dial300Burst.mode).toBe('organic-burst-wide')
      expect(dial300Burst.bandHighMult).toBeGreaterThan(1.043)
    })

    test('Keeper guardrails untouched: RECOUP_MAX_PCT = 40 and MULETA_IDLE_MS = 12000 remain intact in source', () => {
      const keeperSrc = fs.readFileSync(path.resolve(__dirname, '../src/03_keeper_service.ts'), 'utf8')
      expect(keeperSrc).toContain("process.env.MULETA_IDLE_MS ?? '12000'")
      expect(keeperSrc).toContain("process.env.BURN_RATIO_PCT ?? '60'")
      expect(keeperSrc).toContain('const REDEEM_RATIO_PCT = 100n - BURN_RATIO_PCT')
      expect(keeperSrc).toContain('const RECOUP_MAX_PCT = BigInt(process.env.RECOUP_MAX_PCT ?? String(REDEEM_RATIO_PCT))')
    })
  })

  describe('2. Fleet Side-Rig Clearing, Bandit Guard, Surge Thresholds, and Graph Bridges (Multiplicative Epoch 1104 Safe)', () => {
    test('computeMultiLegT22BreakEvenBps & computeSideRigClearingBps strictly exceed true multiplicative break-even across 150..500bp', () => {
      // Exact single-leg & double-leg multiplicative break-evens (eliminates 13..80bp Epoch 1104 linear undershoot!)
      expect(computeMultiLegT22BreakEvenBps([200])).toBeCloseTo(204.08, 2)
      expect(computeMultiLegT22BreakEvenBps([300])).toBeCloseTo(309.28, 2)
      expect(computeMultiLegT22BreakEvenBps([375])).toBeCloseTo(389.61, 2)
      expect(computeMultiLegT22BreakEvenBps([450])).toBeCloseTo(471.2, 2)
      expect(computeMultiLegT22BreakEvenBps([500])).toBeCloseTo(526.32, 2)
      expect(computeMultiLegT22BreakEvenBps([450, 450])).toBeCloseTo(964.61, 2)
      expect(computeMultiLegT22BreakEvenBps([500, 450])).toBeCloseTo(1022.32, 2)
      // Recursive depth-2 wrap hurdles (toro2USDC/USDC @ 300+300bp & Ep 1104 150+150bp, toro2USDC/toroSOL)
      expect(computeMultiLegT22BreakEvenBps([300, 300])).toBeCloseTo(628.12, 2)
      expect(computeMultiLegT22BreakEvenBps([150, 150])).toBeCloseTo(306.89, 2)
      expect(computeMultiLegT22BreakEvenBps([300, 300, 200])).toBeCloseTo(845.02, 2)
      expect(computeMultiLegT22BreakEvenBps([500, 500])).toBeCloseTo(1080.33, 2)

      const c200 = computeSideRigClearingBps({
        toroT22Bps: 200,
        flagshipFeeBp: 30,
        quoteLegFeeBp: 4,
        detonFeeBp: 2,
        adaptMarginBp: 15,
      })
      expect(c200.otherLegFeeBp).toBeCloseTo(238.1, 1)
      expect(c200.crossClearingBp).toBeCloseTo(461.3, 1)
      expect(c200.navClearingBp).toBeCloseTo(-225.1, 1)

      // Epoch 1104 live queued toroSOL 450bp & max cap 500bp MUST stay strictly above true multiplicative double-burn!
      const c450 = computeSideRigClearingBps({
        toroT22Bps: 450,
        flagshipFeeBp: 30,
        quoteLegFeeBp: 10,
        detonFeeBp: 2,
        adaptMarginBp: 10,
      })
      expect(c450.crossClearingBp).toBeCloseTo(1014.6, 1)
      expect(c450.crossClearingBp).toBeGreaterThan(computeMultiLegT22BreakEvenBps([450, 450]) + 40)
      expect(Math.abs(c450.navClearingBp)).toBeGreaterThan(computeMultiLegT22BreakEvenBps([450]) + 20)

      const c500 = computeSideRigClearingBps({
        toroT22Bps: 500,
        flagshipFeeBp: 30,
        quoteLegFeeBp: 10,
        detonFeeBp: 2,
        adaptMarginBp: 10,
      })
      expect(c500.crossClearingBp).toBeCloseTo(1130.3, 1)
      expect(c500.crossClearingBp).toBeGreaterThan(computeMultiLegT22BreakEvenBps([500, 500]) + 40)

      // Double-T22 Epoch 1104 (toroSOL 450bp + ARpP8t 500bp)
      const cDouble1104 = computeSideRigClearingBps({
        toroT22Bps: 450,
        quoteT22Bps: 500,
        flagshipFeeBp: 30,
        quoteLegFeeBp: 4,
        detonFeeBp: 2,
        adaptMarginBp: 15,
      })
      expect(cDouble1104.crossClearingBp).toBeGreaterThan(computeMultiLegT22BreakEvenBps([450, 450, 500]) + 40)
      expect(Math.abs(cDouble1104.navClearingBp)).toBeGreaterThan(computeMultiLegT22BreakEvenBps([450, 500]) + 20)
    })

    test('isBanditTransferFeeEligible allows 300bp toroSOL and <=500bp pools, rejects >500bp meme taxes', () => {
      expect(isBanditTransferFeeEligible({ transferFeeBps: 200 })).toBe(true)
      expect(isBanditTransferFeeEligible({ transferFeeBps: 300 })).toBe(true)
      expect(isBanditTransferFeeEligible({ transferFeeBps: 450 })).toBe(true)
      expect(isBanditTransferFeeEligible({ transferFeeBps: 500 })).toBe(true)
      expect(isBanditTransferFeeEligible({ transferFeeBps: 501 })).toBe(false)
      expect(isBanditTransferFeeEligible({ transferFeeBps: 690 })).toBe(false)
      expect(isBanditTransferFeeEligible({ transferFeeBps: 4990 })).toBe(false)
      // Protocol mint pairs (e.g., double-T22 toroSOL 500bp + wrap 150bp = 650bp) stay eligible
      expect(isBanditTransferFeeEligible({ transferFeeBps: 650, isProtocolMintPair: true })).toBe(true)
    })

    test('computeFleetSurgeThresholdsBps stays strictly above multiplicative single-leg break-even for 150..500bp', () => {
      for (const tau of [150, 200, 300, 375, 450, 500]) {
        const be1 = computeMultiLegT22BreakEvenBps([tau])
        const s = computeFleetSurgeThresholdsBps(tau)
        expect(s.tier0UpperClearBp).toBeCloseTo(be1 + 6, 1)
        expect(s.tier0SurgeBaseBp).toBeCloseTo(be1 + 10, 1)
        expect(s.tier0SurgeBaseBp).toBeGreaterThan(be1)
        expect(s.flagshipRadarBp).toBeCloseTo(be1 + 35, 1)
        expect(s.tier2DetonateBp).toBeCloseTo(be1 + 100, 1)
      }
      // At 450bp live queued: tier0SurgeBaseBp = 481.2 > 471.2 exact break-even (old linear 460 was 11.2bp under!)
      expect(computeFleetSurgeThresholdsBps(450).tier0SurgeBaseBp).toBeCloseTo(481.2, 1)
    })

    test('Graph Bridge dynamic triggers & clear bands scale multiplicatively for 150..500bp + double-T22 across presets', () => {
      expect(AGGRO_PRESET_PROFILES['most-aggro'].bridgeTriggerMarginBp).toBe(8)
      expect(AGGRO_PRESET_PROFILES['most-aggro'].bridgeCrossMarginBp).toBe(30)

      for (const [toroTau, quoteTau] of [
        [150, 0],
        [200, 0],
        [300, 0],
        [375, 0],
        [450, 0],
        [500, 0],
        [450, 386],
        [450, 500],
      ] as const) {
        const be1 = computeMultiLegT22BreakEvenBps([toroTau, quoteTau])
        const be2 = computeMultiLegT22BreakEvenBps([toroTau, toroTau, quoteTau])
        const ma = computeBridgeTriggerBpsForPreset({ toroT22Bps: toroTau, quoteT22Bps: quoteTau, preset: 'most-aggro' })
        expect(ma.trigBp).toBeCloseTo(be1 + 8, 1)
        expect(ma.crossTrigBp).toBeCloseTo(be2 + 30, 1)
        expect(ma.trigBp).toBeGreaterThan(be1)
        expect(ma.crossTrigBp).toBeGreaterThan(be2)
        expect(ma.clearTrigBp).toBeLessThan(ma.trigBp)
        expect(ma.clearCrossBp).toBeLessThan(ma.crossTrigBp)
      }

      // Direct pure helper check matches preset wrapper
      const ma450 = computeBridgeTriggerBpsForPreset({ toroT22Bps: 450, quoteT22Bps: 0, preset: 'most-aggro' })
      expect(ma450.trigBp).toBeCloseTo(479.2, 1)
      expect(ma450.crossTrigBp).toBeCloseTo(994.6, 1)
      expect(
        computeGraphBridgeTriggerBps({ toroT22Bps: 450, quoteT22Bps: 0, triggerMarginBp: 8, crossMarginBp: 30 }),
      ).toEqual(ma450)
    })

    test('Cached T22 lookup retains last-known live value across transient RPC 429s and never fabricates 200bp', () => {
      const protoCache = new Map<string, number>([
        [TOROSOL_MINT, 300],
        [STACC_MINT, 150],
      ])
      const metaCache = new Map<string, { transferFeeBps: number | null }>([
        [TOROSOL_MINT, { transferFeeBps: 200 }],
        ['unknownMintOnlyInMeta', { transferFeeBps: 150 }],
      ])

      // Primary live cache wins over stale meta
      expect(lookupCachedTransferFeeBps(TOROSOL_MINT, protoCache, metaCache)).toBe(300)
      expect(lookupCachedTransferFeeBps(STACC_MINT, protoCache, metaCache)).toBe(150)
      // Falls back to epoch-aware meta cache when primary map hasn't refreshed yet
      expect(lookupCachedTransferFeeBps('unknownMintOnlyInMeta', protoCache, metaCache)).toBe(150)
      // Returns null (fail-closed!) rather than fabricating 200bp on unknown mint
      expect(lookupCachedTransferFeeBps('neverSeenMint', protoCache, metaCache)).toBeNull()
    })

    test('decodeTransferFeeBodyForEpoch selects olderTransferFee before newerEpoch and scheduled fee at/after newerEpoch', () => {
      const body = Buffer.alloc(108)
      body.writeBigUInt64LE(1101n, 72) // olderEpoch
      body.writeUInt16LE(200, 88) // olderTransferFee = 200bp
      body.writeBigUInt64LE(1103n, 90) // newerEpoch = 1103
      body.writeUInt16LE(300, 106) // newerTransferFee = 300bp

      const ep1102 = decodeTransferFeeBodyForEpoch(body, 1102)
      expect(ep1102.activeFeeBps).toBe(200)
      expect(ep1102.scheduledFeeBps).toBe(300)
      expect(ep1102.newerEpoch).toBe(1103n)

      const ep1103 = decodeTransferFeeBodyForEpoch(body, 1103)
      expect(ep1103.activeFeeBps).toBe(300)
      expect(ep1103.scheduledFeeBps).toBe(300)

      // Step-down schedule (e.g., 200 -> 150 at Epoch 1103)
      body.writeUInt16LE(150, 106)
      expect(decodeTransferFeeBodyForEpoch(body, 1102).activeFeeBps).toBe(200)
      expect(decodeTransferFeeBodyForEpoch(body, 1103).activeFeeBps).toBe(150)
    })
  })

  describe('3. Auto-Kingmaker Seeder fail-closed fee fetch (#975 item #3)', () => {
    test('requireLiveMintTransferFeeBps throws on transient RPC 429 instead of silently falling back to 200bp', async () => {
      const dummyConn = {} as Connection
      const mintPk = new PublicKey(TOROSOL_MINT)

      await expect(
        requireLiveMintTransferFeeBps(dummyConn, mintPk, 'toroSOL', async () => {
          throw new Error('429 Too Many Requests')
        }),
      ).rejects.toThrow(/Fail-closed T22 fee fetch.*refusing 200bp fallback.*429/i)

      const ok300 = await requireLiveMintTransferFeeBps(dummyConn, mintPk, 'toroSOL', async () => ({
        bps: 300,
        withheldInMint: 0n,
        supply: 1_000_000_000n,
      }))
      expect(ok300.bps).toBe(300)

      const ok150 = await requireLiveMintTransferFeeBps(dummyConn, mintPk, 'stacc', async () => ({
        bps: 150,
        withheldInMint: 0n,
        supply: 1_000_000_000n,
      }))
      expect(ok150.bps).toBe(150)
    })

    test('auto_kingmaker_seeder.ts contains zero silent .catch(() => ({ bps: 200 })) fallbacks', () => {
      const src = fs.readFileSync(path.resolve(__dirname, '../src/lib/auto_kingmaker_seeder.ts'), 'utf8')
      expect(src).not.toMatch(/\.catch\(\(\)\s*=>\s*\(\{\s*bps:\s*200\s*\}\)\)/)
      expect(src).not.toMatch(/\.catch\(\(\)\s*=>\s*\(\{\s*bps:\s*0\s*\}\)\)/)
    })
  })
})
