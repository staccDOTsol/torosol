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

export interface ArenaState {
  fetchedAt: string
  protocol?: {
    programId: string
    programData: string
    protocolConfig: string
    protocolConfigInitialized: boolean
    programClosed?: boolean
    protocolConfigBytes: number
    lastDeploySlot: number
    upgradeAuthority: string | null
    moduleMask: number
    moduleMaskHex: string
    liveModuleCount: number
    totalModuleCount: number
    liveModules: readonly string[]
    appUrl: string
    orcaPolConfig: string
    bootstrappedAssets: ReadonlyArray<{
      mint: string
      vault: string
      symbol: string
      name: string
      underlyingMint: string
      pool: string
      feeBps: number
      decimals: number
      module: string
      appUrl: string
    }>
    polMeshPools: Array<{
      id: string
      pair: string
      address: string
      config: string
      quoteMint: string
      quoteSymbol: string
      baseMint: string
      tickSpacing: number
      feePct: number
      protocolRakePct: number
      tickCurrent: number
      liquidity: string
      active: boolean
    }>
  }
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
    /** Null when no volume source answered. */
    vol24hUsd: number | null
    vol24hSource?: 'onchain' | 'unavailable' | (string & {})
    vol24hUpdatedAt?: string | null
  }
  backing: {
    tvlSol: number
    tvlUsd: number
    poolTokenSupply: number
    /** Read from the stake pool account. Missing on answers cached by older versions. */
    solDepositFeeBps?: number | null
    solReferralFeePct?: number | null
    solWithdrawalFeeBps?: number | null
    mintSupply: number | null
    supplyDrift: number | null
    reserveSol: number
    liquidReserveSol?: number
    operatorSol: number
    transferFeeBps: number | null
    nextEpochFeeBps?: number | null
    nextFeeEpoch?: number | null
    scheduledFeeEtaHours?: number | null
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
      spotSolPerToro: number | null
      spotUsdPerToro: number | null
      spreadVsNavPct: number | null
      vaultSol: number | null
      vaultToro: number | null
      tvlUsd: number | null
    }
    usdcToro: {
      address: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotUsdPerToro: number | null
      impliedSolPerToro: number | null
      spreadVsNavPct: number | null
      vaultUsdc: number | null
      vaultToro: number | null
      tvlUsd: number | null
    }
    tier0Funnel?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotSolPerToro: number | null
      spreadVsNavPct: number | null
    }
    tier2Fomo?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotSolPerToro: number | null
      spreadVsNavPct: number | null
    }
    tier4Jitosol?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotJitosolPerToro?: number | null
    }
    tier4bMsol?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotToroPerMsol?: number | null
      spotMsolPerToro?: number | null
    }
    tier3bUsdt?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotUsdtPerToro?: number | null
      spotUsdPerToro?: number | null
    }
    tier4cInf?: {
      address: string
      config: string
      liquidity: string
      active: boolean
      tickCurrent: number
      feePct: number
      protocolRakePct: number
      spotInfPerToro?: number | null
      spotToroPerInf?: number | null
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
  valueDonatedUsd: number | null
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
  connect: (wallet: any) => Promise<ConnectedWallet | null>
  connectOneTap: () => Promise<ConnectedWallet | null>
  disconnect: () => Promise<void>
  signAndBroadcast: (unsignedTxBase64: string, walletOverride?: ConnectedWallet) => Promise<string>
  signAndBroadcastBatch: (
    unsignedTxsBase64: string[],
    walletOverride?: ConnectedWallet,
    onProgress?: (label: string) => void,
  ) => Promise<string[]>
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
  tvlUsd: number | null
  inRange: boolean | null
  owedUsd: number | null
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
  navSol: number | null
  pctFloor: number
  tvlSol: number | null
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
    totalFleetTvlUsd: number | null
    protoRake25Count: number
    protoRakeCoveragePct: number
    totalArbFills: number
    totalKeeperWaves: number
    snipedWaves: number
    snipeRatePct: number
    navSol: number | null
    navGainPct: number | null
    navVelocityBpsPerDay: number | null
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
  navSol: number | null
  solUsd: number | null
  estSolOut: number
  estUsdOut: number | null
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

export type PageTab = 'terminal' | 'launchpad' | 'router' | 'fleet'

export type CandleTimeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1d'

export interface CandleBar {
  time: number
  open: number
  high: number
  low: number
  close: number
  navFloor: number | null
  volSol: number
  volUsd: number | null
  burnsCount: number | null
  swapsCount: number | null
}

export interface CandleBurnMarker {
  time: number
  toroBurned: number
  navAfter: number | null
  sig: string
  label: string
}

export type CandlesStatus = 'ok' | 'stale' | 'no_market' | 'unavailable'

export interface CandlesResponse {
  mint: string
  tf: CandleTimeframe
  source: string
  updatedAt: string
  status: CandlesStatus
  reason: string | null
  /** ISO time of the newest bucket that contains a trade. */
  lastTradeAt: string | null
  /** Transactions in this period that could not be read, so their trades may be missing. Null when unknown. */
  unreadTrades?: number | null
  latestSpotSol: number | null
  latestNavFloorSol: number | null
  candles: CandleBar[]
  burnMarkers: CandleBurnMarker[]
}

export type ProtocolEventKind =
  | 'BURN'
  | 'SWAP'
  | 'MINT'
  | 'REDEEM'
  | 'CRANK_60_40'
  | 'FEE_LEVER'
  | 'LAUNCH_LST'
  | 'WRAP'
  | 'UNWRAP'
  | 'ROUTER_SWAP'
  | (string & {})

export interface ProtocolEventItem {
  sig: string
  ixIndex: number
  slot: number
  blockTime: number
  kind: ProtocolEventKind
  decodeSource: 'emit_cpi' | 'emit' | 'tx_parse' | (string & {})
  mint: string
  symbol: string
  actor: string
  amountIn: number
  amountOut: number
  toroBurned: number
  navAfter: number | null
  feeBps: number | null
  label: string
  detail: string
  isNew?: boolean
}

export interface ProtocolEventsResponse {
  updatedAt: string
  source: string
  totalBurntToroSol: number
  totalBurnsCount: number
  events: ProtocolEventItem[]
}

export type AggroPresetKey = 'Chill' | 'Balanced' | 'MostAggro'
export type FeeLeverModeKey = 'AutoTwap' | 'Hybrid' | 'CreatorSet'
export type LaunchedAssetKind = 'TOROSOL' | 'LAUNCHED_LST' | 'WRAPPED_SPL_T22'

export interface LaunchedAssetItem {
  mint: string
  symbol: string
  name: string
  kind: LaunchedAssetKind
  underlyingMint: string
  torosolPool: string
  aggroPreset: AggroPresetKey
  feeMode: FeeLeverModeKey
  currentFeeBps: number | null
  navFloorSol: number | null
  spotPriceSol: number | null
  premiumBps: number | null
  tvlSol: number | null
  vol24hUsd: number | null
  totalBurned: number
  totalToroSolBurned: number
  creator: string
  createdSlot: number
  latestActivitySlot?: number | null
  latestActivitySignature?: string | null
  latestActivityAt?: number | null
  latestActivitySource?: string | null
  liveOnChain: boolean
  playableNow?: boolean
  imageUrl?: string
  metadataUrl?: string
  sparkline?: number[]
  spotSparkline?: number[]
  floorGainPct?: number | null
  wrapDepth?: number
  stackedFloorMultiplier?: number | null
  protocolSinkBps?: number
  crankTipBps?: number
  creatorHarvestBps?: number
  burnShareBps?: number
  addLiqShareBps?: number
  managedPairPda?: string
  hasManagedPair?: boolean
  onChainCreator?: string
  creatorRenounced?: boolean
  vaultId?: string
  nextEpochFeeBps?: number | null
  nextFeeEpoch?: number | null
  scheduledFeeEtaHours?: number | null
  pendingWithheldAtoms?: string
  pendingLiftPct?: number
  authorities?: {
    mintAuthority: string | null
    freezeAuthority: string | null
    transferFeeConfigAuthority: string | null
    withdrawWithheldAuthority: string | null
    feeAuthorityOwner: string | null
    feeAuthorityKind: 'EOA Wallet' | 'Program PDA' | 'Program Account' | 'Revoked'
  }
  programAuthority?: {
    programId: string
    programData: string
    upgradeAuthority: string | null
    lastDeploySlot: number
    auditStatus: string
  }
  feeRails?: {
    transferFeeBps: number | null
    nextEpochTransferFeeBps: number | null
    nextTransferFeeEpoch: number | null
    scheduledFeeEtaHours: number | null
    solDepositFeeBps: number | null
    solWithdrawalFeeBps: number | null
    nextSolWithdrawalFeeBps: number | null
    wrapFeeBps: number | null
    unwrapFeeBps: number | null
    slotRefEnabled: boolean
    slotRefFloorBps: number
    slotRefCapBps: number
    slotRefSlowFloorBps: number
    slotRefSlowCapBps: number
  }
}

export interface AssetsResponse {
  updatedAt: string
  totalToroRigs: number
  totalBurntToroSol: number
  assets: LaunchedAssetItem[]
  rigs?: Array<{
    id: string
    pair: string
    pool: string
    feeBps: number
    kind: string
    status: string
    activeOnChain?: boolean
  }>
}

export type ExploreSortKey = 'activity' | 'climb' | 'tvl' | 'burned' | 'new'
export type ExploreKindFilter = 'all' | 'lst' | 'wrap'
export type AggroSlug = 'chill' | 'balanced' | 'aggro'
export type ExploreAggroFilter = 'all' | AggroSlug
export type TokenActionKey = 'trade' | 'mint' | 'wrap' | 'crank'
export type FleetViewKey = 'map' | 'heatmap' | 'dials' | 'pol'

export type AppRoute =
  | { view: 'terminal'; mint: string; tf: CandleTimeframe; action: TokenActionKey; ref: string | null }
  | { view: 'explore'; sort: ExploreSortKey; kind: ExploreKindFilter; aggro: ExploreAggroFilter; q: string }
  | { view: 'create'; mode: 'lst' | 'wrap'; aggro: AggroSlug; underlying: string }
  | { view: 'router'; inMint: string; outMint: string; amount: string; ref: string | null }
  | { view: 'fleet'; rig: string | null; subview: FleetViewKey }
  | { view: 'portfolio'; wallet: string | null }

export interface PortfolioAllocationItem {
  symbol: string
  mint: string
  valueSol: number
  valueUsd: number | null
  pct: number | null
  color: string
}

export interface PortfolioHoldingItem {
  mint: string
  symbol: string
  name: string
  kind: 'TOROSOL' | 'LAUNCHED_LST' | 'WRAPPED_SPL_T22' | 'NATIVE_SOL' | (string & {})
  tokenProgram: string
  balance: number
  decimals: number
  navFloorSol: number | null
  spotPriceSol: number | null
  floorValueSol: number | null
  floorValueUsd: number | null
  spotValueSol: number | null
  autoFloorGainSol: number | null
  floorGainPct: number | null
  aggroPreset?: AggroPresetKey
  imageUrl?: string
  sparkline?: number[]
  spotSparkline?: number[]
  wrapDepth?: number
}

export interface PortfolioActivityItem {
  sig: string
  kind: string
  blockTime: number
  toroBurned: number
  amountIn: number
  amountOut: number
  label: string
  detail: string
}

export interface PortfolioResponse {
  wallet: string
  updatedAt: string
  solUsd: number | null
  navSol: number | null
  spotSol: number | null
  summary: {
    nativeSol: number
    toroSolBalance: number
    toroSolFloorValueSol: number | null
    toroSolSpotValueSol: number | null
    totalFloorValueSol: number | null
    totalFloorValueUsd: number | null
    totalSpotValueSol: number | null
    totalSpotValueUsd: number | null
    autoFloorGainSol: number | null
    autoFloorGainUsd: number | null
    autoFloorGainPct: number | null
    vsPlainSolDeltaSol: number | null
    holderRank: number | null
    totalHolders: number
    holderPercentile: number | null
    holderTier: string
    totalToroBurned: number
    burnsCount: number
    keeperBountiesSol: number
    cranksCount: number
    costBasisSol: number | null
    unrealizedPnlSol: number | null
    realizedPnlSol: number
  }
  allocation: PortfolioAllocationItem[]
  holdings: PortfolioHoldingItem[]
  recentActivity: PortfolioActivityItem[]
}

export interface MetadataUploadResult {
  hash: string
  imageUrl: string
  metadataUrl: string
  metadata: {
    name: string
    symbol: string
    description: string
    image: string
    external_url?: string
    attributes?: Array<{ trait_type: string; value: string | number }>
    extensions?: Record<string, string>
  }
}

export interface CreateLaunchpadViewProps {
  initialMode: 'lst' | 'wrap'
  initialAggro: AggroSlug
  initialUnderlying: string
  assets?: LaunchedAssetItem[]
  assetsLoading?: boolean
  assetsCatalogAvailable?: boolean
  rigs?: NonNullable<AssetsResponse['rigs']>
  events?: ProtocolEventItem[]
  walletAddress: string | null
  walletConnected: boolean
  onOpenConnectWallet: () => void
  onConnectOneTap?: () => Promise<ConnectedWallet | null>
  onRequestWalletLaunch?: (callback: (w: ConnectedWallet) => void) => void
  onSignAndBroadcast?: (unsignedTxBase64: string, walletOverride?: ConnectedWallet) => Promise<string>
  onSignAndBroadcastBatch?: (
    unsignedTxsBase64: string[],
    walletOverride?: ConnectedWallet,
    onProgress?: (label: string) => void,
  ) => Promise<string[]>
  onRefreshBalances?: () => Promise<void> | void
  onRefreshAssets?: () => void
  onSyncQuery: (patch: { mode?: 'lst' | 'wrap'; aggro?: AggroSlug; underlying?: string }) => void
  onNavigateToken: (mint: string, opts?: { action?: TokenActionKey }) => void
  onNavigateExplore: () => void
  toroNavSol: number | null
  solUsd: number | null
}

export interface ExploreDiscoveryViewProps {
  assets: LaunchedAssetItem[]
  loading: boolean
  totalToroRigs: number
  totalBurntToroSol: number
  totalVol24hUsd: number | null
  solUsd: number | null
  toroNavSol: number | null
  sort: ExploreSortKey
  kind: ExploreKindFilter
  aggro: ExploreAggroFilter
  query: string
  walletAddress: string | null
  onSyncFilters: (patch: {
    sort?: ExploreSortKey
    kind?: ExploreKindFilter
    aggro?: ExploreAggroFilter
    q?: string
  }) => void
  onSelectToken: (mint: string, opts?: { action?: TokenActionKey }) => void
  onNavigateCreate: (opts?: { mode?: 'lst' | 'wrap'; aggro?: AggroSlug; underlying?: string }) => void
  onOpenSwap?: (inMint: string, outMint: string, amount?: string) => void
}
