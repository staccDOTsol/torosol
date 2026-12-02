#!/usr/bin/env bun
/**
 * 03_keeper_service.ts — v2 Self-Tuning Autonomous 24/7 Matador Arber-Inducer
 *
 * Self-iterating real-time controllers:
 *   1. Zero-Ping-Pong Ratio-Aware Rebalancer:
 *      - Computes exact CLMM SOL/toroSOL ratio before touching SP12tWFx so we NEVER ping-pong
 *        WithdrawSol <-> DepositSol and NEVER leak needless 2% T22 self-burns to external holders.
 *   2. Adaptive Muleta Edge Self-Tuner (18..55 bps):
 *      - Measures real-time Sanctum bot fill speed after every CLMM Kingmaker wave:
 *        * Fast snipe (<30s) → tightens edge -2 bps (down to 18 bps floor) to minimize spread cost.
 *        * Unsniped (>90s)   → widens edge +5 bps (up to 55 bps cap) so Jito bots always bite.
 *   3. Dust-Trade Filter (12 bps):
 *      - Tiny $0.01-$1 dust buys still trigger burn-loop immediately, but NEVER stall upward walks.
 *   4. Real-Time Equity Tracker + High-Water Circuit Breaker:
 *      - Logs live total SOL-equivalent equity every tick; auto-pauses Muleta if equity ever
 *        draws down > MAX_EQUITY_DRAWDOWN_SOL below watermark while keeping burns/fees/OOR live.
 *   5. RPC Failover + Zero Stale-State Races:
 *      - Automatically rotates between primary & backup Helius RPC on transient network errors,
 *        and skips to fresh chain read after any position/balance mutation (zero Custom:6009).
 */

import {
  ComputeBudgetProgram,
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
} from '@solana/spl-token'
import fs from 'node:fs'
import {
  KEEPER_STATE_FILE,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
  RPC_URL,
  SOL_USDC_ORACLE_POOL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
} from './config'
import {
  fetchMintTransferFeeBps,
  fetchStakePoolState,
  reserveRentFloor,
  STAKE_ACCOUNT_SIZE,
  findWithheldAccounts,
  ixBurnChecked2022,
  ixCleanupRemovedValidatorEntries,
  ixDepositSol,
  ixIncreaseAdditionalValidatorStake,
  ixIncreaseValidatorStake,
  ixUpdateStakePoolBalance,
  ixUpdateValidatorListBalance,
  ixWithdrawSol,
  ixWithdrawWithheldFromAccounts,
  ixWithdrawWithheldFromMint,
  parseMintTransferFeeData,
  parseStakePoolData,
  parseValidatorListData,
  validatorStakePairs,
} from './sanctum'
import { getTokenBalanceAndWithheld, log, parseTokenBalanceAndWithheld, simulateOrSendTx, sleep } from './tx'
import { ACTIVE_AGGRO_PRESET, ACTIVE_AGGRO_PROFILE, runUniversalProtocolDials } from './lib_protocol_dials'
import { computeKeeperBandBounds, computeKeeperSurgeThresholdsPct } from './lib/epoch_fee_math'
import {
  ANTI_PINGPONG_CROSS_COOLDOWN_MS,
  capEmergencyRedeemTokens,
  computeSolReplenishPolicy,
  REPLENISH_MIN_STEP_TORO_ATOMS,
  shouldRunCompactAskRestock,
} from './lib/keeper_inventory_math'
import {
  buildAtomicProceedsSplitIx,
  computeProceedsSplitLamports,
  flushCombinedProceedsSplits,
  PROCEEDS_SPLIT_MIN_USD,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  recordAtomicProceedsSplit,
  setProceedsSplitSolUsdPrice,
} from './lib_proceeds_split'
import {
  alignTickCeil,
  alignTickFloor,
  computeAmountsForLiquidity,
  computeLiquidityForAmounts,
  deriveAta,
  deriveOraclePda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixCollectFeesV2,
  ixCollectProtocolFeesV2,
  ixDecreaseLiquidityV2,
  ixIncreaseLiquidityV2,
  ixInitializeDynamicTickArray,
  ixRepositionLiquidityV2,
  ixSetFeeRate,
  ixSwapV2,
  ixUpdateFeesAndRewards,
  parsePosition,
  parseWhirlpool,
  priceToSqrtPriceX64,
  priceToTickIndex,
  Q64,
  sqrtPriceX64ToPrice,
  tickIndexToSqrtPriceX64,
} from './whirlpool'

// ------------------------------------------------------------------- tuning knobs
const DRY_RUN = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true'
const FAST_TICK_MS = Number(process.env.FAST_TICK_MS ?? '4000') // 4s ticks + smart wake sleep (exact 12s wave cadence, zero quantization overshoot!)
const BURN_TICK_MS = Number(process.env.BURN_TICK_MS ?? '600000') // 10m full GPA sweep (all 59 known vaults already read every 4s!)
const COLLECT_TICK_MS = Number(process.env.COLLECT_TICK_MS ?? '300000')
const MULETA_ENABLED = process.env.MULETA_ENABLED !== '0'
const MULETA_IDLE_OVERRIDE_MS = process.env.MULETA_IDLE_OVERRIDE_MS ? Number(process.env.MULETA_IDLE_OVERRIDE_MS) : null
const MULETA_IDLE_MS = Number(process.env.MULETA_IDLE_MS ?? '12000') // Base turbo cadence (10-12s organic turbo; 12-45s adaptive runway cruise!)
const MULETA_MIN_EDGE_BPS_OVERRIDE = process.env.MULETA_MIN_EDGE_BPS ? Number(process.env.MULETA_MIN_EDGE_BPS) : null
const MULETA_MIN_EDGE_BPS = MULETA_MIN_EDGE_BPS_OVERRIDE ?? 7 // Wave 9 Jito-Tip Frontier Prober abs floor: high>=450B->7bp, mid>=200B->8bp, low<200B->10bp
const MULETA_MAX_EDGE_BPS = Number(process.env.MULETA_MAX_EDGE_BPS ?? '45')
const MULETA_UNSNIPED_MS = Number(process.env.MULETA_UNSNIPED_MS ?? '35000') // Wave 9: fast 35s unsniped backoff (+2bp + 20m auto-decaying bucket lock!)
const EDGE_BUCKET_LOCK_MS = Number(process.env.EDGE_BUCKET_LOCK_MS ?? '600000') // 10m floor lock per L-bucket (auto-decays -1bp on expiry!)
const EDGE_PROBE_STREAK = Number(process.env.EDGE_PROBE_STREAK ?? '12') // 12 consecutive <=6s fast snipes -> auto-probe -1bp lower!
const ORGANIC_TURBO_WINDOW_MS = Number(process.env.ORGANIC_TURBO_WINDOW_MS ?? '900000') // 15m organic turbo window after any external trade or side-rig sweep!
const BURN_RATIO_PCT = BigInt(
  Math.max(0, Math.min(100, Math.round(Number(process.env.BURN_RATIO_PCT ?? '60')))),
) // Stacc executive order: burn exactly 60% of harvested T22 toroSOL fees -> NAV; redeem remaining 40% -> liquid SOL in 331n!
const REDEEM_RATIO_PCT = 100n - BURN_RATIO_PCT // 40% redeemed to liquid SOL (or held/recycled in 331n inventory when ReserveStake tight)
const RECOUP_MAX_PCT = BigInt(process.env.RECOUP_MAX_PCT ?? String(REDEEM_RATIO_PCT)) // Synced with 40% redeem share (60% burn / 40% SOL)
const ORGANIC_BUY_MAX_RECOUP_PCT = BigInt(process.env.ORGANIC_BUY_MAX_RECOUP_PCT ?? '35') // Wave 9 pure organic buys: <=35% recoup (>=65% burn, 100% burn when debt=0!)
const EXTERNAL_DUMP_MAX_RECOUP_PCT = BigInt(process.env.EXTERNAL_DUMP_MAX_RECOUP_PCT ?? '95') // External sell dumps: <=95% recoup (>=5% burn to NAV!)
const SIDE_RIG_USD_RECOUP_PCT = BigInt(process.env.SIDE_RIG_USD_RECOUP_PCT ?? '60') // 60% (120bp) LVR-first recoup on USD/SOL side rigs, 40% burn
const SIDE_RIG_LST_RECOUP_PCT = BigInt(process.env.SIDE_RIG_LST_RECOUP_PCT ?? '35') // 35% (70bp) LVR-first recoup on low-IL LST side rigs, 65% burn
const SIDE_RIG_MIN_SWEEP_ATOMS = BigInt(process.env.SIDE_RIG_MIN_SWEEP_ATOMS ?? '100000') // 0.0001 toroSOL instant (<4s) side-rig vault sweep
const LST_QUOTE_MINTS = new Set<string>([
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', // mSOL
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm', // INF
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1', // bSOL
  'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v', // jupSOL
])
const PRIO_FEE = Number(process.env.PRIO_FEE ?? '4000') // 4k microLamports (~0.000001 SOL/tx, ~950ms confirm!)
const MIN_COLLECT_LAMPORTS = BigInt(process.env.MIN_COLLECT_LAMPORTS ?? '1000000') // 0.001 SOL worth of LP+proto fees
const SIDE_RIG_COLLECT_TICK_MS = Number(process.env.SIDE_RIG_COLLECT_TICK_MS ?? '900000') // 15m auto-claim cadence for all 7 side rigs (LP + 12N config proto fees!)
const MIN_SIDE_RIG_COLLECT_SOL = Number(process.env.MIN_SIDE_RIG_COLLECT_SOL ?? '0.00035') // ~$0.025 (>=35x tx fee) min accrued across LP+proto on any side rig
const USDT_MINT_STR = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
const MAX_DAILY_BAIT_SOL = Number(process.env.MAX_DAILY_BAIT_SOL ?? '1000000') // Uncapped by default ("nocaps"); still honors env override & logs dailyBait telemetry
const MAX_EQUITY_DRAWDOWN_SOL = Number(process.env.MAX_EQUITY_DRAWDOWN_SOL ?? '1000000') // Uncapped by default ("nocaps"); still honors env override & logs eq/highWater telemetry
const MIN_SOL_RESERVE = Number(process.env.MIN_SOL_RESERVE ?? '0.18')
const SOL_DEPLOY_FLOOR = Math.max(MIN_SOL_RESERVE, Number(process.env.SOL_DEPLOY_FLOOR ?? '0.25')) // Rock-solid 0.25 SOL operational safety floor (matches lib_fleet_to_floor & Deadzone 0.25 SOL floor!)
const SOL_REPLENISH_TARGET_SOL = Math.max(
  SOL_DEPLOY_FLOOR + 0.15,
  Number(process.env.SOL_REPLENISH_TARGET_SOL ?? '0.65'),
) // Top 331n liquid SOL up to ~0.65 SOL via fee-waived WithdrawSol whenever SOL inventory runs tight!
const SOL_REPLENISH_TARGET_LAM = BigInt(Math.floor(SOL_REPLENISH_TARGET_SOL * LAMPORTS_PER_SOL))
const SOL_REPLENISH_COOLDOWN_MS = Number(process.env.SOL_REPLENISH_COOLDOWN_MS ?? '45000')
// v2.73 2-Tier Anti-Silence Self-Recovery Ladder (Principal Rebalance — NEVER taxed by 1% proceeds split!)
const COMPACT_ASK_MIN_TORO_ATOMS = 120_000_000n // 0.12 toroSOL ask floor before Tier 1A compact ask-restock
const COMPACT_ASK_DUST_L_TORO_ATOMS = 140_000_000n // 0.14 toroSOL floor when Flagship L < MIN_WAVE_LIQUIDITY
const COMPACT_ASK_TARGET_TORO_ATOMS = 160_000_000n // 0.16 toroSOL post-restock target (disjoint from -0.25 >= 0.18!)
const COMPACT_ASK_MIN_NATIVE_LAM = 400_000_000n // >= 0.40 SOL native required to run Tier 1A DepositSol
const COMPACT_ASK_POST_FLOOR_LAM = 300_000_000n // strictly keep >= 0.30 SOL native post-mint (>> 0.25 SOL_DEPLOY_FLOOR)
const COMPACT_ASK_MAX_MINT_LAM = 250_000_000n // <= 0.25 SOL max mint per Tier 1A restock
const COMPACT_ASK_MIN_MINT_LAM = 50_000_000n // >= 0.05 SOL min mint per Tier 1A restock
const COMPACT_ASK_COOLDOWN_MS = Number(process.env.COMPACT_ASK_COOLDOWN_MS ?? '45000')
const SILENCE_WATCHDOG_MS = Number(process.env.SILENCE_WATCHDOG_MS ?? '60000') // 60s continuous silence before Tier 2 Core trim
const SILENCE_TRIM_COOLDOWN_MS = Number(process.env.SILENCE_TRIM_COOLDOWN_MS ?? '180000') // 180s anti-thrash cooldown on Tier 2
const SILENCE_TRIM_PCT = 9n // 9% trim of single deepest Core SOL/toroSOL rig (NEVER closes position, 0% split!)
const MAX_FLAGSHIP_SOL_DEPLOY_LOW = Math.max(0.05, Number(process.env.MAX_FLAGSHIP_SOL_DEPLOY_LOW ?? '0.22')) // Tier 0 (<0.50 SOL): 0.22 SOL
const MAX_FLAGSHIP_SOL_DEPLOY_BASE = Math.max(
  MAX_FLAGSHIP_SOL_DEPLOY_LOW,
  Number(process.env.MAX_FLAGSHIP_SOL_DEPLOY ?? '0.35'),
) // Tier 1 (0.50..1.00 SOL): 0.35 SOL
const MAX_FLAGSHIP_SOL_DEPLOY_MID = Math.max(
  MAX_FLAGSHIP_SOL_DEPLOY_BASE,
  Number(process.env.MAX_FLAGSHIP_SOL_DEPLOY_MID ?? '0.50'),
) // Tier 2 (1.00..2.00 SOL): 0.50 SOL
const MAX_FLAGSHIP_SOL_DEPLOY_HIGH = Math.max(
  MAX_FLAGSHIP_SOL_DEPLOY_MID,
  Number(process.env.MAX_FLAGSHIP_SOL_DEPLOY_HIGH ?? '0.75'),
) // Tier 3 (2.00..3.00 SOL): 0.75 SOL
const MAX_FLAGSHIP_SOL_DEPLOY_DEEP = Math.max(
  MAX_FLAGSHIP_SOL_DEPLOY_HIGH,
  Number(process.env.MAX_FLAGSHIP_SOL_DEPLOY_DEEP ?? '1.00'),
) // Tier 4 (>=3.00 SOL): 1.00 SOL flagship LP depth while keeping multi-SOL warchest liquid in 331n!
const MAX_FLAGSHIP_SOL_DEPLOY_LOW_LAM = BigInt(Math.floor(MAX_FLAGSHIP_SOL_DEPLOY_LOW * LAMPORTS_PER_SOL))
const MAX_FLAGSHIP_SOL_DEPLOY_BASE_LAM = BigInt(Math.floor(MAX_FLAGSHIP_SOL_DEPLOY_BASE * LAMPORTS_PER_SOL))
const MAX_FLAGSHIP_SOL_DEPLOY_MID_LAM = BigInt(Math.floor(MAX_FLAGSHIP_SOL_DEPLOY_MID * LAMPORTS_PER_SOL))
const MAX_FLAGSHIP_SOL_DEPLOY_HIGH_LAM = BigInt(Math.floor(MAX_FLAGSHIP_SOL_DEPLOY_HIGH * LAMPORTS_PER_SOL))
const MAX_FLAGSHIP_SOL_DEPLOY_DEEP_LAM = BigInt(Math.floor(MAX_FLAGSHIP_SOL_DEPLOY_DEEP * LAMPORTS_PER_SOL))
function dynamicMaxFlagshipSolDeployLam(nativeLamports: bigint): bigint {
  if (nativeLamports >= 3_000_000_000n) return MAX_FLAGSHIP_SOL_DEPLOY_DEEP_LAM
  if (nativeLamports >= 2_000_000_000n) return MAX_FLAGSHIP_SOL_DEPLOY_HIGH_LAM
  if (nativeLamports >= 1_000_000_000n) return MAX_FLAGSHIP_SOL_DEPLOY_MID_LAM
  if (nativeLamports >= 500_000_000n) return MAX_FLAGSHIP_SOL_DEPLOY_BASE_LAM
  return MAX_FLAGSHIP_SOL_DEPLOY_LOW_LAM
}
const RESERVE_CUSHION_SOL = Number(process.env.RESERVE_CUSHION_SOL ?? '0.005') // Liquid cushion kept in ReserveStake (>2x above 0.00228 rent floor)
const TARGET_MAX_STAKE_RATIO = Number(process.env.TARGET_MAX_STAKE_RATIO ?? '0.20') // Stacc 20/80 policy: max 20% staked on Holosol, >=80% liquid ReserveStake for holder exits!
const AUTO_DELEGATE_AMOUNT_SOL = Number(process.env.AUTO_DELEGATE_AMOUNT_SOL ?? '1.0')
// Wave 10 Dynamic Flagship Band-Width Auto-Dial (calm tight max-L vs organic momentum burst wide),
// anchored dynamically to live T22 mint-arb break-even be = 1 / (1 - t22Bps / 10_000):
//   Tight: [be * 1.0028, be * 1.0080] (at 200bp: [1.0233x, 1.0286x]; at 300bp: [1.0338x, 1.0392x]; at 150bp: [1.0181x, 1.0234x])
//   Wide:  [be * 1.0020, be * 1.0128] (at 200bp: [1.0224x, 1.0335x]; at 300bp: [1.0330x, 1.0441x]; at 150bp: [1.0173x, 1.0282x])
const BAND_LOW_MULT_OVERRIDE = process.env.BAND_LOW_MULT ? Number(process.env.BAND_LOW_MULT) : null
const BAND_HIGH_MULT_OVERRIDE = process.env.BAND_HIGH_MULT ? Number(process.env.BAND_HIGH_MULT) : null
// Wave 10 Bidirectional Below-NAV Reverse-Arb Wave on ENoKoKnK (2bp SOL/toroSOL funnel — 0 rent, 0% T22 loss!)
const REVERSE_MULETA_ENABLED = process.env.REVERSE_MULETA_ENABLED !== '0'
const REVERSE_MULETA_POOL = process.env.REVERSE_MULETA_POOL ?? 'ENoKoKnK5rooSn7Xu4vqdaJF2q3DxT3AfawLsFRfBy8A'
const REVERSE_MULETA_IDLE_MS = Number(process.env.REVERSE_MULETA_IDLE_MS ?? '60000') // >= 60s between reverse waves
const REVERSE_MULETA_EDGE_BPS = Number(process.env.REVERSE_MULETA_EDGE_BPS ?? '9') // Target ~9bp below revArbLine
const REVERSE_MULETA_MIN_RESERVE_SOL = Number(process.env.REVERSE_MULETA_MIN_RESERVE_SOL ?? '0.45') // Only when ReserveStake has >= 0.45 SOL for bot redemption
const REVERSE_MULETA_MIN_NATIVE_SOL = Number(process.env.REVERSE_MULETA_MIN_NATIVE_SOL ?? '0.22') // Strict 331 >= 0.22 SOL guard
const REVERSE_MULETA_MIN_TORO_WALLET = Number(process.env.REVERSE_MULETA_MIN_TORO_WALLET ?? '0.10')
const REVERSE_MULETA_MIN_LP_TORO_SHARE = Number(process.env.REVERSE_MULETA_MIN_LP_TORO_SHARE ?? '0.55')
const REVERSE_MULETA_MAX_TORO_ATOMS = BigInt(process.env.REVERSE_MULETA_MAX_TORO_ATOMS ?? '60000000') // <= 0.06 toroSOL cap per reverse nudge
const REVERSE_MULETA_UNSNIPED_MS = Number(process.env.REVERSE_MULETA_UNSNIPED_MS ?? '45000') // 45s unsniped window; 2 consecutive -> 15m backoff
const REVERSE_MULETA_BACKOFF_MS = Number(process.env.REVERSE_MULETA_BACKOFF_MS ?? '900000') // 15m backoff after 2 consecutive unsniped reverse waves
// Wave 10 Universal Protocol Auto-Dials cadence (T22, SP12tWFx LST fees, side-rig health, proto rake)
const PROTOCOL_DIALS_TICK_MS = Number(process.env.PROTOCOL_DIALS_TICK_MS ?? '600000') // 10m cadence outside pending snipe window
const PROCEEDS_SPLIT_FLUSH_TICK_MS = Number(process.env.PROCEEDS_SPLIT_FLUSH_TICK_MS ?? String(5 * 60_000)) // 5m cross-engine >=$1.10 Fy61NW batch flusher
const DUST_MOVE_FILTER_BPS = Number(process.env.DUST_MOVE_FILTER_BPS ?? '8')
const MIN_CLAIM_ATOMS = BigInt(process.env.MIN_CLAIM_ATOMS ?? '150000') // 0.00015 toroSOL so small-bid waves sweep/burn every cycle
const MIN_WAVE_SOL_BID = BigInt(process.env.MIN_WAVE_SOL_BID ?? '10000000') // 0.010 SOL min bid for Muleta/recovery (prevents 0.0003 SOL dust waves!)
const MIN_WAVE_LIQUIDITY = BigInt(process.env.MIN_WAVE_LIQUIDITY ?? '8000000000') // 8B min active L (blocks L=0B blown-band waves & bogus edge locks!)
const MAX_ANCHOR_BELOW_TICKS = Number(process.env.MAX_ANCHOR_BELOW_TICKS ?? '600') // Hard anchorLow clamp (prevents -16984/-7192 tick-array rent blowups!)
const MAX_POSITION_WIDTH_TICKS = Number(process.env.MAX_POSITION_WIDTH_TICKS ?? '1200') // Auto-heal position if width > 1200 ticks
const MAX_INIT_TICK_ARRAY_DIST = Number(process.env.MAX_INIT_TICK_ARRAY_DIST ?? '1500') // Refuse dynamic tick-array init >2 arrays away from spot
// Config-wide Orca protocol-fee sweep (src/07_fee_sweep.ts): every pool under EVERY WhirlpoolsConfig we are the
// collect authority on, not just the two toroSOL pools collected in step 6. OFF unless FEE_SWEEP_TICK_MS is set
// (86400000 = daily). Runs as a detached child process so it can never stall the tick loop.
const FEE_SWEEP_TICK_MS = Number(process.env.FEE_SWEEP_TICK_MS ?? '0')
const FEE_SWEEP_MIN_USD = process.env.FEE_SWEEP_MIN_USD ?? '0.05'
const FEE_SWEEP_PAYER = process.env.FEE_SWEEP_PAYER ?? '' // keypair path; default = manager (the sweep refuses to dip MIN_SOL_RESERVE)
const FEE_SWEEP_MARKER = `${STATE_DIR}/fee_sweep_last_run`
const KINGMAKER_RIGS_FILE = `${STATE_DIR}/kingmaker_rigs.json`
const GRAPH_BRIDGE_RIGS_FILE = `${STATE_DIR}/graph_bridge_rigs.json`
// Wave 12 Strict +EV Net-Equity Growth Auto-Throttle (protects & grows ~/hooked.json SOL over time!)
const EQUITY_WINDOW_2H_MS = 7_200_000 // 2h rolling equity window (1 sample/min, max 130 samples)
const EV_THROTTLE_DRAIN_SOL_PER_HR = Number(process.env.EV_THROTTLE_DRAIN_SOL_PER_HR ?? '0.005')
const EV_THROTTLE_2H_DROP_SOL = Number(process.env.EV_THROTTLE_2H_DROP_SOL ?? '0.015')
const EV_THROTTLE_MIN_MS = Number(process.env.EV_THROTTLE_MIN_MS ?? '25000') // 25s mild throttle
const EV_THROTTLE_MAX_MS = Number(process.env.EV_THROTTLE_MAX_MS ?? '60000') // 60s heavy dead-tape throttle

// Wave 9 Asymmetric Fee Surfing Ladder (hundredths of a bp: 1500=0.15%, 3000=0.30%, 10000=1.00%, 18000=1.80%, 25000=2.50%)
// Drop to 15bp on rare >=120bp below-NAV dumps to invite instant burn-arb buyers; keep 30bp constant during normal + Muleta
// (eliminates stale bot fee-cache misses); surge 100/180/250bp when external buyers chase above arbLine without our Muleta wave!
const FEE_DIP_INVITE = 1500 // 0.15% when spot dips <= -120bp below NAV (invites instant burn-arb buyers!)
const FEE_ARBER_INVITE = 3000 // 0.30% constant for Muleta waves (zero fee-flip cache staleness!)
const FEE_NORMAL = 3000 // 0.30% normal floor
const FEE_SURGE_CHASE = 10000 // 1.00% when external organic buy chases >= +2.55% above NAV (no pending Muleta wave)
const FEE_SURGE_MID = 18000 // 1.80% when external organic chase >= +3.40% above NAV
const FEE_SURGE_HIGH = 25000 // 2.50% when organic FOMO >= +6.00% above NAV

// Dual RPC pool for automatic network failover (loaded from .env / environment)
const RPC_URLS = Array.from(
  new Set([RPC_URL, ...(process.env.BACKUP_RPC_URL ? [process.env.BACKUP_RPC_URL] : [])]),
)
let rpcIdx = 0
function makeConn(url: string): Connection {
  return new Connection(url, {
    commitment: 'confirmed',
    wsEndpoint: 'wss://localhost:1',
    disableRetryOnRateLimit: false,
    confirmTransactionInitialTimeout: 60_000,
  })
}
let conn = makeConn(RPC_URLS[rpcIdx])
function rotateRpc(reason: string) {
  rpcIdx = (rpcIdx + 1) % RPC_URLS.length
  conn = makeConn(RPC_URLS[rpcIdx])
  log(`[rpc-failover] rotated to RPC #${rpcIdx} (${RPC_URLS[rpcIdx].split('?')[0]}) due to: ${reason}`)
}

type LBucket = 'high' | 'mid' | 'low'
type BandMode = 'tight-max-L' | 'wide-organic'

type RecoupMode =
  | 'split-60-burn-40-sol'
  | 'self-wave-99'
  | 'organic-buy-35'
  | 'organic-buy-0-burn100'
  | 'external-dump-95'
  | 'side-rig-lvr'

type FeeMode =
  | 'dip-invite-15bp'
  | 'muleta-30bp'
  | 'normal-30bp'
  | 'chase-100bp'
  | 'chase-180bp'
  | 'chase-250bp'

interface KeeperAutoDials {
  effectiveIdleMs: number
  edgeBps: number
  edgeProbeBucket: LBucket
  consecutiveFastSnipes: number
  rollingDrainSolPerHr: number
  equity2hDeltaSol: number
  evThrottleActive: boolean
  trackedToroVaults: number
  estRunwayHours: number
  organicTurboActive: boolean
  bandMode: BandMode
  reverseWavesSent: number
  reverseWavesSniped: number
  burnRatioPct?: number
  recoupMode: RecoupMode
  feeMode: FeeMode
  lastAutoAdjustReason: string
  updatedAt: string
}

interface KeeperState {
  lastExternalMoveMs: number
  lastSqrtPrice: string
  lastNav: number
  lastBurnMs: number
  lastCollectMs: number
  lastMuletaMs: number
  lastReverseMuletaMs: number
  lastRebalanceMs: number
  lastRepositionMs: number
  // Adaptive Muleta edge tuning + Wave 9 online frontier prober
  adaptiveEdgeBps: number
  dynamicEdgeFloorBps: number
  recoupMaxPct: number
  edgeBucketFloorLocks: Record<string, { floorBps: number; untilMs: number }>
  edgeProbeFastStreak: Record<LBucket, number>
  edgeBucketTargetBps: Record<LBucket, number>
  lastOrganicEventMs: number
  equitySamples: { ts: number; eq: number }[]
  lastAutoAdjustReason: string
  autoDials: KeeperAutoDials
  pendingWaveCheck: boolean
  pendingWaveSentMs: number
  pendingWaveTargetSpot: number
  pendingWavePreEquitySol: number
  pendingWavePings: number
  snipedWaves: number
  unsnipedWaves: number
  // Wave 10 Bidirectional below-NAV reverse-arb tracking (ENoKoKnK 2bp funnel)
  pendingRevWaveCheck: boolean
  pendingRevWaveSentMs: number
  pendingRevTargetSpot: number
  reverseWavesSent: number
  reverseWavesSniped: number
  consecutiveRevUnsniped: number
  revBackoffUntilMs: number
  // Equity, budget & Wave 8 side-rig LVR capture tracking
  outstandingBaitLamports: string
  dailyBaitDate: string
  dailyBaitLamports: string
  totalBurnedAtoms: string
  totalRedeemedForSolAtoms?: string
  burnRatioPct?: number
  sideRigSweptAtoms: string
  sideRigRecoupedAtoms: string
  sideRigBurnedAtoms: string
  totalArbWaves: number
  lastEquitySol: number
  equityHighWaterSol: number
}

function loadKeeperState(): KeeperState {
  const today = new Date().toISOString().slice(0, 10)
  const nowIso = new Date().toISOString()
  const base: KeeperState = {
    lastExternalMoveMs: Date.now(),
    lastSqrtPrice: '0',
    lastNav: 1.0,
    lastBurnMs: 0,
    lastCollectMs: 0,
    lastMuletaMs: 0,
    lastReverseMuletaMs: 0,
    lastRebalanceMs: 0,
    lastRepositionMs: 0,
    adaptiveEdgeBps: Number(process.env.MULETA_EDGE_BPS ?? '10'),
    dynamicEdgeFloorBps: 10,
    recoupMaxPct: Number(RECOUP_MAX_PCT),
    edgeBucketFloorLocks: {},
    edgeProbeFastStreak: { high: 0, mid: 0, low: 0 },
    edgeBucketTargetBps: { high: 9, mid: 10, low: 12 },
    lastOrganicEventMs: 0,
    equitySamples: [],
    lastAutoAdjustReason: 'init-v2.66',
    autoDials: {
      effectiveIdleMs: MULETA_IDLE_OVERRIDE_MS ?? MULETA_IDLE_MS,
      edgeBps: 10,
      edgeProbeBucket: 'mid',
      consecutiveFastSnipes: 0,
      rollingDrainSolPerHr: 0,
      equity2hDeltaSol: 0,
      evThrottleActive: false,
      trackedToroVaults: 11,
      estRunwayHours: 48,
      organicTurboActive: false,
      bandMode: 'tight-max-L',
      reverseWavesSent: 0,
      reverseWavesSniped: 0,
      burnRatioPct: Number(BURN_RATIO_PCT),
      recoupMode: 'split-60-burn-40-sol',
      feeMode: 'normal-30bp',
      lastAutoAdjustReason: 'init-v2.66',
      updatedAt: nowIso,
    },
    pendingWaveCheck: false,
    pendingWaveSentMs: 0,
    pendingWaveTargetSpot: 0,
    pendingWavePreEquitySol: 0,
    pendingWavePings: 0,
    snipedWaves: 0,
    unsnipedWaves: 0,
    pendingRevWaveCheck: false,
    pendingRevWaveSentMs: 0,
    pendingRevTargetSpot: 0,
    reverseWavesSent: 0,
    reverseWavesSniped: 0,
    consecutiveRevUnsniped: 0,
    revBackoffUntilMs: 0,
    outstandingBaitLamports: '0',
    dailyBaitDate: today,
    dailyBaitLamports: '0',
    totalBurnedAtoms: '0',
    totalRedeemedForSolAtoms: '0',
    burnRatioPct: Number(BURN_RATIO_PCT),
    sideRigSweptAtoms: '0',
    sideRigRecoupedAtoms: '0',
    sideRigBurnedAtoms: '0',
    totalArbWaves: 0,
    lastEquitySol: 0,
    equityHighWaterSol: 0,
  }
  if (fs.existsSync(KEEPER_STATE_FILE)) {
    const loaded = JSON.parse(fs.readFileSync(KEEPER_STATE_FILE, 'utf-8')) as Partial<KeeperState>
    const merged: KeeperState = {
      ...base,
      ...loaded,
      edgeBucketFloorLocks: loaded.edgeBucketFloorLocks ?? {},
      edgeProbeFastStreak: { ...base.edgeProbeFastStreak, ...(loaded.edgeProbeFastStreak ?? {}) },
      edgeBucketTargetBps: { ...base.edgeBucketTargetBps, ...(loaded.edgeBucketTargetBps ?? {}) },
      equitySamples: Array.isArray(loaded.equitySamples) ? loaded.equitySamples.slice(-130) : [],
      autoDials: {
        ...base.autoDials,
        ...(loaded.autoDials ?? {}),
        burnRatioPct: Number(BURN_RATIO_PCT),
        recoupMode: 'split-60-burn-40-sol',
      },
      burnRatioPct: Number(BURN_RATIO_PCT),
      recoupMaxPct: Number(RECOUP_MAX_PCT),
    }
    if (merged.dailyBaitDate !== today) {
      merged.dailyBaitDate = today
      merged.dailyBaitLamports = '0'
    }
    return merged
  }
  return base
}

function saveKeeperState(s: KeeperState) {
  if (DRY_RUN) return
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 })
  fs.writeFileSync(KEEPER_STATE_FILE, JSON.stringify(s, null, 2), { mode: 0o600 })
}

process.on('unhandledRejection', (e) => log(`UNHANDLED REJECTION: ${(e as Error)?.message ?? e}`))
process.on('uncaughtException', (e) => log(`UNCAUGHT EXCEPTION: ${e.message}`))

function spotSolPerToro(sqrtPrice: bigint, solIsA: boolean): number {
  const bPerA = sqrtPriceX64ToPrice(sqrtPrice, 9, 9)
  return solIsA ? 1.0 / bPerA : bPerA
}

function estimateLegacyTxBytes(
  ixs: TransactionInstruction[],
  feePayer: PublicKey,
  cuLimit?: number,
  cuPriceMicroLamports?: number,
  numSigners = 1,
): number {
  const tx = new Transaction()
  if (cuLimit) tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }))
  if (cuPriceMicroLamports && cuPriceMicroLamports > 0) {
    tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPriceMicroLamports }))
  }
  for (const ix of ixs) tx.add(ix)
  tx.feePayer = feePayer
  tx.recentBlockhash = '11111111111111111111111111111111'
  // Use serializeMessage() instead of tx.serialize() because web3.js throws "Transaction too large" inside tx.serialize()!
  const sigCountBytes = numSigners < 128 ? 1 : 2
  return sigCountBytes + numSigners * 64 + tx.serializeMessage().length
}

function computeArbThresholds(args: {
  nav: number
  t22Bps: number
  orcaFeeHundredthsBp: number
  solDepFee: { numerator: bigint; denominator: bigint }
  solWdFee: { numerator: bigint; denominator: bigint }
}) {
  const fT22 = args.t22Bps / 10_000
  const fOrca = args.orcaFeeHundredthsBp / 1_000_000
  const fDep =
    args.solDepFee.denominator > 0n
      ? Number(args.solDepFee.numerator) / Number(args.solDepFee.denominator)
      : 0
  const fWd =
    args.solWdFee.denominator > 0n
      ? Number(args.solWdFee.numerator) / Number(args.solWdFee.denominator)
      : 0
  const mintArbBreakEven = args.nav / ((1 - fDep) * (1 - fT22) * (1 - fOrca))
  const burnArbBreakEven = args.nav * (1 - fWd) * (1 - fT22) * (1 - fOrca)
  return { mintArbBreakEven, burnArbBreakEven, fT22, fOrca, fDep, fWd }
}

async function ensureTickArrays(
  whirlpool: PublicKey,
  funder: PublicKey,
  startTicks: number[],
): Promise<TransactionInstruction[]> {
  const unique = Array.from(new Set(startTicks))
  const pdas = unique.map((st) => deriveTickArrayPda(whirlpool, st))
  const infos = await conn.getMultipleAccountsInfo(pdas, 'confirmed')
  const ixs: TransactionInstruction[] = []
  for (let i = 0; i < unique.length; i++) {
    if (!infos[i]) {
      ixs.push(
        ixInitializeDynamicTickArray({
          whirlpool,
          funder,
          startTickIndex: unique[i],
          idempotent: true,
        }),
      )
    }
  }
  return ixs
}

let feeSweepRunning = false
/** Kick off the config-wide protocol-fee sweep at most once per FEE_SWEEP_TICK_MS (survives restarts via marker mtime). */
function maybeSpawnFeeSweep() {
  if (FEE_SWEEP_TICK_MS <= 0 || DRY_RUN || feeSweepRunning) return
  try {
    let last = 0
    try {
      last = fs.statSync(FEE_SWEEP_MARKER).mtimeMs
    } catch {
      /* never ran */
    }
    if (Date.now() - last < FEE_SWEEP_TICK_MS) return
    fs.writeFileSync(FEE_SWEEP_MARKER, new Date().toISOString())
    const args = ['run', `${import.meta.dir}/07_fee_sweep.ts`, 'claim', '--execute', '--min-usd', FEE_SWEEP_MIN_USD, '--conc', '1']
    if (FEE_SWEEP_PAYER) args.push('--payer', FEE_SWEEP_PAYER)
    feeSweepRunning = true
    log(`[fee-sweep] spawning config-wide protocol-fee sweep (pools >= $${FEE_SWEEP_MIN_USD})`)
    const child = Bun.spawn([process.execPath, ...args], { cwd: `${import.meta.dir}/..`, stdout: 'inherit', stderr: 'inherit' })
    child.exited
      .then((code) => log(`[fee-sweep] finished (exit ${code})`))
      .catch((e) => log(`[fee-sweep] error: ${(e as Error)?.message ?? e}`))
      .finally(() => {
        feeSweepRunning = false
      })
  } catch (e) {
    feeSweepRunning = false
    log(`[fee-sweep] not started: ${(e as Error)?.message ?? e}`)
  }
}

async function main() {
  const dep = loadDeployment()
  if (!dep || !dep.whirlpool || !dep.position) {
    throw new Error('Incomplete state/deployment.json — deploy LST + Orca pool first!')
  }

  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const ks = loadKeeperState()
  if (ks.adaptiveEdgeBps < MULETA_MIN_EDGE_BPS) {
    ks.adaptiveEdgeBps = MULETA_MIN_EDGE_BPS
    saveKeeperState(ks)
  }

  const mint = new PublicKey(dep.mint)
  const stakePool = new PublicKey(dep.stakePool)
  const validatorListPk = new PublicKey(dep.validatorList)
  const reserveStakePk = new PublicKey(dep.reserveStake)
  const orcaConfig = new PublicKey(dep.orcaConfig!)
  const whirlpoolPk = new PublicKey(dep.whirlpool)
  const positionPk = new PublicKey(dep.position)
  const positionTokenAta = new PublicKey(dep.positionTokenAccount!)
  const solIsA = Boolean(dep.solIsA)
  const tickSpacing = dep.tickSpacing!
  const mintA = new PublicKey(dep.tokenMintA!)
  const mintB = new PublicKey(dep.tokenMintB!)
  const tokenProgramA = solIsA ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM
  const tokenProgramB = solIsA ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM
  const wsolAta = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)
  const usdcAta = deriveAta(manager.publicKey, USDC_MINT, TOKEN_PROGRAM)
  const toroAta = deriveAta(manager.publicKey, mint, TOKEN_2022_PROGRAM)
  const ownerAtaA = solIsA ? wsolAta : toroAta
  const ownerAtaB = solIsA ? toroAta : wsolAta
  // Optional secondary USDC / toroSOL cross-arb pool (mintA=USDC 6dec, mintB=toroSOL 9dec)
  const primaryToroVaultPk = new PublicKey(solIsA ? dep.tokenVaultB! : dep.tokenVaultA!)
  const usdcWhirlpoolPk = dep.usdcWhirlpool ? new PublicKey(dep.usdcWhirlpool) : null
  const usdcPositionPk = dep.usdcPosition ? new PublicKey(dep.usdcPosition) : null
  const usdcPosTokenAta = dep.usdcPositionTokenAccount ? new PublicKey(dep.usdcPositionTokenAccount) : null
  const usdcToroVaultPk = dep.usdcTokenVaultB ? new PublicKey(dep.usdcTokenVaultB) : null
  const usdcTickSpacing = dep.usdcTickSpacing ?? 64
  let lastUsdcSqrtStr = '0'
  let lastUsdcRepositionMs = 0
  let lastIdleRedeemMs = 0
  let lastFullGpaBurnMs = 0
  let lastChunkSweepMs = 0
  let cachedEpochInfo: { epoch: number; fetchedMs: number } | null = null
  const EPOCH_CACHE_TTL_MS = 120_000
  async function getCachedEpoch(): Promise<number> {
    const now = Date.now()
    if (cachedEpochInfo && now - cachedEpochInfo.fetchedMs < EPOCH_CACHE_TTL_MS) {
      return cachedEpochInfo.epoch
    }
    const info = await conn.getEpochInfo('confirmed')
    cachedEpochInfo = { epoch: info.epoch, fetchedMs: now }
    return info.epoch
  }
  let lastGasRefillMs = 0
  let lastSolReplenishMs = 0
  let lastCompactAskRestockMs = 0
  let lastSilenceCoreTrimMs = 0
  let flagshipSilentSinceMs: number | null = null
  let muletaSkippedLowInventoryThisTick = false
  let lastAutoDelegateMs = 0
  let lastDustRecoverMs = 0
  let lastSideRigCollectMs = 0
  let lastProtocolDialsMs = Date.now() - PROTOCOL_DIALS_TICK_MS + 25_000
  let lastProceedsSplitFlushMs = Date.now() - PROCEEDS_SPLIT_FLUSH_TICK_MS + 30_000

  function computeBandBounds(
    organicTurboActive: boolean,
    t22Bps: number,
  ): {
    bandLowMult: number
    bandHighMult: number
    bandMode: BandMode
  } {
    const res = computeKeeperBandBounds({
      organicTurboActive,
      t22Bps,
      lowOverride: BAND_LOW_MULT_OVERRIDE,
      highOverride: BAND_HIGH_MULT_OVERRIDE,
    })
    return {
      bandLowMult: res.bandLowMult,
      bandHighMult: res.bandHighMult,
      bandMode: res.bandMode,
    }
  }

  async function initTickArraysSafely(
    whirlpool: PublicKey,
    funder: PublicKey,
    startTicks: number[],
    currentTick: number,
    ts: number,
    nativeLamports: bigint,
    label: string,
  ): Promise<'ok' | 'blocked'> {
    const prepIxs = await ensureTickArrays(whirlpool, funder, startTicks)
    if (prepIxs.length === 0) return 'ok'
    const unique = Array.from(new Set(startTicks))
    const curTa0 = getStartTickIndex(currentTick, ts, 0)
    const maxDist = Math.max(MAX_INIT_TICK_ARRAY_DIST, 3 * 88 * ts + 64)
    const farTicks = unique.filter((st) => Math.abs(st - curTa0) > maxDist)
    if (farTicks.length > 0) {
      log(
        `[guard] BLOCKED ${label}: refusing to init ${prepIxs.length} dynamic tick array(s) >${maxDist} ticks from ta0=${curTa0} (spot=${currentTick}, far=${farTicks.join(',')})`,
      )
      return 'blocked'
    }
    const minFloor = BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL))
    const rentBudget = BigInt(prepIxs.length) * 3_000_000n
    if (nativeLamports <= minFloor + rentBudget) {
      log(
        `[guard] BLOCKED ${label}: refusing ~${(Number(rentBudget) / 1e9).toFixed(4)} SOL tick-array rent ` +
          `(nativeSOL=${(Number(nativeLamports) / 1e9).toFixed(4)} <= ${(Number(minFloor + rentBudget) / 1e9).toFixed(4)})`,
      )
      return 'blocked'
    }
    await simulateOrSendTx(conn, prepIxs, manager, [], {
      cuLimit: 120_000,
      cuPriceMicroLamports: PRIO_FEE,
      dryRun: DRY_RUN,
      label,
    })
    return 'ok'
  }

  const MAX_TRACKED_SIDE_RIGS = Math.max(48, Number(process.env.MAX_TRACKED_SIDE_RIGS ?? '96'))

  async function getMultipleAccountsChunked(
    c: Connection,
    keys: PublicKey[],
    commitment: 'confirmed' | 'finalized' = 'confirmed',
    chunkSize = 99,
  ) {
    if (keys.length <= chunkSize) return c.getMultipleAccountsInfo(keys, commitment)
    const chunks: PublicKey[][] = []
    for (let i = 0; i < keys.length; i += chunkSize) chunks.push(keys.slice(i, i + chunkSize))
    const parts = await Promise.all(chunks.map((ch) => c.getMultipleAccountsInfo(ch, commitment)))
    return parts.flat()
  }

  log(
    `=== 03_keeper_service v2.73 — ${BURN_RATIO_PCT}% BURN / ${REDEEM_RATIO_PCT}% SOL REDEEM + 1% SPLIT(>=$${PROCEEDS_SPLIT_MIN_USD.toFixed(2)} batch)→${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)} + AGGRO(${ACTIVE_AGGRO_PRESET}:t22=${ACTIVE_AGGRO_PROFILE.t22MinBps}..${ACTIVE_AGGRO_PROFILE.t22MaxBps}bp) + ANTI-SILENCE(T1:askRestock+SOL-REPLENISH(${SOL_REPLENISH_TARGET_SOL})/T2:coreTrim${SILENCE_TRIM_PCT}%) + DYNAMIC LP CAP (floor=${SOL_DEPLOY_FLOOR}, lp=${MAX_FLAGSHIP_SOL_DEPLOY_LOW}/${MAX_FLAGSHIP_SOL_DEPLOY_BASE}/${MAX_FLAGSHIP_SOL_DEPLOY_MID}/${MAX_FLAGSHIP_SOL_DEPLOY_HIGH}/${MAX_FLAGSHIP_SOL_DEPLOY_DEEP}, maxRigs=${MAX_TRACKED_SIDE_RIGS}) (${DRY_RUN ? 'DRY-RUN' : 'LIVE'}) ===`,
  )
  log(`pool=${whirlpoolPk.toBase58()} | pos=${positionPk.toBase58()} | mint=${mint.toBase58()}`)
  const initBandTight = computeBandBounds(false, 200)
  const initBandWide = computeBandBounds(true, 200)
  const initBandTight300 = computeBandBounds(false, 300)
  log(
    `band(@200bp)=tight[${initBandTight.bandLowMult}x,${initBandTight.bandHighMult}x]/wide[${initBandWide.bandLowMult}x,${initBandWide.bandHighMult}x] (dynamic @300bp=[${initBandTight300.bandLowMult}x,${initBandTight300.bandHighMult}x]) | idle=${MULETA_IDLE_OVERRIDE_MS ? `${MULETA_IDLE_OVERRIDE_MS / 1000}s(override)` : `10-12s(turbo)/${EV_THROTTLE_MIN_MS / 1000}-${EV_THROTTLE_MAX_MS / 1000}s(+evThrottle)`} | fastTick=${FAST_TICK_MS / 1000}s | ` +
      `edgeBandit=${ks.adaptiveEdgeBps}bps (absFloor 7/8/10..${MULETA_MAX_EDGE_BPS}, probe=${EDGE_PROBE_STREAK}x<=6s, unsniped=${MULETA_UNSNIPED_MS / 1000}s) | ` +
      `revMuleta=${REVERSE_MULETA_ENABLED ? `${REVERSE_MULETA_POOL.slice(0, 8)}(-${REVERSE_MULETA_EDGE_BPS}bp,${REVERSE_MULETA_IDLE_MS / 1000}s,res>=${REVERSE_MULETA_MIN_RESERVE_SOL})` : 'off'} | ` +
      `protoDials=${PROTOCOL_DIALS_TICK_MS / 60_000}m | ` +
      `fee=${FEE_DIP_INVITE / 100}/${FEE_NORMAL / 100}/${FEE_SURGE_CHASE / 100}/${FEE_SURGE_MID / 100}/${FEE_SURGE_HIGH / 100}bps | ` +
      `t22Split=${BURN_RATIO_PCT}%burn/${REDEEM_RATIO_PCT}%solRedeem | maxStake<=${Math.round(TARGET_MAX_STAKE_RATIO * 100)}% | 11/11 feeClaim=${SIDE_RIG_COLLECT_TICK_MS / 60_000}m`,
  )

  function getLBucket(liquidity: bigint): LBucket {
    if (liquidity >= 450_000_000_000n) return 'high'
    if (liquidity >= 200_000_000_000n) return 'mid'
    return 'low'
  }

  function bucketAbsoluteFloor(bucket: LBucket): number {
    if (MULETA_MIN_EDGE_BPS_OVERRIDE !== null) return MULETA_MIN_EDGE_BPS_OVERRIDE
    if (bucket === 'high') return 7
    if (bucket === 'mid') return 8
    return 9
  }

  function bucketDefaultTarget(bucket: LBucket): number {
    if (bucket === 'high') return 9
    if (bucket === 'mid') return 10
    return 10
  }

  function dynamicMinEdgeBps(liquidity: bigint, now = Date.now()): number {
    const bucket = getLBucket(liquidity)
    const absFloor = bucketAbsoluteFloor(bucket)
    const lock = ks.edgeBucketFloorLocks?.[bucket]
    if (lock) {
      if (lock.untilMs > now) {
        return Math.max(absFloor, lock.floorBps)
      }
      // Lock expired after 20m -> auto-decay -1bp so the prober re-tests lower when Jito congestion eases!
      const decayed = lock.floorBps - 1
      if (decayed > absFloor) {
        ks.edgeBucketFloorLocks[bucket] = { floorBps: decayed, untilMs: now + EDGE_BUCKET_LOCK_MS }
        ks.edgeBucketTargetBps[bucket] = Math.max(absFloor, Math.min(ks.edgeBucketTargetBps[bucket] ?? decayed, decayed))
        ks.lastAutoAdjustReason = `lock-decay(${bucket}): ${lock.floorBps}->${decayed}bp`
        log(`[auto-dial] L-bucket=${bucket} lock expired → auto-decaying floor ${lock.floorBps} → ${decayed}bp`)
        return decayed
      } else {
        delete ks.edgeBucketFloorLocks[bucket]
        ks.edgeBucketTargetBps[bucket] = Math.max(absFloor, Math.min(ks.edgeBucketTargetBps[bucket] ?? absFloor, lock.floorBps - 1))
        ks.lastAutoAdjustReason = `lock-clear(${bucket}): floor=${absFloor}bp`
        log(`[auto-dial] L-bucket=${bucket} lock cleared → floor=${absFloor}bp`)
      }
    }
    return absFloor
  }

  function computeTargetEdgeBps(liquidity: bigint, now = Date.now()): number {
    const bucket = getLBucket(liquidity)
    const floor = dynamicMinEdgeBps(liquidity, now)
    const rawTarget = ks.edgeBucketTargetBps[bucket] ?? bucketDefaultTarget(bucket)
    return Math.max(floor, Math.min(MULETA_MAX_EDGE_BPS, rawTarget))
  }

  function recordEquitySample(now: number, equitySol: number) {
    if (!Number.isFinite(equitySol) || equitySol <= 0) return
    const samples = ks.equitySamples
    const last = samples.length > 0 ? samples[samples.length - 1] : null
    if (!last || now - last.ts >= 60_000) {
      samples.push({ ts: now, eq: equitySol })
    }
    const cutoff = now - EQUITY_WINDOW_2H_MS // rolling 2h window for +EV net-equity throttle
    while (samples.length > 2 && samples[0].ts < cutoff) samples.shift()
    if (samples.length > 130) samples.splice(0, samples.length - 130)
  }

  function computeRollingDrainSolPerHr(now: number, equitySol: number): number {
    const samples = ks.equitySamples
    if (samples.length >= 2) {
      // Measure short-horizon drain over the last 30m (oldest sample within 30m window, falling back to oldest sample)
      const cutoff30m = now - 1_800_000
      const ref30m = samples.find((s) => s.ts >= cutoff30m) ?? samples[0]
      const spanMs = now - ref30m.ts
      if (spanMs >= 180_000) {
        const drop = Math.max(0, ref30m.eq - equitySol)
        return drop / (spanMs / 3_600_000)
      }
    }
    const prev = ks.autoDials?.rollingDrainSolPerHr
    return Number.isFinite(prev) && prev >= 0 ? prev : 0
  }

  function computeEquity2hDeltaSol(now: number, equitySol: number): number {
    const samples = ks.equitySamples
    if (samples.length >= 2) {
      const oldest = samples[0]
      if (now - oldest.ts >= 180_000) {
        return +(equitySol - oldest.eq).toFixed(5)
      }
    }
    return 0
  }

  function computeCadenceState(
    now: number,
    liquidity: bigint,
    equitySol: number,
  ): {
    effectiveIdleMs: number
    organicTurboActive: boolean
    organicBurstActive: boolean
    rollingDrainSolPerHr: number
    equity2hDeltaSol: number
    evThrottleActive: boolean
    estRunwayHours: number
    cadenceTag: string
  } {
    const availSol = Math.max(0, equitySol - SOL_DEPLOY_FLOOR)
    const rollingDrainSolPerHr = computeRollingDrainSolPerHr(now, equitySol)
    const equity2hDeltaSol = computeEquity2hDeltaSol(now, equitySol)
    const estRunwayHours =
      rollingDrainSolPerHr > 0.0005 ? Math.min(999, +(availSol / rollingDrainSolPerHr).toFixed(1)) : 999
    const recentOrganicMs = now - ks.lastOrganicEventMs
    const organicBurstActive = ks.lastOrganicEventMs > 0 && recentOrganicMs <= 300_000
    const organicTurboActive =
      (ks.lastOrganicEventMs > 0 && recentOrganicMs <= ORGANIC_TURBO_WINDOW_MS) || availSol >= 2.0

    let baseIdleMs: number
    let cadenceTag: string
    let evThrottleActive = false
    if (MULETA_IDLE_OVERRIDE_MS !== null && Number.isFinite(MULETA_IDLE_OVERRIDE_MS) && MULETA_IDLE_OVERRIDE_MS >= 4000) {
      baseIdleMs = MULETA_IDLE_OVERRIDE_MS
      cadenceTag = 'env-override'
    } else if (organicTurboActive) {
      baseIdleMs = ks.lastOrganicEventMs > 0 && recentOrganicMs <= 300_000 ? 10_000 : 12_000
      cadenceTag = availSol >= 2.0 ? 'turbo-deep-sol' : 'turbo-organic'
    } else if (rollingDrainSolPerHr <= 0 && equity2hDeltaSol >= -EV_THROTTLE_2H_DROP_SOL) {
      // Delta-neutral or +EV net-growing equity -> rip at 12s turbo!
      baseIdleMs = 12_000
      cadenceTag = 'turbo-plus-ev'
    } else if (
      rollingDrainSolPerHr > EV_THROTTLE_DRAIN_SOL_PER_HR ||
      equity2hDeltaSol < -EV_THROTTLE_2H_DROP_SOL
    ) {
      // Wave 12 Strict +EV Net-Equity Growth Throttle: tape is dead-quiet AND draining -> smoothly ease 25s -> 45s -> 60s!
      evThrottleActive = true
      const drainSev =
        rollingDrainSolPerHr > EV_THROTTLE_DRAIN_SOL_PER_HR
          ? (rollingDrainSolPerHr - EV_THROTTLE_DRAIN_SOL_PER_HR) / 0.025
          : 0
      const dropSev =
        equity2hDeltaSol < -EV_THROTTLE_2H_DROP_SOL
          ? (-equity2hDeltaSol - EV_THROTTLE_2H_DROP_SOL) / 0.035
          : 0
      const sev = Math.max(0, Math.min(1, Math.max(drainSev, dropSev)))
      baseIdleMs = Math.round((EV_THROTTLE_MIN_MS + sev * (EV_THROTTLE_MAX_MS - EV_THROTTLE_MIN_MS)) / 1000) * 1000
      cadenceTag =
        baseIdleMs >= 55_000 ? 'ev-throttle-60s' : baseIdleMs >= 40_000 ? 'ev-throttle-45s' : 'ev-throttle-25s'
    } else {
      // Mild low-drain runway cruise (15s..25s, NEVER hard-stops!)
      let cruiseMs = availSol < 0.8 ? 25_000 : liquidity >= 450_000_000_000n ? 18_000 : 16_000
      if (rollingDrainSolPerHr > 0.002 && estRunwayHours < 48) {
        const runwayScale = Math.min(1.6, 48 / Math.max(12, estRunwayHours))
        cruiseMs = Math.round((cruiseMs * runwayScale) / 1000) * 1000
      }
      baseIdleMs = Math.max(15_000, Math.min(25_000, cruiseMs))
      cadenceTag = availSol < 0.8 ? 'cruise-conserve' : 'cruise-runway'
    }

    const dailySpent = BigInt(ks.dailyBaitLamports)
    const maxDaily = BigInt(Math.floor(MAX_DAILY_BAIT_SOL * LAMPORTS_PER_SOL))
    const nowDate = new Date(now)
    const utcSec = nowDate.getUTCHours() * 3600 + nowDate.getUTCMinutes() * 60 + nowDate.getUTCSeconds()
    const dayFrac = Math.max(0.05, utcSec / 86_400)
    const budgetFrac = maxDaily > 0n ? Number(dailySpent) / Number(maxDaily) : 0
    const paceMult = budgetFrac > 0.5 && budgetFrac > dayFrac ? Math.min(5.0, budgetFrac / dayFrac) : 1.0
    const effectiveIdleMs = Math.round(baseIdleMs * paceMult)
    return {
      effectiveIdleMs,
      organicTurboActive,
      organicBurstActive,
      rollingDrainSolPerHr,
      equity2hDeltaSol,
      evThrottleActive,
      estRunwayHours,
      cadenceTag,
    }
  }

  function computeEffectiveIdleMs(now: number, liquidity: bigint, equitySol: number): number {
    return computeCadenceState(now, liquidity, equitySol).effectiveIdleMs
  }

  function computeDesiredFeeWithMode(spot: number, nav: number, t22Bps: number): { fee: number; mode: FeeMode } {
    const premiumPct = (spot / nav - 1) * 100
    if (ks.pendingWaveCheck && Date.now() - ks.pendingWaveSentMs < MULETA_UNSNIPED_MS) {
      return { fee: FEE_ARBER_INVITE, mode: 'muleta-30bp' }
    }
    const { dipInvitePct, chasePct, midPct, highPct } = computeKeeperSurgeThresholdsPct(t22Bps)
    if (premiumPct <= dipInvitePct) return { fee: FEE_DIP_INVITE, mode: 'dip-invite-15bp' }
    if (premiumPct >= highPct) return { fee: FEE_SURGE_HIGH, mode: 'chase-250bp' }
    if (premiumPct >= midPct) return { fee: FEE_SURGE_MID, mode: 'chase-180bp' }
    if (premiumPct >= chasePct) return { fee: FEE_SURGE_CHASE, mode: 'chase-100bp' }
    return { fee: FEE_NORMAL, mode: 'normal-30bp' }
  }

  function computeDesiredFee(spot: number, nav: number, t22Bps: number): number {
    return computeDesiredFeeWithMode(spot, nav, t22Bps).fee
  }

  let limitsEpoch = -1
  let currentStakeRent = 0
  let minimumIncreaseCost = 0n
  let reserveFloor = 0n
  const RESERVE_CUSHION_LAM = BigInt(Math.floor(RESERVE_CUSHION_SOL * LAMPORTS_PER_SOL))

  function maxRedeemableTokens(
    reserveLamports: bigint,
    poolState: Awaited<ReturnType<typeof fetchStakePoolState>>,
  ): bigint {
    const available = reserveLamports > reserveFloor ? reserveLamports - reserveFloor : 0n
    // Never shut off when ReserveStake holds ~80% liquid exit reserve (>2.50 SOL);
    // simply protect RESERVE_CUSHION_LAM (0.005 SOL) above stake-account rent!
    if (poolState.totalLamports <= 0n || available <= RESERVE_CUSHION_LAM) return 0n
    const redeemableLam = available - RESERVE_CUSHION_LAM
    return (redeemableLam * poolState.poolTokenSupply) / poolState.totalLamports
  }

  function shouldAutoDelegateNow(
    poolState: Awaited<ReturnType<typeof fetchStakePoolState>>,
    validators: ReturnType<typeof parseValidatorListData>,
    reserveLamports: bigint,
  ): boolean {
    if (!poolState.staker.equals(manager.publicKey) || validators.length === 0 || poolState.totalLamports <= 0n) return false
    const delegateLam = BigInt(Math.floor(AUTO_DELEGATE_AMOUNT_SOL * LAMPORTS_PER_SOL))
    const minRequiredLam = minimumIncreaseCost > 0n ? minimumIncreaseCost : 1_003_000_000n
    const available = reserveLamports > reserveFloor ? reserveLamports - reserveFloor : 0n
    if (available < delegateLam + 500_000_000n) return false // Always keep >=0.50 SOL buffer after delegation
    if (available < delegateLam + BigInt(currentStakeRent)) return false
    if (delegateLam < minRequiredLam - BigInt(currentStakeRent)) return false
    const activeStakedLam = validators.reduce((s, v) => s + v.activeStakeLamports, 0n)
    const transientStakedLam = validators.reduce((s, v) => s + v.transientStakeLamports, 0n)
    const postStakeRatio = Number(activeStakedLam + transientStakedLam + delegateLam) / Number(poolState.totalLamports)
    return postStakeRatio <= TARGET_MAX_STAKE_RATIO
  }

  async function maybeAutoDelegateHolosol(
    poolState: Awaited<ReturnType<typeof fetchStakePoolState>>,
    validators: ReturnType<typeof parseValidatorListData>,
    reserveLamports: bigint,
  ): Promise<boolean> {
    if (ks.pendingWaveCheck && Date.now() - ks.pendingWaveSentMs < MULETA_UNSNIPED_MS) return false
    if (Date.now() - lastAutoDelegateMs < 120_000) return false
    if (!shouldAutoDelegateNow(poolState, validators, reserveLamports)) return false
    const delegateLam = BigInt(Math.floor(AUTO_DELEGATE_AMOUNT_SOL * LAMPORTS_PER_SOL))
    const available = reserveLamports > reserveFloor ? reserveLamports - reserveFloor : 0n

    const v = validators[0]
    const useAdditional = v.transientStakeLamports > 0n
    const transientSeed = useAdditional ? v.transientSeedSuffix : v.transientSeedSuffix + 1n
    const activeStakedLam = validators.reduce((s, x) => s + x.activeStakeLamports, 0n)
    const transientStakedLam = validators.reduce((s, x) => s + x.transientStakeLamports, 0n)
    const postPct = (Number(activeStakedLam + transientStakedLam + delegateLam) / Number(poolState.totalLamports)) * 100
    log(
      `[auto-delegate] ReserveStake ${(Number(reserveLamports) / 1e9).toFixed(4)} SOL (avail=${(Number(available) / 1e9).toFixed(4)}, postStake=${postPct.toFixed(1)}% <= ${Math.round(TARGET_MAX_STAKE_RATIO * 100)}%) ` +
        `→ delegating +${(Number(delegateLam) / 1e9).toFixed(2)} SOL to ${v.voteAccount.toBase58().slice(0, 8)} (${useAdditional ? 'v19 additional' : 'v4 increase'})`,
    )
    const ix = useAdditional
      ? ixIncreaseAdditionalValidatorStake({
          stakePool,
          staker: manager.publicKey,
          validatorList: poolState.validatorList,
          reserveStake: poolState.reserveStake,
          voteAccount: v.voteAccount,
          lamports: delegateLam,
          transientStakeSeed: transientSeed,
          ephemeralStakeSeed: 0n,
          validatorSeed: v.validatorSeedSuffix,
        })
      : ixIncreaseValidatorStake({
          stakePool,
          staker: manager.publicKey,
          validatorList: poolState.validatorList,
          reserveStake: poolState.reserveStake,
          voteAccount: v.voteAccount,
          lamports: delegateLam,
          transientStakeSeed: transientSeed,
          validatorSeed: v.validatorSeedSuffix,
        })
    await simulateOrSendTx(conn, [ix], manager, [], {
      cuLimit: 200_000,
      cuPriceMicroLamports: PRIO_FEE,
      dryRun: DRY_RUN,
      label: `auto-delegate:${(Number(delegateLam) / 1e9).toFixed(2)}SOL`,
    })
    lastAutoDelegateMs = Date.now()
    return true
  }

  // ----------------------------------------------------------------- Dedicated Standalone Epoch Crank (v2.60 — runs BEFORE any WithdrawSol!)
  async function runEpochCrank(
    poolState: Awaited<ReturnType<typeof fetchStakePoolState>>,
    curEpoch: number,
    valPairs: { validatorStake: PublicKey; transientStake: PublicKey }[],
  ): Promise<boolean> {
    log(
      `[epoch-crank] standalone Epoch ${curEpoch} crank (poolLastUpdateEpoch=${poolState.lastUpdateEpoch}, ` +
        `validators=${valPairs.length}, nav=${poolState.navSolPerToken.toFixed(6)})`,
    )
    const crankIxs: TransactionInstruction[] = [
      ixUpdateValidatorListBalance({
        stakePool,
        validatorList: poolState.validatorList,
        reserveStake: poolState.reserveStake,
        validatorPairs: valPairs,
      }),
      ixUpdateStakePoolBalance({
        stakePool,
        validatorList: poolState.validatorList,
        reserveStake: poolState.reserveStake,
        managerFeeAccount: poolState.managerFeeAccount,
        poolMint: mint,
      }),
      ixCleanupRemovedValidatorEntries({
        stakePool,
        validatorList: poolState.validatorList,
      }),
    ]
    await simulateOrSendTx(conn, crankIxs, manager, [], {
      cuLimit: 180_000,
      cuPriceMicroLamports: PRIO_FEE,
      dryRun: DRY_RUN,
      label: `epoch:crank-${curEpoch}`,
    })
    if (!DRY_RUN) {
      const after = await fetchStakePoolState(conn, stakePool)
      log(
        `[epoch-crank] Epoch ${curEpoch} CONFIRMED! lastUpdateEpoch=${after.lastUpdateEpoch} | ` +
          `NAV ${poolState.navSolPerToken.toFixed(6)} → ${after.navSolPerToken.toFixed(6)} | ` +
          `TVL ${(Number(poolState.totalLamports) / 1e9).toFixed(6)} → ${(Number(after.totalLamports) / 1e9).toFixed(6)} SOL`,
      )
      ks.lastNav = after.navSolPerToken
      saveKeeperState(ks)
    }
    return true
  }

  // ----------------------------------------------------------------- Atomic 1-tx Burn-Loop + Side-Rig LVR Capture + Idle Redeem + NAV crank + Fee Snap
  async function runBurnLoop(
    force = false,
    currentFeeRate?: number,
    desiredFee?: number,
    snap?: {
      poolState: Awaited<ReturnType<typeof fetchStakePoolState>>
      curEpoch: number
      withheldInMint: bigint
      valPairs: { validatorStake: PublicKey; transientStake: PublicKey }[]
      reserveLamports: bigint
      directWithheld?: { pubkey: PublicKey; withheld: bigint }[]
      skipGpaIfCovered?: boolean
      toroSpendable?: bigint
      lpToroAtoms?: bigint
      nativeLamports?: bigint
      isPureOrganicBuy?: boolean
      isExternalDump?: boolean
      deferIdleForAutoDelegate?: boolean
      sideRigVaultKinds?: Map<string, 'usd_sol' | 'lst'>
    },
  ): Promise<boolean> {
    const withheldInMint = snap ? snap.withheldInMint : (await fetchMintTransferFeeBps(conn, mint)).withheldInMint
    const mintWithheldEff = withheldInMint >= 5_000n ? withheldInMint : 0n
    const directList = (snap?.directWithheld ?? []).filter((d) => d.withheld >= 5_000n)
    const directTotal = directList.reduce((s, d) => s + d.withheld, 0n) + mintWithheldEff
    const sideRigKinds = snap?.sideRigVaultKinds
    const sideRigDirectTotal = sideRigKinds
      ? directList.reduce((s, d) => (sideRigKinds.has(d.pubkey.toBase58()) ? s + d.withheld : s), 0n)
      : 0n

    // Zero-lag fast path: on reactive post-swap/post-snipe/side-rig ticks, sweep confirmed pool vaults + manager ATA directly
    // from the atomic tick batch (ZERO getProgramAccounts lag & ~80% fewer GPA RPC calls!), while periodic BURN_TICK_MS
    // sweeps still run full getProgramAccounts AND merge direct vault reads so no external holder or vault is ever missed!
    let allCandidates: { pubkey: PublicKey; withheld: bigint }[]
    if (
      snap?.skipGpaIfCovered &&
      !force &&
      (directTotal >= MIN_CLAIM_ATOMS || sideRigDirectTotal >= SIDE_RIG_MIN_SWEEP_ATOMS)
    ) {
      allCandidates = [...directList].sort((a, b) => (b.withheld > a.withheld ? 1 : b.withheld < a.withheld ? -1 : 0))
    } else {
      // Lower per-account withheld floor to 5,000 atoms (~$0.00085) while keeping batch total >= MIN_CLAIM_ATOMS (150k atoms >= 35x gas)
      // so sub-100k holder & side-rig withheld balances sweep cleanly without stranding dust!
      const gpaCandidates = await findWithheldAccounts(conn, mint, 5_000n)
      lastFullGpaBurnMs = Date.now()
      const merged = new Map<string, { pubkey: PublicKey; withheld: bigint }>()
      for (const c of gpaCandidates) merged.set(c.pubkey.toBase58(), { pubkey: c.pubkey, withheld: c.withheld })
      for (const d of directList) {
        const k = d.pubkey.toBase58()
        const prev = merged.get(k)
        if (!prev || d.withheld > prev.withheld) merged.set(k, d)
      }
      allCandidates = Array.from(merged.values()).sort((a, b) =>
        b.withheld > a.withheld ? 1 : b.withheld < a.withheld ? -1 : 0,
      )
    }
    const poolState = snap ? snap.poolState : await fetchStakePoolState(conn, stakePool)
    const epoch = snap ? snap.curEpoch : (await conn.getEpochInfo('confirmed')).epoch
    const reserveLamports = snap ? snap.reserveLamports : BigInt(await conn.getBalance(poolState.reserveStake, 'confirmed'))
    const valPairs = snap
      ? snap.valPairs
      : await conn
          .getAccountInfo(poolState.validatorList, 'confirmed')
          .then((acc) => (acc ? validatorStakePairs(stakePool, parseValidatorListData(acc.data)) : []))
    const needsEpochCrank = Number(poolState.lastUpdateEpoch) < epoch
    if (needsEpochCrank) {
      // Never mix ixWithdrawSol ahead of epoch update (SP12tWFx Custom:17 StakeListAndPoolOutOfDate).
      // Send clean standalone epoch:crank first; next tick (2s) immediately sweeps & burns on fresh epoch state!
      await runEpochCrank(poolState, epoch, valPairs)
      return true
    }

    // Single-tx ~49k-CU atomic path for top 12 accounts; on periodic full GPA sweeps when >12 accounts hold
    // withheld fees (e.g. 101 external holders / side-rig vaults), sweep up to 60 accounts in 20-account chunks!
    const runChunkedBacklog =
      !snap?.skipGpaIfCovered &&
      allCandidates.length > 12 &&
      (force || Date.now() - lastChunkSweepMs >= 300_000)
    const candidates = runChunkedBacklog ? allCandidates.slice(0, 60) : allCandidates.slice(0, 12)
    const totalCandidateWithheld = candidates.reduce((s, c) => s + c.withheld, 0n)
    const sweptTotal = totalCandidateWithheld + mintWithheldEff
    let sideUsdWithheld = 0n
    let sideLstWithheld = 0n
    if (sideRigKinds && sideRigKinds.size > 0) {
      for (const c of candidates) {
        const kind = sideRigKinds.get(c.pubkey.toBase58())
        if (kind === 'usd_sol') sideUsdWithheld += c.withheld
        else if (kind === 'lst') sideLstWithheld += c.withheld
      }
    }
    const sideRigSwept = sideUsdWithheld + sideLstWithheld

    if (sweptTotal < MIN_CLAIM_ATOMS && sideRigSwept < SIDE_RIG_MIN_SWEEP_ATOMS && !force && !needsEpochCrank) {
      ks.lastBurnMs = Date.now()
      saveKeeperState(ks)
      return false
    }

    // Always use single-tx atomic path for top 12 accounts (side-rig LVR recoup + bait recoup + idle redeem + burn + NAV crank + optional fee snap!)
    if (candidates.length <= 12) {
      const atomicIxs: TransactionInstruction[] = []
      if (candidates.length > 0) {
        atomicIxs.push(
          ixWithdrawWithheldFromAccounts({
            mint,
            destination: toroAta,
            authority: manager.publicKey,
            sources: candidates.map((c) => c.pubkey),
          }),
        )
      }
      if (mintWithheldEff > 0n) {
        atomicIxs.push(ixWithdrawWithheldFromMint({ mint, destination: toroAta, authority: manager.publicKey }))
      }

      const outstanding = BigInt(ks.outstandingBaitLamports)
      const maxByReserve = maxRedeemableTokens(reserveLamports, poolState)

      // Wave 12 v2.66 Stacc Executive Order — Exact 60% Burn / 40% Redeem-for-SOL split on ALL harvested T22 fees!
      // - Permanently burns EXACTLY BURN_RATIO_PCT (60%) of sweptTotal to monotonically lift toroSOL NAV.
      // - Redeems remaining REDEEM_RATIO_PCT (40%) into liquid SOL via WithdrawSol (clamped <= maxByReserve so 0 Custom 0x5/0x23 errors!);
      //   if ReserveStake is momentarily tight, keeps the unredeemed portion in 331n toroAta (NEVER burns it!) for auto-recycle on next tick.
      const targetBurnTokens = (sweptTotal * BURN_RATIO_PCT) / 100n
      const targetRedeemTokens = sweptTotal - targetBurnTokens // exact 40% (zero rounding dust lost)
      const sideRigBurnTokens = (sideRigSwept * BURN_RATIO_PCT) / 100n
      const sideRigRecoupDesired = sideRigSwept - sideRigBurnTokens
      const feeRedeemViaSol = targetRedeemTokens < maxByReserve ? targetRedeemTokens : maxByReserve
      const feeKeptInWallet = targetRedeemTokens - feeRedeemViaSol
      const feeRedeemedSol =
        poolState.poolTokenSupply > 0n ? (feeRedeemViaSol * poolState.totalLamports) / poolState.poolTokenSupply : 0n
      const activeRecoupMode: RecoupMode = 'split-60-burn-40-sol'
      if (ks.autoDials) {
        ks.autoDials.recoupMode = activeRecoupMode
        ks.autoDials.burnRatioPct = Number(BURN_RATIO_PCT)
      }

      // Part C: Zero-extra-tx merge — fold excess idle wallet toroSOL redeem (>=0.005 toroSOL) right into this same ixWithdrawSol
      // (eliminates standalone rebalance:withdraw-idle-toro tx + L-starvation dips; yields only when <=20% auto-delegate is actively due!).
      let idleRedeemTokens = 0n
      const usedByRecoup = feeRedeemViaSol
      const remByReserve = maxByReserve > usedByRecoup ? maxByReserve - usedByRecoup : 0n
      if (
        !ks.pendingWaveCheck &&
        !snap?.deferIdleForAutoDelegate &&
        snap?.toroSpendable !== undefined &&
        snap.lpToroAtoms !== undefined &&
        snap.nativeLamports !== undefined &&
        poolState.totalLamports > 0n &&
        snap.toroSpendable >= 30_000_000n &&
        remByReserve >= 5_000_000n
      ) {
        const resLam = BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL))
        const lowNativeReserve = snap.nativeLamports < resLam
        const keepInWallet = lowNativeReserve
          ? 20_000_000n
          : snap.lpToroAtoms < 600_000_000n
            ? 600_000_000n - snap.lpToroAtoms
            : 20_000_000n
        const minRedeem = 5_000_000n
        const emergTargetLam = resLam + 80_000_000n - snap.nativeLamports
        const emergTokensNeed =
          lowNativeReserve && poolState.totalLamports > 0n
            ? (emergTargetLam * poolState.poolTokenSupply) / poolState.totalLamports + 10_000_000n
            : snap.toroSpendable
        const rawExcess = snap.toroSpendable >= keepInWallet + minRedeem ? snap.toroSpendable - keepInWallet : 0n
        const rawIdle = lowNativeReserve && rawExcess > emergTokensNeed ? emergTokensNeed : rawExcess
        const clampedIdle = rawIdle < remByReserve ? rawIdle : remByReserve
        if (clampedIdle >= minRedeem) {
          idleRedeemTokens = clampedIdle
        }
      }
      const totalWithdrawTokens = feeRedeemViaSol + idleRedeemTokens
      const makePoolUpdateIxs = (): TransactionInstruction[] => [
        ixUpdateValidatorListBalance({
          stakePool,
          validatorList: poolState.validatorList,
          reserveStake: poolState.reserveStake,
          validatorPairs: valPairs,
          noMerge: !needsEpochCrank,
        }),
        ixUpdateStakePoolBalance({
          stakePool,
          validatorList: poolState.validatorList,
          reserveStake: poolState.reserveStake,
          managerFeeAccount: poolState.managerFeeAccount,
          poolMint: mint,
        }),
        ixCleanupRemovedValidatorEntries({
          stakePool,
          validatorList: poolState.validatorList,
        }),
      ]
      // Safety ordering guard: if force/epoch-crank is ever combined with WithdrawSol, ALWAYS update pool balances BEFORE WithdrawSol!
      const preCrankBeforeWithdraw = (force || needsEpochCrank) && totalWithdrawTokens >= 20_000n
      if (preCrankBeforeWithdraw) {
        atomicIxs.push(...makePoolUpdateIxs())
      }
      if (totalWithdrawTokens >= 20_000n) {
        atomicIxs.push(
          ixWithdrawSol({
            stakePool,
            reserveStake: poolState.reserveStake,
            burner: manager.publicKey,
            burnerTokenAccount: toroAta,
            recipientSol: manager.publicKey,
            managerFeeAccount: poolState.managerFeeAccount,
            poolMint: mint,
            poolTokens: totalWithdrawTokens,
          }),
        )
      }
      let burnedAtoms = 0n
      if (targetBurnTokens >= 10_000n) {
        burnedAtoms = targetBurnTokens
        atomicIxs.push(
          ixBurnChecked2022({ account: toroAta, mint, authority: manager.publicKey, amount: burnedAtoms }),
        )
      }
      if ((!preCrankBeforeWithdraw && (totalWithdrawTokens >= 20_000n || force || needsEpochCrank)) || burnedAtoms > 0n) {
        atomicIxs.push(...makePoolUpdateIxs())
      }

      if (atomicIxs.length > 0) {
        // Zero-extra-tx dynamic fee snap: if pool fee differs from desiredFee (30bps normal / 100-300bps surge),
        // snap Orca fee right inside this exact same atomic burn-crank tx!
        const extraSigners = []
        const targetFee = desiredFee ?? FEE_NORMAL
        const shouldSnapFee = !ks.pendingWaveCheck && (currentFeeRate === undefined || currentFeeRate !== targetFee)
        if (shouldSnapFee) {
          atomicIxs.push(
            ixSetFeeRate({
              config: orcaConfig,
              whirlpool: whirlpoolPk,
              feeAuthority: orcaAuth.publicKey,
              feeRate: targetFee,
            }),
          )
          extraSigners.push(orcaAuth)
        }
        // Atomic 1% SOL proceeds split -> Fy61NW (capped <= 50% of redeemed SOL, strictly guarded <= 1215 B!)
        const sweptSolEquivLam =
          poolState.poolTokenSupply > 0n ? (sweptTotal * poolState.totalLamports) / poolState.poolTokenSupply : 0n
        const splitPlan = buildAtomicProceedsSplitIx(manager.publicKey, sweptSolEquivLam, {
          source: 'keeper',
          includePending: true,
          maxSendLamports: feeRedeemedSol / 2n,
        })
        const burnCu = candidates.length > 3 || shouldSnapFee || needsEpochCrank ? 135_000 : 95_000
        let atomicSplitSentLam = 0n
        if (
          splitPlan.ix &&
          estimateLegacyTxBytes(
            [...atomicIxs, splitPlan.ix],
            manager.publicKey,
            burnCu,
            PRIO_FEE,
            extraSigners.length + 1,
          ) <= 1215
        ) {
          atomicIxs.push(splitPlan.ix)
          atomicSplitSentLam = splitPlan.sendLamports
        }
        const sideRigTag =
          sideRigSwept > 0n
            ? `+sideRig=${(Number(sideRigRecoupDesired) / 1e9).toFixed(5)}/${(Number(sideRigSwept) / 1e9).toFixed(5)}toro`
            : ''
        const keptTag = feeKeptInWallet > 0n ? `+wallet=${(Number(feeKeptInWallet) / 1e9).toFixed(5)}toro` : ''
        const splitTag =
          atomicSplitSentLam > 0n
            ? ` | split=${(Number(atomicSplitSentLam) / 1e9).toFixed(6)} SOL → ${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)}`
            : splitPlan.splitLamports > 0n
              ? ` | splitAccrued=${(Number(splitPlan.splitLamports) / 1e9).toFixed(6)} SOL`
              : ''
        log(
          `[burn-loop] ATOMIC 1-TX (${BURN_RATIO_PCT}/${REDEEM_RATIO_PCT}): ${candidates.length} accts swept=${(Number(sweptTotal) / 1e9).toFixed(5)} | ` +
            `redeemSOL=${(Number(feeRedeemedSol) / 1e9).toFixed(5)}SOL(${(Number(feeRedeemViaSol) / 1e9).toFixed(5)}toro)${keptTag}${sideRigTag}${idleRedeemTokens > 0n ? `+idle=${(Number(idleRedeemTokens) / 1e9).toFixed(4)}toro` : ''} | ` +
            `burn=${(Number(burnedAtoms) / 1e9).toFixed(5)} toroSOL${splitTag}` +
            `${snap?.isPureOrganicBuy ? ' [organic-buy]' : ''}` +
            `${shouldSnapFee ? ` | fee→${targetFee / 100}bps` : ''}`,
        )
        const burnTxRes = await simulateOrSendTx(conn, atomicIxs, manager, extraSigners, {
          cuLimit: burnCu,
          cuPriceMicroLamports: PRIO_FEE,
          dryRun: DRY_RUN,
          label: shouldSnapFee ? 'burn:atomic-sweep-60burn-40sol-crank+fee' : 'burn:atomic-sweep-60burn-40sol-crank',
        })
        if (!DRY_RUN) {
          if (sweptSolEquivLam > 0n || atomicSplitSentLam > 0n) {
            recordAtomicProceedsSplit({
              source: 'keeper',
              grossLamports: sweptSolEquivLam,
              splitLamports: splitPlan.splitLamports,
              sentLamports: atomicSplitSentLam,
              signature: burnTxRes.sig,
              label: 'keeper:burn-atomic-sweep',
              dryRun: DRY_RUN,
            })
          }
          if (feeRedeemedSol > 0n) {
            ks.outstandingBaitLamports = (outstanding > feeRedeemedSol ? outstanding - feeRedeemedSol : 0n).toString()
            const curDaily = BigInt(ks.dailyBaitLamports)
            ks.dailyBaitLamports = (curDaily > feeRedeemedSol ? curDaily - feeRedeemedSol : 0n).toString()
          }
          if (feeRedeemViaSol > 0n) {
            ks.totalRedeemedForSolAtoms = (BigInt(ks.totalRedeemedForSolAtoms ?? '0') + feeRedeemViaSol).toString()
          }
          if (sideRigSwept > 0n) {
            ks.sideRigSweptAtoms = (BigInt(ks.sideRigSweptAtoms ?? '0') + sideRigSwept).toString()
            ks.sideRigRecoupedAtoms = (BigInt(ks.sideRigRecoupedAtoms ?? '0') + sideRigRecoupDesired).toString()
            ks.sideRigBurnedAtoms = (BigInt(ks.sideRigBurnedAtoms ?? '0') + sideRigBurnTokens).toString()
          }
          if (idleRedeemTokens > 0n) {
            lastIdleRedeemMs = Date.now()
          }
          if (burnedAtoms > 0n) {
            ks.totalBurnedAtoms = (BigInt(ks.totalBurnedAtoms) + burnedAtoms).toString()
          }
          const after = await fetchStakePoolState(conn, stakePool)
          log(`[burn-loop] NAV updated (1 tx!): ${poolState.navSolPerToken.toFixed(6)} → ${after.navSolPerToken.toFixed(6)} SOL/${dep!.tokenSymbol}`)
          ks.lastNav = after.navSolPerToken
        }
        ks.lastBurnMs = Date.now()
        saveKeeperState(ks)
        return true
      }
      return false
    }

    // Fallback chunked path if > 12 holder accounts have withheld balances simultaneously
    let chunkedSweptTotal = 0n
    for (let i = 0; i < candidates.length; i += 20) {
      const chunk = candidates.slice(i, i + 20)
      await simulateOrSendTx(
        conn,
        [ixWithdrawWithheldFromAccounts({ mint, destination: toroAta, authority: manager.publicKey, sources: chunk.map((c) => c.pubkey) })],
        manager,
        [],
        { cuLimit: 180_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: 'burn:sweep-chunk' },
      )
      chunkedSweptTotal += chunk.reduce((s, c) => s + c.withheld, 0n)
    }
    if (mintWithheldEff > 0n) {
      await simulateOrSendTx(
        conn,
        [ixWithdrawWithheldFromMint({ mint, destination: toroAta, authority: manager.publicKey })],
        manager,
        [],
        { cuLimit: 60_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: 'burn:sweep-mint' },
      )
      chunkedSweptTotal += mintWithheldEff
    }
    lastChunkSweepMs = Date.now()
    if (!DRY_RUN && chunkedSweptTotal > 100_000n) {
      const chunkBurn = (chunkedSweptTotal * BURN_RATIO_PCT) / 100n
      const chunkRedeemTarget = chunkedSweptTotal - chunkBurn
      const chunkMaxByRes = maxRedeemableTokens(reserveLamports, poolState)
      const chunkWithdraw = chunkRedeemTarget < chunkMaxByRes ? chunkRedeemTarget : chunkMaxByRes
      const chunkWithdrawSol =
        poolState.poolTokenSupply > 0n ? (chunkWithdraw * poolState.totalLamports) / poolState.poolTokenSupply : 0n
      const chunkSweptSol =
        poolState.poolTokenSupply > 0n ? (chunkedSweptTotal * poolState.totalLamports) / poolState.poolTokenSupply : 0n
      const chunkIxs: TransactionInstruction[] = []
      if (chunkWithdraw >= 20_000n) {
        chunkIxs.push(
          ixWithdrawSol({
            stakePool,
            reserveStake: poolState.reserveStake,
            burner: manager.publicKey,
            burnerTokenAccount: toroAta,
            recipientSol: manager.publicKey,
            managerFeeAccount: poolState.managerFeeAccount,
            poolMint: mint,
            poolTokens: chunkWithdraw,
          }),
        )
      }
      if (chunkBurn >= 10_000n) {
        chunkIxs.push(ixBurnChecked2022({ account: toroAta, mint, authority: manager.publicKey, amount: chunkBurn }))
      }
      chunkIxs.push(
        ixUpdateValidatorListBalance({ stakePool, validatorList: poolState.validatorList, reserveStake: poolState.reserveStake, validatorPairs: valPairs, noMerge: !needsEpochCrank }),
        ixUpdateStakePoolBalance({ stakePool, validatorList: poolState.validatorList, reserveStake: poolState.reserveStake, managerFeeAccount: poolState.managerFeeAccount, poolMint: mint }),
        ixCleanupRemovedValidatorEntries({ stakePool, validatorList: poolState.validatorList }),
      )
      const chunkSplitPlan = buildAtomicProceedsSplitIx(manager.publicKey, chunkSweptSol, {
        source: 'keeper',
        includePending: true,
        maxSendLamports: chunkWithdrawSol / 2n,
      })
      let chunkSplitSentLam = 0n
      if (
        chunkSplitPlan.ix &&
        estimateLegacyTxBytes([...chunkIxs, chunkSplitPlan.ix], manager.publicKey, 160_000, PRIO_FEE, 1) <= 1215
      ) {
        chunkIxs.push(chunkSplitPlan.ix)
        chunkSplitSentLam = chunkSplitPlan.sendLamports
      }
      const chunkRes = await simulateOrSendTx(conn, chunkIxs, manager, [], {
        cuLimit: 160_000,
        cuPriceMicroLamports: PRIO_FEE,
        dryRun: DRY_RUN,
        label: 'burn:chunk-60burn-40sol-crank',
      })
      if (chunkSweptSol > 0n || chunkSplitSentLam > 0n) {
        recordAtomicProceedsSplit({
          source: 'keeper',
          grossLamports: chunkSweptSol,
          splitLamports: chunkSplitPlan.splitLamports,
          sentLamports: chunkSplitSentLam,
          signature: chunkRes.sig,
          label: 'keeper:burn-chunk-sweep',
          dryRun: DRY_RUN,
        })
      }
      if (chunkBurn >= 10_000n) ks.totalBurnedAtoms = (BigInt(ks.totalBurnedAtoms) + chunkBurn).toString()
      if (chunkWithdraw >= 20_000n) {
        ks.totalRedeemedForSolAtoms = (BigInt(ks.totalRedeemedForSolAtoms ?? '0') + chunkWithdraw).toString()
      }
      const after = await fetchStakePoolState(conn, stakePool)
      ks.lastNav = after.navSolPerToken
    }
    ks.lastBurnMs = Date.now()
    saveKeeperState(ks)
    return true
  }

  // ----------------------------------------------------------------- Collect LP + 25% Protocol Rake (Zero-Loss + Auto-Redeem Excess toroSOL)
  async function runCollectFees(
    wp: ReturnType<typeof parseWhirlpool>,
    pos: ReturnType<typeof parsePosition>,
    poolState: Awaited<ReturnType<typeof fetchStakePoolState>>,
    toroSpendable: bigint,
    reserveLamports: bigint,
  ) {
    // Since we own 100% of active L and protocol rake is 25%, total accrued uncollected fees = 4 * protocolFeeOwed
    const estTotalOwed = (wp.protocolFeeOwedA + wp.protocolFeeOwedB) * 4n
    if (estTotalOwed < MIN_COLLECT_LAMPORTS) {
      ks.lastCollectMs = Date.now()
      saveKeeperState(ks)
      return
    }
    const taLow = deriveTickArrayPda(whirlpoolPk, getStartTickIndex(pos.tickLowerIndex, tickSpacing))
    const taHigh = deriveTickArrayPda(whirlpoolPk, getStartTickIndex(pos.tickUpperIndex, tickSpacing))
    const ixs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
      ixUpdateFeesAndRewards({ whirlpool: whirlpoolPk, position: positionPk, tickArrayLower: taLow, tickArrayUpper: taHigh }),
      ixCollectFeesV2({
        whirlpool: whirlpoolPk,
        positionAuthority: manager.publicKey,
        position: positionPk,
        positionTokenAccount: positionTokenAta,
        tokenMintA: mintA,
        tokenMintB: mintB,
        tokenOwnerAccountA: ownerAtaA,
        tokenVaultA: wp.tokenVaultA,
        tokenOwnerAccountB: ownerAtaB,
        tokenVaultB: wp.tokenVaultB,
        tokenProgramA,
        tokenProgramB,
      }),
    ]
    const signers = []
    if (wp.protocolFeeOwedA > 0n || wp.protocolFeeOwedB > 0n) {
      ixs.push(
        ixCollectProtocolFeesV2({
          config: orcaConfig,
          whirlpool: whirlpoolPk,
          collectProtocolFeesAuthority: orcaAuth.publicKey,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          tokenDestinationA: ownerAtaA,
          tokenDestinationB: ownerAtaB,
          tokenProgramA,
          tokenProgramB,
        }),
      )
      signers.push(orcaAuth)
    }
    // Recover our own 2% T22 withholding on collected toroSOL fees + unwrap WSOL straight to native SOL!
    ixs.push(
      ixWithdrawWithheldFromAccounts({
        mint,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [toroAta],
      }),
      createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
    )
    // Auto-compound: if idle toroSOL >= 0.03, atomically redeem excess against a sub-minimum reserve balance → native SOL in-tx!
    const rawRedeemExcess = toroSpendable >= 30_000_000n ? toroSpendable - 20_000_000n : 0n
    const maxResTokens = maxRedeemableTokens(reserveLamports, poolState)
    const clampedRedeem = rawRedeemExcess < maxResTokens ? rawRedeemExcess : maxResTokens
    const redeemExcess = clampedRedeem >= 5_000_000n ? clampedRedeem : 0n // Skip dust <0.005 toroSOL WithdrawSol (saves 20k CU!)
    if (redeemExcess > 0n) {
      ixs.push(
        ixWithdrawSol({
          stakePool,
          reserveStake: poolState.reserveStake,
          burner: manager.publicKey,
          burnerTokenAccount: toroAta,
          recipientSol: manager.publicKey,
          managerFeeAccount: poolState.managerFeeAccount,
          poolMint: mint,
          poolTokens: redeemExcess,
        }),
      )
    }
    // Atomic 1% SOL proceeds split on collected flagship LP + 25% proto fees -> Fy61NW (<= 1215 B guard!)
    const estSolFeeLam = solIsA ? wp.protocolFeeOwedA * 4n : wp.protocolFeeOwedB * 4n
    const estToroFeeAtoms = solIsA ? wp.protocolFeeOwedB * 4n : wp.protocolFeeOwedA * 4n
    const estToroFeeSolLam =
      poolState.poolTokenSupply > 0n ? (estToroFeeAtoms * poolState.totalLamports) / poolState.poolTokenSupply : 0n
    const collectGrossSolLam = estSolFeeLam + estToroFeeSolLam
    const redeemExcessSolLam =
      poolState.poolTokenSupply > 0n ? (redeemExcess * poolState.totalLamports) / poolState.poolTokenSupply : 0n
    const collectSolRealizedLam = estSolFeeLam + redeemExcessSolLam
    const collectSplitPlan = buildAtomicProceedsSplitIx(manager.publicKey, collectGrossSolLam, {
      source: 'keeper',
      includePending: true,
      maxSendLamports: collectSolRealizedLam / 2n,
    })
    const collectCu = redeemExcess > 0n ? 250_000 : 220_000
    let collectSplitSentLam = 0n
    if (
      collectSplitPlan.ix &&
      estimateLegacyTxBytes(
        [...ixs, collectSplitPlan.ix],
        manager.publicKey,
        collectCu,
        PRIO_FEE,
        signers.length + 1,
      ) <= 1215
    ) {
      ixs.push(collectSplitPlan.ix)
      collectSplitSentLam = collectSplitPlan.sendLamports
    }
    const collectRes = await simulateOrSendTx(conn, ixs, manager, signers, {
      cuLimit: collectCu,
      cuPriceMicroLamports: PRIO_FEE,
      dryRun: DRY_RUN,
      label: `collect:lp+proto(est=${(Number(estTotalOwed) / 1e9).toFixed(5)}${redeemExcess > 0n ? `+redeem=${(Number(redeemExcess) / 1e9).toFixed(3)}` : ''}${collectSplitSentLam > 0n ? `+split=${(Number(collectSplitSentLam) / 1e9).toFixed(6)}` : ''})`,
    })
    if (!DRY_RUN && (collectGrossSolLam > 0n || collectSplitSentLam > 0n)) {
      recordAtomicProceedsSplit({
        source: 'keeper',
        grossLamports: collectGrossSolLam,
        splitLamports: collectSplitPlan.splitLamports,
        sentLamports: collectSplitSentLam,
        signature: collectRes.sig,
        label: 'keeper:collect-flagship-fees',
        dryRun: DRY_RUN,
      })
      if (collectSplitSentLam > 0n) {
        log(
          `[collect] split=${(Number(collectSplitSentLam) / 1e9).toFixed(6)} SOL → ${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)} (atomic in collect:lp+proto)`,
        )
      }
    }
    ks.lastCollectMs = Date.now()
    saveKeeperState(ks)
  }

  // ----------------------------------------------------------------- Collect USDC/toroSOL LP + 25% Protocol Rake
  async function maybeCollectUsdcFees(
    usdcWp: ReturnType<typeof parseWhirlpool>,
    usdcPos: ReturnType<typeof parsePosition>,
    solUsd: number,
    nav: number,
    nativeNow: bigint,
  ) {
    if (!usdcWhirlpoolPk || !usdcPositionPk || !usdcPosTokenAta || solUsd <= 0) return
    const estSolEq =
      Number(usdcWp.protocolFeeOwedA * 4n) / 1e6 / solUsd +
      (Number(usdcWp.protocolFeeOwedB * 4n) / 1e9) * nav
    if (estSolEq < Number(MIN_COLLECT_LAMPORTS) / 1e9) return
    const taLow = deriveTickArrayPda(usdcWhirlpoolPk, getStartTickIndex(usdcPos.tickLowerIndex, usdcTickSpacing))
    const taHigh = deriveTickArrayPda(usdcWhirlpoolPk, getStartTickIndex(usdcPos.tickUpperIndex, usdcTickSpacing))
    const ixs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, usdcAta, manager.publicKey, USDC_MINT, TOKEN_PROGRAM),
      ixUpdateFeesAndRewards({ whirlpool: usdcWhirlpoolPk, position: usdcPositionPk, tickArrayLower: taLow, tickArrayUpper: taHigh }),
      ixCollectFeesV2({
        whirlpool: usdcWhirlpoolPk,
        positionAuthority: manager.publicKey,
        position: usdcPositionPk,
        positionTokenAccount: usdcPosTokenAta,
        tokenMintA: USDC_MINT,
        tokenMintB: mint,
        tokenOwnerAccountA: usdcAta,
        tokenVaultA: usdcWp.tokenVaultA,
        tokenOwnerAccountB: toroAta,
        tokenVaultB: usdcWp.tokenVaultB,
        tokenProgramA: TOKEN_PROGRAM,
        tokenProgramB: TOKEN_2022_PROGRAM,
      }),
    ]
    const signers = []
    if (usdcWp.protocolFeeOwedA > 0n || usdcWp.protocolFeeOwedB > 0n) {
      ixs.push(
        ixCollectProtocolFeesV2({
          config: orcaConfig,
          whirlpool: usdcWhirlpoolPk,
          collectProtocolFeesAuthority: orcaAuth.publicKey,
          tokenMintA: USDC_MINT,
          tokenMintB: mint,
          tokenVaultA: usdcWp.tokenVaultA,
          tokenVaultB: usdcWp.tokenVaultB,
          tokenDestinationA: usdcAta,
          tokenDestinationB: toroAta,
          tokenProgramA: TOKEN_PROGRAM,
          tokenProgramB: TOKEN_2022_PROGRAM,
        }),
      )
      signers.push(orcaAuth)
    }
    ixs.push(
      ixWithdrawWithheldFromAccounts({
        mint,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [toroAta],
      }),
    )
    const usdcGrossSolLam = BigInt(Math.max(0, Math.floor(estSolEq * LAMPORTS_PER_SOL)))
    const floorLam = BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL))
    const maxUsdcSplit =
      nativeNow > floorLam + 10_000_000n ? computeProceedsSplitLamports(usdcGrossSolLam) : 0n
    const usdcSplitPlan = buildAtomicProceedsSplitIx(manager.publicKey, usdcGrossSolLam, {
      source: 'keeper',
      includePending: false,
      maxSendLamports: maxUsdcSplit,
    })
    let usdcSplitSentLam = 0n
    if (
      usdcSplitPlan.ix &&
      estimateLegacyTxBytes(
        [...ixs, usdcSplitPlan.ix],
        manager.publicKey,
        220_000,
        PRIO_FEE,
        signers.length + 1,
      ) <= 1215
    ) {
      ixs.push(usdcSplitPlan.ix)
      usdcSplitSentLam = usdcSplitPlan.sendLamports
    }
    const usdcRes = await simulateOrSendTx(conn, ixs, manager, signers, {
      cuLimit: 220_000,
      cuPriceMicroLamports: PRIO_FEE,
      dryRun: DRY_RUN,
      label: `collect:usdc-pool(est=${estSolEq.toFixed(5)}SOL${usdcSplitSentLam > 0n ? `+split=${(Number(usdcSplitSentLam) / 1e9).toFixed(6)}` : ''})`,
    })
    if (!DRY_RUN && (usdcGrossSolLam > 0n || usdcSplitSentLam > 0n)) {
      recordAtomicProceedsSplit({
        source: 'keeper',
        grossLamports: usdcGrossSolLam,
        splitLamports: usdcSplitPlan.splitLamports,
        sentLamports: usdcSplitSentLam,
        signature: usdcRes.sig,
        label: 'keeper:collect-usdc-fees',
        dryRun: DRY_RUN,
      })
      if (usdcSplitSentLam > 0n) {
        log(
          `[collect-usdc] split=${(Number(usdcSplitSentLam) / 1e9).toFixed(6)} SOL → ${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)}`,
        )
      }
    }
  }

  // ----------------------------------------------------------------- Passive OOR Auto-Recenter for USDC/toroSOL
  async function maybeRepositionUsdcPool(
    usdcWp: ReturnType<typeof parseWhirlpool>,
    usdcPos: ReturnType<typeof parsePosition>,
    t22Bps: number,
  ): Promise<boolean> {
    if (!usdcWhirlpoolPk || !usdcPositionPk || !usdcPosTokenAta) return false
    if (ks.pendingWaveCheck && Date.now() - ks.pendingWaveSentMs < MULETA_UNSNIPED_MS) return false
    if (Date.now() - lastUsdcRepositionMs < 300_000) return false
    const outOfRange =
      usdcWp.tickCurrentIndex <= usdcPos.tickLowerIndex || usdcWp.tickCurrentIndex >= usdcPos.tickUpperIndex
    if (!outOfRange) return false

    // Strictly out-of-range: re-center ±11% around live USDC/toroSOL tick (zero churn while in range!)
    const curUsdPerToro = 1.0 / sqrtPriceX64ToPrice(usdcWp.sqrtPrice, 6, 9)
    const newLower = alignTickFloor(priceToTickIndex(1.0 / (curUsdPerToro * 1.11), 6, 9), usdcTickSpacing)
    const newUpper = alignTickCeil(priceToTickIndex(1.0 / (curUsdPerToro * 0.89), 6, 9), usdcTickSpacing)
    if (newLower >= usdcWp.tickCurrentIndex || newUpper <= usdcWp.tickCurrentIndex) return false
    if (newLower === usdcPos.tickLowerIndex && newUpper === usdcPos.tickUpperIndex) return false

    const exAmts = computeAmountsForLiquidity(usdcWp.sqrtPrice, usdcPos.tickLowerIndex, usdcPos.tickUpperIndex, usdcPos.liquidity)
    const usdcBal = (await getTokenBalanceAndWithheld(conn, usdcAta)).spendable
    const toroBal = (await getTokenBalanceAndWithheld(conn, toroAta)).spendable
    const availUsdc = ((exAmts.reqA + usdcBal) * 99n) / 100n
    const availToro = ((exAmts.reqB + (toroBal > 20_000_000n ? toroBal - 20_000_000n : 0n)) * BigInt(10_000 - t22Bps - 20)) / 10_000n
    const { liquidity: newL, reqA: newA, reqB: newB } = computeLiquidityForAmounts(
      usdcWp.sqrtPrice,
      newLower,
      newUpper,
      availUsdc,
      availToro,
    )
    if (newL <= 0n) return false

    const exLowSt = getStartTickIndex(usdcPos.tickLowerIndex, usdcTickSpacing)
    const exHighSt = getStartTickIndex(usdcPos.tickUpperIndex, usdcTickSpacing)
    const newLowSt = getStartTickIndex(newLower, usdcTickSpacing)
    const newHighSt = getStartTickIndex(newUpper, usdcTickSpacing)
    const prepIxs = await ensureTickArrays(usdcWhirlpoolPk, manager.publicKey, [newLowSt, newHighSt])
    if (prepIxs.length > 0) {
      await simulateOrSendTx(conn, prepIxs, manager, [], {
        cuLimit: 120_000,
        cuPriceMicroLamports: PRIO_FEE,
        dryRun: DRY_RUN,
        label: 'usdc-pool:init-dyn-tick-arrays',
      })
    }
    log(
      `[usdc-reposition] OOR spot=$${curUsdPerToro.toFixed(2)} [${usdcPos.tickLowerIndex},${usdcPos.tickUpperIndex}] → [${newLower},${newUpper}] L=${newL}`,
    )
    const maxA = (newA * 102n) / 100n + 100n
    const maxB = (newB * 10_500n) / BigInt(10_000 - t22Bps) + 50_000n
    await simulateOrSendTx(
      conn,
      [
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, usdcAta, manager.publicKey, USDC_MINT, TOKEN_PROGRAM),
        ixRepositionLiquidityV2({
          whirlpool: usdcWhirlpoolPk,
          tokenProgramA: TOKEN_PROGRAM,
          tokenProgramB: TOKEN_2022_PROGRAM,
          positionAuthority: manager.publicKey,
          funder: manager.publicKey,
          position: usdcPositionPk,
          positionTokenAccount: usdcPosTokenAta,
          tokenMintA: USDC_MINT,
          tokenMintB: mint,
          tokenOwnerAccountA: usdcAta,
          tokenOwnerAccountB: toroAta,
          tokenVaultA: usdcWp.tokenVaultA,
          tokenVaultB: usdcWp.tokenVaultB,
          existingTickArrayLower: deriveTickArrayPda(usdcWhirlpoolPk, exLowSt),
          existingTickArrayUpper: deriveTickArrayPda(usdcWhirlpoolPk, exHighSt),
          newTickArrayLower: deriveTickArrayPda(usdcWhirlpoolPk, newLowSt),
          newTickArrayUpper: deriveTickArrayPda(usdcWhirlpoolPk, newHighSt),
          newTickLowerIndex: newLower,
          newTickUpperIndex: newUpper,
          newLiquidityAmount: newL,
          existingRangeTokenMinA: 0n,
          existingRangeTokenMinB: 0n,
          newRangeTokenMaxA: maxA,
          newRangeTokenMaxB: maxB,
        }),
        ixWithdrawWithheldFromAccounts({
          mint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [toroAta, usdcWp.tokenVaultB],
        }),
      ],
      manager,
      [],
      { cuLimit: 260_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: `usdc-reposition:[${newLower},${newUpper}]` },
    )
    lastUsdcRepositionMs = Date.now()
    return true
  }

  // ----------------------------------------------------------------- Dynamic Fee Surfing
  async function maybeSurfFee(wp: ReturnType<typeof parseWhirlpool>, nav: number, t22Bps: number) {
    const spot = spotSolPerToro(wp.sqrtPrice, solIsA)
    const premiumPct = (spot / nav - 1) * 100
    const desiredFee = computeDesiredFee(spot, nav, t22Bps)

    if (wp.feeRate !== desiredFee) {
      log(
        `[fee-surf] spot=${spot.toFixed(5)} (${premiumPct >= 0 ? '+' : ''}${premiumPct.toFixed(2)}% vs NAV) ` +
          `fee ${wp.feeRate} → ${desiredFee} (${(desiredFee / 10_000).toFixed(2)}%)`,
      )
      await simulateOrSendTx(
        conn,
        [ixSetFeeRate({ config: orcaConfig, whirlpool: whirlpoolPk, feeAuthority: orcaAuth.publicKey, feeRate: desiredFee })],
        manager,
        [orcaAuth],
        { cuLimit: 50_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: `fee-surf:${desiredFee}` },
      )
    }
  }

  // ----------------------------------------------------------------- Dust / Blown-Band Self-Recovery (v2.59)
  async function maybeRecoverDustPosition(
    wp: ReturnType<typeof parseWhirlpool>,
    pos: ReturnType<typeof parsePosition>,
    nav: number,
    t22Bps: number,
    snap: {
      nativeNow: bigint
      wsolWallet: ReturnType<typeof parseTokenBalanceAndWithheld>
      toroWallet: ReturnType<typeof parseTokenBalanceAndWithheld>
    },
  ): Promise<boolean> {
    const bandWidth = pos.tickUpperIndex - pos.tickLowerIndex
    const existing = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const exSol = solIsA ? existing.reqA : existing.reqB
    const exToro = solIsA ? existing.reqB : existing.reqA
    const isDustL = pos.liquidity < MIN_WAVE_LIQUIDITY
    const isBlownBand = bandWidth > MAX_POSITION_WIDTH_TICKS
    const hasIdleToroForThinLp = exToro < 60_000_000n && snap.toroWallet.spendable >= 40_000_000n
    if (!isDustL && !isBlownBand && !hasIdleToroForThinLp) return false
    if (ks.pendingWaveCheck && Date.now() - ks.pendingWaveSentMs < MULETA_UNSNIPED_MS) return false
    if (Date.now() - lastDustRecoverMs < 20_000) return false

    const deployFloorLam = BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL))
    const solBal = snap.nativeNow
    const freeSol = solBal > deployFloorLam + 2_000_000n ? solBal - deployFloorLam - 2_000_000n : 0n
    const rawSolAvail = ((exSol + snap.wsolWallet.spendable + freeSol) * 985n) / 1000n
    const maxLpSolLam = dynamicMaxFlagshipSolDeployLam(solBal)
    const totalSolAvail = rawSolAvail > maxLpSolLam ? maxLpSolLam : rawSolAvail
    if (totalSolAvail < MIN_WAVE_SOL_BID) {
      log(
        `[recover] skip — L=${(Number(pos.liquidity) / 1e9).toFixed(2)}B width=${bandWidth} ticks, ` +
          `totalSolAvail=${(Number(totalSolAvail) / 1e9).toFixed(4)} < ${(Number(MIN_WAVE_SOL_BID) / 1e9).toFixed(4)} SOL ` +
          `(native=${(Number(solBal) / 1e9).toFixed(4)}, floor=${SOL_DEPLOY_FLOOR})`,
      )
      return false
    }

    // Fold freshly minted/trimmed wallet toroSOL aggressively when Flagship ask is thin (keep tiny 0.005 cushion vs 0.02 normal)
    const walletToroCushion = exToro < 50_000_000n ? 5_000_000n : 20_000_000n
    const maxWalletToro =
      snap.toroWallet.spendable > walletToroCushion ? snap.toroWallet.spendable - walletToroCushion : 0n
    const availToro = exToro + (maxWalletToro * BigInt(10_000 - t22Bps - 50)) / 10_000n

    // Tight in-range recovery band strictly inside already-initialized tick arrays near spot (0 rent!):
    // Dynamically balance effLower to match totalSolAvail & availToro so compact inventories pack dense L (>> 50B)!
    const { bandLowMult } = computeBandBounds(ks.autoDials?.bandMode === 'wide-organic', t22Bps)
    let effLower: number
    let effUpper: number
    if (solIsA) {
      effUpper = alignTickCeil(priceToTickIndex(1.0 / (nav * bandLowMult), 9, 9), tickSpacing)
      const minUpper = alignTickCeil(wp.tickCurrentIndex + tickSpacing, tickSpacing)
      if (effUpper < minUpper) effUpper = minUpper
      const sqrtB = tickIndexToSqrtPriceX64(effUpper)
      const lBid =
        sqrtB > wp.sqrtPrice ? (((totalSolAvail * wp.sqrtPrice) / Q64) * sqrtB) / (sqrtB - wp.sqrtPrice) : 0n
      const deltaSqrt = lBid > 0n && availToro > 0n ? (availToro * Q64) / lBid : 0n
      const sqrtAExact =
        deltaSqrt > 0n && wp.sqrtPrice > deltaSqrt ? wp.sqrtPrice - deltaSqrt : wp.sqrtPrice / 2n
      const exactTickLow = Math.floor((2 * Math.log(Number(sqrtAExact) / Number(Q64))) / Math.log(1.0001))
      const minLower = alignTickFloor(wp.tickCurrentIndex - tickSpacing * 40, tickSpacing)
      const maxLower = alignTickFloor(wp.tickCurrentIndex - tickSpacing * 3, tickSpacing)
      effLower =
        deltaSqrt > 0n
          ? Math.max(minLower, Math.min(alignTickFloor(exactTickLow, tickSpacing), maxLower))
          : minLower
    } else {
      effLower = alignTickFloor(priceToTickIndex(nav * bandLowMult, 9, 9), tickSpacing)
      const maxLower = alignTickFloor(wp.tickCurrentIndex - tickSpacing, tickSpacing)
      if (effLower > maxLower) effLower = maxLower
      effUpper = alignTickCeil(wp.tickCurrentIndex + tickSpacing * 40, tickSpacing)
    }

    const { liquidity: newL, reqA: newA, reqB: newB } = computeLiquidityForAmounts(
      wp.sqrtPrice,
      effLower,
      effUpper,
      solIsA ? totalSolAvail : availToro,
      solIsA ? availToro : totalSolAvail,
    )
    if (newL < MIN_WAVE_LIQUIDITY) {
      log(
        `[recover] skip — computed recovery L=${(Number(newL) / 1e9).toFixed(2)}B < ${(Number(MIN_WAVE_LIQUIDITY) / 1e9).toFixed(0)}B ` +
          `(band=[${effLower},${effUpper}], availSol=${(Number(totalSolAvail) / 1e9).toFixed(4)}, availToro=${(Number(availToro) / 1e9).toFixed(4)})`,
      )
      return false
    }

    const exLowSt = getStartTickIndex(pos.tickLowerIndex, tickSpacing)
    const exHighSt = getStartTickIndex(pos.tickUpperIndex, tickSpacing)
    const newLowSt = getStartTickIndex(effLower, tickSpacing)
    const newHighSt = getStartTickIndex(effUpper, tickSpacing)
    const initRes = await initTickArraysSafely(
      whirlpoolPk,
      manager.publicKey,
      [newLowSt, newHighSt],
      wp.tickCurrentIndex,
      tickSpacing,
      solBal,
      'recover:init-dyn-tick-arrays',
    )
    if (initRes !== 'ok') return false

    const newSol = solIsA ? newA : newB
    const deltaSol = newSol > exSol ? newSol - exSol : 0n
    const rawWrap = deltaSol > snap.wsolWallet.spendable ? deltaSol - snap.wsolWallet.spendable + 500_000n : 0n
    const maxSafeWrap = solBal > 5_000_000n ? solBal - 5_000_000n : 0n
    const needWrapSol = rawWrap < maxSafeWrap ? rawWrap : maxSafeWrap
    const maxWithFee = (amt: bigint, isToro: boolean) =>
      isToro ? (amt * 10_500n) / BigInt(10_000 - t22Bps) + 50_000n : (amt * 102n) / 100n + 50_000n

    log(
      `[recover] HEALING DUST/BLOWN POSITION! L=${(Number(pos.liquidity) / 1e9).toFixed(2)}B → ${(Number(newL) / 1e9).toFixed(0)}B ` +
        `ticks=[${pos.tickLowerIndex},${pos.tickUpperIndex}] (w=${bandWidth}) → [${effLower},${effUpper}] ` +
        `(sol=${(Number(newSol) / 1e9).toFixed(4)}, toro=${(Number(solIsA ? newB : newA) / 1e9).toFixed(4)})`,
    )
    const ixs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
    ]
    if (needWrapSol > 0n) {
      ixs.push(
        SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: needWrapSol }),
        createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
      )
    }
    ixs.push(
      ixRepositionLiquidityV2({
        whirlpool: whirlpoolPk,
        tokenProgramA,
        tokenProgramB,
        positionAuthority: manager.publicKey,
        funder: manager.publicKey,
        position: positionPk,
        positionTokenAccount: positionTokenAta,
        tokenMintA: mintA,
        tokenMintB: mintB,
        tokenOwnerAccountA: ownerAtaA,
        tokenOwnerAccountB: ownerAtaB,
        tokenVaultA: wp.tokenVaultA,
        tokenVaultB: wp.tokenVaultB,
        existingTickArrayLower: deriveTickArrayPda(whirlpoolPk, exLowSt),
        existingTickArrayUpper: deriveTickArrayPda(whirlpoolPk, exHighSt),
        newTickArrayLower: deriveTickArrayPda(whirlpoolPk, newLowSt),
        newTickArrayUpper: deriveTickArrayPda(whirlpoolPk, newHighSt),
        newTickLowerIndex: effLower,
        newTickUpperIndex: effUpper,
        newLiquidityAmount: newL,
        existingRangeTokenMinA: 0n,
        existingRangeTokenMinB: 0n,
        newRangeTokenMaxA: maxWithFee(newA, !solIsA),
        newRangeTokenMaxB: maxWithFee(newB, solIsA),
      }),
      // Zero-loss self-recovery of our own 2% T22 deposit fee + unwrap WSOL straight back to native SOL!
      ixWithdrawWithheldFromAccounts({
        mint,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [toroAta, primaryToroVaultPk],
      }),
      createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
    )
    await simulateOrSendTx(conn, ixs, manager, [], {
      cuLimit: 260_000,
      cuPriceMicroLamports: PRIO_FEE,
      dryRun: DRY_RUN,
      label: `recover:heal[${effLower},${effUpper}]`,
    })
    lastDustRecoverMs = Date.now()
    ks.lastRepositionMs = Date.now()
    saveKeeperState(ks)
    return true
  }

  // ----------------------------------------------------------------- Tight-Range Slider
  async function maybeReposition(
    wp: ReturnType<typeof parseWhirlpool>,
    pos: ReturnType<typeof parsePosition>,
    nav: number,
    t22Bps: number,
    snap: {
      nativeNow: bigint
      wsolWallet: ReturnType<typeof parseTokenBalanceAndWithheld>
      toroWallet: ReturnType<typeof parseTokenBalanceAndWithheld>
    },
  ): Promise<boolean> {
    const spot = spotSolPerToro(wp.sqrtPrice, solIsA)
    const { bandLowMult, bandHighMult, bandMode } = computeBandBounds(ks.autoDials?.bandMode === 'wide-organic', t22Bps)
    const pLow = solIsA ? 1.0 / (nav * bandHighMult) : nav * bandLowMult
    const pHigh = solIsA ? 1.0 / (nav * bandLowMult) : nav * bandHighMult
    const targetLower = alignTickFloor(priceToTickIndex(pLow, 9, 9), tickSpacing)
    const targetUpper = alignTickCeil(priceToTickIndex(pHigh, 9, 9), tickSpacing)

    const distLow = wp.tickCurrentIndex - pos.tickLowerIndex
    const distHigh = pos.tickUpperIndex - wp.tickCurrentIndex
    const outOfRange = distLow <= 0 || distHigh <= 0
    // Use 1*ts (8 bps) edge threshold so ultra-concentrated L=1.0T-1.1T bands (9-16 ticks ask) aren't widened prematurely!
    const nearEdge = distLow < tickSpacing || distHigh < tickSpacing
    // Only drift-trigger on bid floor if Muleta is disabled (Muleta already re-anchors anchorHigh every 3m in 1 tx!)
    const bidFloorDrifted =
      !MULETA_ENABLED &&
      (solIsA
        ? Math.abs(targetUpper - pos.tickUpperIndex) >= tickSpacing * 8
        : Math.abs(targetLower - pos.tickLowerIndex) >= tickSpacing * 8)

    if (!outOfRange && !nearEdge && !bidFloorDrifted) return false
    if (!outOfRange && ks.pendingWaveCheck && Date.now() - ks.pendingWaveSentMs < MULETA_UNSNIPED_MS) return false
    if (!outOfRange && Date.now() - ks.lastRepositionMs < 180_000) return false

    const effLower = Math.min(targetLower, alignTickFloor(wp.tickCurrentIndex - tickSpacing * 8, tickSpacing))
    const effUpper = Math.max(targetUpper, alignTickCeil(wp.tickCurrentIndex + tickSpacing * 8, tickSpacing))
    if (
      Math.abs(effLower - pos.tickLowerIndex) < tickSpacing * 4 &&
      Math.abs(effUpper - pos.tickUpperIndex) < tickSpacing * 4
    ) {
      return false
    }

    log(`[reposition] spot=${spot.toFixed(5)} nav=${nav.toFixed(5)} mode=${bandMode} [${pos.tickLowerIndex},${pos.tickUpperIndex}] → [${effLower},${effUpper}]`)

    const existing = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const solBal = snap.nativeNow
    const resLam = BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL))
    const freeSol = solBal > resLam + 2_000_000n ? solBal - resLam - 2_000_000n : 0n
    const wsolState = snap.wsolWallet
    const toroState = snap.toroWallet

    const rawAvailSol = (solIsA ? existing.reqA : existing.reqB) + wsolState.spendable + freeSol
    const maxLpSolLam = dynamicMaxFlagshipSolDeployLam(solBal)
    const cappedAvailSol = rawAvailSol > maxLpSolLam ? maxLpSolLam : rawAvailSol
    const netT22FactorBps = BigInt(Math.max(0, 10_000 - Math.max(0, Math.round(t22Bps))))
    const availToro = (solIsA ? existing.reqB : existing.reqA) + (toroState.spendable * netT22FactorBps) / 10_000n
    const availA = solIsA ? cappedAvailSol : availToro
    const availB = solIsA ? availToro : cappedAvailSol
    const { liquidity: newL, reqA: newA, reqB: newB } = computeLiquidityForAmounts(
      wp.sqrtPrice,
      effLower,
      effUpper,
      (availA * 995n) / 1000n,
      (availB * 995n) / 1000n,
    )
    if (newL <= 0n) return false

    const deltaSol = solIsA ? newA - existing.reqA : newB - existing.reqB
    const rawWrapSol =
      deltaSol > 0n && deltaSol > wsolState.spendable ? deltaSol - wsolState.spendable + 1_000_000n : 0n
    const maxSafeWrap = solBal > 5_000_000n ? solBal - 5_000_000n : 0n
    const needWrapSol = rawWrapSol < maxSafeWrap ? rawWrapSol : maxSafeWrap

    const exLowSt = getStartTickIndex(pos.tickLowerIndex, tickSpacing)
    const exHighSt = getStartTickIndex(pos.tickUpperIndex, tickSpacing)
    const newLowSt = getStartTickIndex(effLower, tickSpacing)
    const newHighSt = getStartTickIndex(effUpper, tickSpacing)
    const initRes = await initTickArraysSafely(
      whirlpoolPk,
      manager.publicKey,
      [newLowSt, newHighSt],
      wp.tickCurrentIndex,
      tickSpacing,
      solBal,
      'reposition:init-dyn-tick-arrays',
    )
    if (initRes !== 'ok') return false
    const ixs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
    ]
    if (needWrapSol > 0n) {
      ixs.push(
        SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: needWrapSol }),
        createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
      )
    }
    const maxWithFee = (amt: bigint, isToro: boolean) =>
      isToro ? (amt * 10_500n) / BigInt(10_000 - t22Bps) + 50_000n : (amt * 102n) / 100n + 50_000n

    ixs.push(
      ixRepositionLiquidityV2({
        whirlpool: whirlpoolPk,
        tokenProgramA,
        tokenProgramB,
        positionAuthority: manager.publicKey,
        funder: manager.publicKey,
        position: positionPk,
        positionTokenAccount: positionTokenAta,
        tokenMintA: mintA,
        tokenMintB: mintB,
        tokenOwnerAccountA: ownerAtaA,
        tokenOwnerAccountB: ownerAtaB,
        tokenVaultA: wp.tokenVaultA,
        tokenVaultB: wp.tokenVaultB,
        existingTickArrayLower: deriveTickArrayPda(whirlpoolPk, exLowSt),
        existingTickArrayUpper: deriveTickArrayPda(whirlpoolPk, exHighSt),
        newTickArrayLower: deriveTickArrayPda(whirlpoolPk, newLowSt),
        newTickArrayUpper: deriveTickArrayPda(whirlpoolPk, newHighSt),
        newTickLowerIndex: effLower,
        newTickUpperIndex: effUpper,
        newLiquidityAmount: newL,
        existingRangeTokenMinA: 0n,
        existingRangeTokenMinB: 0n,
        newRangeTokenMaxA: maxWithFee(newA, !solIsA),
        newRangeTokenMaxB: maxWithFee(newB, solIsA),
      }),
      // Zero-loss self-recovery + unwrap WSOL straight back to native SOL
      ixWithdrawWithheldFromAccounts({
        mint,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [toroAta],
      }),
      createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
    )
    await simulateOrSendTx(conn, ixs, manager, [], {
      cuLimit: 260_000,
      cuPriceMicroLamports: PRIO_FEE,
      dryRun: DRY_RUN,
      label: `reposition:[${effLower},${effUpper}]`,
    })
    ks.lastRepositionMs = Date.now()
    saveKeeperState(ks)
    return true
  }

  // ----------------------------------------------------------------- Zero-Ping-Pong Ratio-Aware Rebalancer
  async function maybeRebalance(
    wp: ReturnType<typeof parseWhirlpool>,
    pos: ReturnType<typeof parsePosition>,
    poolState: Awaited<ReturnType<typeof fetchStakePoolState>>,
    t22Bps: number,
    snap: {
      nativeNow: bigint
      wsolWallet: ReturnType<typeof parseTokenBalanceAndWithheld>
      toroWallet: ReturnType<typeof parseTokenBalanceAndWithheld>
      reserveLamports: bigint
      curEpoch?: number
    },
  ): Promise<boolean> {
    // Keep a 100% lock-free runway for external arber bots during an active Muleta snipe window!
    if (ks.pendingWaveCheck && Date.now() - ks.pendingWaveSentMs < MULETA_UNSNIPED_MS) return false
    const orcaRebalReady = Date.now() - ks.lastRebalanceMs >= 25_000

    const { toroWallet, wsolWallet, nativeNow, reserveLamports } = snap
    const maxResTokens = maxRedeemableTokens(reserveLamports, poolState)
    const resLam = BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL))
    const freeNative = nativeNow > resLam ? nativeNow - resLam : 0n
    const totalIdleSol = freeNative + wsolWallet.spendable

    const posAmts = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const lpSol = solIsA ? posAmts.reqA : posAmts.reqB
    const lpToro = solIsA ? posAmts.reqB : posAmts.reqA

    // -1) REDEEM DEAD IDLE WALLET toroSOL FIRST (before LP→SOL→BOOST consumes ReserveStake surplus!):
    //     1) True emergency refill if native SOL dips below SOL_DEPLOY_FLOOR (0.185 SOL) — caps top-up to ~0.265 SOL.
    //     2) Normal fast recycle whenever idle wallet toroSOL >= 0.03 & there is sub-minimum reserve liquidity after rent.
    //     Decoupled 30s cooldown, zero Orca touch — ensures 99%+ of capital stays earning in concentrated L!
    const lowNativeReserve = nativeNow < resLam
    if (Date.now() - lastIdleRedeemMs >= 30_000 && toroWallet.spendable >= 30_000_000n) {
      const keepInWallet = lowNativeReserve
        ? 20_000_000n
        : lpToro < 600_000_000n
          ? 600_000_000n - lpToro
          : 20_000_000n
      const minRedeem = 5_000_000n
      const emergTargetLam = resLam + 80_000_000n - nativeNow
      const emergTokensNeed =
        lowNativeReserve && poolState.totalLamports > 0n
          ? (emergTargetLam * poolState.poolTokenSupply) / poolState.totalLamports + 10_000_000n
          : toroWallet.spendable
      const rawExcess = toroWallet.spendable >= keepInWallet + minRedeem ? toroWallet.spendable - keepInWallet : 0n
      const rawToRedeem = lowNativeReserve && rawExcess > emergTokensNeed ? emergTokensNeed : rawExcess
      const toRedeem = rawToRedeem < maxResTokens ? rawToRedeem : maxResTokens
      if (toRedeem >= minRedeem) {
        log(
          `[rebalance] ${lowNativeReserve ? 'reserve-refill' : 'ratio-aware'} redeem ${(Number(toRedeem) / 1e9).toFixed(4)} idle toroSOL → SOL ` +
            `(nativeSOL=${(Number(nativeNow) / 1e9).toFixed(3)}, lpSOL=${(Number(lpSol) / 1e9).toFixed(2)}, lpToro=${(Number(lpToro) / 1e9).toFixed(2)})`,
        )
        await simulateOrSendTx(
          conn,
          [
            ixWithdrawSol({
              stakePool,
              reserveStake: poolState.reserveStake,
              burner: manager.publicKey,
              burnerTokenAccount: toroAta,
              recipientSol: manager.publicKey,
              managerFeeAccount: poolState.managerFeeAccount,
              poolMint: mint,
              poolTokens: toRedeem,
            }),
          ],
          manager,
          [],
          { cuLimit: 60_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: 'rebalance:withdraw-idle-toro' },
        )
        lastIdleRedeemMs = Date.now()
        return true
      }
    }

    // -0.5) 1-TX ZERO-LOSS GAS-TANK REFILL FROM LP:
    //       If owner withdraws SOL from 331 wallet dropping native SOL < MIN_SOL_RESERVE (0.18 SOL) and idle wallet
    //       toroSOL cannot cover the shortfall, pull a tiny (~7%) slice from our own Orca LP + unwrap WSOL + recover
    //       our own 2% T22 withholding in 1 atomic tx (~75k CU, 0% loss) so Muleta NEVER stalls!
    if (
      lowNativeReserve &&
      nativeNow >= 10_000_000n &&
      Date.now() - lastGasRefillMs >= 120_000 &&
      lpSol >= 1_000_000_000n &&
      pos.liquidity > 0n
    ) {
      const targetNative = resLam + 100_000_000n // top up to ~0.28 SOL (+0.10 buffer above MIN_SOL_RESERVE)
      const rawNeedSol = targetNative > nativeNow ? targetNative - nativeNow : 0n
      const maxSliceSol = lpSol / 3n
      const needSol = rawNeedSol < maxSliceSol ? rawNeedSol : maxSliceSol
      const pullL = needSol > 0n ? (pos.liquidity * needSol) / lpSol : 0n
      if (pullL > 0n && needSol >= 20_000_000n) {
        const pulled = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pullL)
        const pulledSol = solIsA ? pulled.reqA : pulled.reqB
        const pulledToro = solIsA ? pulled.reqB : pulled.reqA
        const lowSt = getStartTickIndex(pos.tickLowerIndex, tickSpacing)
        const highSt = getStartTickIndex(pos.tickUpperIndex, tickSpacing)
        log(
          `[rebalance] GAS-TANK REFILL FROM LP (0% loss!): nativeSOL=${(Number(nativeNow) / 1e9).toFixed(4)} < ${SOL_DEPLOY_FLOOR} → ` +
            `pulling ${(Number(pulledSol) / 1e9).toFixed(3)} SOL + ${(Number(pulledToro) / 1e9).toFixed(3)} toroSOL from LP`,
        )
        await simulateOrSendTx(
          conn,
          [
            createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
            ixDecreaseLiquidityV2({
              whirlpool: whirlpoolPk,
              tokenProgramA,
              tokenProgramB,
              positionAuthority: manager.publicKey,
              position: positionPk,
              positionTokenAccount: positionTokenAta,
              tokenMintA: mintA,
              tokenMintB: mintB,
              tokenOwnerAccountA: ownerAtaA,
              tokenOwnerAccountB: ownerAtaB,
              tokenVaultA: wp.tokenVaultA,
              tokenVaultB: wp.tokenVaultB,
              tickArrayLower: deriveTickArrayPda(whirlpoolPk, lowSt),
              tickArrayUpper: deriveTickArrayPda(whirlpoolPk, highSt),
              liquidityAmount: pullL,
              tokenMinA: 0n,
              tokenMinB: 0n,
            }),
            ixWithdrawWithheldFromAccounts({
              mint,
              destination: toroAta,
              authority: manager.publicKey,
              sources: [toroAta],
            }),
            createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
          ],
          manager,
          [],
          { cuLimit: 120_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: 'rebalance:refill-native-gas-from-lp' },
        )
        lastGasRefillMs = Date.now()
        return true
      }
    }

    // -0.25) 1-TX ZERO-LOSS SOL-INVENTORY REPLENISH (Principal Rebalance — NEVER taxed by 1% proceeds split!):
    //        Prevents Muleta & Deadzone deadlocks when 331n hovers near SOL_DEPLOY_FLOOR (0.25 SOL) and Flagship LP
    //        has been arbbed mostly into toroSOL (totalSolAvail < 0.22 SOL OR (native < 0.45 && lpSol < 0.15 SOL)).
    //        Atomically pulls just enough toroSOL from wallet + Flagship LP (preserving >= 0.50 toroSOL ask when deep,
    //        or >= max(35%, 0.12 toroSOL) when compact), recovers 100% own T22 fee in-tx (0% burn leak), and runs
    //        fee-waived Sanctum WithdrawSol (epoch-cranked & <= ReserveStake safe cap) to top 331n up to ~0.65 SOL!
    const freeSolForMuleta = nativeNow > resLam + 2_000_000n ? nativeNow - resLam - 2_000_000n : 0n
    const estMuletaSolAvail = ((lpSol + wsolWallet.spendable + freeSolForMuleta) * 995n) / 1000n
    const epochFreshForWithdraw =
      snap.curEpoch === undefined || Number(poolState.lastUpdateEpoch) >= snap.curEpoch
    const availToroInventory = lpToro + toroWallet.spendable
    const replenishNowMs = Date.now()
    const replenishPlan = computeSolReplenishPolicy({
      solIsA,
      epochFreshForWithdraw,
      nowMs: replenishNowMs,
      lastSolReplenishMs,
      solReplenishCooldownMs: SOL_REPLENISH_COOLDOWN_MS,
      nativeNowLam: nativeNow,
      lpSolLam: lpSol,
      lpToroAtoms: lpToro,
      walletToroAtoms: toroWallet.spendable,
      estMuletaSolAvailLam: estMuletaSolAvail,
      minWaveSolBidLam: MIN_WAVE_SOL_BID,
      solReplenishTargetLam: SOL_REPLENISH_TARGET_LAM,
      compactAskMinNativeLam: COMPACT_ASK_MIN_NATIVE_LAM,
      maxResTokens,
      totalLamports: poolState.totalLamports,
      poolTokenSupply: poolState.poolTokenSupply,
    })
    if (replenishPlan.eligible) {
      const {
        needToroTotal,
        walletExcessToro,
        needFromLp,
        minAskToro,
        wantFromLp,
      } = replenishPlan

      // Case 1: wallet alone covers the replenish (or LP is already at minAskToro floor - zero Orca touch needed!)
      if ((needFromLp === 0n || wantFromLp < REPLENISH_MIN_STEP_TORO_ATOMS) && walletExcessToro >= REPLENISH_MIN_STEP_TORO_ATOMS) {
        const rawRedeem = walletExcessToro < needToroTotal ? walletExcessToro : needToroTotal
        const redeemTokens = capEmergencyRedeemTokens({
          compactEmergency: replenishPlan.compactEmergency,
          nativeNowLam: nativeNow,
          pulledSolLam: 0n,
          compactAskMinNativeLam: COMPACT_ASK_MIN_NATIVE_LAM,
          totalLamports: poolState.totalLamports,
          poolTokenSupply: poolState.poolTokenSupply,
          rawRedeemTokens: rawRedeem,
          maxResTokens,
        })
        if (redeemTokens >= REPLENISH_MIN_STEP_TORO_ATOMS) {
          const redeemedSol = (redeemTokens * poolState.totalLamports) / poolState.poolTokenSupply
          const postNativeSol = (Number(nativeNow + redeemedSol) / 1e9).toFixed(4)
          log(
            `[rebalance] SOL-INVENTORY REPLENISH (wallet-only, principal rebalance, 0% split): ` +
              `native=${(Number(nativeNow) / 1e9).toFixed(4)}, lpSOL=${(Number(lpSol) / 1e9).toFixed(4)}, availSOL=${(Number(estMuletaSolAvail) / 1e9).toFixed(4)} → ` +
              `redeem ${(Number(redeemTokens) / 1e9).toFixed(4)} toroSOL → +${(Number(redeemedSol) / 1e9).toFixed(4)} SOL (postNative≈${postNativeSol})`,
          )
          await simulateOrSendTx(
            conn,
            [
              ixWithdrawSol({
                stakePool,
                reserveStake: poolState.reserveStake,
                burner: manager.publicKey,
                burnerTokenAccount: toroAta,
                recipientSol: manager.publicKey,
                managerFeeAccount: poolState.managerFeeAccount,
                poolMint: mint,
                poolTokens: redeemTokens,
              }),
            ],
            manager,
            [],
            { cuLimit: 60_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: 'rebalance:sol-inventory-replenish-wallet' },
          )
          lastSolReplenishMs = Date.now()
          lastIdleRedeemMs = Date.now()
          return true
        }
      }

      // Case 2: pull excess toroSOL from Flagship LP + recover 100% own T22 fee + fee-waived WithdrawSol in 1 atomic tx!
      if (pos.liquidity > 0n && wantFromLp >= REPLENISH_MIN_STEP_TORO_ATOMS) {
        const maxAskTick = Math.min(
          alignTickFloor(wp.tickCurrentIndex - tickSpacing, tickSpacing),
          pos.tickUpperIndex - tickSpacing,
        )
        let newL = (pos.liquidity * 9995n) / 10000n
        let newTickLow = pos.tickLowerIndex
        let withdrawnToro = 0n
        let newAmts = posAmts
        if (maxAskTick > pos.tickLowerIndex) {
          for (let cand = pos.tickLowerIndex + tickSpacing; cand <= maxAskTick; cand += tickSpacing) {
            const probe = computeAmountsForLiquidity(wp.sqrtPrice, cand, pos.tickUpperIndex, newL)
            if (probe.reqB < minAskToro) break
            newTickLow = cand
            newAmts = probe
            withdrawnToro = posAmts.reqB > probe.reqB ? posAmts.reqB - probe.reqB : 0n
            if (withdrawnToro >= wantFromLp) break
          }
        }
        // If tightening tickLower alone wasn't enough (narrow LP band), gently scale newL so we still release wantFromLp while preserving >= minAskToro!
        if (withdrawnToro < wantFromLp && newAmts.reqB > minAskToro) {
          const targetKeep = lpToro - wantFromLp > minAskToro ? lpToro - wantFromLp : minAskToro
          const scaledL = (newL * targetKeep) / newAmts.reqB
          if (scaledL >= 1_000_000_000n) {
            const probeScaled = computeAmountsForLiquidity(wp.sqrtPrice, newTickLow, pos.tickUpperIndex, scaledL)
            if (probeScaled.reqB >= minAskToro && posAmts.reqB > probeScaled.reqB) {
              newL = scaledL
              newAmts = probeScaled
              withdrawnToro = posAmts.reqB - probeScaled.reqB
            }
          }
        }
        const pulledSol = posAmts.reqA > newAmts.reqA ? posAmts.reqA - newAmts.reqA : 0n
        const safeWithdrawn = (withdrawnToro * 995n) / 1000n
        const rawRedeem =
          safeWithdrawn + walletExcessToro < needToroTotal ? safeWithdrawn + walletExcessToro : needToroTotal
        const redeemTokens = capEmergencyRedeemTokens({
          compactEmergency: replenishPlan.compactEmergency,
          nativeNowLam: nativeNow,
          pulledSolLam: pulledSol,
          compactAskMinNativeLam: COMPACT_ASK_MIN_NATIVE_LAM,
          totalLamports: poolState.totalLamports,
          poolTokenSupply: poolState.poolTokenSupply,
          rawRedeemTokens: rawRedeem,
          maxResTokens,
        })
        if (withdrawnToro >= REPLENISH_MIN_STEP_TORO_ATOMS && redeemTokens >= REPLENISH_MIN_STEP_TORO_ATOMS && (newTickLow > pos.tickLowerIndex || newL < pos.liquidity)) {
          const newLowSt = getStartTickIndex(newTickLow, tickSpacing)
          const exLowSt = getStartTickIndex(pos.tickLowerIndex, tickSpacing)
          const exHighSt = getStartTickIndex(pos.tickUpperIndex, tickSpacing)
          const initReplenishRes = await initTickArraysSafely(
            whirlpoolPk,
            manager.publicKey,
            [newLowSt],
            wp.tickCurrentIndex,
            tickSpacing,
            nativeNow,
            'rebalance:replenish-init-ta',
          )
          if (initReplenishRes === 'ok') {
            const redeemedSol = (redeemTokens * poolState.totalLamports) / poolState.poolTokenSupply
            const postNativeSol = (Number(nativeNow + redeemedSol + pulledSol) / 1e9).toFixed(4)
            log(
              `[rebalance] SOL-INVENTORY REPLENISH (1-tx 0% T22 loss, principal rebalance, 0% split): ` +
                `native=${(Number(nativeNow) / 1e9).toFixed(4)}, lpSOL=${(Number(lpSol) / 1e9).toFixed(4)}, lpToro=${(Number(lpToro) / 1e9).toFixed(4)} → ` +
                `pull ${(Number(withdrawnToro) / 1e9).toFixed(4)} toroSOL (keep ${(Number(newAmts.reqB) / 1e9).toFixed(4)} ask) → ` +
                `WithdrawSol ${(Number(redeemTokens) / 1e9).toFixed(4)} toroSOL → +${(Number(redeemedSol) / 1e9).toFixed(4)} SOL (postNative≈${postNativeSol})`,
            )
            const wsolCreateIx = createAssociatedTokenAccountIdempotentInstruction(
              manager.publicKey,
              wsolAta,
              manager.publicKey,
              WSOL_MINT,
              TOKEN_PROGRAM,
            )
            const wsolCloseIx = createCloseAccountInstruction(
              wsolAta,
              manager.publicKey,
              manager.publicKey,
              [],
              TOKEN_PROGRAM,
            )
            const wsolPadIxs: TransactionInstruction[] =
              wsolWallet.spendable < 50_000n && nativeNow > 10_000_000n
                ? [
                    SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: 50_000n }),
                    createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
                  ]
                : []
            const replenishIxs: TransactionInstruction[] = [
              ...(wsolWallet.exists ? [] : [wsolCreateIx]),
              ...wsolPadIxs,
              ixRepositionLiquidityV2({
                whirlpool: whirlpoolPk,
                tokenProgramA,
                tokenProgramB,
                positionAuthority: manager.publicKey,
                funder: manager.publicKey,
                position: positionPk,
                positionTokenAccount: positionTokenAta,
                tokenMintA: mintA,
                tokenMintB: mintB,
                tokenOwnerAccountA: ownerAtaA,
                tokenOwnerAccountB: ownerAtaB,
                tokenVaultA: wp.tokenVaultA,
                tokenVaultB: wp.tokenVaultB,
                existingTickArrayLower: deriveTickArrayPda(whirlpoolPk, exLowSt),
                existingTickArrayUpper: deriveTickArrayPda(whirlpoolPk, exHighSt),
                newTickArrayLower: deriveTickArrayPda(whirlpoolPk, newLowSt),
                newTickArrayUpper: deriveTickArrayPda(whirlpoolPk, exHighSt),
                newTickLowerIndex: newTickLow,
                newTickUpperIndex: pos.tickUpperIndex,
                newLiquidityAmount: newL,
                existingRangeTokenMinA: 0n,
                existingRangeTokenMinB: 0n,
                newRangeTokenMaxA: posAmts.reqA * 2n + 50_000n,
                newRangeTokenMaxB: newAmts.reqB * 2n + 50_000n,
              }),
              ixWithdrawWithheldFromAccounts({
                mint,
                destination: toroAta,
                authority: manager.publicKey,
                sources: [toroAta],
              }),
              ixWithdrawSol({
                stakePool,
                reserveStake: poolState.reserveStake,
                burner: manager.publicKey,
                burnerTokenAccount: toroAta,
                recipientSol: manager.publicKey,
                managerFeeAccount: poolState.managerFeeAccount,
                poolMint: mint,
                poolTokens: redeemTokens,
              }),
              wsolCloseIx,
            ]
            await simulateOrSendTx(conn, replenishIxs, manager, [], {
              cuLimit: 190_000,
              cuPriceMicroLamports: PRIO_FEE,
              dryRun: DRY_RUN,
              label: 'rebalance:sol-inventory-replenish',
            })
            lastSolReplenishMs = Date.now()
            ks.lastRebalanceMs = Date.now()
            ks.lastRepositionMs = Date.now()
            saveKeeperState(ks)
            return true
          }
        }
      }
    }

    // 0) 1-TX ZERO-LOSS SCALE-INVARIANT LP→SOL→HIGHER-L SUPER-REBALANCER:
    //    Whenever toroSOL exceeds 34% of LP value (and > 1.15 toroSOL), adapts automatically to any LP TVL (3..50+ SOL) to:
    //      (a) tighten tickLower toward spot (withdrawing excess toroSOL),
    //      (b) recover 100% of our own 2% T22 fee in-tx (toroAta → toroAta),
    //      (c) redeem up to ReserveStake's safe cap via fee-waived SP12tWFx WithdrawSol → fresh native SOL,
    //      (d) wrap & re-deploy that fresh SOL straight back into HIGHER concentrated L in the SAME tx (0ms idle-SOL gap!)
    const lpToroValSol = Number(lpToro) * poolState.navSolPerToken
    const lpTotalValSol = Number(lpSol) + lpToroValSol
    const lpToroShare = lpTotalValSol > 0 ? lpToroValSol / lpTotalValSol : 0
    if (
      orcaRebalReady &&
      solIsA &&
      pos.liquidity >= MIN_WAVE_LIQUIDITY &&
      lpToroShare > 0.30 &&
      lpToro > 400_000_000n &&
      maxResTokens >= 12_000_000n
    ) {
      // Scale-invariant Step 1: recycle every sub-minimum reserve inflow back into concentrated SOL bid while keeping
      // a dynamic ask floor (16% of LP value, clamped 0.20..0.52 toroSOL) & strictly obeying maxRedeemableTokens!
      const MIN_POST_BOOST_TORO = BigInt(
        Math.max(200_000_000, Math.min(520_000_000, Math.floor((lpTotalValSol * 0.16) / poolState.navSolPerToken))),
      )
      const maxAskTick = alignTickFloor(wp.tickCurrentIndex - tickSpacing, tickSpacing)
      const twoThirdsTick = alignTickFloor(Math.floor((pos.tickLowerIndex + 2 * wp.tickCurrentIndex) / 3), tickSpacing)
      const step1Cap = maxAskTick - tickSpacing > pos.tickLowerIndex ? maxAskTick - tickSpacing : maxAskTick
      const newL = (pos.liquidity * 9995n) / 10000n
      let newTickLow = Math.min(twoThirdsTick, step1Cap)
      while (newTickLow > pos.tickLowerIndex + tickSpacing) {
        const probe = computeAmountsForLiquidity(wp.sqrtPrice, newTickLow, pos.tickUpperIndex, newL)
        const probeW = posAmts.reqB > probe.reqB ? posAmts.reqB - probe.reqB : 0n
        if (probeW <= maxResTokens + 150_000_000n && probe.reqB >= MIN_POST_BOOST_TORO) break
        newTickLow -= tickSpacing
      }
      if (newTickLow > pos.tickLowerIndex && newTickLow <= maxAskTick) {
        const newAmts = computeAmountsForLiquidity(wp.sqrtPrice, newTickLow, pos.tickUpperIndex, newL)
        const withdrawnToro = posAmts.reqB > newAmts.reqB ? posAmts.reqB - newAmts.reqB : 0n
        const rawRedeem = (withdrawnToro * 999n) / 1000n
        const redeemTokens = rawRedeem < maxResTokens ? rawRedeem : maxResTokens
        if (redeemTokens >= 12_000_000n) {
          const redeemedSol = (redeemTokens * poolState.totalLamports) / poolState.poolTokenSupply
          const newLowSt = getStartTickIndex(newTickLow, tickSpacing)
          const exLowSt = getStartTickIndex(pos.tickLowerIndex, tickSpacing)
          const exHighSt = getStartTickIndex(pos.tickUpperIndex, tickSpacing)

          // Compute optional in-tx L-boost deploying redeemed SOL straight back into bid wall (0 toroSOL added!)
          // Strictly honors BOTH SOL_DEPLOY_FLOOR (>= 0.35 SOL post-boost) AND MAX_FLAGSHIP_SOL_DEPLOY (<= 0.28 SOL in LP)!
          const netRedeemedSol = (redeemedSol * 995n) / 1000n
          const postRedeemFreeSol =
            nativeNow + netRedeemedSol > resLam + 2_000_000n
              ? nativeNow + netRedeemedSol - resLam - 2_000_000n
              : 0n
          const rawSolForBoost = newAmts.reqA + wsolWallet.spendable + postRedeemFreeSol
          const maxLpSolLam = dynamicMaxFlagshipSolDeployLam(nativeNow)
          const solForBoost = rawSolForBoost > maxLpSolLam ? maxLpSolLam : rawSolForBoost
          const sqrtB = tickIndexToSqrtPriceX64(pos.tickUpperIndex)
          let boostTickLow = newTickLow
          let boost = { liquidity: 0n, reqA: 0n, reqB: 0n }
          let wrapMore = 0n
          if (sqrtB > wp.sqrtPrice) {
            const lBoostBid = (((solForBoost * wp.sqrtPrice) / Q64) * sqrtB) / (sqrtB - wp.sqrtPrice)
            const deltaSqrt = lBoostBid > 0n ? (newAmts.reqB * Q64) / lBoostBid : 0n
            const sqrtABoost = wp.sqrtPrice > deltaSqrt ? wp.sqrtPrice - deltaSqrt : wp.sqrtPrice / 2n
            const exactBoostLow = Math.floor((2 * Math.log(Number(sqrtABoost) / Number(Q64))) / Math.log(1.0001))
            const boostFloor = Math.min(alignTickFloor(exactBoostLow, tickSpacing), maxAskTick)
            const boostCeil = Math.min(alignTickCeil(exactBoostLow, tickSpacing), maxAskTick)
            boostTickLow = boostFloor
            if (boostCeil > boostFloor) {
              const ceilBoost = computeLiquidityForAmounts(
                wp.sqrtPrice,
                boostCeil,
                pos.tickUpperIndex,
                solForBoost,
                (newAmts.reqB * 9998n) / 10000n,
              )
              if (ceilBoost.reqB >= MIN_POST_BOOST_TORO) boostTickLow = boostCeil
            }
            boost = computeLiquidityForAmounts(
              wp.sqrtPrice,
              boostTickLow,
              pos.tickUpperIndex,
              solForBoost,
              (newAmts.reqB * 9998n) / 10000n,
            )
            wrapMore = boost.reqA > newAmts.reqA ? boost.reqA - newAmts.reqA + 500_000n : 0n
          }
          const canBoost =
            sqrtB > wp.sqrtPrice &&
            boostTickLow > newTickLow &&
            boost.liquidity > (newL * 105n) / 100n &&
            wrapMore > 0n &&
            wrapMore <= postRedeemFreeSol
          const boostLowSt = getStartTickIndex(boostTickLow, tickSpacing)
          const initRebalRes = await initTickArraysSafely(
            whirlpoolPk,
            manager.publicKey,
            canBoost ? [newLowSt, boostLowSt] : [newLowSt],
            wp.tickCurrentIndex,
            tickSpacing,
            nativeNow,
            'rebalance:init-dyn-tick-arrays',
          )
          if (initRebalRes !== 'ok') return false
          log(
            `[rebalance] ATOMIC ZERO-LOSS LP→SOL${canBoost ? `→BOOST L(${(Number(pos.liquidity) / 1e9).toFixed(0)}B→${(Number(boost.liquidity) / 1e9).toFixed(0)}B)` : ''}: ` +
              `lpSOL=${(Number(lpSol) / 1e9).toFixed(2)}, lpToro=${(Number(lpToro) / 1e9).toFixed(2)} → ` +
              `redeem ${(Number(redeemTokens) / 1e9).toFixed(3)} toroSOL → +${(Number(redeemedSol) / 1e9).toFixed(2)} SOL (0% loss!)`,
          )
          const step1CoreIxs: TransactionInstruction[] = [
            ixRepositionLiquidityV2({
              whirlpool: whirlpoolPk,
              tokenProgramA,
              tokenProgramB,
              positionAuthority: manager.publicKey,
              funder: manager.publicKey,
              position: positionPk,
              positionTokenAccount: positionTokenAta,
              tokenMintA: mintA,
              tokenMintB: mintB,
              tokenOwnerAccountA: ownerAtaA,
              tokenOwnerAccountB: ownerAtaB,
              tokenVaultA: wp.tokenVaultA,
              tokenVaultB: wp.tokenVaultB,
              existingTickArrayLower: deriveTickArrayPda(whirlpoolPk, exLowSt),
              existingTickArrayUpper: deriveTickArrayPda(whirlpoolPk, exHighSt),
              newTickArrayLower: deriveTickArrayPda(whirlpoolPk, newLowSt),
              newTickArrayUpper: deriveTickArrayPda(whirlpoolPk, exHighSt),
              newTickLowerIndex: newTickLow,
              newTickUpperIndex: pos.tickUpperIndex,
              newLiquidityAmount: newL,
              existingRangeTokenMinA: 0n,
              existingRangeTokenMinB: 0n,
              newRangeTokenMaxA: posAmts.reqA * 2n + 50_000n,
              newRangeTokenMaxB: newAmts.reqB * 2n + 50_000n,
            }),
            ixWithdrawWithheldFromAccounts({
              mint,
              destination: toroAta,
              authority: manager.publicKey,
              sources: [toroAta],
            }),
            ixWithdrawSol({
              stakePool,
              reserveStake: poolState.reserveStake,
              burner: manager.publicKey,
              burnerTokenAccount: toroAta,
              recipientSol: manager.publicKey,
              managerFeeAccount: poolState.managerFeeAccount,
              poolMint: mint,
              poolTokens: redeemTokens,
            }),
          ]
          const step2CoreIxs: TransactionInstruction[] = canBoost
            ? [
                SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: wrapMore }),
                createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
                ixRepositionLiquidityV2({
                  whirlpool: whirlpoolPk,
                  tokenProgramA,
                  tokenProgramB,
                  positionAuthority: manager.publicKey,
                  funder: manager.publicKey,
                  position: positionPk,
                  positionTokenAccount: positionTokenAta,
                  tokenMintA: mintA,
                  tokenMintB: mintB,
                  tokenOwnerAccountA: ownerAtaA,
                  tokenOwnerAccountB: ownerAtaB,
                  tokenVaultA: wp.tokenVaultA,
                  tokenVaultB: wp.tokenVaultB,
                  existingTickArrayLower: deriveTickArrayPda(whirlpoolPk, newLowSt),
                  existingTickArrayUpper: deriveTickArrayPda(whirlpoolPk, exHighSt),
                  newTickArrayLower: deriveTickArrayPda(whirlpoolPk, boostLowSt),
                  newTickArrayUpper: deriveTickArrayPda(whirlpoolPk, exHighSt),
                  newTickLowerIndex: boostTickLow,
                  newTickUpperIndex: pos.tickUpperIndex,
                  newLiquidityAmount: boost.liquidity,
                  existingRangeTokenMinA: 0n,
                  existingRangeTokenMinB: 0n,
                  newRangeTokenMaxA: boost.reqA * 2n + 50_000n,
                  newRangeTokenMaxB: boost.reqB * 2n + 50_000n,
                }),
                ixWithdrawWithheldFromAccounts({
                  mint,
                  destination: toroAta,
                  authority: manager.publicKey,
                  sources: [toroAta],
                }),
              ]
            : []
          const wsolCreateIx = createAssociatedTokenAccountIdempotentInstruction(
            manager.publicKey,
            wsolAta,
            manager.publicKey,
            WSOL_MINT,
            TOKEN_PROGRAM,
          )
          const wsolCloseIx = createCloseAccountInstruction(
            wsolAta,
            manager.publicKey,
            manager.publicKey,
            [],
            TOKEN_PROGRAM,
          )
          const step1WsolPadIxs: TransactionInstruction[] =
            wsolWallet.spendable < 50_000n && nativeNow > 10_000_000n
              ? [
                  SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: 50_000n }),
                  createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
                ]
              : []
          const rebalIxs: TransactionInstruction[] = [
            ...(wsolWallet.exists ? [] : [wsolCreateIx]),
            ...step1WsolPadIxs,
            ...step1CoreIxs,
            ...step2CoreIxs,
            wsolCloseIx,
          ]
          const cuCombined = canBoost ? 240_000 : 180_000
          const combinedBytes = estimateLegacyTxBytes(rebalIxs, manager.publicKey, cuCombined, PRIO_FEE)
          if (canBoost && combinedBytes > 1232) {
            log(
              `[rebalance] legacy 1-tx ${combinedBytes}B > 1232B (extra tick array) → 2-tx zero-loss fallback!`,
            )
            const tx1Ixs = [
              ...(wsolWallet.exists ? [] : [wsolCreateIx]),
              ...step1WsolPadIxs,
              ...step1CoreIxs,
              wsolCloseIx,
            ]
            await simulateOrSendTx(conn, tx1Ixs, manager, [], {
              cuLimit: 180_000,
              cuPriceMicroLamports: PRIO_FEE,
              dryRun: DRY_RUN,
              label: 'rebalance:2tx-lp-to-sol',
            })
            if (!DRY_RUN) {
              const tx2Ixs = [wsolCreateIx, ...step2CoreIxs, wsolCloseIx]
              try {
                await simulateOrSendTx(conn, tx2Ixs, manager, [], {
                  cuLimit: 180_000,
                  cuPriceMicroLamports: PRIO_FEE,
                  dryRun: DRY_RUN,
                  label: 'rebalance:2tx-boost-l',
                })
              } catch (boostErr) {
                log(
                  `[rebalance] 2tx-boost-l deferred (${(boostErr as Error)?.message ?? boostErr}); +SOL already in wallet for next tick`,
                )
              }
            }
          } else {
            await simulateOrSendTx(conn, rebalIxs, manager, [], {
              cuLimit: cuCombined,
              cuPriceMicroLamports: PRIO_FEE,
              dryRun: DRY_RUN,
              label: canBoost ? 'rebalance:atomic-lp-to-sol-boost' : 'rebalance:atomic-zero-loss-lp-to-sol',
            })
          }
          ks.lastRebalanceMs = Date.now()
          ks.lastRepositionMs = Date.now()
          saveKeeperState(ks)
          return true
        }
      }
    }

    // 1) ATOMIC WHALE-BUY ASK RESTOCK:
    //    If an organic whale buys out our entire ask wall (lpToro + wallet < 0.35 toroSOL & lpSol >= 2.50 SOL),
    //    atomically pull 25% of LP SOL → unwrap → mint fresh toroSOL at NAV (0% fee!) in ONE tx, locking in
    //    the +3..6% whale premium as pure SOL profit and letting maybeReposition immediately re-anchor both sides!
    if (orcaRebalReady && solIsA && lpToro + toroWallet.spendable < 350_000_000n && lpSol >= 2_500_000_000n && pos.liquidity > 0n) {
      const pullL = pos.liquidity / 4n
      const pulled = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pullL)
      const mintLamports = (pulled.reqA * 95n) / 100n
      if (mintLamports >= 500_000_000n) {
        log(
          `[rebalance] WHALE-BUY ASK RESTOCK! lpToro=${(Number(lpToro) / 1e9).toFixed(3)}, lpSOL=${(Number(lpSol) / 1e9).toFixed(2)} → ` +
            `pulling ${(Number(pulled.reqA) / 1e9).toFixed(2)} SOL & minting ${(Number(mintLamports) / 1e9).toFixed(2)} SOL at NAV (0% fee!)`,
        )
        const taLow = deriveTickArrayPda(whirlpoolPk, getStartTickIndex(pos.tickLowerIndex, tickSpacing))
        const taHigh = deriveTickArrayPda(whirlpoolPk, getStartTickIndex(pos.tickUpperIndex, tickSpacing))
        await simulateOrSendTx(
          conn,
          [
            createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
            ixDecreaseLiquidityV2({
              whirlpool: whirlpoolPk,
              tokenProgramA,
              tokenProgramB,
              positionAuthority: manager.publicKey,
              position: positionPk,
              positionTokenAccount: positionTokenAta,
              tokenMintA: mintA,
              tokenMintB: mintB,
              tokenOwnerAccountA: ownerAtaA,
              tokenOwnerAccountB: ownerAtaB,
              tokenVaultA: wp.tokenVaultA,
              tokenVaultB: wp.tokenVaultB,
              tickArrayLower: taLow,
              tickArrayUpper: taHigh,
              liquidityAmount: pullL,
              tokenMinA: 0n,
              tokenMinB: 0n,
            }),
            ixWithdrawWithheldFromAccounts({
              mint,
              destination: toroAta,
              authority: manager.publicKey,
              sources: [toroAta],
            }),
            createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
            ixDepositSol({
              stakePool,
              reserveStake: poolState.reserveStake,
              funder: manager.publicKey,
              destinationTokenAccount: toroAta,
              managerFeeAccount: poolState.managerFeeAccount,
              referrerTokenAccount: toroAta,
              poolMint: mint,
              lamports: mintLamports,
            }),
          ],
          manager,
          [],
          { cuLimit: 180_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: 'rebalance:whale-buy-restock-ask' },
        )
        ks.lastRebalanceMs = Date.now()
        saveKeeperState(ks)
        return true
      }
    }

    // 1b) TIER 1A COMPACT-LP ASK RESTOCK (v2.73 Anti-Silence, Principal Rebalance — 0% Sanctum fee, 0% proceeds split!):
    //     Fixes compact-LP deadlock where 331n has liquid SOL (>= 0.40 SOL) while Flagship ask inventory
    //     (lpToro + toroWallet) ran dry (< 0.12 toroSOL, or < 0.14 while L < 8B), preventing [recover] & [muleta]
    //     from building L >= 8B. Atomically mints balanced toroSOL via DepositSol at NAV while strictly preserving
    //     >= 0.30 SOL native (>> 0.25 SOL_DEPLOY_FLOOR) & leaving ~45%+ excess SOL for the bid side!
    const compactAskPolicy = shouldRunCompactAskRestock({
      solIsA,
      epochFreshForWithdraw,
      nowMs: Date.now(),
      lastCompactAskRestockMs,
      lastSolReplenishMs,
      compactAskCooldownMs: COMPACT_ASK_COOLDOWN_MS,
      crossCooldownMs: ANTI_PINGPONG_CROSS_COOLDOWN_MS,
      nativeNowLam: nativeNow,
      compactAskMinNativeLam: COMPACT_ASK_MIN_NATIVE_LAM,
      availToroInventoryAtoms: availToroInventory,
      compactAskMinToroAtoms: COMPACT_ASK_MIN_TORO_ATOMS,
      totalLamports: poolState.totalLamports,
      poolTokenSupply: poolState.poolTokenSupply,
    })
    if (compactAskPolicy.eligible) {
      const missingToro =
        COMPACT_ASK_TARGET_TORO_ATOMS > availToroInventory ? COMPACT_ASK_TARGET_TORO_ATOMS - availToroInventory : 0n
      const needSol = (missingToro * poolState.totalLamports) / poolState.poolTokenSupply
      const safeHeadroom = nativeNow > COMPACT_ASK_POST_FLOOR_LAM ? nativeNow - COMPACT_ASK_POST_FLOOR_LAM : 0n
      const halfHeadroom = (safeHeadroom * 55n) / 100n
      let mintSol = needSol < halfHeadroom ? needSol : halfHeadroom
      if (mintSol > safeHeadroom) mintSol = safeHeadroom
      if (mintSol > COMPACT_ASK_MAX_MINT_LAM) mintSol = COMPACT_ASK_MAX_MINT_LAM
      if (mintSol >= COMPACT_ASK_MIN_MINT_LAM && nativeNow - mintSol >= COMPACT_ASK_POST_FLOOR_LAM) {
        const estToroMinted = Number((mintSol * poolState.poolTokenSupply) / poolState.totalLamports) / 1e9
        log(
          `[rebalance] TIER-1A COMPACT-LP ASK RESTOCK (principal rebalance, 0% fee, 0% split): ` +
            `L=${(Number(pos.liquidity) / 1e9).toFixed(2)}B, lpToro=${(Number(lpToro) / 1e9).toFixed(4)}, ` +
            `walletToro=${(Number(toroWallet.spendable) / 1e9).toFixed(4)}, native=${(Number(nativeNow) / 1e9).toFixed(4)} → ` +
            `DepositSol ${(Number(mintSol) / 1e9).toFixed(4)} SOL (≈+${estToroMinted.toFixed(4)} toroSOL, postNative≈${(Number(nativeNow - mintSol) / 1e9).toFixed(4)})`,
        )
        await simulateOrSendTx(
          conn,
          [
            ixDepositSol({
              stakePool,
              reserveStake: poolState.reserveStake,
              funder: manager.publicKey,
              destinationTokenAccount: toroAta,
              managerFeeAccount: poolState.managerFeeAccount,
              referrerTokenAccount: toroAta,
              poolMint: mint,
              lamports: mintSol,
            }),
          ],
          manager,
          [],
          { cuLimit: 45_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: 'rebalance:compact-lp-ask-restock' },
        )
        lastCompactAskRestockMs = Date.now()
        if (!DRY_RUN) {
          ks.lastRebalanceMs = Date.now()
          saveKeeperState(ks)
        }
        return true
      }
    }

    // ONLY mint fresh toroSOL via SP12tWFx when organic buyers ACTUALLY drained our LP ask (lpToro + wallet < 0.35)
    // AND cap both mintSol and CLMM top-up strictly by MAX_FLAGSHIP_SOL_DEPLOY so multi-SOL warchest stays liquid!
    if (orcaRebalReady && totalIdleSol > 1_800_000_000n && lpToro + toroWallet.spendable < 350_000_000n) {
      const needToroSol = BigInt(Math.floor((0.6 - Number(lpToro + toroWallet.spendable) / 1e9) * poolState.navSolPerToken * 1e9))
      const rawMintSol = needToroSol < totalIdleSol / 2n ? needToroSol : totalIdleSol / 2n
      const mintSol = rawMintSol > MAX_FLAGSHIP_SOL_DEPLOY_BASE_LAM ? MAX_FLAGSHIP_SOL_DEPLOY_BASE_LAM : rawMintSol
      if (mintSol >= 100_000_000n) {
        log(
          `[rebalance] organic buys drained ask (lpToro=${(Number(lpToro) / 1e9).toFixed(2)}) — ` +
            `minting ${(Number(mintSol) / 1e9).toFixed(3)} SOL via net-0% SP12tWFx (capped <= ${MAX_FLAGSHIP_SOL_DEPLOY_BASE} SOL)!`,
        )
        const mintIxs: TransactionInstruction[] = []
        if (wsolWallet.exists && wsolWallet.spendable > 0n) {
          mintIxs.push(createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
        }
        mintIxs.push(
          ixDepositSol({
            stakePool,
            reserveStake: poolState.reserveStake,
            funder: manager.publicKey,
            destinationTokenAccount: toroAta,
            managerFeeAccount: poolState.managerFeeAccount,
            referrerTokenAccount: toroAta,
            poolMint: mint,
            lamports: mintSol,
          }),
        )
        await simulateOrSendTx(conn, mintIxs, manager, [], {
          cuLimit: 250_000,
          cuPriceMicroLamports: 15_000,
          dryRun: DRY_RUN,
          label: `rebalance:mint-${(Number(mintSol) / 1e9).toFixed(2)}sol`,
        })

        // Immediately top up CLMM in-place (capped by MAX_FLAGSHIP_SOL_DEPLOY so excess warchest stays liquid!)
        if (!DRY_RUN) {
          const [wp2Acc, pos2Acc] = await conn.getMultipleAccountsInfo([whirlpoolPk, positionPk], 'confirmed')
          if (wp2Acc && pos2Acc) {
            const wp2 = parseWhirlpool(wp2Acc.data)
            const pos2 = parsePosition(pos2Acc.data)
            const pos2Amts = computeAmountsForLiquidity(wp2.sqrtPrice, pos2.tickLowerIndex, pos2.tickUpperIndex, pos2.liquidity)
            const lp2Sol = solIsA ? pos2Amts.reqA : pos2Amts.reqB
            const nat2 = BigInt(await conn.getBalance(manager.publicKey, 'confirmed'))
            const maxLp2Lam = dynamicMaxFlagshipSolDeployLam(nat2)
            const capHeadroom = maxLp2Lam > lp2Sol ? maxLp2Lam - lp2Sol : 0n
            const freeNat2 = nat2 > resLam + 50_000_000n ? nat2 - resLam - 50_000_000n : 0n
            const addSol = freeNat2 < capHeadroom ? freeNat2 : capHeadroom
            const toro2 = (await getTokenBalanceAndWithheld(conn, toroAta)).spendable
            const netToro2 = (toro2 * BigInt(10_000 - t22Bps - 20)) / 10_000n
            const { liquidity: addL, reqA: addA, reqB: addB } = computeLiquidityForAmounts(
              wp2.sqrtPrice,
              pos2.tickLowerIndex,
              pos2.tickUpperIndex,
              ((solIsA ? addSol : netToro2) * 98n) / 100n,
              ((solIsA ? netToro2 : addSol) * 98n) / 100n,
            )
            if (addL > 0n) {
              const wrapAmt = (solIsA ? addA : addB) + 5_000_000n
              const gross = (amt: bigint, isToro: boolean) =>
                isToro ? (amt * 10_500n) / BigInt(10_000 - t22Bps) + 50_000n : (amt * 102n) / 100n + 50_000n
              await simulateOrSendTx(
                conn,
                [
                  createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
                  SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: wrapAmt }),
                  createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
                  ixIncreaseLiquidityV2({
                    whirlpool: whirlpoolPk,
                    tokenProgramA,
                    tokenProgramB,
                    positionAuthority: manager.publicKey,
                    position: positionPk,
                    positionTokenAccount: positionTokenAta,
                    tokenMintA: mintA,
                    tokenMintB: mintB,
                    tokenOwnerAccountA: ownerAtaA,
                    tokenOwnerAccountB: ownerAtaB,
                    tokenVaultA: wp2.tokenVaultA,
                    tokenVaultB: wp2.tokenVaultB,
                    tickArrayLower: deriveTickArrayPda(whirlpoolPk, getStartTickIndex(pos2.tickLowerIndex, tickSpacing)),
                    tickArrayUpper: deriveTickArrayPda(whirlpoolPk, getStartTickIndex(pos2.tickUpperIndex, tickSpacing)),
                    liquidityAmount: addL,
                    tokenMaxA: gross(addA, !solIsA),
                    tokenMaxB: gross(addB, solIsA),
                  }),
                  createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
                ],
                manager,
                [],
                { cuLimit: 450_000, cuPriceMicroLamports: 15_000, dryRun: DRY_RUN, label: 'rebalance:topup-clmm' },
              )
            }
          }
        }
        ks.lastRebalanceMs = Date.now()
        saveKeeperState(ks)
        return true
      }
    }

    return false
  }

  // ----------------------------------------------------------------- Muleta: Self-Tuning CLMM Kingmaker Upward Walk
  async function maybeWaveMuleta(
    wp: ReturnType<typeof parseWhirlpool>,
    pos: ReturnType<typeof parsePosition>,
    nav: number,
    t22Bps: number,
    poolState: Awaited<ReturnType<typeof fetchStakePoolState>>,
    equitySol: number,
    snap: {
      nativeNow: bigint
      wsolWallet: ReturnType<typeof parseTokenBalanceAndWithheld>
    },
  ): Promise<boolean> {
    if (!MULETA_ENABLED) return false
    const now = Date.now()

    // Equity circuit-breaker: pause Muleta if equity ever drops > MAX_EQUITY_DRAWDOWN_SOL below watermark
    if (ks.equityHighWaterSol > 0 && ks.equityHighWaterSol - equitySol > MAX_EQUITY_DRAWDOWN_SOL) {
      log(
        `[guard] MULETA PAUSED — equity ${equitySol.toFixed(4)} < highWater ${ks.equityHighWaterSol.toFixed(4)} - ${MAX_EQUITY_DRAWDOWN_SOL}`,
      )
      return false
    }

    // Bot-Wakeup Ping (live-proven 3/3 on Waves #32, #45, #50!):
    // If an event-driven MEV bot missed our t=0s walk shred, emit a tiny 0.00005 SOL real SwapV2 +
    // UpdateFeesAndRewards ping at t=10s & t=40s (~79k CU, 0% T22 leak) to trigger Geyser watchers in 400ms!
    const spot = spotSolPerToro(wp.sqrtPrice, solIsA)
    if (
      ks.pendingWaveCheck &&
      pos.liquidity >= MIN_WAVE_LIQUIDITY &&
      solIsA &&
      spot >= ks.pendingWaveTargetSpot * 0.9996 &&
      ((ks.pendingWavePings === 0 && now - ks.pendingWaveSentMs >= 2_200) ||
        (ks.pendingWavePings === 1 && now - ks.pendingWaveSentMs >= 18_000))
    ) {
      const elapsedSec = Math.round((now - ks.pendingWaveSentMs) / 1000)
      log(`[muleta] BOT-WAKEUP PING #${ks.pendingWavePings + 1} (+${elapsedSec}s): 0.00005 SOL real SwapV2 + UpdateFeesAndRewards`)
      await simulateOrSendTx(
        conn,
        [
          createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
          SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: 50_000n }),
          createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
          ixUpdateFeesAndRewards({
            whirlpool: whirlpoolPk,
            position: positionPk,
            tickArrayLower: deriveTickArrayPda(whirlpoolPk, getStartTickIndex(pos.tickLowerIndex, tickSpacing)),
            tickArrayUpper: deriveTickArrayPda(whirlpoolPk, getStartTickIndex(pos.tickUpperIndex, tickSpacing)),
          }),
          ixSwapV2({
            tokenProgramA,
            tokenProgramB,
            tokenAuthority: manager.publicKey,
            whirlpool: whirlpoolPk,
            tokenMintA: mintA,
            tokenMintB: mintB,
            tokenOwnerAccountA: ownerAtaA,
            tokenVaultA: wp.tokenVaultA,
            tokenOwnerAccountB: ownerAtaB,
            tokenVaultB: wp.tokenVaultB,
            tickArray0: deriveTickArrayPda(whirlpoolPk, getStartTickIndex(wp.tickCurrentIndex, tickSpacing, 0)),
            tickArray1: deriveTickArrayPda(whirlpoolPk, getStartTickIndex(wp.tickCurrentIndex, tickSpacing, -1)),
            tickArray2: deriveTickArrayPda(whirlpoolPk, getStartTickIndex(wp.tickCurrentIndex, tickSpacing, -2)),
            oracle: deriveOraclePda(whirlpoolPk),
            amount: 50_000n,
            otherAmountThreshold: 0n,
            sqrtPriceLimit: tickIndexToSqrtPriceX64(wp.tickCurrentIndex - 10),
            amountSpecifiedIsInput: true,
            aToB: true,
          }),
          ixWithdrawWithheldFromAccounts({
            mint,
            destination: toroAta,
            authority: manager.publicKey,
            sources: [toroAta],
          }),
          createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
        ],
        manager,
        [],
        { cuLimit: 120_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: `muleta:bot-wakeup-ping-${ks.pendingWavePings + 1}` },
      )
      ks.pendingWavePings += 1
      saveKeeperState(ks)
      return true
    }

    // 24/7 Self-Pacing Daily Budget Controller:
    // Full 120s cadence up to 50% of MAX_DAILY_BAIT_SOL (or whenever organic volume keeps us on/under 24h UTC pace);
    // above 50% & ahead of UTC clock, smoothly stretch cadence (up to 5x = 10m) so the chart never stalls at 6 AM UTC!
    const dailySpent = BigInt(ks.dailyBaitLamports)
    const maxDaily = BigInt(Math.floor(MAX_DAILY_BAIT_SOL * LAMPORTS_PER_SOL))
    if (dailySpent >= maxDaily) {
      log(`[muleta] daily cap reached (${(Number(dailySpent) / 1e9).toFixed(4)}/${MAX_DAILY_BAIT_SOL} SOL)`)
      return false
    }
    const effectiveIdleMs = computeEffectiveIdleMs(now, pos.liquidity, equitySol)

    // Check if previous wave went unsniped for > 35s → +2bp widen + 20m auto-decaying L-bucket floor lock + quick retry!
    // Never widen edge or lock bucket when position L < MIN_WAVE_LIQUIDITY (dust/broken band).
    if (ks.pendingWaveCheck && now - ks.pendingWaveSentMs >= MULETA_UNSNIPED_MS) {
      if (pos.liquidity < MIN_WAVE_LIQUIDITY) {
        log(
          `[self-tune] ignoring unsniped wave while L=${(Number(pos.liquidity) / 1e9).toFixed(2)}B < ${(Number(MIN_WAVE_LIQUIDITY) / 1e9).toFixed(0)}B (no edge widen/lock)`,
        )
      } else if (spot >= ks.pendingWaveTargetSpot * 0.9996) {
        ks.unsnipedWaves += 1
        const bucket = getLBucket(pos.liquidity)
        const curEffEdge = computeTargetEdgeBps(pos.liquidity, now)
        const nextEdge = Math.min(MULETA_MAX_EDGE_BPS, curEffEdge + 2)
        ks.edgeProbeFastStreak[bucket] = 0
        ks.edgeBucketTargetBps[bucket] = nextEdge
        ks.edgeBucketFloorLocks = {
          ...(ks.edgeBucketFloorLocks ?? {}),
          [bucket]: { floorBps: nextEdge, untilMs: now + EDGE_BUCKET_LOCK_MS },
        }
        ks.lastAutoAdjustReason = `unsniped(${bucket},${Math.round(MULETA_UNSNIPED_MS / 1000)}s): ${curEffEdge}->${nextEdge}bp (${Math.round(EDGE_BUCKET_LOCK_MS / 60_000)}m lock)`
        log(
          `[auto-dial] wave unsniped after ${Math.round(MULETA_UNSNIPED_MS / 1000)}s → widening edge ${curEffEdge} → ${nextEdge}bps ` +
            `(locking L-bucket=${bucket} floor=${nextEdge}bp for ${Math.round(EDGE_BUCKET_LOCK_MS / 60_000)}m)`,
        )
        ks.adaptiveEdgeBps = nextEdge
        ks.dynamicEdgeFloorBps = dynamicMinEdgeBps(pos.liquidity, now)
        ks.lastMuletaMs = now
      }
      ks.pendingWaveCheck = false
      ks.pendingWavePings = 0
      saveKeeperState(ks)
    }

    if (now - ks.lastExternalMoveMs < effectiveIdleMs) return false
    if (now - ks.lastMuletaMs < effectiveIdleMs) return false
    const solBal = snap.nativeNow
    const minRes = BigInt(Math.floor(MIN_SOL_RESERVE * LAMPORTS_PER_SOL))
    if (solBal < minRes) {
      log(`[muleta] skip — native SOL ${(Number(solBal) / 1e9).toFixed(4)} < ${MIN_SOL_RESERVE}`)
      return false
    }

    const { mintArbBreakEven } = computeArbThresholds({
      nav,
      t22Bps,
      orcaFeeHundredthsBp: FEE_ARBER_INVITE,
      solDepFee: poolState.solDepositFee,
      solWdFee: poolState.solWithdrawalFee,
    })
    const dynFloor = dynamicMinEdgeBps(pos.liquidity, now)
    const edgeBps = computeTargetEdgeBps(pos.liquidity, now)
    ks.adaptiveEdgeBps = edgeBps
    ks.dynamicEdgeFloorBps = dynFloor
    const targetSpot = mintArbBreakEven * (1 + edgeBps / 10_000)

    if (spot >= targetSpot) {
      if (wp.feeRate !== FEE_ARBER_INVITE) {
        await simulateOrSendTx(
          conn,
          [ixSetFeeRate({ config: orcaConfig, whirlpool: whirlpoolPk, feeAuthority: orcaAuth.publicKey, feeRate: FEE_ARBER_INVITE })],
          manager,
          [orcaAuth],
          { cuLimit: 50_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: 'muleta:drop-fee-1bp' },
        )
        ks.lastMuletaMs = now
        ks.pendingWaveCheck = true
        ks.pendingWaveSentMs = now
        ks.pendingWaveTargetSpot = spot
        ks.pendingWavePreEquitySol = equitySol
        saveKeeperState(ks)
        return true
      }
      return false
    }

    // 0.01-bp sub-tick laser precision! swap_v2 accepts any exact sqrtPriceX64 directly —
    // guarantees +11.00 bps lands at +11.00 bps (strictly above bots' hard 10.0 bps floor!).
    const targetPriceBPerA = solIsA ? 1.0 / targetSpot : targetSpot
    const exactTargetTick = priceToTickIndex(targetPriceBPerA, 9, 9)
    const sqrtPriceLimit = priceToSqrtPriceX64(targetPriceBPerA, 9, 9)
    const actualWalkSpot = spotSolPerToro(sqrtPriceLimit, solIsA)
    const alignedBase = solIsA
      ? alignTickFloor(exactTargetTick, tickSpacing)
      : alignTickCeil(exactTargetTick, tickSpacing)
    const aToB = solIsA
    const parkLow = solIsA ? alignedBase - tickSpacing * 36 : alignedBase + tickSpacing * 4
    const parkHigh = solIsA ? alignedBase - tickSpacing * 4 : alignedBase + tickSpacing * 36

    const existing = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const toroInPos = solIsA ? existing.reqB : existing.reqA
    // 99.98% vault retention (50x less self-withheld withdrawal than 99%!)
    const { liquidity: parkL, reqA: parkReqA, reqB: parkReqB } = computeLiquidityForAmounts(
      wp.sqrtPrice,
      parkLow,
      parkHigh,
      solIsA ? 0n : (toroInPos * 9998n) / 10000n,
      solIsA ? (toroInPos * 9998n) / 10000n : 0n,
    )
    if (parkL <= 0n) {
      muletaSkippedLowInventoryThisTick = true
      return false
    }

    // Precompute deterministic post-walk anchor ticks at sqrtPriceLimit (0ms empty-book gap — ALL IN 1 ATOMIC TX!)
    let anchorLow: number
    let anchorHigh: number
    const deployFloorLam = BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL))
    const freeSol = solBal > deployFloorLam + 2_000_000n ? solBal - deployFloorLam - 2_000_000n : 0n
    const wsolBal = snap.wsolWallet.spendable
    const exSol = solIsA ? existing.reqA : existing.reqB
    const rawSolAvail = ((exSol + wsolBal + freeSol) * 995n) / 1000n
    const maxLpSolLam = dynamicMaxFlagshipSolDeployLam(solBal)
    const totalSolAvail = rawSolAvail > maxLpSolLam ? maxLpSolLam : rawSolAvail
    if (totalSolAvail < MIN_WAVE_SOL_BID) {
      muletaSkippedLowInventoryThisTick = true
      log(
        `[muleta] skip — totalSolAvail ${(Number(totalSolAvail) / 1e9).toFixed(4)} < ${(Number(MIN_WAVE_SOL_BID) / 1e9).toFixed(4)} SOL ` +
          `(lpSOL=${(Number(exSol) / 1e9).toFixed(4)}, native=${(Number(solBal) / 1e9).toFixed(4)}, floor=${SOL_DEPLOY_FLOOR})`,
      )
      return false
    }

    const { bandLowMult, bandHighMult, bandMode } = computeBandBounds(ks.autoDials?.bandMode === 'wide-organic', t22Bps)
    if (solIsA) {
      anchorHigh = alignTickCeil(priceToTickIndex(1.0 / (nav * bandLowMult), 9, 9), tickSpacing)
      if (anchorHigh <= alignedBase + tickSpacing * 2) {
        anchorHigh = alignTickCeil(alignedBase + tickSpacing * 3, tickSpacing)
      }
      const sqrtB = tickIndexToSqrtPriceX64(anchorHigh)
      const lBid = (((totalSolAvail * sqrtPriceLimit) / Q64) * sqrtB) / (sqrtB - sqrtPriceLimit)
      const deltaSqrt = lBid > 0n ? (parkReqB * Q64) / lBid : 0n
      const sqrtAExact = sqrtPriceLimit > deltaSqrt ? sqrtPriceLimit - deltaSqrt : sqrtPriceLimit / 2n
      const exactTickLow = Math.floor((2 * Math.log(Number(sqrtAExact) / Number(Q64))) / Math.log(1.0001))
      // Hard anchorLow clamp: NEVER jump >MAX_ANCHOR_BELOW_TICKS below walk (prevents -16984/-7192 dynamic tick-array rent blowups!)
      const minAnchorLow = alignTickFloor(alignedBase - MAX_ANCHOR_BELOW_TICKS, tickSpacing)
      // Dynamic ask-headroom cap: tight (-4 ticks) in calm cruise for max L; wider (-3*tickSpacing = -24 ticks) in organic burst to absorb sweeps without OOR!
      const askCapTick =
        bandMode === 'wide-organic'
          ? alignTickFloor(exactTargetTick - tickSpacing * 3, tickSpacing)
          : alignTickFloor(exactTargetTick - 4, tickSpacing)
      const lowFloor = Math.max(minAnchorLow, Math.min(alignTickFloor(exactTickLow, tickSpacing), askCapTick))
      const lowCeil = Math.max(minAnchorLow, Math.min(alignTickCeil(exactTickLow, tickSpacing), askCapTick))
      anchorLow = lowFloor
      if (lowCeil > lowFloor) {
        const ceilPreview = computeLiquidityForAmounts(
          sqrtPriceLimit,
          lowCeil,
          anchorHigh,
          totalSolAvail,
          (parkReqB * 9998n) / 10000n,
        )
        // At L=800B-1T, 1 tickSpacing (~8bps) = ~0.31 toroSOL. Allowing up to 0.32 toroSOL (0% T22 loss via in-tx
        // self-recovery, >=0.52 toroSOL ask kept) eliminates stranded wallet SOL & pins L near 850B-1T!
        const ceilWithdrawToro = parkReqB > ceilPreview.reqB ? parkReqB - ceilPreview.reqB : 0n
        if (ceilWithdrawToro <= 320_000_000n && ceilPreview.reqB >= 520_000_000n) anchorLow = lowCeil
      }
    } else {
      const topSpot = Math.max(nav * bandHighMult, targetSpot * 1.008)
      anchorLow = alignTickFloor(priceToTickIndex(nav * bandLowMult, 9, 9), tickSpacing)
      anchorHigh = alignTickCeil(priceToTickIndex(topSpot, 9, 9), tickSpacing)
    }

    const { liquidity: ancL, reqA: ancA, reqB: ancB } = computeLiquidityForAmounts(
      sqrtPriceLimit,
      anchorLow,
      anchorHigh,
      solIsA ? totalSolAvail : (parkReqA * 9998n) / 10000n,
      solIsA ? (parkReqB * 9998n) / 10000n : totalSolAvail,
    )
    if (ancL < MIN_WAVE_LIQUIDITY) {
      muletaSkippedLowInventoryThisTick = true
      log(
        `[muleta] skip — ancL=${(Number(ancL) / 1e9).toFixed(2)}B < ${(Number(MIN_WAVE_LIQUIDITY) / 1e9).toFixed(0)}B ` +
          `(band=[${anchorLow},${anchorHigh}], availSol=${(Number(totalSolAvail) / 1e9).toFixed(4)}, toroInPos=${(Number(toroInPos) / 1e9).toFixed(4)})`,
      )
      return false
    }

    log(
      `[muleta] 1-TX ATOMIC WALK+ANCHOR #${ks.totalArbWaves + 1}: spot=${spot.toFixed(5)} → walk=${actualWalkSpot.toFixed(5)} ` +
        `(arbLine=${mintArbBreakEven.toFixed(5)}, edge=+${edgeBps}bps, fee=${FEE_ARBER_INVITE / 100}bps, band=[${anchorLow},${anchorHigh}], L=${(Number(ancL) / 1e9).toFixed(0)}B)`,
    )

    const exLowSt = getStartTickIndex(pos.tickLowerIndex, tickSpacing)
    const exHighSt = getStartTickIndex(pos.tickUpperIndex, tickSpacing)
    const pkLowSt = getStartTickIndex(parkLow, tickSpacing)
    const pkHighSt = getStartTickIndex(parkHigh, tickSpacing)
    const anLowSt = getStartTickIndex(anchorLow, tickSpacing)
    const anHighSt = getStartTickIndex(anchorHigh, tickSpacing)
    const ta0Start = getStartTickIndex(wp.tickCurrentIndex, tickSpacing, 0)
    const ta1Start = getStartTickIndex(wp.tickCurrentIndex, tickSpacing, aToB ? -1 : 1)
    const ta2Start = getStartTickIndex(wp.tickCurrentIndex, tickSpacing, aToB ? -2 : 2)
    // Post-anchor t=0s live-curve 0.00005 SOL real SwapV2 trigger (emits non-zero Orca Traded event at t=0s!)
    // Zero-rent optimization: 0.00005 SOL moves <1 tick, so reuse trigTa0 (and trigTa1 only if <=10 ticks from lower edge) — never inits far trigTa2!
    const trigTick = sqrtPriceLimit < tickIndexToSqrtPriceX64(exactTargetTick) ? exactTargetTick - 1 : exactTargetTick
    const trigTa0Start = getStartTickIndex(trigTick, tickSpacing, 0)
    const trigTa1Start = trigTick - trigTa0Start < 16 ? getStartTickIndex(trigTick, tickSpacing, -1) : trigTa0Start
    const trigTa2Start = trigTa1Start
    const initMuletaRes = await initTickArraysSafely(
      whirlpoolPk,
      manager.publicKey,
      [
        pkLowSt,
        pkHighSt,
        anLowSt,
        anHighSt,
        ta0Start,
        ta1Start,
        ta2Start,
        ...(solIsA ? [trigTa0Start, trigTa1Start] : []),
      ],
      wp.tickCurrentIndex,
      tickSpacing,
      solBal,
      'muleta:init-dyn-tick-arrays',
    )
    if (initMuletaRes !== 'ok') return false

    const maxWithFee = (amt: bigint, isToro: boolean) =>
      isToro ? (amt * 10_500n) / BigInt(10_000 - t22Bps) + 50_000n : (amt * 102n) / 100n + 50_000n

    const triggerLamports = solIsA ? 50_000n : 0n
    const reqSolAfter = (solIsA ? ancA : ancB) + triggerLamports
    const rawWrap = reqSolAfter + 500_000n > exSol + wsolBal ? reqSolAfter + 1_000_000n - exSol - wsolBal : 0n
    const maxSafeWrap = solBal > 5_000_000n ? solBal - 5_000_000n : 0n
    const needWrap = rawWrap < maxSafeWrap ? rawWrap : maxSafeWrap

    // ONE SINGLE ATOMIC ~188k-CU TX: wrap + (optional fee reset) + park + exact walk + anchor +
    // t=0s 0.00005 SOL live-curve real SwapV2 (instant Geyser bot trigger!) + self-recover + unwrap!
    // Auto-splits fee reset (~135 B saved) and/or 2-tx park+walk -> anchor fallback whenever >1,220 B!
    const needsFeeReset = wp.feeRate !== FEE_ARBER_INVITE
    const wsolCreateIx = createAssociatedTokenAccountIdempotentInstruction(
      manager.publicKey,
      wsolAta,
      manager.publicKey,
      WSOL_MINT,
      TOKEN_PROGRAM,
    )
    const wrapIxs: TransactionInstruction[] =
      needWrap > 0n
        ? [
            SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: needWrap }),
            createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
          ]
        : []
    const feeResetIx = ixSetFeeRate({
      config: orcaConfig,
      whirlpool: whirlpoolPk,
      feeAuthority: orcaAuth.publicKey,
      feeRate: FEE_ARBER_INVITE,
    })
    const parkIx = ixRepositionLiquidityV2({
      whirlpool: whirlpoolPk,
      tokenProgramA,
      tokenProgramB,
      positionAuthority: manager.publicKey,
      funder: manager.publicKey,
      position: positionPk,
      positionTokenAccount: positionTokenAta,
      tokenMintA: mintA,
      tokenMintB: mintB,
      tokenOwnerAccountA: ownerAtaA,
      tokenOwnerAccountB: ownerAtaB,
      tokenVaultA: wp.tokenVaultA,
      tokenVaultB: wp.tokenVaultB,
      existingTickArrayLower: deriveTickArrayPda(whirlpoolPk, exLowSt),
      existingTickArrayUpper: deriveTickArrayPda(whirlpoolPk, exHighSt),
      newTickArrayLower: deriveTickArrayPda(whirlpoolPk, pkLowSt),
      newTickArrayUpper: deriveTickArrayPda(whirlpoolPk, pkHighSt),
      newTickLowerIndex: parkLow,
      newTickUpperIndex: parkHigh,
      newLiquidityAmount: parkL,
      existingRangeTokenMinA: 0n,
      existingRangeTokenMinB: 0n,
      newRangeTokenMaxA: maxWithFee(parkReqA, !solIsA),
      newRangeTokenMaxB: maxWithFee(parkReqB, solIsA),
    })
    const walkIx = ixSwapV2({
      tokenProgramA,
      tokenProgramB,
      tokenAuthority: manager.publicKey,
      whirlpool: whirlpoolPk,
      tokenMintA: mintA,
      tokenMintB: mintB,
      tokenOwnerAccountA: ownerAtaA,
      tokenVaultA: wp.tokenVaultA,
      tokenOwnerAccountB: ownerAtaB,
      tokenVaultB: wp.tokenVaultB,
      tickArray0: deriveTickArrayPda(whirlpoolPk, ta0Start),
      tickArray1: deriveTickArrayPda(whirlpoolPk, ta1Start),
      tickArray2: deriveTickArrayPda(whirlpoolPk, ta2Start),
      oracle: deriveOraclePda(whirlpoolPk),
      amount: 10_000_000n,
      otherAmountThreshold: 0n,
      sqrtPriceLimit,
      amountSpecifiedIsInput: true,
      aToB,
    })
    const anchorIx = ixRepositionLiquidityV2({
      whirlpool: whirlpoolPk,
      tokenProgramA,
      tokenProgramB,
      positionAuthority: manager.publicKey,
      funder: manager.publicKey,
      position: positionPk,
      positionTokenAccount: positionTokenAta,
      tokenMintA: mintA,
      tokenMintB: mintB,
      tokenOwnerAccountA: ownerAtaA,
      tokenOwnerAccountB: ownerAtaB,
      tokenVaultA: wp.tokenVaultA,
      tokenVaultB: wp.tokenVaultB,
      existingTickArrayLower: deriveTickArrayPda(whirlpoolPk, pkLowSt),
      existingTickArrayUpper: deriveTickArrayPda(whirlpoolPk, pkHighSt),
      newTickArrayLower: deriveTickArrayPda(whirlpoolPk, anLowSt),
      newTickArrayUpper: deriveTickArrayPda(whirlpoolPk, anHighSt),
      newTickLowerIndex: anchorLow,
      newTickUpperIndex: anchorHigh,
      newLiquidityAmount: ancL,
      existingRangeTokenMinA: 0n,
      existingRangeTokenMinB: 0n,
      newRangeTokenMaxA: maxWithFee(ancA, !solIsA),
      newRangeTokenMaxB: maxWithFee(ancB, solIsA),
    })
    const triggerIxs: TransactionInstruction[] = solIsA
      ? [
          ixSwapV2({
            tokenProgramA,
            tokenProgramB,
            tokenAuthority: manager.publicKey,
            whirlpool: whirlpoolPk,
            tokenMintA: mintA,
            tokenMintB: mintB,
            tokenOwnerAccountA: ownerAtaA,
            tokenVaultA: wp.tokenVaultA,
            tokenOwnerAccountB: ownerAtaB,
            tokenVaultB: wp.tokenVaultB,
            tickArray0: deriveTickArrayPda(whirlpoolPk, trigTa0Start),
            tickArray1: deriveTickArrayPda(whirlpoolPk, trigTa1Start),
            tickArray2: deriveTickArrayPda(whirlpoolPk, trigTa2Start),
            oracle: deriveOraclePda(whirlpoolPk),
            amount: triggerLamports,
            otherAmountThreshold: 0n,
            sqrtPriceLimit: tickIndexToSqrtPriceX64(trigTick - 10),
            amountSpecifiedIsInput: true,
            aToB: true,
          }),
        ]
      : []
    // Recover 100% of our own T22 withholding (vault-delta rounding + 0.00005 SOL trigger) → 0.00000 SOL T22 self-burn!
    const withdrawWithheldIx = ixWithdrawWithheldFromAccounts({
      mint,
      destination: toroAta,
      authority: manager.publicKey,
      sources: [toroAta],
    })
    const wsolCloseIx = createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM)

    let inlineFeeReset = needsFeeReset
    const fullWithFeeIxs = [
      wsolCreateIx,
      ...wrapIxs,
      ...(inlineFeeReset ? [feeResetIx] : []),
      parkIx,
      walkIx,
      anchorIx,
      ...triggerIxs,
      withdrawWithheldIx,
      wsolCloseIx,
    ]
    const walkAnchorCu = inlineFeeReset ? 255_000 : 235_000
    const fullWithFeeBytes = estimateLegacyTxBytes(
      fullWithFeeIxs,
      manager.publicKey,
      walkAnchorCu,
      PRIO_FEE,
      inlineFeeReset ? 2 : 1,
    )
    if (inlineFeeReset && fullWithFeeBytes > 1210) {
      log(
        `[muleta] splitting ixSetFeeRate (${fullWithFeeBytes}B > 1210B with 2nd sig) → standalone ~240B fee-reset tx first!`,
      )
      await simulateOrSendTx(conn, [feeResetIx], manager, [orcaAuth], {
        cuLimit: 25_000,
        cuPriceMicroLamports: PRIO_FEE,
        dryRun: DRY_RUN,
        label: 'muleta:reset-fee-30bp',
      })
      inlineFeeReset = false
    }

    const walkAnchorIxs = [
      wsolCreateIx,
      ...wrapIxs,
      ...(inlineFeeReset ? [feeResetIx] : []),
      parkIx,
      walkIx,
      anchorIx,
      ...triggerIxs,
      withdrawWithheldIx,
      wsolCloseIx,
    ]
    const walkAnchorBytes = estimateLegacyTxBytes(
      walkAnchorIxs,
      manager.publicKey,
      walkAnchorCu,
      PRIO_FEE,
      inlineFeeReset ? 2 : 1,
    )
    if (walkAnchorBytes <= 1220) {
      await simulateOrSendTx(conn, walkAnchorIxs, manager, inlineFeeReset ? [orcaAuth] : [], {
        cuLimit: walkAnchorCu,
        cuPriceMicroLamports: PRIO_FEE,
        dryRun: DRY_RUN,
        label: `muleta:1tx-walk+anchor[${anchorLow},${anchorHigh}]`,
      })
    } else {
      // Clean 2-tx fallback for giant NAV jumps spanning multiple distinct tick-array PDAs!
      log(`[muleta] legacy 1-tx ${walkAnchorBytes}B > 1220B (multi-tick-array jump) → 2-tx park+walk → anchor fallback!`)
      const tx1Wrap = exSol + wsolBal >= 11_000_000n ? 0n : 11_000_000n
      const tx1Ixs: TransactionInstruction[] = [
        wsolCreateIx,
        ...(tx1Wrap > 0n
          ? [
              SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: tx1Wrap }),
              createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
            ]
          : []),
        parkIx,
        walkIx,
        withdrawWithheldIx,
        wsolCloseIx,
      ]
      await simulateOrSendTx(conn, tx1Ixs, manager, [], {
        cuLimit: 200_000,
        cuPriceMicroLamports: PRIO_FEE,
        dryRun: DRY_RUN,
        label: `muleta:2tx-park+walk[${parkLow},${parkHigh}]`,
      })
      const tx2WrapRaw = reqSolAfter + 1_000_000n
      const tx2Wrap = tx2WrapRaw < maxSafeWrap ? tx2WrapRaw : maxSafeWrap
      const tx2Ixs: TransactionInstruction[] = [
        wsolCreateIx,
        ...(tx2Wrap > 0n
          ? [
              SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: tx2Wrap }),
              createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
            ]
          : []),
        anchorIx,
        ...triggerIxs,
        withdrawWithheldIx,
        wsolCloseIx,
      ]
      if (!DRY_RUN) {
        await simulateOrSendTx(conn, tx2Ixs, manager, [], {
          cuLimit: 200_000,
          cuPriceMicroLamports: PRIO_FEE,
          dryRun: DRY_RUN,
          label: `muleta:2tx-anchor[${anchorLow},${anchorHigh}]`,
        })
      } else {
        const tx2Bytes = estimateLegacyTxBytes(tx2Ixs, manager.publicKey, 200_000, PRIO_FEE, 1)
        log(`[muleta] DRY-RUN 2-tx anchor verified wire=${tx2Bytes}B <= 1232B`)
      }
    }

    const netTriggerIn = (triggerLamports * BigInt(1_000_000 - FEE_ARBER_INVITE)) / 1_000_000n
    const sqrtAfterTrigger = solIsA
      ? (ancL * sqrtPriceLimit) / (ancL + (netTriggerIn * sqrtPriceLimit) / Q64)
      : sqrtPriceLimit
    ks.lastSqrtPrice = sqrtAfterTrigger.toString()
    ks.lastRepositionMs = Date.now()
    ks.lastMuletaMs = Date.now()
    ks.pendingWaveCheck = true
    ks.pendingWaveSentMs = Date.now()
    ks.pendingWaveTargetSpot = actualWalkSpot
    ks.pendingWavePreEquitySol = equitySol
    ks.pendingWavePings = 0
    ks.totalArbWaves += 1
    saveKeeperState(ks)
    return true
  }

  // v2.73 Tier-2 Silence Watchdog -> Small-% (9%) Core SOL/toroSOL Rig LP Trim Fallback (0% Principal Split!)
  // Fires ONLY if Flagship remains unable to anchor/walk (L < 8B, totalSolAvail < 0.01 SOL, ask < 0.04 toroSOL, or
  // Muleta low-inventory skip) continuously for >= SILENCE_WATCHDOG_MS (60s) despite Tier 1A/1B, with 180s cooldown.
  // NEVER closes the position, NEVER touches Flagship or Holosol stake, NEVER accrues 1% proceeds split!
  async function maybeSilenceWatchdogCoreTrim(
    rigRefs: KingmakerRigRef[],
    rigAccs: (Awaited<ReturnType<typeof conn.getAccountInfo>> | null)[],
    navSolPerToken: number,
    nativeLamports: bigint,
    nowMs: number,
  ): Promise<boolean> {
    if (flagshipSilentSinceMs === null) return false
    if (nowMs - flagshipSilentSinceMs < SILENCE_WATCHDOG_MS) return false
    if (nowMs - lastSilenceCoreTrimMs < SILENCE_TRIM_COOLDOWN_MS) return false
    if (ks.pendingWaveCheck && nowMs - ks.pendingWaveSentMs < MULETA_UNSNIPED_MS) return false
    if (nativeLamports < 5_000_000n) return false

    type TrimCandidate = {
      rig: KingmakerRigRef
      rWp: ReturnType<typeof parseWhirlpool>
      rPos: ReturnType<typeof parsePosition>
      inRange: boolean
      totalSolEq: number
      rSolIsA: boolean
    }
    let best: TrimCandidate | null = null
    for (let i = 0; i < rigRefs.length; i++) {
      const rig = rigRefs[i]!
      if (rig.whirlpool.equals(whirlpoolPk) || rig.position.equals(positionPk)) continue
      const wpAcc = rigAccs[i * 2]
      const posAcc = rigAccs[i * 2 + 1]
      if (!wpAcc || !posAcc) continue
      try {
        const rWp = parseWhirlpool(wpAcc.data)
        const rPos = parsePosition(posAcc.data)
        if (rPos.liquidity < 10_000_000n) continue
        const isSolA = rWp.tokenMintA.equals(WSOL_MINT) && rWp.tokenMintB.equals(mint)
        const isSolB = rWp.tokenMintA.equals(mint) && rWp.tokenMintB.equals(WSOL_MINT)
        if (!isSolA && !isSolB) continue
        const amts = computeAmountsForLiquidity(rWp.sqrtPrice, rPos.tickLowerIndex, rPos.tickUpperIndex, rPos.liquidity)
        const rSol = Number(isSolA ? amts.reqA : amts.reqB) / 1e9
        const rToro = Number(isSolA ? amts.reqB : amts.reqA) / 1e9
        const totalSolEq = rSol + rToro * navSolPerToken
        if (totalSolEq < 0.12) continue
        const inRange = rWp.tickCurrentIndex >= rPos.tickLowerIndex && rWp.tickCurrentIndex < rPos.tickUpperIndex
        if (
          !best ||
          (inRange && !best.inRange) ||
          (inRange === best.inRange && totalSolEq > best.totalSolEq)
        ) {
          best = { rig, rWp, rPos, inRange, totalSolEq, rSolIsA: isSolA }
        }
      } catch {
        /* ignore malformed side rig */
      }
    }
    if (!best) return false

    const { rig, rWp, rPos, rSolIsA, totalSolEq, inRange } = best
    const pullL = (rPos.liquidity * SILENCE_TRIM_PCT) / 100n
    if (pullL <= 0n || pullL >= rPos.liquidity) return false
    const pulled = computeAmountsForLiquidity(rWp.sqrtPrice, rPos.tickLowerIndex, rPos.tickUpperIndex, pullL)
    const pulledSol = Number(rSolIsA ? pulled.reqA : pulled.reqB) / 1e9
    const pulledToro = Number(rSolIsA ? pulled.reqB : pulled.reqA) / 1e9
    const rPosTokenAta = rig.positionTokenAccount ?? deriveAta(manager.publicKey, rPos.positionMint, TOKEN_PROGRAM)
    const rProgA = rig.tokenProgramA ?? (rWp.tokenMintA.equals(mint) ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM)
    const rProgB = rig.tokenProgramB ?? (rWp.tokenMintB.equals(mint) ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM)
    const rOwnerAtaA = rSolIsA ? wsolAta : toroAta
    const rOwnerAtaB = rSolIsA ? toroAta : wsolAta
    const rTs = rWp.tickSpacing
    const taLow = deriveTickArrayPda(rig.whirlpool, getStartTickIndex(rPos.tickLowerIndex, rTs))
    const taHigh = deriveTickArrayPda(rig.whirlpool, getStartTickIndex(rPos.tickUpperIndex, rTs))

    log(
      `[watchdog] TIER-2 SILENCE FALLBACK (${Math.round((nowMs - flagshipSilentSinceMs) / 1000)}s silent, principal rebalance, 0% split): ` +
        `trimming ${SILENCE_TRIM_PCT}% of Core ${rig.label} (${rig.whirlpool.toBase58().slice(0, 8)}, inRange=${inRange}, eq=${totalSolEq.toFixed(3)} SOL) ` +
        `→ +${pulledSol.toFixed(4)} SOL & +${pulledToro.toFixed(4)} toroSOL (position stays 91% open!)`,
    )
    await simulateOrSendTx(
      conn,
      [
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
        ixDecreaseLiquidityV2({
          whirlpool: rig.whirlpool,
          tokenProgramA: rProgA,
          tokenProgramB: rProgB,
          positionAuthority: manager.publicKey,
          position: rig.position,
          positionTokenAccount: rPosTokenAta,
          tokenMintA: rWp.tokenMintA,
          tokenMintB: rWp.tokenMintB,
          tokenOwnerAccountA: rOwnerAtaA,
          tokenOwnerAccountB: rOwnerAtaB,
          tokenVaultA: rWp.tokenVaultA,
          tokenVaultB: rWp.tokenVaultB,
          tickArrayLower: taLow,
          tickArrayUpper: taHigh,
          liquidityAmount: pullL,
          tokenMinA: 0n,
          tokenMinB: 0n,
        }),
        ixWithdrawWithheldFromAccounts({
          mint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [toroAta],
        }),
        createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
      ],
      manager,
      [],
      { cuLimit: 140_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: `watchdog:core-rig-trim-${SILENCE_TRIM_PCT}pct` },
    )
    lastSilenceCoreTrimMs = Date.now()
    flagshipSilentSinceMs = null
    return true
  }

  // Wave 12: 11/11 Kingmaker + Graph Bridge side-pool LP equity tracker, T22 vault sweeper & LP/Config fee auto-claimer (0 extra RPCs — batched into main getMultipleAccountsInfo!)
  interface KingmakerRigRef {
    label: string
    whirlpool: PublicKey
    position: PublicKey
    config?: PublicKey
    positionTokenAccount?: PublicKey
    tickSpacing?: number
    tokenProgramA?: PublicKey
    tokenProgramB?: PublicKey
  }
  let kingmakerRigsMtimeKey = ''
  let kingmakerRigRefs: KingmakerRigRef[] = []
  function refreshKingmakerRigRefs(): KingmakerRigRef[] {
    try {
      const sourceFiles = [KINGMAKER_RIGS_FILE, GRAPH_BRIDGE_RIGS_FILE]
      const mtimes = sourceFiles.map((f) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : -1))
      const mtimeKey = mtimes.join(':')
      if (mtimeKey === kingmakerRigsMtimeKey) return kingmakerRigRefs
      const excludedPositions = new Set<string>([
        positionPk.toBase58(),
        ...(usdcPositionPk ? [usdcPositionPk.toBase58()] : []),
      ])
      const next: KingmakerRigRef[] = []
      const seenPos = new Set<string>()
      const seenWp = new Set<string>([whirlpoolPk.toBase58()])
      for (let fIdx = 0; fIdx < sourceFiles.length; fIdx++) {
        if (mtimes[fIdx] < 0) continue
        const parsed = JSON.parse(fs.readFileSync(sourceFiles[fIdx], 'utf-8')) as Record<string, unknown>
        const rawEntries: unknown[] = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed.rigs)
            ? parsed.rigs
            : parsed.rigs && typeof parsed.rigs === 'object'
              ? Object.values(parsed.rigs as Record<string, unknown>)
              : Object.values(parsed)
        for (const item of rawEntries) {
          if (!item || typeof item !== 'object') continue
          const rec = item as Record<string, unknown>
          if (typeof rec.status === 'string' && rec.status !== 'live') continue
          const wpStr = (rec.whirlpool ?? rec.pool ?? rec.poolAddress) as string | undefined
          const posStr = (rec.position ?? rec.positionAddress ?? rec.positionPda) as string | undefined
          if (typeof wpStr !== 'string' || typeof posStr !== 'string') continue
          if (excludedPositions.has(posStr) || seenPos.has(posStr) || seenWp.has(wpStr)) continue
          try {
            const cfgStr = rec.config as string | undefined
            const ptaStr = rec.positionTokenAccount as string | undefined
            const progAStr = rec.tokenProgramA as string | undefined
            const progBStr = rec.tokenProgramB as string | undefined
            const tsNum = typeof rec.tickSpacing === 'number' ? rec.tickSpacing : undefined
            next.push({
              label: String(rec.id ?? rec.name ?? rec.label ?? wpStr.slice(0, 8)),
              whirlpool: new PublicKey(wpStr),
              position: new PublicKey(posStr),
              config: typeof cfgStr === 'string' ? new PublicKey(cfgStr) : undefined,
              positionTokenAccount: typeof ptaStr === 'string' ? new PublicKey(ptaStr) : undefined,
              tickSpacing: tsNum,
              tokenProgramA: typeof progAStr === 'string' ? new PublicKey(progAStr) : undefined,
              tokenProgramB: typeof progBStr === 'string' ? new PublicKey(progBStr) : undefined,
            })
            seenPos.add(posStr)
            seenWp.add(wpStr)
            if (next.length >= MAX_TRACKED_SIDE_RIGS) break
          } catch {
            /* skip invalid pubkey */
          }
        }
        if (next.length >= MAX_TRACKED_SIDE_RIGS) break
      }
      kingmakerRigsMtimeKey = mtimeKey
      kingmakerRigRefs = next
      if (next.length > 0) {
        log(
          `[kingmaker-equity] tracking ${next.length} side-pool LP positions (+1 flagship = ${next.length + 1} toroSOL pools) in 331 equity (${next.map((r) => r.label).join(', ')})`,
        )
      }
    } catch {
      /* ignore transient/partial write */
    }
    return kingmakerRigRefs
  }

  // Wave 12: Complete 11/11 toroSOL Pool LP (331) + Config Protocol (12Nqk2jy) Auto-Claimer (0 ATA rent, 0% T22 loss, supports Token-2022 counter-mints!)
  async function maybeCollectSideRigFees(
    rigs: KingmakerRigRef[],
    rigAccs: (Awaited<ReturnType<typeof conn.getAccountInfo>> | null)[],
    navSolPerToken: number,
    solUsdPrice: number,
    nativeNow: bigint,
  ): Promise<number> {
    if (rigs.length === 0) return 0
    const sideRigCollectFloorLam = BigInt(Math.floor(Math.max(MIN_SOL_RESERVE, 0.21) * LAMPORTS_PER_SOL))
    if (nativeNow < sideRigCollectFloorLam) return 0
    let claimedCount = 0
    for (let i = 0; i < rigs.length; i++) {
      const rig = rigs[i]
      if (!rig.config || !rig.positionTokenAccount || !rig.tickSpacing) continue
      const rWpAcc = rigAccs[i * 2]
      const rPosAcc = rigAccs[i * 2 + 1]
      if (!rWpAcc || !rPosAcc) continue
      try {
        const rWp = parseWhirlpool(rWpAcc.data)
        const rPos = parsePosition(rPosAcc.data)
        const protoSol =
          tokenAtomsToSol(rWp.tokenMintA, rWp.protocolFeeOwedA, navSolPerToken, solUsdPrice, rWp) +
          tokenAtomsToSol(rWp.tokenMintB, rWp.protocolFeeOwedB, navSolPerToken, solUsdPrice, rWp)
        const posOwedSol =
          tokenAtomsToSol(rWp.tokenMintA, rPos.feeOwedA, navSolPerToken, solUsdPrice, rWp) +
          tokenAtomsToSol(rWp.tokenMintB, rPos.feeOwedB, navSolPerToken, solUsdPrice, rWp)
        const estTotalSol = Math.max(protoSol * 4, protoSol + posOwedSol)
        if (estTotalSol < MIN_SIDE_RIG_COLLECT_SOL) continue

        const isToroA = rWp.tokenMintA.equals(mint)
        const isToroB = rWp.tokenMintB.equals(mint)
        const isWsolA = rWp.tokenMintA.equals(WSOL_MINT)
        const isWsolB = rWp.tokenMintB.equals(WSOL_MINT)
        const progA = rig.tokenProgramA ?? (isToroA ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM)
        const progB = rig.tokenProgramB ?? (isToroB ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM)
        const ataA = deriveAta(manager.publicKey, rWp.tokenMintA, progA)
        const ataB = deriveAta(manager.publicKey, rWp.tokenMintB, progB)

        // Strictly zero new rent-paying ATAs: verify non-WSOL destination ATAs already exist on 331!
        const nonWsolCheck: PublicKey[] = []
        if (!isWsolA) nonWsolCheck.push(ataA)
        if (!isWsolB) nonWsolCheck.push(ataB)
        if (nonWsolCheck.length > 0) {
          const ataInfos = await conn.getMultipleAccountsInfo(nonWsolCheck, 'confirmed')
          if (ataInfos.some((info) => !info)) {
            log(`[collect-side-rig] skip ${rig.label} — destination ATA missing on 331 (0-rent policy)`)
            continue
          }
        }

        const taLow = deriveTickArrayPda(rig.whirlpool, getStartTickIndex(rPos.tickLowerIndex, rig.tickSpacing))
        const taHigh = deriveTickArrayPda(rig.whirlpool, getStartTickIndex(rPos.tickUpperIndex, rig.tickSpacing))
        const ixs: TransactionInstruction[] = []
        const touchesWsol = isWsolA || isWsolB
        if (touchesWsol) {
          ixs.push(
            createAssociatedTokenAccountIdempotentInstruction(
              manager.publicKey,
              wsolAta,
              manager.publicKey,
              WSOL_MINT,
              TOKEN_PROGRAM,
            ),
          )
        }
        ixs.push(
          ixUpdateFeesAndRewards({
            whirlpool: rig.whirlpool,
            position: rig.position,
            tickArrayLower: taLow,
            tickArrayUpper: taHigh,
          }),
          ixCollectFeesV2({
            whirlpool: rig.whirlpool,
            positionAuthority: manager.publicKey,
            position: rig.position,
            positionTokenAccount: rig.positionTokenAccount,
            tokenMintA: rWp.tokenMintA,
            tokenMintB: rWp.tokenMintB,
            tokenOwnerAccountA: ataA,
            tokenVaultA: rWp.tokenVaultA,
            tokenOwnerAccountB: ataB,
            tokenVaultB: rWp.tokenVaultB,
            tokenProgramA: progA,
            tokenProgramB: progB,
          }),
        )
        const signers = []
        if (rWp.protocolFeeOwedA > 0n || rWp.protocolFeeOwedB > 0n) {
          ixs.push(
            ixCollectProtocolFeesV2({
              config: rig.config,
              whirlpool: rig.whirlpool,
              collectProtocolFeesAuthority: orcaAuth.publicKey,
              tokenMintA: rWp.tokenMintA,
              tokenMintB: rWp.tokenMintB,
              tokenVaultA: rWp.tokenVaultA,
              tokenVaultB: rWp.tokenVaultB,
              tokenDestinationA: ataA,
              tokenDestinationB: ataB,
              tokenProgramA: progA,
              tokenProgramB: progB,
            }),
          )
          signers.push(orcaAuth)
        }
        if (isToroA || isToroB) {
          ixs.push(
            ixWithdrawWithheldFromAccounts({
              mint,
              destination: toroAta,
              authority: manager.publicKey,
              sources: [toroAta],
            }),
          )
        }
        if (touchesWsol) {
          ixs.push(createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
        }
        // Atomic 1% SOL proceeds split -> Fy61NW on side-rig fee collect (<= 1215 B guard, accrues if SOL tight!)
        const rigGrossSolLam = BigInt(Math.max(0, Math.floor(estTotalSol * LAMPORTS_PER_SOL)))
        const sideSplitCap =
          nativeNow > BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL)) + 5_000_000n || touchesWsol
            ? computeProceedsSplitLamports(rigGrossSolLam)
            : 0n
        const rigSplitPlan = buildAtomicProceedsSplitIx(manager.publicKey, rigGrossSolLam, {
          source: 'keeper',
          includePending: false,
          maxSendLamports: sideSplitCap,
        })
        const sideCollectCu = 125_000
        let rigSplitSentLam = 0n
        if (
          rigSplitPlan.ix &&
          estimateLegacyTxBytes([...ixs, rigSplitPlan.ix], manager.publicKey, sideCollectCu, PRIO_FEE, signers.length + 1) <=
            1215
        ) {
          ixs.push(rigSplitPlan.ix)
          rigSplitSentLam = rigSplitPlan.sendLamports
        }
        log(
          `[collect-side-rig] ${rig.label} (${rig.whirlpool.toBase58().slice(0, 8)}): est=${estTotalSol.toFixed(5)} SOL ` +
            `(12N proto=${protoSol.toFixed(5)} SOL + 331 LP)${rigSplitSentLam > 0n ? ` | split=${(Number(rigSplitSentLam) / 1e9).toFixed(6)} SOL -> ${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)}` : ''} - collecting atomically (0 rent, 0% T22 loss!)`,
        )
        const rigCollectRes = await simulateOrSendTx(conn, ixs, manager, signers, {
          cuLimit: sideCollectCu,
          cuPriceMicroLamports: PRIO_FEE,
          dryRun: DRY_RUN,
          label: `collect:side-rig-${rig.label}(est=${estTotalSol.toFixed(5)}SOL)`,
        })
        if (!DRY_RUN && (rigGrossSolLam > 0n || rigSplitSentLam > 0n)) {
          recordAtomicProceedsSplit({
            source: 'keeper',
            grossLamports: rigGrossSolLam,
            splitLamports: rigSplitPlan.splitLamports,
            sentLamports: rigSplitSentLam,
            signature: rigCollectRes.sig,
            label: `keeper:collect-side-rig:${rig.label}`,
            dryRun: DRY_RUN,
          })
        }
        claimedCount += 1
      } catch (err) {
        log(`[collect-side-rig] ${rig.label} error: ${(err as Error)?.message ?? err}`)
      }
    }
    return claimedCount
  }

  // Wave 10: Bidirectional Below-NAV Reverse-Arb Wave on ENoKoKnK (2bp SOL/toroSOL funnel)
  function findReverseMuletaRig(
    rigs: KingmakerRigRef[],
    rigAccs: (Awaited<ReturnType<typeof conn.getAccountInfo>> | null)[],
  ): { rig: KingmakerRigRef; rWp: ReturnType<typeof parseWhirlpool>; rPos: ReturnType<typeof parsePosition> } | null {
    for (let i = 0; i < rigs.length; i++) {
      const rig = rigs[i]
      if (rig.whirlpool.toBase58() !== REVERSE_MULETA_POOL && rig.label !== 'sol-toro-funnel') continue
      const rWpAcc = rigAccs[i * 2]
      const rPosAcc = rigAccs[i * 2 + 1]
      if (!rWpAcc || !rPosAcc) return null
      try {
        const rWp = parseWhirlpool(rWpAcc.data)
        const rPos = parsePosition(rPosAcc.data)
        if (!rWp.tokenMintA.equals(WSOL_MINT) || !rWp.tokenMintB.equals(mint)) return null
        return { rig, rWp, rPos }
      } catch {
        return null
      }
    }
    return null
  }

  function checkPendingReverseWave(
    rigs: KingmakerRigRef[],
    rigAccs: (Awaited<ReturnType<typeof conn.getAccountInfo>> | null)[],
    now: number,
  ): void {
    if (!ks.pendingRevWaveCheck) return
    const found = findReverseMuletaRig(rigs, rigAccs)
    if (!found) return
    const rSpot = spotSolPerToro(found.rWp.sqrtPrice, true)
    if (rSpot >= ks.pendingRevTargetSpot * 1.0004) {
      const fillSec = (now - ks.pendingRevWaveSentMs) / 1000
      ks.reverseWavesSniped += 1
      ks.consecutiveRevUnsniped = 0
      ks.pendingRevWaveCheck = false
      ks.lastOrganicEventMs = now
      ks.lastAutoAdjustReason = `rev-wave-sniped(${fillSec.toFixed(0)}s)`
      log(
        `[rev-muleta] REVERSE WAVE SNIPED in ${fillSec.toFixed(0)}s! ` +
          `rSpot=${rSpot.toFixed(6)} >= target=${ks.pendingRevTargetSpot.toFixed(6)} ` +
          `(sniped=${ks.reverseWavesSniped}/${ks.reverseWavesSent})`,
      )
      saveKeeperState(ks)
      return
    }
    if (now - ks.pendingRevWaveSentMs >= REVERSE_MULETA_UNSNIPED_MS) {
      ks.pendingRevWaveCheck = false
      ks.consecutiveRevUnsniped += 1
      if (ks.consecutiveRevUnsniped >= 2) {
        ks.revBackoffUntilMs = now + REVERSE_MULETA_BACKOFF_MS
        ks.consecutiveRevUnsniped = 0
        ks.lastAutoAdjustReason = `rev-wave-backoff(${Math.round(REVERSE_MULETA_BACKOFF_MS / 60_000)}m)`
        log(
          `[rev-muleta] 2 consecutive reverse waves unsniped (>${Math.round(REVERSE_MULETA_UNSNIPED_MS / 1000)}s) → ` +
            `auto-backing off ${Math.round(REVERSE_MULETA_BACKOFF_MS / 60_000)}m (rSpot=${rSpot.toFixed(6)})`,
        )
      } else {
        log(
          `[rev-muleta] reverse wave unsniped after ${Math.round(REVERSE_MULETA_UNSNIPED_MS / 1000)}s ` +
            `(streak=${ks.consecutiveRevUnsniped}/2, rSpot=${rSpot.toFixed(6)})`,
        )
      }
      saveKeeperState(ks)
    }
  }

  async function maybeSendReverseMuletaWave(
    rigs: KingmakerRigRef[],
    rigAccs: (Awaited<ReturnType<typeof conn.getAccountInfo>> | null)[],
    poolState: Awaited<ReturnType<typeof fetchStakePoolState>>,
    t22Bps: number,
    lpToroShare: number,
    snap: {
      nativeNow: bigint
      toroWallet: ReturnType<typeof parseTokenBalanceAndWithheld>
      reserveLamports: bigint
    },
    sideRigWithheldTotal: bigint,
  ): Promise<boolean> {
    if (!REVERSE_MULETA_ENABLED) return false
    const now = Date.now()
    if (ks.pendingWaveCheck || ks.pendingRevWaveCheck) return false
    if (now < ks.revBackoffUntilMs) return false
    if (now - ks.lastReverseMuletaMs < REVERSE_MULETA_IDLE_MS) return false
    if (sideRigWithheldTotal >= SIDE_RIG_MIN_SWEEP_ATOMS) return false

    const reserveAvailLam = snap.reserveLamports > reserveFloor ? snap.reserveLamports - reserveFloor : 0n
    const reserveSol = Number(reserveAvailLam) / LAMPORTS_PER_SOL
    if (reserveSol < REVERSE_MULETA_MIN_RESERVE_SOL) return false

    const nativeSol = Number(snap.nativeNow) / LAMPORTS_PER_SOL
    if (nativeSol < REVERSE_MULETA_MIN_NATIVE_SOL) return false

    const toroWalletSol = Number(snap.toroWallet.spendable) / 1e9
    if (toroWalletSol < REVERSE_MULETA_MIN_TORO_WALLET && lpToroShare <= REVERSE_MULETA_MIN_LP_TORO_SHARE) {
      return false
    }

    const found = findReverseMuletaRig(rigs, rigAccs)
    if (!found) return false
    const { rig, rWp, rPos } = found
    if (rPos.liquidity <= 0n) return false
    if (rWp.tickCurrentIndex <= rPos.tickLowerIndex || rWp.tickCurrentIndex >= rPos.tickUpperIndex) {
      return false
    }

    const nav = poolState.navSolPerToken
    const fWd =
      poolState.solWithdrawalFee.denominator > 0n
        ? Number(poolState.solWithdrawalFee.numerator) / Number(poolState.solWithdrawalFee.denominator)
        : 0
    const revArbLine = nav * (1 - t22Bps / 10_000) * (1 - fWd) * (1 - rWp.feeRate / 1_000_000)
    const targetRevSpot = revArbLine * (1 - REVERSE_MULETA_EDGE_BPS / 10_000)
    const rSpot = spotSolPerToro(rWp.sqrtPrice, true)
    if (rSpot <= targetRevSpot) return false

    const targetPriceBPerA = 1.0 / targetRevSpot
    const targetRevTick = priceToTickIndex(targetPriceBPerA, 9, 9)
    const sqrtTarget = priceToSqrtPriceX64(targetPriceBPerA, 9, 9)
    // Hard OOR guard: NEVER push ENoKoKnK within 4 tickSpacings of tickUpperIndex!
    if (targetRevTick > rPos.tickUpperIndex - rWp.tickSpacing * 4) return false
    if (sqrtTarget <= rWp.sqrtPrice) return false

    const rawDeltaB = (rPos.liquidity * (sqrtTarget - rWp.sqrtPrice)) / Q64
    const grossSwapToro = (rawDeltaB * 10_200n) / BigInt(10_000 - t22Bps) + 100_000n
    if (grossSwapToro < 100_000n || grossSwapToro > REVERSE_MULETA_MAX_TORO_ATOMS) return false
    if (snap.toroWallet.spendable < grossSwapToro + 10_000_000n) return false

    // Zero-rent tick array selection: only init arrays actually crossed, reuse trailing array PDA for unused slots!
    const rTs = rWp.tickSpacing
    const rTa0Start = getStartTickIndex(rWp.tickCurrentIndex, rTs, 0)
    const rTa1Start = getStartTickIndex(rWp.tickCurrentIndex, rTs, 1)
    const rTa2Start = getStartTickIndex(rWp.tickCurrentIndex, rTs, 2)
    const rTargetTaStart = getStartTickIndex(targetRevTick, rTs, 0)
    const neededStarts = Array.from(
      new Set(
        rTargetTaStart === rTa0Start
          ? [rTa0Start]
          : rTargetTaStart === rTa1Start
            ? [rTa0Start, rTa1Start]
            : [rTa0Start, rTa1Start, rTa2Start],
      ),
    )
    const initRevRes = await initTickArraysSafely(
      rig.whirlpool,
      manager.publicKey,
      neededStarts,
      rWp.tickCurrentIndex,
      rTs,
      snap.nativeNow,
      'rev-muleta:init-dyn-tick-arrays',
    )
    if (initRevRes !== 'ok') return false

    const ta0Pda = deriveTickArrayPda(rig.whirlpool, rTa0Start)
    const ta1Pda = deriveTickArrayPda(rig.whirlpool, rTa1Start)
    const ta2Pda = deriveTickArrayPda(rig.whirlpool, rTa2Start)
    const [ta1Acc, ta2Acc] = await conn.getMultipleAccountsInfo([ta1Pda, ta2Pda], 'confirmed')
    const tickArray1 = ta1Acc ? ta1Pda : ta0Pda
    const tickArray2 = ta2Acc ? ta2Pda : tickArray1
    const actualRevSpot = spotSolPerToro(sqrtTarget, true)

    log(
      `[rev-muleta] BELOW-NAV REVERSE WAVE #${ks.reverseWavesSent + 1} (${rig.whirlpool.toBase58().slice(0, 8)} 2bp): ` +
        `rSpot=${rSpot.toFixed(5)} → ${actualRevSpot.toFixed(5)} (revArbLine=${revArbLine.toFixed(5)}, -${REVERSE_MULETA_EDGE_BPS}bp, ` +
        `tick ${rWp.tickCurrentIndex}→${targetRevTick} < ${rPos.tickUpperIndex}, swap=${(Number(grossSwapToro) / 1e9).toFixed(5)} toroSOL, ` +
        `res=${reserveSol.toFixed(2)}SOL, lpToro=${(lpToroShare * 100).toFixed(0)}%, 0% T22 loss!)`,
    )
    await simulateOrSendTx(
      conn,
      [
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
        ixSwapV2({
          tokenProgramA: TOKEN_PROGRAM,
          tokenProgramB: TOKEN_2022_PROGRAM,
          tokenAuthority: manager.publicKey,
          whirlpool: rig.whirlpool,
          tokenMintA: WSOL_MINT,
          tokenMintB: mint,
          tokenOwnerAccountA: wsolAta,
          tokenVaultA: rWp.tokenVaultA,
          tokenOwnerAccountB: toroAta,
          tokenVaultB: rWp.tokenVaultB,
          tickArray0: ta0Pda,
          tickArray1,
          tickArray2,
          oracle: deriveOraclePda(rig.whirlpool),
          amount: grossSwapToro,
          otherAmountThreshold: 0n,
          sqrtPriceLimit: sqrtTarget,
          amountSpecifiedIsInput: true,
          aToB: false,
        }),
        ixWithdrawWithheldFromAccounts({
          mint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [toroAta, rWp.tokenVaultB],
        }),
        createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
      ],
      manager,
      [],
      {
        cuLimit: 180_000,
        cuPriceMicroLamports: PRIO_FEE,
        dryRun: DRY_RUN,
        label: `rev-muleta:${rig.whirlpool.toBase58().slice(0, 6)}(-${REVERSE_MULETA_EDGE_BPS}bp)`,
      },
    )
    ks.lastReverseMuletaMs = now
    ks.pendingRevWaveCheck = true
    ks.pendingRevWaveSentMs = now
    ks.pendingRevTargetSpot = actualRevSpot
    ks.reverseWavesSent += 1
    saveKeeperState(ks)
    return true
  }

  // Wave 8: On-chain Kingmaker side-rig toroSOL vault resolver (reads tokenVaultA/B directly from on-chain whirlpools → 0 hardcode bugs, 0 extra per-tick RPCs!)
  const rigVaultCache = new Map<string, { toroVault: PublicKey; kind: 'usd_sol' | 'lst'; label: string } | null>()
  async function ensureSideRigVaultsResolved(
    rigs: KingmakerRigRef[],
  ): Promise<{ toroVault: PublicKey; kind: 'usd_sol' | 'lst'; label: string }[]> {
    const missing = rigs.filter((r) => !rigVaultCache.has(r.whirlpool.toBase58()))
    if (missing.length > 0) {
      const wpAccs = await getMultipleAccountsChunked(
        conn,
        missing.map((r) => r.whirlpool),
        'confirmed',
      )
      for (let i = 0; i < missing.length; i++) {
        const acc = wpAccs[i]
        if (!acc) continue
        try {
          const rWp = parseWhirlpool(acc.data)
          const isMintA = rWp.tokenMintA.equals(mint)
          const isMintB = rWp.tokenMintB.equals(mint)
          if (!isMintA && !isMintB) {
            rigVaultCache.set(missing[i].whirlpool.toBase58(), null)
            continue
          }
          const toroVault = isMintA ? rWp.tokenVaultA : rWp.tokenVaultB
          const otherMint = isMintA ? rWp.tokenMintB : rWp.tokenMintA
          const kind: 'usd_sol' | 'lst' = LST_QUOTE_MINTS.has(otherMint.toBase58()) ? 'lst' : 'usd_sol'
          rigVaultCache.set(missing[i].whirlpool.toBase58(), { toroVault, kind, label: missing[i].label })
        } catch {
          /* ignore malformed rig whirlpool */
        }
      }
      const resolved = rigs
        .map((r) => rigVaultCache.get(r.whirlpool.toBase58()))
        .filter((v): v is { toroVault: PublicKey; kind: 'usd_sol' | 'lst'; label: string } => Boolean(v))
      const usdCount = resolved.filter((v) => v.kind === 'usd_sol').length
      const lstCount = resolved.filter((v) => v.kind === 'lst').length
      log(
        `[side-rig-vaults] resolved ${resolved.length}/${rigs.length} side-rig toroSOL vaults (+1 flagship = ${resolved.length + 1} total vaults; ` +
          `${usdCount} usd/sol/bridge, ${lstCount} lst; ${BURN_RATIO_PCT}% burn / ${REDEEM_RATIO_PCT}% SOL redeem): ` +
          resolved.map((v) => `${v.label}:${v.toroVault.toBase58().slice(0, 6)}(${v.kind})`).join(', '),
      )
    }
    return rigs
      .map((r) => rigVaultCache.get(r.whirlpool.toBase58()))
      .filter((v): v is { toroVault: PublicKey; kind: 'usd_sol' | 'lst'; label: string } => Boolean(v))
  }

  function tokenAtomsToSol(
    tokenMint: PublicKey,
    atoms: bigint,
    navSolPerToken: number,
    solUsdPrice: number,
    wpForPricing?: ReturnType<typeof parseWhirlpool>,
  ): number {
    if (atoms <= 0n) return 0
    if (tokenMint.equals(WSOL_MINT)) return Number(atoms) / 1e9
    if (tokenMint.equals(mint)) return (Number(atoms) / 1e9) * navSolPerToken
    const m = tokenMint.toBase58()
    if (tokenMint.equals(USDC_MINT) || m === USDT_MINT_STR) {
      return solUsdPrice > 0 ? Number(atoms) / 1e6 / solUsdPrice : 0
    }
    if (LST_QUOTE_MINTS.has(m)) return (Number(atoms) / 1e9) * 1.25
    // Universal whirlpool spot-price valuation for bridge tokens (BUCKINGHAM / LIQENG / TOKEN paired against toroSOL!)
    if (wpForPricing && wpForPricing.sqrtPrice > 0n) {
      const ratioBPerA = Math.pow(Number(wpForPricing.sqrtPrice) / Number(Q64), 2)
      if (Number.isFinite(ratioBPerA) && ratioBPerA > 0) {
        if (wpForPricing.tokenMintA.equals(tokenMint) && wpForPricing.tokenMintB.equals(mint)) {
          return ((Number(atoms) * ratioBPerA) / 1e9) * navSolPerToken
        }
        if (wpForPricing.tokenMintB.equals(tokenMint) && wpForPricing.tokenMintA.equals(mint)) {
          return (Number(atoms) / ratioBPerA / 1e9) * navSolPerToken
        }
      }
    }
    return 0
  }

  // ----------------------------------------------------------------- Main 24/7 self-tuning loop
  while (true) {
    try {
      // Automatic UTC midnight rollover for 24/7 uninterrupted daily bait accounting
      const todayUtc = new Date().toISOString().slice(0, 10)
      if (ks.dailyBaitDate !== todayUtc) {
        log(`[daily-reset] UTC day rolled ${ks.dailyBaitDate} → ${todayUtc} — resetting dailyBaitLamports`)
        ks.dailyBaitDate = todayUtc
        ks.dailyBaitLamports = '0'
        saveKeeperState(ks)
      }

      // Atomic 2-RPC tick snapshot (12–15 core accounts + 7 Kingmaker rigs + ALL 8 toroSOL vaults in 1 batch + epochInfo → ZERO extra RPCs!)
      const hasUsdcPool = Boolean(usdcWhirlpoolPk && usdcPositionPk)
      const rigRefs = refreshKingmakerRigRefs()
      const sideRigVaults = await ensureSideRigVaultsResolved(rigRefs)
      const coreBatchKeys = [
        whirlpoolPk,
        positionPk,
        stakePool,
        mint,
        manager.publicKey,
        wsolAta,
        toroAta,
        validatorListPk,
        reserveStakePk,
        SOL_USDC_ORACLE_POOL,
        usdcAta,
        primaryToroVaultPk,
        ...(hasUsdcPool ? [usdcWhirlpoolPk!, usdcPositionPk!] : []),
        ...(hasUsdcPool && usdcToroVaultPk ? [usdcToroVaultPk] : []),
      ]
      const rigPairLen = rigRefs.length * 2
      const batchKeys = [
        ...coreBatchKeys,
        ...rigRefs.flatMap((r) => [r.whirlpool, r.position]),
        ...sideRigVaults.map((v) => v.toroVault),
      ]
      const [accs, curEpoch] = await Promise.all([
        getMultipleAccountsChunked(conn, batchKeys, 'confirmed'),
        getCachedEpoch(),
      ])
      const coreAccs = accs.slice(0, coreBatchKeys.length)
      const rigAccs = accs.slice(coreBatchKeys.length, coreBatchKeys.length + rigPairLen)
      const sideRigVaultAccs = accs.slice(coreBatchKeys.length + rigPairLen)
      const [
        wpAcc,
        posAcc,
        spAcc,
        mintAcc,
        mgrAcc,
        wsolAcc,
        toroAcc,
        vlAcc,
        resAcc,
        oracleAcc,
        usdcAtaAcc,
        primToroVaultAcc,
        usdcWpAcc,
        usdcPosAcc,
        usdcToroVaultAcc,
      ] = coreAccs
      if (!wpAcc || !posAcc || !spAcc || !mintAcc) throw new Error('missing core pool/mint account')
      const wp = parseWhirlpool(wpAcc.data)
      const pos = parsePosition(posAcc.data)
      const poolState = parseStakePoolData(spAcc.data)
      const parsedValidators = vlAcc ? parseValidatorListData(vlAcc.data) : []
      const valPairs = validatorStakePairs(stakePool, parsedValidators)
      if (limitsEpoch !== curEpoch) {
        const [rent, minimum] = await Promise.all([
          conn.getMinimumBalanceForRentExemption(STAKE_ACCOUNT_SIZE, 'confirmed'),
          conn.getStakeMinimumDelegation({ commitment: 'confirmed' }),
        ])
        if (rent <= 0 || minimum.value <= 0) throw new Error('Missing stake delegation limits')
        currentStakeRent = rent
        minimumIncreaseCost = BigInt(Math.max(minimum.value, 1_000_000)) + BigInt(rent)
        limitsEpoch = curEpoch
      }
      reserveFloor = reserveRentFloor(resAcc, currentStakeRent)
      const reserveLamports = BigInt(resAcc!.lamports)
      const { bps: t22Bps, withheldInMint } = parseMintTransferFeeData(mintAcc.data, curEpoch)
      const solUsd = oracleAcc ? sqrtPriceX64ToPrice(parseWhirlpool(oracleAcc.data).sqrtPrice, 9, 6) : 0
      if (solUsd > 1) setProceedsSplitSolUsdPrice(solUsd, 'keeper-oracle')
      const usdcWp = usdcWpAcc ? parseWhirlpool(usdcWpAcc.data) : null
      const usdcPos = usdcPosAcc ? parsePosition(usdcPosAcc.data) : null
      const usdcSqrtStr = usdcWp ? usdcWp.sqrtPrice.toString() : '0'
      const usdcPriceMoved = usdcWp !== null && lastUsdcSqrtStr !== '0' && lastUsdcSqrtStr !== usdcSqrtStr
      if (usdcWp) lastUsdcSqrtStr = usdcSqrtStr

      const spot = spotSolPerToro(wp.sqrtPrice, solIsA)
      const sqrtStr = wp.sqrtPrice.toString()
      const rawPriceMoved = ks.lastSqrtPrice !== '0' && ks.lastSqrtPrice !== sqrtStr
      const prevSpotRaw = rawPriceMoved ? spotSolPerToro(BigInt(ks.lastSqrtPrice), solIsA) : spot
      const rawMoveBps = rawPriceMoved && prevSpotRaw > 0 ? Math.abs(spot / prevSpotRaw - 1) * 10_000 : 0
      // Filter sub-0.005bp self-trigger/ping rounding (~0.0005bp for 50k lamports); catch every >=0.001 SOL trade!
      const priceMoved = rawPriceMoved && rawMoveBps >= 0.005
      // Compute live total SOL-equivalent equity across SOL/toroSOL + USDC/toroSOL + wallet every tick
      const posAmts = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
      const nativeLamports = BigInt(mgrAcc?.lamports ?? 0)
      const wsolSnap = parseTokenBalanceAndWithheld(wsolAcc?.data)
      const toroSnap = parseTokenBalanceAndWithheld(toroAcc?.data)
      const usdcWalletAmt = Number(parseTokenBalanceAndWithheld(usdcAtaAcc?.data).amount) / 1e6
      const nativeSol = Number(nativeLamports) / 1e9
      const wsolBal = Number(wsolSnap.amount) / 1e9
      const toroBal = Number(toroSnap.spendable) / 1e9
      const lpSol = Number(solIsA ? posAmts.reqA : posAmts.reqB) / 1e9
      const lpToro = Number(solIsA ? posAmts.reqB : posAmts.reqA) / 1e9
      // Exact uncollected Orca LP (75%) + Protocol (25%) fees = 4 * protocolFeeOwed (100% ours!)
      const uncollectedFeeSol = Number(solIsA ? wp.protocolFeeOwedA * 4n : wp.protocolFeeOwedB * 4n) / 1e9
      const uncollectedFeeToro = Number(solIsA ? wp.protocolFeeOwedB * 4n : wp.protocolFeeOwedA * 4n) / 1e9
      let usdcPoolEquitySol = solUsd > 0 ? usdcWalletAmt / solUsd : 0
      if (usdcWp && usdcPos && solUsd > 0) {
        const uAmts = computeAmountsForLiquidity(usdcWp.sqrtPrice, usdcPos.tickLowerIndex, usdcPos.tickUpperIndex, usdcPos.liquidity)
        const lpUsdc = Number(uAmts.reqA) / 1e6
        const lpUsdcToro = Number(uAmts.reqB) / 1e9
        const uncollUsdc = Number(usdcWp.protocolFeeOwedA * 4n) / 1e6
        const uncollUsdcToro = Number(usdcWp.protocolFeeOwedB * 4n) / 1e9
        usdcPoolEquitySol += (lpUsdc + uncollUsdc) / solUsd + (lpUsdcToro + uncollUsdcToro) * poolState.navSolPerToken
      }
      let kingmakerRigEquitySol = 0
      for (let i = 0; i < rigRefs.length; i++) {
        const rWpAcc = rigAccs[i * 2]
        const rPosAcc = rigAccs[i * 2 + 1]
        if (!rWpAcc || !rPosAcc) continue
        try {
          const rWp = parseWhirlpool(rWpAcc.data)
          const rPos = parsePosition(rPosAcc.data)
          if (rPos.liquidity > 0n) {
            const rAmts = computeAmountsForLiquidity(rWp.sqrtPrice, rPos.tickLowerIndex, rPos.tickUpperIndex, rPos.liquidity)
            kingmakerRigEquitySol +=
              tokenAtomsToSol(rWp.tokenMintA, rAmts.reqA + rPos.feeOwedA, poolState.navSolPerToken, solUsd, rWp) +
              tokenAtomsToSol(rWp.tokenMintB, rAmts.reqB + rPos.feeOwedB, poolState.navSolPerToken, solUsd, rWp)
          }
        } catch {
          /* ignore malformed rig account */
        }
      }
      const equitySol =
        nativeSol +
        wsolBal +
        lpSol +
        uncollectedFeeSol +
        (toroBal + lpToro + uncollectedFeeToro) * poolState.navSolPerToken +
        usdcPoolEquitySol +
        kingmakerRigEquitySol
      const prevEquitySol = ks.lastEquitySol
      ks.lastEquitySol = equitySol
      const nowTick = Date.now()
      // Auto-rebase highWater & rolling equitySamples on owner wallet outflows (e.g. transfers or rig deploys with ZERO pool trade)
      // so manual wallet usage NEVER stalls Muleta or distorts rollingDrainSolPerHr!
      if (!priceMoved && !usdcPriceMoved && !ks.pendingWaveCheck && prevEquitySol > 0 && prevEquitySol - equitySol > 0.025) {
        const drop = prevEquitySol - equitySol
        const oldHw = ks.equityHighWaterSol
        ks.equityHighWaterSol = Math.max(equitySol, oldHw - drop)
        for (const s of ks.equitySamples) s.eq = Math.max(0, s.eq - drop)
        log(
          `[guard] owner wallet outflow (-${drop.toFixed(4)} SOL, zero pool move) — rebasing highWater ${oldHw.toFixed(4)} → ${ks.equityHighWaterSol.toFixed(4)} SOL`,
        )
      }
      if (equitySol > ks.equityHighWaterSol) ks.equityHighWaterSol = equitySol
      recordEquitySample(nowTick, equitySol)

      const curBucket = getLBucket(pos.liquidity)
      const curDynEdgeFloor = dynamicMinEdgeBps(pos.liquidity, nowTick)
      const curTargetEdge = computeTargetEdgeBps(pos.liquidity, nowTick)
      ks.dynamicEdgeFloorBps = curDynEdgeFloor
      ks.adaptiveEdgeBps = curTargetEdge
      ks.burnRatioPct = Number(BURN_RATIO_PCT)
      ks.recoupMaxPct = Number(REDEEM_RATIO_PCT)
      if (ks.autoDials) {
        ks.autoDials.burnRatioPct = Number(BURN_RATIO_PCT)
        ks.autoDials.recoupMode = 'split-60-burn-40-sol'
      }

      let handledWaveSnipe = false
      let isExternalDump = false
      if (priceMoved) {
        const prevSpot = spotSolPerToro(BigInt(ks.lastSqrtPrice), solIsA)
        const moveBps = prevSpot > 0 ? Math.abs(spot / prevSpot - 1) * 10_000 : 0

        // Wave 9 Jito-Tip Frontier Prober (online bandit per L-bucket) + actual realised wave cost logging!
        if (ks.pendingWaveCheck && spot < ks.pendingWaveTargetSpot * 0.9996) {
          handledWaveSnipe = true
          const fillSec = (nowTick - ks.pendingWaveSentMs) / 1000
          ks.snipedWaves += 1
          ks.pendingWaveCheck = false
          ks.pendingWavePings = 0
          const realisedCostSol =
            ks.pendingWavePreEquitySol > equitySol ? ks.pendingWavePreEquitySol - equitySol : 0
          if (realisedCostSol > 0.0002 && realisedCostSol < 0.05) {
            const costLam = BigInt(Math.floor(realisedCostSol * LAMPORTS_PER_SOL))
            ks.dailyBaitLamports = (BigInt(ks.dailyBaitLamports) + costLam).toString()
            ks.outstandingBaitLamports = (BigInt(ks.outstandingBaitLamports) + costLam).toString()
            log(
              `[self-tune] logged actual wave cost=${realisedCostSol.toFixed(5)} SOL ` +
                `(t22 split: ${BURN_RATIO_PCT}% burn -> NAV / ${REDEEM_RATIO_PCT}% redeem -> SOL!)`,
            )
          }
          const b = curBucket
          const bTarget = computeTargetEdgeBps(pos.liquidity, nowTick)
          if (fillSec <= 6) {
            const streak = (ks.edgeProbeFastStreak[b] ?? 0) + 1
            ks.edgeProbeFastStreak[b] = streak
            if (streak >= EDGE_PROBE_STREAK) {
              ks.edgeProbeFastStreak[b] = 0
              if (bTarget > curDynEdgeFloor) {
                const probed = bTarget - 1
                ks.edgeBucketTargetBps[b] = probed
                ks.adaptiveEdgeBps = probed
                ks.lastAutoAdjustReason = `edge-probe(${b}): ${bTarget}->${probed}bp after ${EDGE_PROBE_STREAK} fast snipes`
                log(
                  `[auto-dial] JITO FRONTIER PROBE (${b}): ${EDGE_PROBE_STREAK}/${EDGE_PROBE_STREAK} fast snipes (<=6s) → probing ${bTarget} → ${probed}bps (floor=${curDynEdgeFloor}bp)`,
                )
              } else {
                log(
                  `[self-tune] wave sniped in ${fillSec.toFixed(0)}s (${b} streak ${EDGE_PROBE_STREAK}/${EDGE_PROBE_STREAK} at floor=${curDynEdgeFloor}bp)`,
                )
              }
            } else {
              log(
                `[self-tune] wave sniped in ${fillSec.toFixed(0)}s (holding edge=${bTarget}bps, ${b} fast=${streak}/${EDGE_PROBE_STREAK}, floor=${curDynEdgeFloor}bp)`,
              )
            }
          } else {
            ks.edgeProbeFastStreak[b] = 0
            const defBase = bucketDefaultTarget(b)
            if (fillSec <= 15 && bTarget > Math.max(curDynEdgeFloor, defBase)) {
              const nextEdge = Math.max(curDynEdgeFloor, bTarget - 1)
              ks.edgeBucketTargetBps[b] = nextEdge
              ks.adaptiveEdgeBps = nextEdge
              ks.lastAutoAdjustReason = `edge-relax(${b}): ${bTarget}->${nextEdge}bp`
              log(`[auto-dial] wave sniped in ${fillSec.toFixed(0)}s! Relaxing elevated edge ${bTarget} → ${nextEdge}bps (floor=${curDynEdgeFloor}bp)`)
            } else {
              log(`[self-tune] wave sniped in ${fillSec.toFixed(0)}s (holding edge=${bTarget}bps, ${b} streak reset, floor=${curDynEdgeFloor}bp)`)
            }
          }
        } else if (spot < prevSpot && prevEquitySol > equitySol + 0.0005) {
          // External SELL into our above-NAV bid wall: log pre-sweep equity drop into outstandingBaitLamports
          const sellDropSol = prevEquitySol - equitySol
          if (sellDropSol < 0.25) {
            const dropLam = BigInt(Math.floor(sellDropSol * LAMPORTS_PER_SOL))
            ks.outstandingBaitLamports = (BigInt(ks.outstandingBaitLamports) + dropLam).toString()
            log(
              `[guard] external sell bid-wall protection: logged ${sellDropSol.toFixed(5)} SOL pre-sweep drop ` +
                `(recouping <=${EXTERNAL_DUMP_MAX_RECOUP_PCT}% of seller T22 tax, burning >=${100n - EXTERNAL_DUMP_MAX_RECOUP_PCT}%!)`,
            )
          }
        }

        if (handledWaveSnipe) {
          log(`[watch] WAVE SNIPED! spot=${spot.toFixed(6)} (${moveBps.toFixed(1)}bps) nav=${poolState.navSolPerToken.toFixed(6)}`)
          ks.lastExternalMoveMs = nowTick
        } else if (spot < prevSpot && moveBps >= 3.0) {
          isExternalDump = true
          ks.lastOrganicEventMs = nowTick
          ks.lastAutoAdjustReason = `organic-dump(-${moveBps.toFixed(1)}bp): turbo 10s`
          const reboundWaitMs = Math.min(20_000, MULETA_IDLE_MS)
          const reboundAnchor = nowTick - MULETA_IDLE_MS + reboundWaitMs
          log(`[watch] EXTERNAL SELL! spot=${spot.toFixed(6)} (-${moveBps.toFixed(1)}bps) nav=${poolState.navSolPerToken.toFixed(6)} → V-rebound + organic turbo!`)
          ks.lastExternalMoveMs = Math.min(ks.lastExternalMoveMs, reboundAnchor)
          ks.lastMuletaMs = Math.min(ks.lastMuletaMs, reboundAnchor)
        } else if (moveBps >= DUST_MOVE_FILTER_BPS) {
          ks.lastOrganicEventMs = nowTick
          ks.lastAutoAdjustReason = `organic-trade(${moveBps.toFixed(1)}bp): turbo 10s`
          log(`[watch] EXTERNAL TRADE! spot=${spot.toFixed(6)} (${moveBps.toFixed(1)}bps) nav=${poolState.navSolPerToken.toFixed(6)} → organic turbo!`)
          ks.lastExternalMoveMs = nowTick
        } else {
          log(`[watch] dust trade (${moveBps.toFixed(1)}bps) — sweeping burn, not stalling walk`)
        }
      }
      if (usdcPriceMoved) {
        ks.lastOrganicEventMs = nowTick
        ks.lastAutoAdjustReason = 'usdc-cross-arb: turbo 10s'
      }
      ks.lastSqrtPrice = sqrtStr

      const thresholds = computeArbThresholds({
        nav: poolState.navSolPerToken,
        t22Bps,
        orcaFeeHundredthsBp: wp.feeRate,
        solDepFee: poolState.solDepositFee,
        solWdFee: poolState.solWithdrawalFee,
      })

      // 0. Instant epoch-rollover crank (curEpoch + validator list + reserve + ALL 8 vault withholdings fetched in 1 batch!)
      const desiredFeeInfo = computeDesiredFeeWithMode(spot, poolState.navSolPerToken, t22Bps)
      const desiredFee = desiredFeeInfo.fee
      const primVaultWithheld = parseTokenBalanceAndWithheld(primToroVaultAcc?.data).withheld
      const usdcVaultWithheld = parseTokenBalanceAndWithheld(usdcToroVaultAcc?.data).withheld
      const directMap = new Map<string, { pubkey: PublicKey; withheld: bigint }>()
      const addDirect = (pk: PublicKey, w: bigint) => {
        if (w < 100_000n) return
        const k = pk.toBase58()
        const prev = directMap.get(k)
        if (!prev || w > prev.withheld) directMap.set(k, { pubkey: pk, withheld: w })
      }
      addDirect(primaryToroVaultPk, primVaultWithheld)
      if (usdcToroVaultPk) addDirect(usdcToroVaultPk, usdcVaultWithheld)
      addDirect(toroAta, toroSnap.withheld)
      const sideRigVaultKinds = new Map<string, 'usd_sol' | 'lst'>()
      let sideRigWithheldTotal = 0n
      for (let i = 0; i < sideRigVaults.length; i++) {
        const rv = sideRigVaults[i]
        const vk = rv.toroVault.toBase58()
        if (vk !== primaryToroVaultPk.toBase58()) {
          sideRigVaultKinds.set(vk, rv.kind)
        }
        const w = parseTokenBalanceAndWithheld(sideRigVaultAccs[i]?.data).withheld
        if (w >= SIDE_RIG_MIN_SWEEP_ATOMS) {
          addDirect(rv.toroVault, w)
          sideRigWithheldTotal += w
          ks.lastOrganicEventMs = nowTick
          ks.lastAutoAdjustReason = `side-rig-sweep(${rv.label}): turbo 10s`
          log(`[side-rig-vault] ${rv.label} (${rv.kind}) withheld=${(Number(w) / 1e9).toFixed(5)} toroSOL → instant LVR-first sweep + organic turbo!`)
        }
      }

      // Wave 10: Detect pending below-NAV reverse-arb snipes (or 45s timeout) BEFORE Step 1 burn-loop continue!
      checkPendingReverseWave(rigRefs, rigAccs, nowTick)

      // Compute & persist live Wave 9/10/12 autoDials every tick + log whenever any dial shifts!
      // Decouple calm-cruise band tightness (tight-max-L, 2.07x higher active L) from availSol >= 2.0
      // so wide-organic activates ONLY during genuine 5-min external organic momentum bursts!
      const cadence = computeCadenceState(nowTick, pos.liquidity, equitySol)
      const bandBounds = computeBandBounds(cadence.organicBurstActive, t22Bps)
      const effEdgeNow = computeTargetEdgeBps(pos.liquidity, nowTick)
      const trackedToroVaults = 1 + sideRigVaults.length
      const prevDials = ks.autoDials
      const nextDials: KeeperAutoDials = {
        effectiveIdleMs: cadence.effectiveIdleMs,
        edgeBps: effEdgeNow,
        edgeProbeBucket: curBucket,
        consecutiveFastSnipes: ks.edgeProbeFastStreak[curBucket] ?? 0,
        rollingDrainSolPerHr: +cadence.rollingDrainSolPerHr.toFixed(5),
        equity2hDeltaSol: cadence.equity2hDeltaSol,
        evThrottleActive: cadence.evThrottleActive,
        trackedToroVaults,
        estRunwayHours: cadence.estRunwayHours,
        organicTurboActive: cadence.organicTurboActive,
        bandMode: bandBounds.bandMode,
        reverseWavesSent: ks.reverseWavesSent,
        reverseWavesSniped: ks.reverseWavesSniped,
        burnRatioPct: Number(BURN_RATIO_PCT),
        recoupMode: 'split-60-burn-40-sol',
        feeMode: desiredFeeInfo.mode,
        lastAutoAdjustReason: ks.lastAutoAdjustReason || cadence.cadenceTag,
        updatedAt: new Date(nowTick).toISOString(),
      }
      if (
        !prevDials ||
        prevDials.effectiveIdleMs !== nextDials.effectiveIdleMs ||
        prevDials.edgeBps !== nextDials.edgeBps ||
        prevDials.edgeProbeBucket !== nextDials.edgeProbeBucket ||
        prevDials.organicTurboActive !== nextDials.organicTurboActive ||
        prevDials.evThrottleActive !== nextDials.evThrottleActive ||
        prevDials.trackedToroVaults !== nextDials.trackedToroVaults ||
        prevDials.bandMode !== nextDials.bandMode ||
        prevDials.feeMode !== nextDials.feeMode
      ) {
        log(
          `[auto-dial] idle=${nextDials.effectiveIdleMs / 1000}s(${cadence.cadenceTag},turbo=${nextDials.organicTurboActive},evThrot=${nextDials.evThrottleActive}) ` +
            `vaults=${nextDials.trackedToroVaults}/11 band=${nextDials.bandMode}[${bandBounds.bandLowMult}x,${bandBounds.bandHighMult}x] ` +
            `edge=${nextDials.edgeBps}bp(b=${nextDials.edgeProbeBucket},fast=${nextDials.consecutiveFastSnipes}/${EDGE_PROBE_STREAK},fl=${curDynEdgeFloor}) ` +
            `rev=${nextDials.reverseWavesSniped}/${nextDials.reverseWavesSent} ` +
            `drain=${nextDials.rollingDrainSolPerHr.toFixed(4)}SOL/h eq2h=${nextDials.equity2hDeltaSol >= 0 ? '+' : ''}${nextDials.equity2hDeltaSol.toFixed(4)}SOL runway=${nextDials.estRunwayHours}h ` +
            `fee=${nextDials.feeMode} recoup=${nextDials.recoupMode} | ${nextDials.lastAutoAdjustReason}`,
        )
      }
      ks.autoDials = nextDials
      saveKeeperState(ks)

      log(
        `[tick] spot=${spot.toFixed(5)} nav=${poolState.navSolPerToken.toFixed(5)} (${((spot / poolState.navSolPerToken - 1) * 100).toFixed(2)}%) ` +
          `tvl=${(Number(poolState.totalLamports) / 1e9).toFixed(2)} L=${(Number(pos.liquidity) / 1e9).toFixed(0)}B ` +
          `eq=${equitySol.toFixed(3)}SOL(2h=${cadence.equity2hDeltaSol >= 0 ? '+' : ''}${cadence.equity2hDeltaSol.toFixed(4)}) idle=${cadence.effectiveIdleMs / 1000}s(${cadence.cadenceTag}) vaults=${trackedToroVaults} band=${bandBounds.bandMode} edge=${effEdgeNow}bp(fl=${curDynEdgeFloor},${curBucket}:${nextDials.consecutiveFastSnipes}/${EDGE_PROBE_STREAK}) ` +
          `rev=${ks.reverseWavesSniped}/${ks.reverseWavesSent} fee=${(wp.feeRate / 10_000).toFixed(2)}% ticks=[${pos.tickLowerIndex}..${wp.tickCurrentIndex}..${pos.tickUpperIndex}] arb=[${thresholds.burnArbBreakEven.toFixed(4)},${thresholds.mintArbBreakEven.toFixed(4)}]`,
      )
      const directWithheld = Array.from(directMap.values())
      const periodicFullGpaDue = Date.now() - lastFullGpaBurnMs >= BURN_TICK_MS
      const isOrganicBuy = (priceMoved && spot > prevSpotRaw) || usdcPriceMoved
      const isPureOrganicBuy = priceMoved && spot > prevSpotRaw && !handledWaveSnipe && !ks.pendingWaveCheck
      const burnSnap = {
        poolState,
        curEpoch,
        withheldInMint,
        valPairs,
        reserveLamports,
        directWithheld,
        skipGpaIfCovered: !periodicFullGpaDue && !isOrganicBuy,
        toroSpendable: toroSnap.spendable,
        lpToroAtoms: solIsA ? posAmts.reqB : posAmts.reqA,
        nativeLamports,
        isPureOrganicBuy,
        isExternalDump,
        deferIdleForAutoDelegate: shouldAutoDelegateNow(poolState, parsedValidators, reserveLamports),
        sideRigVaultKinds,
      }
      const walletSnap = { nativeNow: nativeLamports, wsolWallet: wsolSnap, toroWallet: toroSnap, reserveLamports, curEpoch }
      if (Number(poolState.lastUpdateEpoch) < curEpoch) {
        log(`[epoch-crank] Epoch ${curEpoch} rolled (pool=${poolState.lastUpdateEpoch}) — sending standalone epoch:crank FIRST!`)
        await runEpochCrank(poolState, curEpoch, valPairs)
        await sleep(2000)
        continue
      }

      // 1. Atomic Burn-Loop + Side-Rig LVR Capture + Fee Snap FIRST (<4s instant sweep on snipes, sells, or ANY side-rig vault >= 0.0001 toroSOL!)
      if (
        priceMoved ||
        usdcPriceMoved ||
        periodicFullGpaDue ||
        sideRigWithheldTotal >= SIDE_RIG_MIN_SWEEP_ATOMS ||
        directWithheld.reduce((s, d) => s + d.withheld, 0n) >= MIN_CLAIM_ATOMS
      ) {
        if (usdcPriceMoved && !priceMoved) log(`[watch] USDC/toroSOL CROSS-ARB TRADE! Sweeping & burning T22 fees immediately!`)
        const burned = await runBurnLoop(false, wp.feeRate, desiredFee, burnSnap)
        if (burned) {
          await sleep(2000)
          continue // re-read fresh post-burn NAV & snapped fee before rebalance/reposition/muleta!
        }
      }

      // 2. Dynamic fee surf (only sends standalone tx if no burn-loop ran this tick!)
      await maybeSurfFee(wp, poolState.navSolPerToken, t22Bps)

      // 2b. Auto-delegate excess ReserveStake (>= 1.85 SOL, leaving >= 0.85 SOL liquid for deep 2T+ L) -> Holosol!
      if (await maybeAutoDelegateHolosol(poolState, parsedValidators, reserveLamports)) {
        await sleep(2000)
        continue
      }

      // 3. Zero-ping-pong ratio-aware rebalancer (uses atomic batch snapshot → ZERO extra RPCs!)
      if (await maybeRebalance(wp, pos, poolState, t22Bps, walletSnap)) {
        await sleep(2000)
        continue
      }

      // 3b. Dust / blown-band self-recovery (auto-heals L < 8B or width > 1200 ticks back into tight in-range L!)
      if (await maybeRecoverDustPosition(wp, pos, poolState.navSolPerToken, t22Bps, walletSnap)) {
        await sleep(2000)
        continue
      }

      // 4. Tight-range slider (skip to fresh read if mutated → ZERO Custom:6009!)
      if (await maybeReposition(wp, pos, poolState.navSolPerToken, t22Bps, walletSnap)) {
        await sleep(2000)
        continue
      }

      // 5. Self-tuning Muleta upward walk (t=0s in-tx live SwapV2 bot trigger + snapshot reuse!)
      muletaSkippedLowInventoryThisTick = false
      if (await maybeWaveMuleta(wp, pos, poolState.navSolPerToken, t22Bps, poolState, equitySol, walletSnap)) {
        flagshipSilentSinceMs = null
        await sleep(2500)
        continue
      }

      // 5a. v2.73 Tier-2 Silence Watchdog: if Flagship stays blocked (L < 8B, availSol < 0.01, ask < 0.04, or
      //     Muleta low-inventory skip) for >= 60s despite Tier 1A/1B, trim 9% of deepest Core SOL/toroSOL rig (0% split!)
      const wdDeployFloor = BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL))
      const wdFreeSol = nativeLamports > wdDeployFloor + 2_000_000n ? nativeLamports - wdDeployFloor - 2_000_000n : 0n
      const wdExSol = solIsA ? posAmts.reqA : posAmts.reqB
      const wdExToro = solIsA ? posAmts.reqB : posAmts.reqA
      const wdAvailSol = wdExSol + wsolSnap.spendable + wdFreeSol
      const flagshipBlockedThisTick =
        pos.liquidity < MIN_WAVE_LIQUIDITY ||
        wdAvailSol < MIN_WAVE_SOL_BID ||
        wdExToro + toroSnap.spendable < 40_000_000n ||
        muletaSkippedLowInventoryThisTick
      if (flagshipBlockedThisTick) {
        if (flagshipSilentSinceMs === null) flagshipSilentSinceMs = nowTick
        if (await maybeSilenceWatchdogCoreTrim(rigRefs, rigAccs, poolState.navSolPerToken, nativeLamports, nowTick)) {
          await sleep(2000)
          continue
        }
      } else {
        flagshipSilentSinceMs = null
      }

      // 5b. Wave 10 Bidirectional Below-NAV Reverse-Arb Wave on ENoKoKnK (2bp funnel — 0 rent, 0% T22 loss!)
      const lpTotalValSol = lpSol + lpToro * poolState.navSolPerToken
      const lpToroShare = lpTotalValSol > 0 ? (lpToro * poolState.navSolPerToken) / lpTotalValSol : 0
      if (
        await maybeSendReverseMuletaWave(
          rigRefs,
          rigAccs,
          poolState,
          t22Bps,
          lpToroShare,
          walletSnap,
          sideRigWithheldTotal,
        )
      ) {
        await sleep(2500)
        continue
      }

      // 6. Collect LP (331) + 25% Config Protocol Rake (12Nqk2jy) across ALL 8/8 toroSOL pools (outside snipe window!)
      if (!ks.pendingWaveCheck && Date.now() - ks.lastCollectMs >= COLLECT_TICK_MS) {
        await runCollectFees(wp, pos, poolState, toroSnap.spendable, reserveLamports)
        if (usdcWp && usdcPos) {
          await maybeCollectUsdcFees(usdcWp, usdcPos, solUsd, poolState.navSolPerToken, nativeLamports)
        }
      }
      if (!ks.pendingWaveCheck && Date.now() - lastSideRigCollectMs >= SIDE_RIG_COLLECT_TICK_MS) {
        await maybeCollectSideRigFees(rigRefs, rigAccs, poolState.navSolPerToken, solUsd, nativeLamports)
        lastSideRigCollectMs = Date.now()
      }

      // 6b. Config-wide protocol-fee sweep across all our WhirlpoolsConfigs (opt-in, detached, outside snipe window)
      if (!ks.pendingWaveCheck) maybeSpawnFeeSweep()

      // 6c. Wave 10 Universal Protocol Auto-Dials (T22, SP12tWFx LST fees, side-rig health, proto rake — every 10m outside snipe window)
      if (!ks.pendingWaveCheck && !ks.pendingRevWaveCheck && Date.now() - lastProtocolDialsMs >= PROTOCOL_DIALS_TICK_MS) {
        try {
          const pdState = await runUniversalProtocolDials({ conn, manager, orcaAuth, dryRun: DRY_RUN })
          log(
            `[protocol-dials] preset=${ACTIVE_AGGRO_PRESET} t22=${pdState.t22.currentActiveBps}bp->${pdState.t22.targetBps}bp(${pdState.t22.action}) ` +
              `lst=${pdState.lst.solDepositCurrentBps}/${pdState.lst.solWithdrawalCurrentBps}bp(${pdState.lst.action}) ` +
              `sideRigs=${pdState.sideRigs.checkedCount}(oor=${pdState.sideRigs.outOfRangeCount},plan=${pdState.sideRigs.recenterPlannedCount}) ` +
              `protoRake=${pdState.protoRake.updatesPlanned} planned=${pdState.summary.totalActionsPlanned} ` +
              `sim=${pdState.summary.totalTxsSimulated}(ok=${pdState.summary.allSimulationsPassed}) tx=${pdState.summary.totalTxsBroadcast}`,
          )
        } catch (err) {
          log(`[protocol-dials] error: ${(err as Error)?.message ?? err}`)
        } finally {
          lastProtocolDialsMs = Date.now()
        }
      }

      // 6d. Cross-Engine Batched (>= $1.10 USD) 1% Proceeds Split Flusher -> Fy61NW (every 5m, outside snipe window;
      //     zero dust micro-transfers, global lock + race-safe delta-subtraction, strictly keeps 331n >= SOL_DEPLOY_FLOOR!)
      if (
        !ks.pendingWaveCheck &&
        !ks.pendingRevWaveCheck &&
        Date.now() - lastProceedsSplitFlushMs >= PROCEEDS_SPLIT_FLUSH_TICK_MS
      ) {
        try {
          const flushRes = await flushCombinedProceedsSplits({
            conn,
            manager,
            floorSol: SOL_DEPLOY_FLOOR,
            dryRun: DRY_RUN,
            label: 'keeper:scheduled-combined-split-flush',
          })
          if (flushRes.action !== 'nothing_pending') {
            log(
              `[proceeds-split] 5m batch check: action=${flushRes.action} ` +
                `combinedPending=${(Number(flushRes.combinedPendingLamports) / 1e9).toFixed(6)} SOL ` +
                `min=${(Number(flushRes.minSendLamports) / 1e9).toFixed(6)} SOL ($${flushRes.minSendUsd.toFixed(2)} @ $${flushRes.solUsd.toFixed(2)}) | ${flushRes.reason}`,
            )
          }
        } catch (err) {
          log(`[proceeds-split] 5m batch flush error: ${(err as Error)?.message ?? err}`)
        } finally {
          lastProceedsSplitFlushMs = Date.now()
        }
      }

      // 7. Passive OOR auto-recenter for USDC/toroSOL cross-arb pool (0% churn while in range!)
      if (usdcWp && usdcPos && (await maybeRepositionUsdcPool(usdcWp, usdcPos, t22Bps))) {
        await sleep(2000)
        continue
      }
    } catch (e) {
      const msg = (e as Error)?.message ?? String(e)
      log(`[loop error] ${msg}`)
      if (/ENOTFOUND|ECONNRESET|ECONNREFUSED|429|timeout|fetch failed/i.test(msg)) {
        rotateRpc(msg.slice(0, 80))
      }
    }

    if (process.argv.includes('--once')) break
    // Fast 3s poll while waiting for bot snipe; smart wake sleep between waves (exact cooldown wake, zero overshoot!)
    let sleepMs = ks.pendingWaveCheck || ks.pendingRevWaveCheck ? 3_000 : FAST_TICK_MS
    if (!ks.pendingWaveCheck && MULETA_ENABLED) {
      const nowLoop = Date.now()
      const effIdle = ks.autoDials?.effectiveIdleMs ?? MULETA_IDLE_MS
      const nextReadyMs = Math.max(ks.lastExternalMoveMs + effIdle, ks.lastMuletaMs + effIdle)
      const remaining = nextReadyMs - nowLoop
      if (remaining > 0 && remaining < sleepMs) {
        sleepMs = Math.max(1_000, remaining + 150)
      }
    }
    await sleep(sleepMs)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
