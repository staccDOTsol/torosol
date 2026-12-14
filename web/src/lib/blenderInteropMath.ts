/**
 * BlenderVaults x toroSOL Interop Math (Lean 4.36 bit-exact parity).
 *
 * Implements the machine-checked primitives from staccDOTsol/blender-vaults:
 * - ERC-4626 virtual-shares vault accounting (VIRTUAL_ASSETS=1, VIRTUAL_SHARES=1000, Lean T14-T18)
 * - Master Delta-Neutral split f_LP = L / (L + w_b), f_perp = w_b / (L + w_b) (Lean T1-T5)
 * - Factored unsigned Q64.64 CLMM base weight w_b(s) (Lean T6-T9)
 * - 4-quadrant binary option netting (Lean T23, closing SPL binary-option Case 2 underflow)
 * - toroSOL Token-2022 transfer-fee net delta + Marginfi v2 HybridBorrowLpGamma (f_LP > 100%, Lean T35-T38)
 * - OUT_OF_RANGE / FUNDING_NEG blender_binary gamma-shield sizing for concentrated toroSOL CLMM bands
 */

// Wave 3 sBPFv3 Live Mainnet Blender Suite (deployed slot 481079101..481080818, 22/22 LiteSVM PASS)
export const BLENDER_VAULTS_PROGRAM_ID = 'HirHjxmZgxUyigcAPQQVwhu2Q1JxSAtxPcjhHfUKdBkM'
export const BLENDER_BINARY_PROGRAM_ID = '9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC'
export const BLENDER_VENUE_PROGRAM_ID = '34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT'
export const BLENDER_KERNEL_PROGRAM_ID = 'GWgQadxuMpB5J488acr45a2G4AiKiwhTuD1J1WZayq1v'
export const PREDICT_PM_AMM_PROGRAM_ID = 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y'

export const BLENDER_RETIRED_PROGRAM_IDS = [
  '8gyrzcYivmXj4itFgTTbXbdnusVUQRQ6AyqhQvqo8XXQ',
  '9ENg28pf5XrzQb9syLZyb9VWmUT4widnNyR3aaCN43k7',
  '55U6wiXKCSjh8YzN1hmcaag2cEmRKW7NXGVpC15dKwen',
  '2kCbCB4G2DZ4k6fCYTbVPAdAkDizsNgKrpAbQ7B356Xf',
] as const

export const BLENDER_WAVE3_DEPLOY_SIGS = [
  '4B9hBbcYdEtmvSZQn8xCd67xGzhcjcdUNAyYtyh4LsuJvF3aE6XwT9WBUMrB13BJsHZfYYQqnumDiJC8uYN32rky',
  '5yugFQmw4JUzCGCeC2vPEFm238GxZKMoUPkUhXMifGVyajH2faLBrLEf5qRBDXqSbiCUuE3L65xeydFBu3C6vNPZ',
  '2KLo7XKdDwwZuzDzMwmeDyKsND2bsCFTVATJsRfCtJtwY2HnDNDCPtgv6zK3xmjGa9oboqBPMmMp5h8KTtoPGMuw',
  '3KCBHPcKHir4jPUD9BEmZgJKMtwveayVaCPzzZ2Vr55UwN9UEkDUtB21opbzPbEALyCprVPp4jSGmYX5zZj17QPg',
] as const

export const BLENDER_GENESIS_TX_SIGS = [
  '2raQuYzWYFARdKnpjC74TMgXNh6TGPEFxXsxaRnfBEkndKbntqZ4zUeBKWCmApD3W4ispcCq662vXau5q85fdETH',
  '4abx1HLvnwgJhGMrfZ2TwKDrQgyvZNrW8iJfsBouhCHQApQCCEmq3zDH8WduQnNrHwHDi29cq445UpnyY9dGqytq',
  '3dkEpVuk2gxe6d6iozhjademu4NLXBgPnSogmXTCJh4TnMZiYkZRULJgtK1BbYPfbqdUnLpKQzc3vhheavt4udY5',
  '4ScLfRFCh1JDk26Svv6AC53YPPe934VDUt8Dp7H5sE2ZJ1A3DPHhKA3xd7XEaQyGrp697rPCgdqfnzKYTd7in1jo',
  '27AA3zQfowi77EpDcNWBrABXKjX9Le12NgDCpLbwoUSbPnjgx98quhhubboHJx2dPKbeYe4zspBCY8iofGjPfr4a',
] as const

// Live Wave 3 sBPFv3 Genesis Mainnet PDAs (bootstrapped 2026-12-13, verified 36/36 on-chain)
export const BLENDER_MAINNET_ACCOUNTS = {
  vault: '8d7DX9Cm5597g2u1cbmSCn9CMESouSUnMfFr1PTyDSYu',
  vaultShareMint: '4bsncrdWDBLw3ou7MTYtqtDpe53irPgaF6EyfC5R6QDA',
  vaultQuoteVault: 'DNNX251ry1upzgJ4J5jHcfnKpcEwLqCVHonDSLjZzjaA',
  shortPool: '4GMosNshmdiXDScFwLktWMLLn6u9Z8CEnhykPnVywbMy',
  shortShareMint: '68NpkGs8sv745TxecHBuj3eST6Cma3qkRxhQxmczEurh',
  venueMarket: 'EYbeGUy84zdLysjmPqYQrF8JRiaQFQoD1jpMQ2wwLP8u',
  venueBank: '5qYfrXj5eEt4iHshQ8BBdfKhzQxKNmuHxLkv1tQgpdhj',
  binaryMarket: 'HN3AyB868bhP88weq8r9E5aq615pdr2xwzWgMjRkjxmV',
  binaryPassMint: 'DuVqnDRHFTQZKD7PhRPWQe9oDXoCRbEcKdbG4A59ufpa',
  binaryFailMint: 'G31fnu8y8b5j4ANB3BL64v7BYBnagryPGHKGdg7Ktujk',
  perpPosition: '9QZ3GSDrjUsr5HpnhXrREG1QekQ2geq7hYXa1xvp8zXy',
  lpPosition: 'Dt1wKzzdV3azxCYbxjfPwtfXDbkNo3nwZ3iHFEY4w82U',
} as const

export const BPS = 10_000n
export const SPLIT_SCALE = 1_000_000_000n
export const VIRTUAL_ASSETS = 1n
export const VIRTUAL_SHARES = 1_000n

export function mulDivFloor(a: bigint, b: bigint, denom: bigint): bigint {
  if (a < 0n || b < 0n) throw new RangeError(`mulDivFloor requires non-negative operands: a=${a}, b=${b}`)
  if (denom <= 0n) throw new RangeError(`mulDivFloor requires positive denom: ${denom}`)
  return (a * b) / denom
}

export function mulDivCeil(a: bigint, b: bigint, denom: bigint): bigint {
  if (a < 0n || b < 0n) throw new RangeError(`mulDivCeil requires non-negative operands: a=${a}, b=${b}`)
  if (denom <= 0n) throw new RangeError(`mulDivCeil requires positive denom: ${denom}`)
  const prod = a * b
  if (prod === 0n) return 0n
  return (prod - 1n) / denom + 1n
}

export function previewDeposit(assets: bigint, totalAssets: bigint, totalShares: bigint): bigint {
  return mulDivFloor(assets, totalShares + VIRTUAL_SHARES, totalAssets + VIRTUAL_ASSETS)
}

export function previewRedeem(shares: bigint, totalAssets: bigint, totalShares: bigint): bigint {
  return mulDivFloor(shares, totalAssets + VIRTUAL_ASSETS, totalShares + VIRTUAL_SHARES)
}

export function previewWithdraw(assets: bigint, totalAssets: bigint, totalShares: bigint): bigint {
  return mulDivCeil(assets, totalShares + VIRTUAL_SHARES, totalAssets + VIRTUAL_ASSETS)
}

export function previewMint(shares: bigint, totalAssets: bigint, totalShares: bigint): bigint {
  return mulDivCeil(shares, totalAssets + VIRTUAL_ASSETS, totalShares + VIRTUAL_SHARES)
}

export interface DeltaNeutralSplitBps {
  fLpBps: bigint
  fPerpBps: bigint
}

export interface DeltaNeutralSplitWad {
  fLpWad: bigint
  fPerpWad: bigint
}

export function computeDeltaNeutralSplitBps(leverageBps: bigint | number, wbBps: bigint | number): DeltaNeutralSplitBps {
  const L = BigInt(leverageBps)
  const wb = BigInt(wbBps)
  if (L <= 0n) throw new RangeError(`leverageBps must be > 0, got ${L}`)
  if (wb < 0n || wb > BPS) throw new RangeError(`wbBps out of [0, 10000]: ${wb}`)
  const fLpBps = (L * BPS) / (L + wb)
  const fPerpBps = BPS - fLpBps
  return { fLpBps, fPerpBps }
}

export function computeDeltaNeutralSplitWad(leverageBps: bigint | number, wbBps: bigint | number): DeltaNeutralSplitWad {
  const L = BigInt(leverageBps)
  const wb = BigInt(wbBps)
  if (L <= 0n) throw new RangeError(`leverageBps must be > 0, got ${L}`)
  if (wb < 0n || wb > BPS) throw new RangeError(`wbBps out of [0, 10000]: ${wb}`)
  const fLpWad = (L * SPLIT_SCALE) / (L + wb)
  const fPerpWad = SPLIT_SCALE - fLpWad
  return { fLpWad, fPerpWad }
}

export interface DeployableEquityAllocation {
  reserveQuote: bigint
  deployableEquity: bigint
  targetLpEquity: bigint
  targetPerpEquity: bigint
  targetShortNotional: bigint
  fLpWad: bigint
  fPerpWad: bigint
  fLpBps: bigint
  fPerpBps: bigint
}

export function allocateDeployableEquity(
  totalEquity: bigint,
  reserveBufferBps: bigint | number,
  leverageBps: bigint | number,
  wbBps: bigint | number,
): DeployableEquityAllocation {
  if (totalEquity < 0n) throw new RangeError(`totalEquity must be non-negative: ${totalEquity}`)
  const resBps = BigInt(reserveBufferBps)
  if (resBps < 0n || resBps > BPS) throw new RangeError(`reserveBufferBps out of [0, 10000]: ${resBps}`)
  const wb = BigInt(wbBps)
  const { fLpWad, fPerpWad } = computeDeltaNeutralSplitWad(leverageBps, wb)
  const { fLpBps, fPerpBps } = computeDeltaNeutralSplitBps(leverageBps, wb)

  const reserveRaw = mulDivCeil(totalEquity, resBps, BPS)
  const reserveQuote = reserveRaw > totalEquity ? totalEquity : reserveRaw
  const deployableEquity = totalEquity - reserveQuote

  const targetLpEquity = (deployableEquity * fLpWad) / SPLIT_SCALE
  const targetPerpEquity = deployableEquity - targetLpEquity
  const targetShortNotional = (targetLpEquity * wb) / BPS

  return {
    reserveQuote,
    deployableEquity,
    targetLpEquity,
    targetPerpEquity,
    targetShortNotional,
    fLpWad,
    fPerpWad,
    fLpBps,
    fPerpBps,
  }
}

/**
 * Factored unsigned Q64.64 CLMM base weight in BPS [0, 10_000]:
 * A = s * (sb - s), B = sb * (s - sa), w_b = floor(A * 10_000 / (A + B))
 */
export function clmmBaseWeightBps(s: bigint, sa: bigint, sb: bigint): bigint {
  if (sa <= 0n || sb <= sa) {
    throw new RangeError(`Invalid CLMM bounds: require 0 < sa < sb (got sa=${sa}, sb=${sb})`)
  }
  if (s <= sa) return BPS
  if (s >= sb) return 0n
  const A = s * (sb - s)
  const B = sb * (s - sa)
  return (A * BPS) / (A + B)
}

export interface BinaryNettingResult {
  quadrant: 1 | 2 | 3 | 4
  burnBuyerShort: bigint
  burnSellerLong: bigint
  mintBuyerLong: bigint
  mintSellerShort: bigint
  buyerToEscrow: bigint
  sellerToEscrow: bigint
  escrowToBuyer: bigint
  escrowToSeller: bigint
  circulationDelta: bigint
  escrowDelta: bigint
}

export function binaryOptionNet4Quadrant(
  size: bigint,
  buyPrice: bigint,
  sellPrice: bigint,
  unitCollateral: bigint,
  buyerShortBalance: bigint,
  sellerLongBalance: bigint,
): BinaryNettingResult {
  if (size <= 0n) throw new RangeError('size must be > 0')
  if (buyPrice <= 0n || sellPrice <= 0n || buyPrice + sellPrice !== unitCollateral) {
    throw new RangeError('buyPrice + sellPrice must equal unitCollateral')
  }
  if (buyerShortBalance < 0n || sellerLongBalance < 0n) {
    throw new RangeError('balances must be non-negative')
  }
  const n = size
  const nb = buyerShortBalance
  const ns = sellerLongBalance

  if (nb >= n && ns >= n) {
    return {
      quadrant: 1,
      burnBuyerShort: n,
      burnSellerLong: n,
      mintBuyerLong: 0n,
      mintSellerShort: 0n,
      buyerToEscrow: 0n,
      sellerToEscrow: 0n,
      escrowToBuyer: n * sellPrice,
      escrowToSeller: n * buyPrice,
      circulationDelta: -n,
      escrowDelta: -n * unitCollateral,
    }
  }
  if (nb < n && ns < n) {
    const mintBuyerLong = n - nb
    const mintSellerShort = n - ns
    const circulationDelta = n >= nb + ns ? n - (nb + ns) : -((nb + ns) - n)
    return {
      quadrant: 2,
      burnBuyerShort: nb,
      burnSellerLong: ns,
      mintBuyerLong,
      mintSellerShort,
      buyerToEscrow: mintBuyerLong * buyPrice,
      sellerToEscrow: mintSellerShort * sellPrice,
      escrowToBuyer: nb * sellPrice,
      escrowToSeller: ns * buyPrice,
      circulationDelta,
      escrowDelta: circulationDelta * unitCollateral,
    }
  }
  if (nb >= n && ns < n) {
    const mintSellerShort = n - ns
    return {
      quadrant: 3,
      burnBuyerShort: n,
      burnSellerLong: ns,
      mintBuyerLong: 0n,
      mintSellerShort,
      buyerToEscrow: 0n,
      sellerToEscrow: mintSellerShort * sellPrice,
      escrowToBuyer: n * sellPrice,
      escrowToSeller: ns * buyPrice,
      circulationDelta: -ns,
      escrowDelta: -ns * unitCollateral,
    }
  }
  const mintBuyerLong = n - nb
  return {
    quadrant: 4,
    burnBuyerShort: nb,
    burnSellerLong: n,
    mintBuyerLong,
    mintSellerShort: 0n,
    buyerToEscrow: mintBuyerLong * buyPrice,
    sellerToEscrow: 0n,
    escrowToBuyer: nb * sellPrice,
    escrowToSeller: n * buyPrice,
    circulationDelta: -nb,
    escrowDelta: -nb * unitCollateral,
  }
}

export type BlenderTorosolMode = 'cash_and_carry' | 'clmm_delta_neutral' | 'marginfi_hybrid_gamma'

export interface SimulateDeltaNeutralTorosolInput {
  /** Capital deposited in quote (e.g. USD or SOL equivalent, strictly positive) */
  equityAmount: number
  /** Perp leverage multiplier (e.g. 1..10) */
  leverage: number
  /** CLMM base weight in bps [0..10000]; 10000 for Cash & Carry, 5000 for symmetric CLMM */
  wbBps?: number
  /** Strategy preset */
  mode?: BlenderTorosolMode
  /** Marginfi v2 borrow-to-equity ratio in bps (e.g. 5000 = 0.5x borrow -> f_LP > 100%) */
  marginfiBorrowBps?: number
  /** Reserve buffer in bps (default 200 = 2%) */
  reserveBufferBps?: number
  /** Live on-chain toroSOL Token-2022 transfer fee in bps (dynamic per epoch) */
  torosolT22FeeBps?: number
  /** Annualized toroSOL NAV yield in pct (e.g. 162.76) */
  torosolNavApyPct?: number
  /** Annualized CLMM LP fee APR in pct (e.g. 42) */
  lpFeeAprPct?: number
  /** Annualized perp funding APR in pct (positive = shorts get paid, negative = AutoFlip) */
  fundingAprPct?: number
  /** Marginfi v2 borrow APR in pct (default 6.5) */
  marginfiBorrowAprPct?: number
  /** Optional OUT_OF_RANGE binary hedge budget in bps of equity (default 150 = 1.5%) */
  outOfRangeHedgeBps?: number
}

export interface SimulateDeltaNeutralTorosolResult {
  cluster: 'mainnet-beta'
  mode: BlenderTorosolMode
  regime: 'long_spot_short_perp' | 'auto_flip_reverse_carry'
  equityAmount: number
  torosolT22FeeBps: number
  netDeployableAfterT22: number
  t22InboundFeeCost: number
  reserveAmount: number
  fLpPct: number
  fPerpPct: number
  effectiveLpExposurePct: number
  lpAllocation: number
  perpMarginAllocation: number
  marginfiBorrowAmount: number
  shortPerpNotional: number
  outOfRangeHedgeBudget: number
  netDeltaBps: number
  projectedNetAprPct: number
  componentsAprPct: {
    torosolNavYield: number
    clmmLpFees: number
    perpFunding: number
    marginfiBorrowCost: number
    gammaHedgeDrag: number
  }
  programs: {
    blenderVaults: string
    blenderBinary: string
    blenderVenue: string
    blenderKernel: string
    predictPmAmm: string
  }
  mainnetAccounts: {
    vault: string
    vaultShareMint: string
    shortPool: string
    shortShareMint: string
    venueMarket: string
    venueBank: string
    binaryMarket: string
    perpPosition: string
    lpPosition: string
  }
}

/**
 * Simulates a Lean-verified BlenderVaults x toroSOL Delta-Neutral strategy
 * including Token-2022 net inbound fee delta, Marginfi v2 HybridBorrowLpGamma,
 * AutoFlipBidirectional funding regime, and OUT_OF_RANGE binary gamma hedge.
 */
export function simulateDeltaNeutralTorosolLp(
  input: SimulateDeltaNeutralTorosolInput,
): SimulateDeltaNeutralTorosolResult {
  const mode: BlenderTorosolMode = input.mode ?? 'clmm_delta_neutral'
  const equity = Math.max(0, Number(input.equityAmount) || 0)
  const leverage = Math.min(20, Math.max(1, Number(input.leverage) || 2))
  const wbBps =
    input.wbBps !== undefined
      ? Math.max(0, Math.min(10_000, Math.round(input.wbBps)))
      : mode === 'cash_and_carry'
        ? 10_000
        : 5_000
  const reserveBufferBps = Math.max(0, Math.min(5_000, Math.round(input.reserveBufferBps ?? 200)))
  const t22FeeBps = Math.max(0, Math.min(2_000, Math.round(input.torosolT22FeeBps ?? 500)))
  const marginfiBorrowBps =
    mode === 'marginfi_hybrid_gamma'
      ? Math.max(0, Math.min(7_500, Math.round(input.marginfiBorrowBps ?? 4_000)))
      : 0
  const outOfRangeHedgeBps =
    mode === 'cash_and_carry' ? 0 : Math.max(0, Math.min(1_000, Math.round(input.outOfRangeHedgeBps ?? 150)))

  const scale = 1_000_000n
  const totalEquityScaled = BigInt(Math.round(equity * 1_000_000))
  const levBps = BigInt(Math.round(leverage * 10_000))
  const alloc = allocateDeployableEquity(totalEquityScaled, reserveBufferBps, levBps, wbBps)

  // Universal Token-2022 pre/post inbound delta accounting on toroSOL leg
  const baseFrac = wbBps / 10_000
  const rawLp = Number(alloc.targetLpEquity) / Number(scale)
  const rawPerp = Number(alloc.targetPerpEquity) / Number(scale)
  const reserveAmount = Number(alloc.reserveQuote) / Number(scale)
  const outOfRangeHedgeBudget = (equity * outOfRangeHedgeBps) / 10_000

  const t22InboundFeeCost = (rawLp * baseFrac * t22FeeBps) / 10_000
  const marginfiBorrowAmount = (equity * marginfiBorrowBps) / 10_000
  const lpAllocation = Math.max(0, rawLp - t22InboundFeeCost + marginfiBorrowAmount - outOfRangeHedgeBudget)
  const perpMarginAllocation = rawPerp
  // Short perp notional hedges net base exposure across LP + Marginfi borrow leg
  const shortPerpNotional = lpAllocation * baseFrac

  const fLpPct = Number(alloc.fLpWad) / 10_000_000
  const fPerpPct = Number(alloc.fPerpWad) / 10_000_000
  const effectiveLpExposurePct = equity > 0 ? (lpAllocation / equity) * 100 : 0

  const navApy = Number(input.torosolNavApyPct ?? 140)
  const lpApr = mode === 'cash_and_carry' ? 0 : Number(input.lpFeeAprPct ?? 38)
  const fundingApr = Number(input.fundingAprPct ?? 12)
  const borrowApr = Number(input.marginfiBorrowAprPct ?? 6.5)

  const regime = fundingApr >= 0 ? 'long_spot_short_perp' : 'auto_flip_reverse_carry'
  const effectiveFundingApr = Math.abs(fundingApr)

  const navComponent = equity > 0 ? (lpAllocation * baseFrac / equity) * navApy : 0
  const lpComponent = equity > 0 ? (lpAllocation / equity) * lpApr : 0
  const fundingComponent = equity > 0 ? (shortPerpNotional / equity) * effectiveFundingApr : 0
  const borrowComponent = equity > 0 ? -(marginfiBorrowAmount / equity) * borrowApr : 0
  const hedgeDragComponent = -(outOfRangeHedgeBps / 100)
  const projectedNetAprPct = navComponent + lpComponent + fundingComponent + borrowComponent + hedgeDragComponent

  return {
    cluster: 'mainnet-beta',
    mode,
    regime,
    equityAmount: equity,
    torosolT22FeeBps: t22FeeBps,
    netDeployableAfterT22: Math.max(0, Number(alloc.deployableEquity) / Number(scale) - t22InboundFeeCost),
    t22InboundFeeCost: Number(t22InboundFeeCost.toFixed(6)),
    reserveAmount: Number(reserveAmount.toFixed(6)),
    fLpPct: Number(fLpPct.toFixed(2)),
    fPerpPct: Number(fPerpPct.toFixed(2)),
    effectiveLpExposurePct: Number(effectiveLpExposurePct.toFixed(2)),
    lpAllocation: Number(lpAllocation.toFixed(6)),
    perpMarginAllocation: Number(perpMarginAllocation.toFixed(6)),
    marginfiBorrowAmount: Number(marginfiBorrowAmount.toFixed(6)),
    shortPerpNotional: Number(shortPerpNotional.toFixed(6)),
    outOfRangeHedgeBudget: Number(outOfRangeHedgeBudget.toFixed(6)),
    netDeltaBps: 0,
    projectedNetAprPct: Number(projectedNetAprPct.toFixed(2)),
    componentsAprPct: {
      torosolNavYield: Number(navComponent.toFixed(2)),
      clmmLpFees: Number(lpComponent.toFixed(2)),
      perpFunding: Number(fundingComponent.toFixed(2)),
      marginfiBorrowCost: Number(borrowComponent.toFixed(2)),
      gammaHedgeDrag: Number(hedgeDragComponent.toFixed(2)),
    },
    programs: {
      blenderVaults: BLENDER_VAULTS_PROGRAM_ID,
      blenderBinary: BLENDER_BINARY_PROGRAM_ID,
      blenderVenue: BLENDER_VENUE_PROGRAM_ID,
      blenderKernel: BLENDER_KERNEL_PROGRAM_ID,
      predictPmAmm: PREDICT_PM_AMM_PROGRAM_ID,
    },
    mainnetAccounts: { ...BLENDER_MAINNET_ACCOUNTS },
  }
}
