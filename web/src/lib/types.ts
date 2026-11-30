export type ArenaEventKind =
  | 'BURN_CRANK'
  | 'BURN_TO_NAV'
  | 'MINT_NAV'
  | 'ORCA_BUY'
  | 'ORCA_SELL'
  | 'REDEEM_NAV'
  | 'LP_SHIFT'
  | 'STAKE_CRANK'
  | 'TRANSFER'

export interface ArenaEvent {
  id?: string
  signature: string
  blockTime: number
  slot: number
  kind: ArenaEventKind
  label: string
  detail: string
  toroDelta: number
  solDelta: number
  actor: string
  err: boolean
  isNew?: boolean
}

export interface StakeEntry {
  address: string
  sol: number
  type: string
  voter: string | null
  label: string
  activationEpoch: number | null
  deactivationEpoch: number | null
  status: string
}

export type HolderRole = 'human' | 'operator' | 'vault'
export type HolderStatus = 'holding' | 'partial' | 'exited'
export type AprStatus = 'ok' | 'ready' | 'early'

export interface YieldMetrics {
  firstMintUnixSec: number
  firstMintIso: string
  elapsedDays: number
  gainPct: number
  simpleDailyPct: number
  simpleAprPct: number
  simpleAnnualMult: number
  compoundDailyPct: number
  compound30dMult: number
  compoundAnnualLog10: number
  netDirectGainPct: number
  netDirectSimpleAprPct: number
  vsStakingMultiple: number
}

export interface HolderSummary {
  activeHumans: number
  exitedHumans: number
  totalHumans: number
  vaultCount: number
  totalHumanToro: number
  totalHumanSolValue: number
  totalHumanRealizedPnlSol: number
  totalHumanUnrealizedPnlSol: number
  totalHumanPnlSol: number
  humanWeightedAvgEntryNavSol: number
}

export interface HolderEntry {
  owner: string
  ata: string
  amount: number
  pct: number
  isPool: boolean
  isOperator: boolean
  role?: HolderRole
  label?: string
  vaultLabel?: string
  status?: HolderStatus
  solValue?: number
  usdValue?: number
  firstEntryTs?: number
  lastActivityTs?: number
  weightedEntryTs?: number
  totalInToro?: number
  totalOutToro?: number
  costBasisSol?: number
  avgEntryNavSol?: number
  exitProceedsSol?: number
  avgExitNavSol?: number | null
  txCount?: number
  inCount?: number
  outCount?: number
  realizedPnlSol?: number
  unrealizedPnlSol?: number
  totalPnlSol?: number
  totalReturnPct?: number
  holdDays?: number
  simpleAprPct?: number | null
  compoundApyPct?: number | null
  compound30dMult?: number | null
  aprStatus?: AprStatus
  isClosedAta?: boolean
}

export interface HolderLeaderboardPayload {
  firstMintUnixSec: number
  generatedAt: string
  liveNavSol: number
  protocolAgeDays: number
  protocolSimpleAprPct: number
  summary: HolderSummary
  entries: HolderEntry[]
}

export interface Vol24hBreakdown {
  solToroUsd: number
  usdcToroUsd: number
  tier0Usd?: number
  tier2Usd?: number
  tier3bUsd?: number
  tier4aUsd?: number
  tier4bUsd?: number
  tier4cUsd?: number
  trackedPoolCount?: number
  source:
    | 'geckoterminal-multi'
    | 'geckoterminal-token'
    | 'geckoterminal-cached'
    | 'gecko-cached'
    | 'jupiter-cached'
    | 'jupiter-live'
    | 'cached'
    | 'live'
    | 'stale-retained'
    | 'unavailable'
    | (string & {})
  cachedAgeSec: number
  updatedAt: string
  recentWindowUsd?: number
  recentWindowTxs?: number
}

export interface ArenaState {
  fetchedAt: string
  epoch: {
    current: number
    slot: number
    slotIndex: number
    slotsInEpoch: number
    progressPct: number
    poolLastUpdateEpoch: number
    needsEpochCrank: boolean
  }
  prices: {
    solUsd: number
    navSol: number
    navUsd: number
    navGainPct: number
    vol24hUsd: number
    vol24hSource?: Vol24hBreakdown['source']
    vol24hUpdatedAt?: string
    vol24hBreakdown?: Vol24hBreakdown
  }
  backing: {
    tvlSol: number
    tvlUsd: number
    poolTokenSupply: number
    mintSupply: number
    supplyDrift: number
    reserveSol: number
    liquidReserveSol?: number
    operatorSol: number
    transferFeeBps: number
    freezeAuthority: string | null
    transferFeeConfigAuthority: string
    managerFeeAccount: string
    pendingWithheldToro: number
    holderCount: number
    historicalAccounts: number
  }
  stakes: StakeEntry[]
  pools: {
    solToro: {
      address: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotSolPerToro: number
      spotUsdPerToro: number
      spreadVsNavPct: number
      vaultSol: number
      vaultToro: number
      tvlUsd: number
    }
    usdcToro: {
      address: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotUsdPerToro: number
      impliedSolPerToro: number
      spreadVsNavPct: number
      vaultUsdc: number
      vaultToro: number
      tvlUsd: number
    }
    tier0Funnel?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotSolPerToro: number
      spreadVsNavPct: number
    }
    tier2Fomo?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotSolPerToro: number
      spreadVsNavPct: number
    }
    tier4Jitosol?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotJitosolPerToro?: number
    }
    tier4bMsol?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotToroPerMsol?: number
      spotMsolPerToro?: number
    }
    tier3bUsdt?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotUsdtPerToro?: number
      spotUsdPerToro?: number
    }
    tier4cInf?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotInfPerToro?: number
      spotToroPerInf?: number
    }
  }
  hero?: {
    yieldMetrics: YieldMetrics
  }
  holders: HolderEntry[]
  holderSummary?: HolderSummary
  holderLeaderboard?: HolderLeaderboardPayload
  recentEvents: ArenaEvent[]
}

export interface SimulationResult {
  ok: boolean
  err: unknown
  unitsConsumed: number
  logs: string[]
}

export interface PrepareMintResponse {
  unsignedTxBase64: string
  userAta: string
  solAmount: number
  estimatedToroOut: number
  navSol: number
  needsEpochCrank: boolean
  simulation: SimulationResult
}

export interface BurnNavImpact {
  burnToro: number
  burnAtoms: string
  tvlSol: number
  supplyBefore: number
  supplyAfter: number
  supplyBurnedPct: number
  navBefore: number
  navAfter: number
  deltaSolPerToro: number
  deltaPct: number
  deltaBps: number
  floorBeforePct: number
  floorAfterPct: number
  floorDeltaPp: number
  valueDonatedUsd: number
}

export interface PrepareBurnResponse {
  unsignedTxBase64: string
  userAta: string
  includeCrank: boolean
  impact: BurnNavImpact
  simulation: SimulationResult
}

export interface ConnectedWallet {
  name: string
  icon?: string
  address: string
  wallet: any
  account: any
}

export interface WalletHookState {
  wallets: any[]
  connected: ConnectedWallet | null
  connecting: boolean
  error: string | null
  connect: (wallet: any) => Promise<void>
  disconnect: () => Promise<void>
  signAndBroadcast: (unsignedTxBase64: string) => Promise<string>
  solBalance: number | null
  toroBalance: number | null
  refreshBalances: () => Promise<void>
}

export type FleetPoolStatus = 'LIVE FILLING' | 'HUNTING FEE' | 'DUAL-CONTROL' | '25% RAKE' | 'KEEPER' | 'IDLE'

export interface FleetPoolRow {
  pool: string
  config: string
  pair: string
  mintA: string
  mintB: string
  tvlUsd: number
  feeRate: number // hundredths of a bp (100 = 1bp, 3000 = 30bp)
  feeBps: number
  protoRate: number // hundredths of a % (2500 = 25%)
  protoPct: number
  tickSpacing: number
  gapBps: number | null
  owedUsd: number
  fillsCount: number
  feeChanges: number
  harvests: number
  dualControl: boolean
  isKeeperPool: boolean
  status: FleetPoolStatus
  statuses: FleetPoolStatus[]
  actionNote?: string
}

export interface FeeLeverSpec {
  id: string
  name: string
  authority: '12Nqk2jy' | '331nEBz4' | 'DUAL (12N + 331)'
  program: string
  rangeLabel: string
  minVal: number
  maxVal: number
  unit: string
  currentValue: number
  currentLabel: string
  activeScope: string
  constraint: string
  arbRole: string
}

export interface LockedLpEntry {
  id: string
  venue: 'RAYDIUM_CLMM' | 'ORCA_CUSTOM_LOCK' | 'T22_FEE_AUTH'
  nftMint: string
  pool: string
  pair: string
  lockerProgram: string
  tvlUsd: number
  inRange: boolean | null
  owedUsd: number
  dualControl: boolean
  crossPoolOverlap?: string
  claimableNote: string
}

export interface KingmakerMetric {
  id: string
  label: string
  value: string
  target: string
  status: 'ACTIVE' | 'SCALING' | 'VERIFIED'
  detail: string
}

export interface NavHistoryPoint {
  ts: string
  navSol: number
  pctFloor: number
  tvlSol: number
  fills: number
  label?: string
}

export interface RecentFillEvent {
  ts: string
  pool: string
  pair: string
  feeBps: number
  estVolUsd: number
  owedUsd: number
}

export interface RigRadar {
  spotVsNavBp: number
  flagshipSpreadBp: number
  detonatorTriggerBp: number
  detonatorDistBp: number
  volPer100bpUsd: number
  detonatorArmed: boolean
}

export interface CaptureModel {
  recoupMaxPct: number
  organicBuyMaxRecoupPct: number
  sideRigUsdLvrRecoupPct: number
  sideRigLstLvrRecoupPct: number
  dynamicEdgeFloorBp: number
  estSelfWaveCostBp: number
  dnOrganicBreakevenPct: number
  externalLpTollBp: number
  externalLpProtoRakePct: number
  sideRigSweptToro: number
  sideRigRecoupedToro: number
  sideRigBurnedToro: number
  holosolEstDailyYieldSol: number
}

export interface AutoDialBanditPool {
  pool: string
  pair: string
  feeBps: number
  fillsPerHr?: number
  owedDeltaUsdPerHr?: number
  lastStep?: string
}

export interface AutoDials {
  effectiveIdleMs: number
  edgeBps: number
  edgeProbeBucket: string
  consecutiveFastSnipes: number
  rollingDrainSolPerHr: number
  estRunwayHours: number
  organicTurboActive: boolean
  recoupMode: string
  feeMode: string
  lastAutoAdjustReason?: string
  updatedAt?: string
  banditPools: AutoDialBanditPool[]
  detonatorHitRatePct: number
  autoHarvestedUsd: number
  lastDialFlips: Array<{ ts?: string; dial?: string; detail?: string }>
}

export interface FleetTelemetryPayload {
  updatedAt: string
  source: 'live-telemetry' | 'state-merged' | 'rpc-fallback'
  summary: {
    orcaAuthAddress: string
    operatorAddress: string
    totalConfigs: number
    totalPools: number
    activePools: number
    totalFleetTvlUsd: number
    protoRake25Count: number
    protoRakeCoveragePct: number
    totalArbFills: number
    totalKeeperWaves: number
    snipedWaves: number
    snipeRatePct: number
    navSol: number
    navGainPct: number
    navVelocityBpsPerDay: number
    feeLeverFlipsTotal: number
    protoUpgradesTotal: number
    harvestsTotal: number
    harvestedUsd: number
    pendingOwedUsd: number
    raydiumLockedLpCount: number
    orcaDualControlLpCount: number
    t22ControlledMintCount: number
    operatorSol: number
    holosolStakedSol: number
  }
  levers: FeeLeverSpec[]
  pools: FleetPoolRow[]
  lockedLps: LockedLpEntry[]
  kingmaker: {
    thesisHeadline: string
    blessingIndex?: {
      toroSolOnly: number
      blendedEmpire: number
      target: number
    }
    scorecard: KingmakerMetric[]
    sidePoolTiers: Array<{
      tier: string
      pair: string
      feeBps: number
      tickSpacing: number
      role: string
      status: string
      poolAddress?: string
      configAddress?: string
      radar?: RigRadar
    }>
  }
  navHistory?: NavHistoryPoint[]
  recentFills?: RecentFillEvent[]
  captureModel?: CaptureModel
  autoDials?: AutoDials
  kingmakerRigs?: Array<{
    pool?: string
    whirlpool?: string
    radar?: RigRadar
  }>
  recentActions: Array<{
    ts: string
    kind: string
    pool: string
    summary: string
    signature?: string
  }>
  empireEngines?: EmpireEnginesPayload
}

export interface EmpireReceiptLink {
  label: string
  amount: string
  detail: string
  signature?: string
  pool?: string
  badge?: string
}

export interface DropInFactoryRig {
  id: string
  pair: string
  pool: string
  feeBps: number
  kind: 'toro_bridge' | 'shid_pair'
  status: 'live' | 'pruned' | 'standby'
  activeOnChain?: boolean
  note?: string
}

export interface EmpireEnginesPayload {
  updatedAt: string
  totalJackpotHarvestedSol: number
  totalJackpotPendingSol: number
  keeper: {
    version: string
    burnRatioPct: number
    redeemRatioPct: number
    activeToroRigs: number
    warChestFloorSol: number
    operatorSol: number
    bidirectionalMuleta: boolean
    bandMode: string
    reverseWavesSniped: number
  }
  meteoraDeadzone: {
    status: string
    daemonName: string
    txVersion: string
    pools: Array<{ pool: string; pair: string; feeAbsorptionPct: number; spreadBps?: number }>
    ticks: number
    deadzoneHits: number
    liveConfirmed: number
    totalNetProfitLamports: number
    recentSig?: string
  }
  harvesterAndJackpots: {
    splitLabel: string
    burnToNavTotalSol: number
    burnToNavPendingSol: number
    burnToNavTotalBps: number
    altDeactivated: number
    altClosed: number
    altTargetCount: number
    altTargetSol: number
    receipts: EmpireReceiptLink[]
  }
  dropInFactory: {
    hotLoadIntervalSec: number
    sunkRentUsd: number
    dormantReactivateUsd: number
    pruneHours: number
    soloLpPct: number
    protoRakePct: number
    liveCount: number
    prunedCount: number
    rigs: DropInFactoryRig[]
  }
  unbrickAndDislocation: {
    unbrickedPool: string
    unbrickedPair: string
    unbrickedTvlUsd: number
    unbrickedMintCount: number
    banditPoolCount: number
    lstDislocationPool: string
    lstDislocationTxBytes: number
    lstDislocationCu: number
    lstDislocationProfitLamports: number
    lstDislocationSig?: string
  }
}

export type InstantExitRoute =
  | 'reserve_stake'
  | 'sanctum_reserve_atomic'
  | 'orca_jup_instant'
  | 'sanctum_bridge_atomic'

export interface ExitFeeBreakdown {
  grossSol: number
  stakePoolFeeBps: number
  stakePoolFeeSol: number
  sanctumUnstakeFeeBps: number
  sanctumUnstakeFeeSol: number
  stakeRentFrontedSol: number
  stakeRentRecoveredInTx: boolean
  totalFeeBps: number
  totalFeeSol: number
  netSolOut: number
}

export interface PrepareRedeemResponse {
  mode: 'redeem'
  route: InstantExitRoute
  routeLabel?: string
  routeReason: string
  unsignedTxBase64: string
  txBase64: string
  userAta: string
  stakeAccount: string | null
  stakeAccountSeed: string | null
  sourceStakeAccount: string
  sourceStakeKind: 'reserve' | 'validator_active' | 'validator_transient' | 'dex_orca_jup'
  signersRequired: 1
  needsEpochCrank: boolean
  toroAmount: number
  toroAtoms: string
  navSol: number
  solUsd: number
  estSolOut: number
  estUsdOut: number
  instantExitCapSol: number
  availableReserveSol: number
  activeHolosolSol: number
  transientHolosolSol: number
  withdrawableStakeSol: number
  sanctumReserveSol: number
  bridgeTopUpSol?: number
  bridgeNeedsSolBalance?: number | null
  dexRouteLabels?: string[]
  feeBreakdown: ExitFeeBreakdown
  simulation: {
    ok: boolean
    err: unknown
    unitsConsumed: number
    logs: string[]
  }
}
