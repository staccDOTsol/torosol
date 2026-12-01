import type { AggroPresetKey, FeeLeverModeKey } from './types'

export interface AggroPresetSpec {
  key: AggroPresetKey
  code: 0 | 1 | 2
  title: string
  badge: string
  tagline: string
  t22MinBps: number
  t22InitBps: number
  t22MaxBps: number
  t22HardCapBps: number
  lpMinBps: number
  lpMaxBps: number
  flashDetonateBps: number
  maxStepBps: number
  twapWindowSecs: number
  slotRefSlowFloorBps: number
  slotRefFastFloorBps: number
  slotRefFreeFast: number
  slotRefFreeSlow: number
  slotRefCapBps: number
  accent: string
}

export const AGGRO_PRESETS: Record<AggroPresetKey, AggroPresetSpec> = {
  Chill: {
    key: 'Chill',
    code: 0,
    title: 'CHILL',
    badge: 'LOW FRICTION',
    tagline: 'Gentle TWAP drift with low entry/exit friction for steady organic LST holders.',
    t22MinBps: 25,
    t22InitBps: 50,
    t22MaxBps: 100,
    t22HardCapBps: 1000,
    lpMinBps: 15,
    lpMaxBps: 60,
    flashDetonateBps: 2,
    maxStepBps: 15,
    twapWindowSecs: 900,
    slotRefSlowFloorBps: 1,
    slotRefFastFloorBps: 2,
    slotRefFreeFast: 1,
    slotRefFreeSlow: 16,
    slotRefCapBps: 500,
    accent: '#00e5ff',
  },
  Balanced: {
    key: 'Balanced',
    code: 1,
    title: 'BALANCED',
    badge: 'STANDARD KINGMAKER',
    tagline: 'Adaptive volatility harvesting across 5m TWAP windows with rapid 2bp flash-detonation.',
    t22MinBps: 50,
    t22InitBps: 150,
    t22MaxBps: 250,
    t22HardCapBps: 1000,
    lpMinBps: 25,
    lpMaxBps: 120,
    flashDetonateBps: 2,
    maxStepBps: 35,
    twapWindowSecs: 300,
    slotRefSlowFloorBps: 2,
    slotRefFastFloorBps: 5,
    slotRefFreeFast: 1,
    slotRefFreeSlow: 16,
    slotRefCapBps: 1500,
    accent: '#ffb800',
  },
  MostAggro: {
    key: 'MostAggro',
    code: 2,
    title: 'MOST AGGRO',
    badge: 'toroSOL LIVE DEFAULT',
    tagline: 'Maximum burn velocity on 120s TWAP with steep quadratic bot taxation and instant 2bp detonations.',
    t22MinBps: 150,
    t22InitBps: 300,
    t22MaxBps: 500,
    t22HardCapBps: 1000,
    lpMinBps: 30,
    lpMaxBps: 250,
    flashDetonateBps: 2,
    maxStepBps: 75,
    twapWindowSecs: 120,
    slotRefSlowFloorBps: 5,
    slotRefFastFloorBps: 15,
    slotRefFreeFast: 1,
    slotRefFreeSlow: 16,
    slotRefCapBps: 5000,
    accent: '#ff1e42',
  },
}

export const AGGRO_PRESET_ORDER: AggroPresetKey[] = ['Chill', 'Balanced', 'MostAggro']

export interface FeeLeverModeSpec {
  key: FeeLeverModeKey
  code: 0 | 1 | 2
  title: string
  summary: string
}

export const FEE_LEVER_MODES: FeeLeverModeSpec[] = [
  {
    key: 'AutoTwap',
    code: 1,
    title: 'AutoTwap (Permissionless)',
    summary: '16-slot zero-copy TWAP observation ring buffer (>=15s spacing) steps fees automatically within hard bounds.',
  },
  {
    key: 'Hybrid',
    code: 2,
    title: 'Hybrid (AutoTwap + Creator)',
    summary: 'Permissionless AutoTwap runs 24/7 while creator retains bounded parameter tuning until renounced.',
  },
  {
    key: 'CreatorSet',
    code: 0,
    title: 'CreatorSet (Bounded)',
    summary: 'Creator updates fee bps directly within anti-honeypot [min_bps, max_bps]; permanently renounceable to zero.',
  },
]

// Exact PR #1508 SlotReferenceFee quadratic schedule
export const PR1508_FAST_OWN_MIN = 3
export const PR1508_MAX_BPS = 10_000

export function pr1508ScheduleBps(floorBps: number, capBps: number, freeRefs: number, ordinal: number): number {
  if (ordinal <= freeRefs) return 0
  const raw = floorBps * ordinal * ordinal
  return Math.min(raw, Math.min(capBps, PR1508_MAX_BPS))
}

export function calcSlotReferenceFeePreview(args: {
  preset: AggroPresetSpec
  globalSlotOrdinal: number
  actorOwnSlotOrdinal: number
  vaultSlotOrdinal: number
  actorSlowWindowOrdinal: number
}): {
  quieterOwnSlot: number
  fastBps: number
  slowBps: number
  effectiveBps: number
  humanProtected: boolean
} {
  const quieterOwnSlot = Math.min(args.actorOwnSlotOrdinal, args.vaultSlotOrdinal)
  const fastBps =
    quieterOwnSlot >= PR1508_FAST_OWN_MIN
      ? pr1508ScheduleBps(
          args.preset.slotRefFastFloorBps,
          args.preset.slotRefCapBps,
          args.preset.slotRefFreeFast,
          args.globalSlotOrdinal,
        )
      : 0
  const slowBps = pr1508ScheduleBps(
    args.preset.slotRefSlowFloorBps,
    args.preset.slotRefCapBps,
    args.preset.slotRefFreeSlow,
    args.actorSlowWindowOrdinal,
  )
  return {
    quieterOwnSlot,
    fastBps,
    slowBps,
    effectiveBps: Math.max(fastBps, slowBps),
    humanProtected: quieterOwnSlot < PR1508_FAST_OWN_MIN,
  }
}

// Token-2022 TransferFee ceiling division: ceil(amount * bps / 10_000)
export function calcT22CeilingFee(amount: number, feeBps: number): { fee: number; net: number } {
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(feeBps) || feeBps <= 0) {
    return { fee: 0, net: Math.max(0, amount || 0) }
  }
  const clampedBps = Math.min(10_000, Math.max(0, feeBps))
  const fee = (amount * clampedBps) / 10_000
  return { fee, net: Math.max(0, amount - fee) }
}

// Exact PR #694 escrow / wrapped_supply monotonic floor economics
export function calcPr694WrapPreview(args: {
  amountIn: number
  escrowBefore: number
  wrappedSupplyBefore: number
  underlyingT22Bps: number
  wrapReferralBps: number
}): {
  actualIn: number
  grossWrappedOut: number
  referralWrapped: number
  userWrappedOut: number
  ratioBefore: number
  ratioAfter: number
} {
  const { net: actualIn } = calcT22CeilingFee(args.amountIn, args.underlyingT22Bps)
  const ratioBefore =
    args.wrappedSupplyBefore > 0 && args.escrowBefore > 0
      ? args.escrowBefore / args.wrappedSupplyBefore
      : 1
  const grossWrappedOut =
    args.wrappedSupplyBefore <= 0 || args.escrowBefore <= 0
      ? actualIn
      : (actualIn * args.wrappedSupplyBefore) / args.escrowBefore
  const referralClamped = Math.min(100, Math.max(0, args.wrapReferralBps))
  const referralWrapped = (grossWrappedOut * referralClamped) / 10_000
  const userWrappedOut = Math.max(0, grossWrappedOut - referralWrapped)
  const escrowAfter = args.escrowBefore + actualIn
  const supplyAfter = args.wrappedSupplyBefore + grossWrappedOut
  const ratioAfter = supplyAfter > 0 ? escrowAfter / supplyAfter : 1
  return {
    actualIn,
    grossWrappedOut,
    referralWrapped,
    userWrappedOut,
    ratioBefore,
    ratioAfter,
  }
}

export function calcPr694UnwrapPreview(args: {
  wrappedIn: number
  escrowBefore: number
  wrappedSupplyBefore: number
  unwrapFeeBps: number
  wrappedT22Bps: number
}): {
  ratioBefore: number
  grossUnderlyingOut: number
  retainedInEscrow: number
  netUnderlyingOut: number
  ratioAfter: number
} {
  const ratioBefore =
    args.wrappedSupplyBefore > 0 && args.escrowBefore > 0
      ? args.escrowBefore / args.wrappedSupplyBefore
      : 1
  const grossUnderlyingOut = args.wrappedIn * ratioBefore
  const feeClamped = Math.min(500, Math.max(0, args.unwrapFeeBps))
  const retainedInEscrow = (grossUnderlyingOut * feeClamped) / 10_000
  const afterUnwrapFee = Math.max(0, grossUnderlyingOut - retainedInEscrow)
  const { net: netUnderlyingOut } = calcT22CeilingFee(afterUnwrapFee, args.wrappedT22Bps)
  const escrowAfter = Math.max(0, args.escrowBefore - afterUnwrapFee)
  const supplyAfter = Math.max(0, args.wrappedSupplyBefore - args.wrappedIn)
  const ratioAfter = supplyAfter > 0 ? escrowAfter / supplyAfter : ratioBefore
  return {
    ratioBefore,
    grossUnderlyingOut,
    retainedInEscrow,
    netUnderlyingOut,
    ratioAfter,
  }
}

// Exact 0-custody 60/40 crank waterfall with mandatory burnt-toroSOL sink
export function calcCrankWaterfall(args: {
  protocolSinkBps?: number
  crankTipBps?: number
  creatorHarvestBps?: number
  burnShareBps?: number
}): {
  protocolSinkPct: number
  crankTipPct: number
  creatorHarvestPct: number
  burnToNavPct: number
  addPolLiqPct: number
} {
  const sink = Math.min(2000, Math.max(500, args.protocolSinkBps ?? 1000))
  const tip = Math.min(200, Math.max(0, args.crankTipBps ?? 150))
  const creator = Math.min(1000, Math.max(0, args.creatorHarvestBps ?? 0))
  const burnFrac = Math.min(9000, Math.max(5000, args.burnShareBps ?? 6000)) / 10_000
  const rem = Math.max(0, 10_000 - sink - tip - creator)
  const burn = rem * burnFrac
  const addLiq = rem * (1 - burnFrac)
  return {
    protocolSinkPct: sink / 100,
    crankTipPct: tip / 100,
    creatorHarvestPct: creator / 100,
    burnToNavPct: burn / 100,
    addPolLiqPct: addLiq / 100,
  }
}
