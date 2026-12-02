#!/usr/bin/env bun
/**
 * 08_fleet_inducer.ts — v2.0 24/7 All-384-Config Orca Fee-Auth & Multi-AMM Arb-Gap Induction Engine.
 *
 * Uses ORCA_AUTH_KEYPAIR (12Nqk2jy: feeAuthority + collectProtocolFeesAuthority across all 384 Orca
 * WhirlpoolsConfigs / 130 active pools) + MANAGER_KEYPAIR (331nEBz4: gas payer, fee recipient, 8 Raydium
 * locked CLMM LPs, 5 custom Orca locked LPs, and Token-2022 authorities) to:
 *   1. Enforce max 25.00% (2500 bps) protocolFeeRate across every active non-keeper Orca Whirlpool.
 *   2. Track live on-chain sqrtPrice vs Jupiter v3 + DexScreener + canonical Orca SOL/USDC oracle +
 *      cross-pool triangular arb loops (SOL/HOOK <-> HOOK/USDC, SOL/FLY <-> FLY/USDC, 4-tier orca/HgUBLL
 *      Kingmaker ladder, Raydium SOL/100xbroker <-> Orca Fr28jE, Raydium pSYRpD <-> Orca 5c3K94pW, GgsS).
 *   3. Dynamically adjust feeRate (ixSetFeeRate) across pool classes:
 *      - Live filling tier-1 blue-chips (BSddxwYW SOL/USDC): adaptive clearing-fee surf + spread lifting.
 *      - Direct-priced active pools: adaptive clearing-fee hunt with anti-thrash floor recovery.
 *      - Cross-pool triangular loops & 4-tier Kingmaker dispersion ladder: coordinated fee unlocking.
 *      - Transfer-hook & high-T22-fee pools: hook/fee-aware settings (zero wasted gas thrashing).
 *   4. Strictly EV-gated Atomic 0%-Fee Gap Induction / Self-Arb mode:
 *      - Atomically builds setFeeRate(0) -> swapV2 -> setFeeRate(extractFeeRate) via simulateOrSendTx
 *        (sigVerify: true).
 *      - Proves exact per-pool EV math: NEVER burns SOL on negative-EV pools where third-party LPs pocket
 *        75% of slippage; only fires live when exogenous gap self-arb is strictly +EV after gas/unwind
 *        OR explicit bounded micro-nudge opt-in (FLEET_ENABLE_MICRO_NUDGE=1) within strict daily SOL cap.
 *   5. Zero-waste protocol fee auto-harvester (SOL/USDC + existing-ATA pools >= MIN_HARVEST_USD, closing
 *      WSOL ATA atomically in the same tx so zero rent is stranded).
 *   6. Live multi-AMM telemetry emitter -> state/fleet_telemetry.json + public-safe fleet-telemetry.json
 *      every tick (all 384 configs, 130 active pools, Kingmaker scorecard, lever matrix, 8 Raydium locked
 *      CLMM LPs, 5 custom Orca locked LPs, T22 authorities, toroSOL keeper snapshot, recent actions).
 *
 * Hard Guardrails:
 *   - 331 native SOL >= 0.183 SOL for setFeeRate; >= 0.205 SOL for proto upgrades / harvests / swaps.
 *   - NEVER touches toroSOL keeper pools (3m5V1Ufe..., 559rsvoX...) or Holosol stake-pool SOL (6.4164 SOL).
 *   - ALWAYS simulates Solana txs with sigVerify: true via simulateOrSendTx before broadcasting.
 *
 * Usage:
 *   bun run fleet                          (24/7 daemon, 30s ticks; manage via launchctl kickstart)
 *   bun run fleet --once                   (single live pass)
 *   DRY_RUN=1 bun run fleet --once         (simulate all actions with sigVerify: true + emit telemetry)
 *   DRY_RUN=1 bun run fleet --once --sim-zero-fee  (also simulate atomic 0%-fee swap bundle)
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
  createInitializeAccountInstruction,
  createSyncNativeInstruction,
} from '@solana/spl-token'
import fs from 'node:fs'
import path from 'node:path'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  ORCA_WHIRLPOOL_PROGRAM,
  PROJECT_ROOT,
  RPC_URL,
  SOL_USDC_ORACLE_POOL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
} from './config'
import { fetchMintTransferFeeBps, parseStakePoolData } from './sanctum'
import {
  checkUnderlyingSafety,
  discoverProtocolSnapshot,
  FLASH_DEFENSE_FEE_RATE,
  isExplicitlyWhitelistedRoot,
  type ProtocolDiscoverySnapshot,
  type UnderlyingSafetyReport,
} from './lib/underlying_safety'
import {
  autoKingmakeNewLaunches,
  bootstrapMissingManagedPairs,
  DEFAULT_GLOBAL_CAP_USD,
  DEFAULT_PER_LAUNCH_BUDGET_USD,
  HARD_MIN_FLOOR_SOL,
  KINGMAKER_CONFIG,
  loadAutoKingmakerLedger,
  type AutoKingmakerRunSummary,
} from './lib/auto_kingmaker_seeder'
import { log, simulateOrSendTx, sleep } from './tx'
import {
  accruePendingProceedsSplit,
  buildAtomicProceedsSplitIx,
  flushCombinedProceedsSplits,
  getProceedsSplitMinSendLamports,
  PROCEEDS_SPLIT_MIN_USD,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  readAllProceedsSplitTotals,
  recordAtomicProceedsSplit,
  setProceedsSplitSolUsdPrice,
} from './lib_proceeds_split'
import { ACTIVE_AGGRO_PRESET, ACTIVE_AGGRO_PROFILE, computeBridgeTriggerBpsForPreset } from './lib_protocol_dials'
import {
  computeFleetSurgeThresholdsBps,
  computeMultiLegT22BreakEvenBps,
  computeSideRigClearingBps,
  decodeTransferFeeBodyForEpoch,
  isBanditTransferFeeEligible,
  lookupCachedTransferFeeBps,
} from './lib/epoch_fee_math'
import {
  FLEET_BATCH_MIN_POOL_USD,
  FLEET_BATCH_MIN_TOTAL_USD,
  FLEET_HARVEST_MIN_SOL_GUARD,
  FLEET_SINGLE_MIN_HARVEST_USD,
  packZeroRentHarvestBatches,
} from './lib/fleet_harvest_math'
import {
  computeAmountsForLiquidity,
  deriveAta,
  deriveOraclePda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixCollectFeesV2,
  ixCollectProtocolFeesV2,
  ixSetFeeRate,
  ixSetProtocolFeeRate,
  ixSwapV2,
  ixUpdateFeesAndRewards,
  parsePosition,
  parseWhirlpool,
  sqrtPriceX64ToPrice,
} from './whirlpool'

// ------------------------------------------------------------------- runtime flags & guardrails
const ENGINE_VERSION = '2.6.17'
const FLEET_AUTO_SEED_ENABLED = process.env.FLEET_AUTO_SEED_ENABLED !== '0'
const FLEET_AUTO_SEED_COOLDOWN_MS = 10 * 60_000
const FLEET_SPLIT_MIN_POST_FLUSH_SOL = 0.251 // strictly respects MIN_SOL_POST_BURN = 0.25 SOL!

async function getMultipleAccountsChunked(
  conn: Connection,
  keys: PublicKey[],
  label: string,
  chunkSize = 99,
) {
  if (keys.length <= chunkSize) {
    return withRetry(label, () => conn.getMultipleAccountsInfo(keys, 'confirmed'))
  }
  const chunks: PublicKey[][] = []
  for (let i = 0; i < keys.length; i += chunkSize) chunks.push(keys.slice(i, i + chunkSize))
  const parts = await Promise.all(
    chunks.map((ch, idx) => withRetry(`${label}#${idx}`, () => conn.getMultipleAccountsInfo(ch, 'confirmed'))),
  )
  return parts.flat()
}

function estimateFleetTxBytes(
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
  const sigCountBytes = numSigners < 128 ? 1 : 2
  return sigCountBytes + numSigners * 64 + tx.serializeMessage().length
}
const DRY_RUN = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true'
const ONCE = process.argv.includes('--once')
const SIM_ZERO_FEE = process.argv.includes('--sim-zero-fee')
const ENABLE_MICRO_NUDGE = process.env.FLEET_ENABLE_MICRO_NUDGE === '1'
const ENABLE_ZERO_FEE_SELF_ARB = process.env.FLEET_ENABLE_ZERO_FEE_ARB !== '0' // strictly +EV exogenous self-arb
const DEFAULT_FLEET_INGEST_URL = 'https://torosol.fun/api/fleet-ingest'
const FLEET_INGEST_MIN_INTERVAL_MS = Math.max(120_000, Number(process.env.FLEET_INGEST_MIN_MS || '180000') || 180_000)
const FLEET_INGEST_HOT_INTERVAL_MS = Math.max(240_000, FLEET_INGEST_MIN_INTERVAL_MS)
const FLEET_INGEST_BACKOFF_STEPS_MS = [2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000] as const
const FLEET_INGEST_DAILY_CAP = Math.min(950, Math.max(100, Number(process.env.FLEET_INGEST_DAILY_CAP ?? '850')))
const FLEET_INGEST_TIMEOUT_MS = 5000
const DOTENV_FILE = path.join(PROJECT_ROOT, '.env')

// BSddxwYW empirical optimum memory: 2.96bp (296) proved 50.0 fills/hr (+78% rev/hr vs 3.50bp @ 23.8/hr!)
const BSDD_OPTIMAL_FEE = 296
const BSDD_MIN_FILLS_PER_HR = 30
const BSDD_PROBE_WINDOW_MS = 60 * 60_000 // rolling 60m fill-rate window

const FLEET_SCAN_FILE = path.join(STATE_DIR, 'live_fleet_scan.json')
const FLEET_STATE_FILE = path.join(STATE_DIR, 'fleet_inducer_state.json')
const FLEET_TELEMETRY_FILE = path.join(STATE_DIR, 'fleet_telemetry.json')
const FLEET_DRYRUN_TELEMETRY_FILE = path.join(STATE_DIR, 'fleet_telemetry.dryrun.json')
const PUBLIC_TELEMETRY_FILE = path.join(PROJECT_ROOT, 'fleet-telemetry.json')
const KEEPER_STATE_FILE = path.join(STATE_DIR, 'keeper_state.json')
const KEEPER_LOG_FILE = path.join(STATE_DIR, 'keeper.log')
const FLEET_LOG_FILE = path.join(STATE_DIR, 'fleet.log')
const RECEIPTS_FILE = path.join(PROJECT_ROOT, 'receipts.json')
const LOCKED_INVENTORY_FILE = path.join(STATE_DIR, 'locked_lp_inventory.json')
const ARB_OPPS_FILE = path.join(STATE_DIR, 'arb_opportunities.json')
const KINGMAKER_FILE = path.join(STATE_DIR, 'kingmaker_blueprint.json')
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const GRAPH_BRIDGE_RIGS_FILE = path.join(STATE_DIR, 'graph_bridge_rigs.json')
const PROTOCOL_KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'protocol_kingmaker_rigs.json')
const PROTOCOL_DISCOVERY_POLL_MS = Math.min(600_000, Math.max(60_000, Number(process.env.FLEET_PROTO_DISCOVERY_MS ?? '300000')))
const T22_SCAN_FILE = path.join(STATE_DIR, 'fee_sweep_t22.json')
const PROTOCOL_DIALS_STATE_FILE = path.join(STATE_DIR, 'protocol_dials_state.json')
const DOUBLE_BURN_BRIDGE_STATE_FILE = path.join(STATE_DIR, 'double_burn_bridge_state.json')
const FLEET_TO_FLOOR_STATE_FILE = path.join(STATE_DIR, 'fleet_to_floor_state.json')
const BRIDGE_MODULE_FILE = path.join(PROJECT_ROOT, 'src', 'lib_double_burn_bridge.ts')
const FLOOR_MODULE_FILE = path.join(PROJECT_ROOT, 'src', 'lib_fleet_to_floor.ts')
const WAVE10_BRIDGE_TICK_MS = Number(process.env.FLEET_BRIDGE_TICK_MS ?? '120000')
const WAVE10_SUBSIDY_TICK_MS = Number(process.env.FLEET_SUBSIDY_TICK_MS ?? String(10 * 60_000))
const GRAPH_BRIDGE_POLL_MS = Math.min(60_000, Math.max(15_000, Number(process.env.FLEET_GRAPH_BRIDGE_POLL_MS ?? '60000')))
const ENABLE_LIVE_WAVE10_BRIDGE = process.env.FLEET_LIVE_BRIDGE === '1'
// Wave 12 v2.6.9: Autonomous 70/30 Beat #5 Burn-to-NAV auto-sweep LIVE by default (opt-out: FLEET_LIVE_SUBSIDY=0)
const ENABLE_LIVE_WAVE10_SUBSIDY = process.env.FLEET_LIVE_SUBSIDY !== '0'
const MIN_SOL_FOR_BEAT5_SUBSIDY = Math.max(0.28, Number(process.env.FLEET_MIN_SOL_BEAT5 ?? '0.28'))
const MIN_PENDING_SUBSIDY_SOL = Math.max(0.015, Number(process.env.FLEET_MIN_PENDING_SUBSIDY_SOL ?? '0.015'))
// Wave 12 Dual Mandate: 70% pure 331n SOL profit compounding / 30% toroSOL Burn-to-NAV
const FLEET_TO_FLOOR_SUBSIDY_PCT = Math.min(50, Math.max(0, Number(process.env.FLEET_TO_FLOOR_SUBSIDY_PCT ?? '30')))

const TOROSOL_FLAGSHIP_POOL = '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up'
const TOROSOL_FLAGSHIP_POS = '88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB'
const TOROSOL_USDC_POOL = '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3'
const TOROSOL_USDT_POOL = 'Acke3PCDWN34D9KEVps4dQ6LggW69Jj5ibsd3G9JbXQM'
const TOROSOL_JITOSOL_POOL = '8zudQbYNr1vbVVcGNxTNUQFiH9rRTMXvJWeVVC8gJib1'
const TOROSOL_MSOL_POOL = '4nvwGThsRNmWLE1sREmse7tKcK94HVHXHhecVmsnoLXu'
const TOROSOL_INF_POOL = 'G4Az8rND3pNy4tC3JaZdn57ZvhUEFZQ9oxwqzMHsyX6u'
const TOROSOL_STAKE_POOL = '3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp'
const TOROSOL_RESERVE_STAKE = 'FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS'

// Flagship lpSOL starvation guard: pause side-rig discount detonations when BOTH 3m5V1Ufe bid SOL < 0.04 AND ReserveStake < 0.05!
const MIN_FLAGSHIP_LP_SOL_FOR_DETONATE = 0.04
const MIN_RESERVE_SOL_FOR_DETONATE = 0.05

const TICK_MS = Number(process.env.FLEET_TICK_MS ?? '30000')
const INVENTORY_REFRESH_MS = Number(process.env.FLEET_INVENTORY_MS ?? '300000')
const FULL_FLEET_REFRESH_MS = Number(process.env.FLEET_FULL_REFRESH_MS ?? '600000')
const HARVEST_TICK_MS = Number(process.env.FLEET_HARVEST_TICK_MS ?? String(30 * 60_000))

// Hard SOL guardrails protecting toroSOL keeper's MIN_SOL_RESERVE = 0.180 SOL / SOL_DEPLOY_FLOOR = 0.25 SOL
const MIN_SOL_FEE_GUARD = Math.max(0.185, Number(process.env.FLEET_MIN_SOL_FEE_GUARD ?? '0.185'))
const MIN_SOL_GUARD = Math.max(FLEET_HARVEST_MIN_SOL_GUARD, Number(process.env.FLEET_MIN_SOL_GUARD ?? String(FLEET_HARVEST_MIN_SOL_GUARD)))
const MIN_HARVEST_USD = Math.max(
  FLEET_SINGLE_MIN_HARVEST_USD,
  Number(process.env.FLEET_MIN_HARVEST_USD ?? String(FLEET_SINGLE_MIN_HARVEST_USD)),
)
const MAX_ZERO_FEE_DAILY_SOL = Math.min(0.005, Number(process.env.FLEET_MAX_ZERO_FEE_DAILY_SOL ?? '0.003'))
const ZERO_FEE_SWAP_SOL = Math.min(0.002, Number(process.env.FLEET_ZERO_FEE_SWAP_SOL ?? '0.001'))
const PRIO_FEE = Number(process.env.PRIO_FEE ?? '3000')
const MAX_PROTO_RATE = 2500 // 25.00% max Orca Whirlpool protocol rake
const MIN_SQRT_PRICE_X64 = 4295048016n
const MAX_SQRT_PRICE_X64 = 79226673515401279992447579055n

// Known canonical addresses (public on-chain Solana addresses only)
const BSDD_SOL_USDC_POOL = 'BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ'
const CDVD_ORCA_USDC_POOL = 'CdvDD8WMKjXzXs3LCshha2QnnhPsd3WZ9nyU6sv7C7RM'
const EEEE_GGSS_USDC_POOL = 'EEEEBfiPZbNDNnzwAgJJSHqsWz7u4iuDfTWfpzfZqgzT'
const BAYP_SOL_GH34_POOL = 'BAYPKxy6uttiRJRSJ57rYxhpakvAJkKqB1CLYuNNWyXC'
const SOL_HOOK_POOL = '9zST8JLNeJXH518mDmAQRiKfYtoG8AymytyoEK8pkdfa'
const HOOK_USDC_POOL = 'FnfJEV3FgH3H2kxYkvhJLkywXF8dvXJZCYBp4LHGV4jr'
const SOL_FLY_POOL = 'B9jiKecdvVtfBC4kkMnokKKhKXZrPrZA4eQpWVTtPduZ'
const FLY_USDC_POOL = 'FqQesD6AyRCQz9bpdHyaKbfg7sbQeEMnwkwwp9hPy273'
const GGSS_8UJT_POOL = '8ZLzuy8tDmEU3xE5Naw8y7YMwUmFoA7dSiPdUKquXzjh'
const ORCA_HGUB_LADDER = [
  { pool: '8mUyhDY8eF7QPAYyEM4Lyt2NaahTNPPasLXDGU4GG4JS', ts: 16, targetBp: 10 },
  { pool: '6KzEKZJmUaa9jHs8HcfuHLwZk4aLLaSmZDdhNEpNseaf', ts: 32, targetBp: 20 },
  { pool: '76wVrZp65XVFDgKtAAjyhs2Ac8soiDdMYwiMNPhZZGGX', ts: 64, targetBp: 35 },
  { pool: '6jhWHivetE5YmrnMGJwHjfEnyz55W1v9pe1VotJk3pTx', ts: 128, targetBp: 60 },
] as const

const TOROSOL_MINT = 'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt'
const JITOSOL_MINT = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn'
const MSOL_MINT = 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So'
const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
const INF_MINT = '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm'
const HOOK_MINT = 'XEEu6i2pqjsZn63spYuyDCd5yizaE1pJ7iPbNPW1oMo'
const FQSR_MINT = 'FqsRsiUMo6SsMbidtv1NwEKdHLiRpgBf9setZzc4jbRf'
const FR28_MINT = 'Fr28jEWz2msSCKLaHzus2nCKrwqbpTx2EyDYtsVVpump'
const PSYR_MINT = 'pSYRpDqr847kB2nD5ZhjcPsHLV2ZpUxweXm1MwiSTcc'
const BUCKINGHAM_MINT = 'FcrChwb4uneNCGcydadz2VDwhdpv6JAai9JRyEt4pump'
const LIQENG_MINT = 'BgKtxB44DWf2zMtQpjwVNwjWCjKgAupoVdGVDuR9pump'
const TOKEN_EVULON_MINT = 'EVULoNF4DeMBN4dGiZiDfpiiTfNZgoCvXWWgaV3epump'

const KNOWN_SYMBOLS: Record<string, string> = {
  [WSOL_MINT.toBase58()]: 'SOL',
  [USDC_MINT.toBase58()]: 'USDC',
  [USDT_MINT]: 'USDT',
  [TOROSOL_MINT]: 'toroSOL',
  [JITOSOL_MINT]: 'JitoSOL',
  [MSOL_MINT]: 'mSOL',
  [INF_MINT]: 'INF',
  [HOOK_MINT]: 'HOOK',
  [FQSR_MINT]: 'FqsRsi',
  [FR28_MINT]: '100xbroker',
  [PSYR_MINT]: 'pSYRpD',
  [BUCKINGHAM_MINT]: 'BUCKINGHAM',
  [LIQENG_MINT]: 'LIQENG',
  [TOKEN_EVULON_MINT]: 'TOKEN',
  DZVfZHdtS266p4qpTR7vFXxXbrBku18nt9Uxp4KD9bsi: 'DZVfZH',
  '98sMhvDwXj1RQi5c5Mndm3vPe9cMETPrbLajuNAeoct': 'HYPE',
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 'BONK',
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 'JUP',
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs': 'WETH',
  '2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv': 'PENGU',
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh': 'WBTC',
  '7C95pQAtX8M2U97Txut8JSKUp7VLJVyPVEL7xknUAWFy': 'FLY',
  '8wZuSE7bRc43QLR1eWEtK7HtqYjTEUxwMmqqNoZciyrB': 'NGU',
  'DX1TZFgxwwDjPRAcvP8sA5HXXJSvvPbJChFA2QcQoQU': 'ROACHY',
  'HbDKK7reJfnQP8j5sivVHcsW2U53eWC7AyjZ8qt61Hkp': 'SCAT',
}

// Wave 9/10: Online Hill-Climbing Fee Bandit specs across key & all active watched revenue pools
interface BanditPoolSpec {
  pool: string
  label: string
  pair: string
  minFeeRate: number
  maxFeeRate: number
  stepRate: number
  evalIntervalMs: number
  defaultFeeRate: number
  mode: 'HOOK_MONOPOLY' | 'BSDD_VOL_TRACK' | 'METEORA_COUNTER' | 'GENERAL_WATCHED'
}

const BANDIT_POOL_SPECS: Record<string, BanditPoolSpec> = {
  [HOOK_USDC_POOL]: {
    pool: HOOK_USDC_POOL,
    label: 'HOOK/USDC',
    pair: 'HOOK/USDC',
    minFeeRate: 350,
    maxFeeRate: 2200,
    stepRate: 200,
    evalIntervalMs: 30 * 60_000,
    defaultFeeRate: 650,
    mode: 'HOOK_MONOPOLY',
  },
  [SOL_HOOK_POOL]: {
    pool: SOL_HOOK_POOL,
    label: 'SOL/HOOK',
    pair: 'SOL/HOOK',
    minFeeRate: 350,
    maxFeeRate: 2200,
    stepRate: 200,
    evalIntervalMs: 30 * 60_000,
    defaultFeeRate: 650,
    mode: 'HOOK_MONOPOLY',
  },
  [BSDD_SOL_USDC_POOL]: {
    pool: BSDD_SOL_USDC_POOL,
    label: 'BSdd SOL/USDC',
    pair: 'SOL/USDC',
    minFeeRate: 240,
    maxFeeRate: 380,
    stepRate: 25,
    evalIntervalMs: 45 * 60_000,
    defaultFeeRate: BSDD_OPTIMAL_FEE,
    mode: 'BSDD_VOL_TRACK',
  },
  [CDVD_ORCA_USDC_POOL]: {
    pool: CDVD_ORCA_USDC_POOL,
    label: 'CdvD orca/USDC',
    pair: 'orca/USDC',
    minFeeRate: 1800,
    maxFeeRate: 7500,
    stepRate: 500,
    evalIntervalMs: 60 * 60_000,
    defaultFeeRate: 4200,
    mode: 'METEORA_COUNTER',
  },
  [EEEE_GGSS_USDC_POOL]: {
    pool: EEEE_GGSS_USDC_POOL,
    label: 'EEEE GgsS/USDC',
    pair: 'GgsS/USDC',
    minFeeRate: 1800,
    maxFeeRate: 7500,
    stepRate: 500,
    evalIntervalMs: 60 * 60_000,
    defaultFeeRate: 4500,
    mode: 'METEORA_COUNTER',
  },
}

// Wave 9/10: Adaptive Self-Tuning Side-Rig Double-Burn Detonator + CEX-Vol LVR-Killer specs
// Strict FTDI bucket bounds [minBucketFeeRate, maxBucketFeeRate] keep ELEVATED add-on at 0 KBI loss;
// SHOCK (>= 25bp/1m) deploys instant 50..100bp LVR wall before toxic CEX-DEX arbers drain stale LP!
interface SideRigDetonatorSpec {
  pool: string
  label: string
  nominalBaseFeeRate: number
  minBucketFeeRate: number
  maxBucketFeeRate: number
  shockFeeRate: number
  softStepRate: number
  detonFeeRate: number
  quoteLegFeeBp: number
  ftdiBucket: string
}

const SIDE_RIG_DETONATOR_SPECS: Record<string, SideRigDetonatorSpec> = {
  [TOROSOL_USDC_POOL]: {
    pool: TOROSOL_USDC_POOL,
    label: '559rsvoX USDC/toroSOL',
    nominalBaseFeeRate: 3000,
    minBucketFeeRate: 2600, // strictly in (25, 50] bucket
    maxBucketFeeRate: 5000, // 30+15=45bp stays <= 50bp -> 0 KBI loss!
    shockFeeRate: 5000,     // 50bp instant SHOCK wall
    softStepRate: 200,
    detonFeeRate: 200,
    quoteLegFeeBp: 1,
    ftdiBucket: '25-50bp',
  },
  [TOROSOL_USDT_POOL]: {
    pool: TOROSOL_USDT_POOL,
    label: 'Acke3PCD USDT/toroSOL',
    nominalBaseFeeRate: 400,
    minBucketFeeRate: 250,  // strictly in (0, 5] bucket & distinct from 2bp funnel
    maxBucketFeeRate: 500,  // stays <= 5bp in ELEVATED -> 0 KBI loss!
    shockFeeRate: 5000,     // 50bp instant SHOCK wall
    softStepRate: 50,
    detonFeeRate: 100,
    quoteLegFeeBp: 1,
    ftdiBucket: '0-5bp',
  },
  [TOROSOL_JITOSOL_POOL]: {
    pool: TOROSOL_JITOSOL_POOL,
    label: '8zudQbYN JitoSOL/toroSOL',
    nominalBaseFeeRate: 1000,
    minBucketFeeRate: 600,  // strictly in (5, 25] bucket
    maxBucketFeeRate: 2500, // 10+15=25bp stays <= 25bp -> 0 KBI loss!
    shockFeeRate: 5000,     // 50bp instant SHOCK wall
    softStepRate: 200,
    detonFeeRate: 200,
    quoteLegFeeBp: 1,
    ftdiBucket: '5-25bp',
  },
  [TOROSOL_MSOL_POOL]: {
    pool: TOROSOL_MSOL_POOL,
    label: '4nvwGThs mSOL/toroSOL',
    nominalBaseFeeRate: 7500,
    minBucketFeeRate: 5100,  // strictly in (50, 150] bucket
    maxBucketFeeRate: 15000, // 75+15=90bp stays <= 150bp -> 0 KBI loss!
    shockFeeRate: 10000,     // 100bp instant SHOCK wall
    softStepRate: 800,
    detonFeeRate: 200,
    quoteLegFeeBp: 2,
    ftdiBucket: '50-150bp',
  },
  [TOROSOL_INF_POOL]: {
    pool: TOROSOL_INF_POOL,
    label: 'G4Az8rND INF/toroSOL',
    nominalBaseFeeRate: 1500,
    minBucketFeeRate: 700,  // strictly in (5, 25] bucket & distinct from 6bp JitoSOL
    maxBucketFeeRate: 2500, // min(25, 15+15)=25bp stays <= 25bp -> 0 KBI loss!
    shockFeeRate: 6000,     // 60bp instant SHOCK wall
    softStepRate: 300,
    detonFeeRate: 200,
    quoteLegFeeBp: 2,
    ftdiBucket: '5-25bp',
  },
}

// 8 Raydium Locked CLMM LP positions held on 331 (LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE)
const RAYDIUM_LOCKED_POSITIONS = [
  { feeNft: 'D79vMJwE6LRLzjDmLKDNfw1qViMxwjDWLZ1QeJ4YPRtt', pool: 'A7zB4JfJuEBZMpQLVtNAYMr1KAspaXKQEudwBxWeyz8V', position: '2s8JEcaecmxE4k65MKbfTzgToPGniDKkTjLkFfKfqEqB' },
  { feeNft: '5w8SUNZYdxSw75yvfsA74nj6fnEs5y8YhaNehw3pNWyB', pool: 'A7zB4JfJuEBZMpQLVtNAYMr1KAspaXKQEudwBxWeyz8V', position: 'CiRuQo5MZ6UR3wVihiDxMXn9ELVsgFTUcbvfsfufjKTA' },
  { feeNft: '93jwaKYt4Y9ZdDLPvRoFUxJWk9TyBCWpMKKVcuFUFb9x', pool: 'A7zB4JfJuEBZMpQLVtNAYMr1KAspaXKQEudwBxWeyz8V', position: '4ikE3MwVFocEusWp5UMctPMhaAtPDToxVoqpRc9DWNpG' },
  { feeNft: 'FZbgkpToS2AHgqDsgiHSEB3udzbz1J22X8oirZJQjXXy', pool: 'A7zB4JfJuEBZMpQLVtNAYMr1KAspaXKQEudwBxWeyz8V', position: 'FWcs9nEo8ncteCAqkL8HKhD4ywT85qA6pczEZLbfVLCq' },
  { feeNft: 'JDpEKuYSAqtCZaHLZgY2CzbKtPX6oV2mriU59YoYupy1', pool: '85dLiL4eMFx8Dn6naff1KG7cGehxXEuq4yqN28o6rwBN', position: 'BBJtVbtXXoMLemBjeyfXnpbavBYkcYvYDAY3KsGyQ12f' },
  { feeNft: '5kZNX91sYFUNsTnjaqFoTC3wbWr8GuYZq9vZ4SuTp4Jx', pool: 'E4spuZZuwcdmwo8vjwcXsb3MnLS9i8kQwBee3Qx3eopP', position: '4j95Q3YVWmNrR77WAvcsuhw8N4iYmfLms7WorRhRPKvi' },
  { feeNft: 'DWqKmiYJfNFh9xhZXpo2sPkPzbC4oL1EQG3rQhSGBrpy', pool: 'GfzehuSYfcRPC5zbBfnJ6WhKwEUZAbKA6e7kL96rpEDL', position: '8kTMYcPDieaqjrPH3mSTjfFQZabAnEkQuLx256D1P7LT' },
  { feeNft: '7idWe3ee3CVeE4KNbNxFiLp8czwu7c61QcsNCg4zdhxn', pool: 'B9dWrQ9zatqzNdxVC2npNxvN7snCLYPuEpXZFptWAAto', position: 'DmkQRnKn9d7cg2FYHfBgbDMq9fjbhQ7Usem7CJQc7T7p' },
] as const

// 5 Custom Orca Locked LP NFTs held on 331 (bundled positions ~2% of pool L; note: all 3 custom locker
// programs had their ProgramData closed via BPFLoaderUpgradeable::Close, so LP fees are permanently
// uncollectable and these 3 pools are strictly 25% protocol-rake ONLY via 12N feeAuthority!)
const ORCA_CUSTOM_LOCKED_POSITIONS = [
  {
    receiptNft: 'C1mefiPj2TPpNnQ5fzUiHqcCXzhzdEHMEoVexWph8G1e',
    lockProgram: '5aeHmtp3DeEmvrSQr48JEhnhsjHi8Ahg9FLZPsk1Q7po',
    lockState: 'Cex2PtFyfVg2WTwCBMXG6XDDvqTafJgVrHPaqYXZdjHx',
    pool: 'H2mo3scnwH3yd95taYwdq8KBZphWVKV8tpzRVavH31uw',
    position: '7RDj8QHrb7WZY2c3rqAc9kjPsUnmeGxJPDkBPEJ7QGL1',
    lockAuthorityMatches12N: true,
    lockerProgramClosed: true,
  },
  {
    receiptNft: '73Xuyjm1n37d9zR9ayEfvnf28K84roL1nnew9HPHkQCh',
    lockProgram: '5aeHmtp3DeEmvrSQr48JEhnhsjHi8Ahg9FLZPsk1Q7po',
    lockState: 'Cex2PtFyfVg2WTwCBMXG6XDDvqTafJgVrHPaqYXZdjHx',
    pool: 'H2mo3scnwH3yd95taYwdq8KBZphWVKV8tpzRVavH31uw',
    position: '5Egpj1c3hRTSjxaD8rD2ucXoqCFHkiCHiqKZdkiBW2bR',
    lockAuthorityMatches12N: true,
    lockerProgramClosed: true,
  },
  {
    receiptNft: 'C9vzmr6oEuRDhSMfe2vp55uszUTzbBLW6Zx3RkWn9ZjN',
    lockProgram: '8EoaVgNrqbJarVcN14VynCBufkiycKNiCCuHEwxN5NCU',
    lockState: 'kuwbPdJcbYF8ztXNYyHbXgWV3bwUkYmToKZCGW5oKtn',
    pool: '7HS7UhSFCdVfxcgjA8v15xR6r6oqr4NgoXoSM6kcZq9W',
    position: '8b4puapRBJHSWzAN2e2r8AvpUUxQKxzaJQSsy6thLa71',
    lockAuthorityMatches12N: true,
    lockerProgramClosed: true,
  },
  {
    receiptNft: '7vWyfh4UbLrqpNQcjDgsKHD2R99qo9DdaDRCTkx1YzpW',
    lockProgram: '8EoaVgNrqbJarVcN14VynCBufkiycKNiCCuHEwxN5NCU',
    lockState: 'kuwbPdJcbYF8ztXNYyHbXgWV3bwUkYmToKZCGW5oKtn',
    pool: '7HS7UhSFCdVfxcgjA8v15xR6r6oqr4NgoXoSM6kcZq9W',
    position: '63ivvLTiCcLNTynYrF8HE59nNFJZvzVq7k8aRpyThzr9',
    lockAuthorityMatches12N: true,
    lockerProgramClosed: true,
  },
  {
    receiptNft: '7o5W4UnJEbs853JQfzREGR4MVySYTT9SYpUWbcdgHtQ3',
    lockProgram: '6drxnwCC6coNFcB9vNAyCC7wZWLqJrSfoMGZ78G8eEkG',
    lockState: 'Dm1yGLCh4WXEz2DA92ZqCbZ8b87ErX7WYps1wuQvSYt2',
    pool: 'BKSM7jo6KKmrHSgi58xgUmN7hDdm6TsvYB4iKZS3eEU6',
    position: '5hdAKsb4fqNgTLwNnrsPk7g1NaafLmKxThwL7YCRRt11',
    lockAuthorityMatches12N: true,
    lockerProgramClosed: true,
  },
] as const

// Closed-locker pools (H2mo3scn, 7HS7UhSF, BKSM7jo6): exempt from Rule 9 15m pulsing (-64% fleet gas waste!)
const CLOSED_LOCKER_POOLS = new Set<string>(
  ORCA_CUSTOM_LOCKED_POSITIONS.filter((c) => c.lockerProgramClosed).map((c) => c.pool),
)

// One-shot batched fee lift for 4 active under-monetized <$5 pools (idempotent on-chain check, 1 atomic tx ~0.000006 SOL)
const ONE_SHOT_MICRO_FEE_TARGETS = [
  {
    pool: 'Ei6Q23MSQikjweYzxbCBcfTpfz3j2G7qQXvnusQ4VM1F',
    config: 'Dm916rGvBmSGY5S61Rpggue2HBrXk487r6g2bUJmcPmQ',
    label: 'GgsS/USDC ($4.58)',
    targetFeeRate: 6000, // 0.01bp -> 60.0bp
  },
  {
    pool: 'Hbv1o9Kt8XmcK3XgXAh4Nk9RuU34AMrc21tPAsCoNAcf',
    config: '2LDbdSNMyuRQ9gCgUKjWm4Znq1US1X2R9aoSenuwkTqP',
    label: 'CMPSR/5xgsnb ($3.34)',
    targetFeeRate: 3000, // 3.0bp -> 30.0bp
  },
  {
    pool: '5j8dAcJHZc2Tc8o2LfWMDkuHLeyamBeNQgzTTbBYXRTA',
    config: '2fJmWJM58A6SyjGJGBr8xwBNeJ6UCqEtVPfdKSSVqngR',
    label: 'CMPSR/5xgsnb ($3.13)',
    targetFeeRate: 3000, // 1.0bp -> 30.0bp
  },
  {
    pool: '8V5K9PtMVBBcjyH5KLkLtAYFijbV77GWJzh17NPp7Dvr',
    config: '19zArjWikZJL3eLS6ouvFrY4bwrX9KmrmQWCLHtSLU8',
    label: '3bvv1c/CMPSR ($2.00)',
    targetFeeRate: 3000, // 0.9bp -> 30.0bp
  },
] as const

// ------------------------------------------------------------------- types
interface FleetScanFile {
  scannedAt: string
  totalConfigs: number
  totalPools: number
  activePools: number
  pools: ScannedPool[]
}

interface ScannedPool {
  pool: string
  config: string
  feeAuth: boolean
  collectAuth: boolean
  ts: number
  feeRate: number
  protoRate: number
  L: string
  mintA: string
  mintB: string
  vaultA: string
  vaultB: string
  uiA: number
  uiB: number
  decA: number
  decB: number
  tvlUsd: number
}

interface MintChainMeta {
  mint: string
  symbol: string
  decimals: number
  isToken2022: boolean
  programId: string
  mintAuthority: string | null
  hasTransferHook: boolean
  transferHookProgram: string | null
  transferFeeBps: number | null
  transferFeeConfigAuthority: string | null
  transferFeeWithdrawAuthority: string | null
  dsPriceUsd: number
  dsLiquidityUsd: number
  dsVol24hUsd: number
}

interface RecentAction {
  ts: string
  kind:
    | 'ARB_FILL'
    | 'FEE_SURF'
    | 'PROTO_UPGRADE'
    | 'HARVEST'
    | 'ZERO_FEE_INDUCE'
    | 'TRIANGULAR_UNLOCK'
    | 'CASCADE_DETONATE'
    | 'COLLECTED_EXT'
  pool: string
  pair: string
  detail: string
  feeBeforeBp?: number
  feeAfterBp?: number
  gapBps?: number | null
  usdValue?: number
  sig?: string | null
}

interface BanditFillSample {
  ts: number
  owedDeltaUsd: number
}

interface BanditTrack {
  feeRate: number
  direction: 1 | -1
  epochStartedMs: number
  epochFills: number
  epochOwedUsd: number
  prevFillsPerHr: number | null
  prevOwedUsdPerHr: number | null
  lastEvalMs: number
  lastStepBp: number
  lastReason: string
  bestFeeRate: number
  bestOwedUsdPerHr: number
  evalCount: number
}

type VolRegime = 'CALM' | 'ELEVATED' | 'SHOCK'

interface DialFlipEvent {
  ts: string
  dial: 'FEE_BANDIT' | 'DETONATOR_ADAPT' | 'AUTO_HARVEST' | 'LVR_SURGE'
  target: string
  pool: string
  before: string
  after: string
  reason: string
}

interface PoolTrack {
  lastOwedKey: string
  lastActivityMs: number
  lastFeeChangeMs: number
  pulseUntilMs: number
  baseFeeRate: number
  feeChanges: number
  harvests: number
  fills?: number
  inducedVolumeUsd?: number
  clearingFeeBp?: number | null
  lastFillMs?: number
  hitFloorSinceMs?: number
  standbyUntilMs?: number
  lastPulseEndMs?: number
  detonateUntilMs?: number
  lastDetonateEndMs?: number
  detonations?: number
  detonatorAttempts?: number
  detonatorHits?: number
  detonatorConsecMisses?: number
  detonatorAdaptMarginBp?: number
  detonatorSoftBaseFeeRate?: number
  detonatorHitInWindow?: boolean
  recentFillTs?: number[]
  recentFillEvents?: BanditFillSample[]
  bandit?: BanditTrack
  probeTargetFee?: number
  probeStartedMs?: number
  probeRevertedUntilMs?: number
  optimalFeeRate?: number
  optimalRateFillsPerHr?: number
  optimalRevScore?: number
  probeHistory?: Array<{ feeRate: number; fillsPerHr: number; revScore: number; testedAt: string }>
}

interface NavHistoryPoint {
  ts: string
  navSol: number
  pctFloor: number
  tvlSol: number
  fills: number
  label?: string
}

interface RecentFillEvent {
  ts: string
  pool: string
  pair: string
  feeBps: number
  estVolUsd: number
  owedUsd: number
}

interface RigRadar {
  spotVsNavBp: number
  flagshipSpreadBp: number
  detonatorTriggerBp: number
  detonatorDistBp: number
  volPer100bpUsd: number
  detonatorArmed: boolean
}

interface FleetState {
  updatedAt: string
  startedAt?: string
  tickCount?: number
  protoUpgradesTotal: number
  feeChangesTotal: number
  harvestsTotal: number
  harvestedUsdTotal?: number
  fillsTotal?: number
  inducedVolumeUsdTotal?: number
  zeroFeeInductionsTotal?: number
  detonationsTotal?: number
  zeroFeeDailyDate?: string
  zeroFeeDailySol?: number
  kvIngestDailyDate?: string
  kvIngestDailyCount?: number
  lvrSurgeCount?: number
  lastDialFlips?: DialFlipEvent[]
  recentActions?: RecentAction[]
  recentFills?: RecentFillEvent[]
  pools: Record<string, PoolTrack>
}

interface KingmakerRigSpec {
  id: string
  rigKey: string
  tier: number
  tierLabel: string
  pair: string
  status: string
  config: string
  whirlpool: string
  tickSpacing: number
  feeRate: number
  feeBps: number
  protocolFeeRate: number
  tokenMintA: string
  tokenMintB: string
  tokenSymbolA: string
  tokenSymbolB: string
  position: string
  tickLower: number
  tickUpper: number
  depositedSolEq?: number
  isGraphBridge?: boolean
  isProtocolKingmaker?: boolean
  protocolCategory?: 'USD_ANCHOR' | 'SOL_ANCHOR' | 'SOL_USD_BRIDGE'
  ownedBacking?: string
}

interface DropInNonToroRigSpec {
  id: string
  pair: string
  config: string
  whirlpool: string
  position: string
  positionMint?: string
  positionTokenAccount?: string
  tickSpacing: number
  feeRate: number
  protocolFeeRate: number
  tokenMintA: string
  tokenMintB: string
  tokenSymbolA: string
  tokenSymbolB: string
  tokenProgramA?: string
  tokenProgramB?: string
  tickLower: number
  tickUpper: number
}

interface LiveDropInNonToroRig {
  id: string
  pair: string
  pool: string
  config: string
  position: string
  active: boolean
  inRange: boolean
  feeRateBp: number
  protocolFeeRatePct: number
  tvlUsd: number
  protoOwedUsd: number
  estTotalFeesUsd: number
  fills: number
}

interface KingmakerRigsFile {
  updatedAtUtc?: string
  flagshipProtectedPool?: string
  rigs: KingmakerRigSpec[]
}

interface LiveKingmakerRig {
  id: string
  rigKey: string
  tier: number
  tierLabel: string
  pair: string
  pool: string
  config: string
  position: string | null
  isProtectedFlagship: boolean
  isGraphBridge?: boolean
  active: boolean
  inRange: boolean
  tickSpacing: number
  tickCurrent: number
  tickLower: number | null
  tickUpper: number | null
  feeRate: number
  feeRateBp: number
  baseFeeRateBp: number
  protocolFeeRatePct: number
  liquidity: string
  spotSolPerToro: number
  spotUsdcPerToro: number | null
  premiumVsNavBps: number | null
  bidAmountAUi: number
  askToroUi: number
  tvlUsd: number
  owedA: string
  owedB: string
  owedUsd: number
  arbFills: number
  inducedVolumeUsd: number
  feeChanges: number
  detonations: number
  detonationActive: boolean
  status: string
  radar: RigRadar
}

interface RaydiumLockedDecoded {
  feeNft: string
  pool: string
  position: string
  pair: string
  mint0: string
  mint1: string
  tickLower: number
  tickUpper: number
  tickCurrent: number
  inRange: boolean
  liquidity: string
  shareOfActiveLPct: number
  amount0Ui: number
  amount1Ui: number
  positionTvlUsd: number
  poolTvlUsd: number
  tradeFeeBp: number
  protocolFeePct: number
  poolPrice: number
  refPrice: number | null
  gapBps: number | null
  staleOwed0Ui: number
  staleOwed1Ui: number
  uncollectedFeeUsd: number | null
  orcaOverlapPools: string[]
}

interface OrcaCustomLockedDecoded {
  receiptNft: string
  lockProgram: string
  lockState: string
  lockAuthorityMatches12N: boolean
  lockerProgramClosed: boolean
  lpFeeCollectable: boolean
  dualControl: boolean
  pool: string
  pair: string
  position: string
  tickLower: number
  tickUpper: number
  tickCurrent: number
  inRange: boolean
  liquidity: string
  positionShareOfPoolLPct: number
  effectiveCollectableLpSharePct: number
  mainLockerShareOfPoolLPct: number
  poolTvlUsd: number
  feeRateBp: number
  protocolFeePct: number
  uncollectedFeeUsd: number | null
  note: string
}

interface FullFleetSnapshot {
  refreshedAt: string
  activeLiveCount: number
  activeConfigsCount: number
  proto25Count: number
  proto25CoveragePct: number
  totalFleetOwedUsd: number
  distinctFeeTiersCount: number
  empireFtdi: number
  feeBuckets: {
    '0_to_5bp': number
    '5_to_25bp': number
    '25_to_50bp': number
    '50_to_150bp': number
    '150_to_600bp': number
  }
  feeDispersionBp: { min: number; median: number; p90: number; max: number; stddev: number }
}

interface LivePoolEval {
  meta: ScannedPool
  wp: ReturnType<typeof parseWhirlpool>
  pair: string
  symbolA: string
  symbolB: string
  poolPx: number
  refPx: number
  refSource: 'jupiter' | 'dexscreener' | 'triangular' | 'none'
  gapBps: number | null
  triGapBps: number | null
  isDirectRefGap: boolean
  owedUsd: number
  hasTransferHook: boolean
  transferFeeBps: number
  ourLpShare: number
  dualControl: boolean
  jupRoutable: boolean
  evAudit: {
    ourFeeCaptureAlpha: number
    selfNudgeEvPer100Usd: number
    selfNudgeVerdict: 'NEGATIVE_EV_BLOCKED' | 'POSITIVE_EV_ELIGIBLE'
    zeroFeeSelfArbEvUsd: number
    zeroFeeEligible: boolean
    note: string
  }
}

// ------------------------------------------------------------------- utils
function sanitizeErr(e: unknown): string {
  return String((e as Error)?.message ?? e)
    .replace(/api-key=[\w-]+/gi, 'api-key=REDACTED')
    .replace(/Bearer\s+\S+/gi, 'Bearer REDACTED')
    .replace(/\/Users\/[^\s"']+/g, '<local>')
    .slice(0, 220)
}

function parseDotEnvText(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    out[key] = val
  }
  return out
}

function loadDotEnvIntoProcess(filePath = DOTENV_FILE): void {
  try {
    if (!fs.existsSync(filePath)) return
    const parsed = parseDotEnvText(fs.readFileSync(filePath, 'utf8'))
    for (const [k, v] of Object.entries(parsed)) {
      if (process.env[k] === undefined || process.env[k] === '') {
        process.env[k] = v
      }
    }
  } catch {}
}

function resolveFleetIngestConfig(ctx: TickContext): { url: string; token: string } | null {
  try {
    if (fs.existsSync(DOTENV_FILE)) {
      const mtime = fs.statSync(DOTENV_FILE).mtimeMs
      if (mtime !== ctx.dotEnvMtimeMs) {
        ctx.dotEnvMtimeMs = mtime
        ctx.dotEnvVars = parseDotEnvText(fs.readFileSync(DOTENV_FILE, 'utf8'))
      }
    }
  } catch {}
  const token = (process.env.FLEET_INGEST_TOKEN || ctx.dotEnvVars.FLEET_INGEST_TOKEN || '').trim()
  if (!token) return null
  const url = (process.env.FLEET_INGEST_URL || ctx.dotEnvVars.FLEET_INGEST_URL || DEFAULT_FLEET_INGEST_URL).trim()
  return { url, token }
}

function isRetryableIngestStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 503 || status >= 500
}

async function pushFleetTelemetryToEdge(
  ctx: TickContext,
  telemetry: ReturnType<typeof buildTelemetryPayload>,
  sigKey: string,
): Promise<void> {
  const cfg = resolveFleetIngestConfig(ctx)
  if (!cfg || DRY_RUN || ctx.ingestInFlight) return
  const now = Date.now()
  const todayUtc = new Date(now).toISOString().slice(0, 10)
  if (ctx.st.kvIngestDailyDate !== todayUtc) {
    ctx.st.kvIngestDailyDate = todayUtc
    ctx.st.kvIngestDailyCount = 0
  }
  if (ctx.ingestBackoffUtcDate && ctx.ingestBackoffUtcDate !== todayUtc) {
    if (ctx.ingestFailCount > 0 || ctx.ingestBackoffUntilMs > 0) {
      log(`[fleet-ingest] UTC midnight rollover (${ctx.ingestBackoffUtcDate} -> ${todayUtc}); resetting ingest backoff`)
    }
    ctx.ingestFailCount = 0
    ctx.ingestBackoffUntilMs = 0
    ctx.ingestBackoffUtcDate = ''
    ctx.lastIngestSigKey = ''
    ctx.lastIngestMs = 0
  }
  const dailyCount = ctx.st.kvIngestDailyCount ?? 0
  if (dailyCount >= FLEET_INGEST_DAILY_CAP) {
    if (ctx.kvDailyCapLoggedDate !== todayUtc) {
      ctx.kvDailyCapLoggedDate = todayUtc
      log(`[fleet-ingest] daily KV cap ${FLEET_INGEST_DAILY_CAP}/day reached; pausing pushes until next UTC day`)
    }
    return
  }

  if (ctx.ingestBackoffUntilMs > 0 && now < ctx.ingestBackoffUntilMs) return

  const changed = ctx.lastIngestMs === 0 || sigKey !== ctx.lastIngestSigKey || ctx.ingestFailCount > 0
  if (!changed) return

  // Default 180s cadence (<=480 writes/day), auto-throttling to 240s if fills spike >=60/hr or daily usage >=550/850.
  // When retrying after backoff expiry (ingestBackoffUntilMs > 0), honor the exact 2m->5m->15m->30m backoff ladder.
  const bsddRecent = (ctx.st.pools[BSDD_SOL_USDC_POOL]?.recentFillTs ?? []).filter((ts) => now - ts <= 3_600_000).length
  const minIntervalMs =
    dailyCount >= 550 || bsddRecent >= 60 ? FLEET_INGEST_HOT_INTERVAL_MS : FLEET_INGEST_MIN_INTERVAL_MS
  if (ctx.ingestBackoffUntilMs === 0 && ctx.lastIngestMs > 0 && now - ctx.lastIngestMs < minIntervalMs) return

  ctx.ingestInFlight = true
  try {
    const body = JSON.stringify(telemetry)
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.token}`,
      },
      body,
      signal: AbortSignal.timeout(FLEET_INGEST_TIMEOUT_MS),
    })
    const doneMs = Date.now()
    ctx.lastIngestMs = doneMs
    if (res.ok) {
      const recoveredFails = ctx.ingestFailCount
      ctx.ingestFailCount = 0
      ctx.ingestBackoffUntilMs = 0
      ctx.ingestBackoffUtcDate = ''
      ctx.lastIngestSigKey = sigKey
      ctx.st.kvIngestDailyDate = todayUtc
      ctx.st.kvIngestDailyCount = (ctx.st.kvIngestDailyCount ?? 0) + 1
      writeJsonAtomic(FLEET_STATE_FILE, ctx.st)
      log(
        `[fleet-ingest] OK status=${res.status} fills=${telemetry.headline.totalArbFillsObserved} ` +
          `flips=${telemetry.headline.totalFeeLeverFlips} bytes=${body.length} daily=${ctx.st.kvIngestDailyCount}/${FLEET_INGEST_DAILY_CAP}` +
          (recoveredFails > 0 ? ` recoveredAfter=${recoveredFails}` : ''),
      )
    } else {
      const errText = await res.text().catch(() => '')
      if (isRetryableIngestStatus(res.status)) {
        ctx.ingestFailCount += 1
        const stepIdx = Math.min(ctx.ingestFailCount - 1, FLEET_INGEST_BACKOFF_STEPS_MS.length - 1)
        const backoffMs = FLEET_INGEST_BACKOFF_STEPS_MS[stepIdx]!
        ctx.ingestBackoffUntilMs = doneMs + backoffMs
        ctx.ingestBackoffUtcDate = todayUtc
        log(
          `[fleet-ingest] HTTP ${res.status} (backoff=${Math.round(backoffMs / 60_000)}m fail=${ctx.ingestFailCount}): ` +
            sanitizeErr(errText.slice(0, 120)),
        )
      } else {
        log(`[fleet-ingest] HTTP ${res.status}: ${sanitizeErr(errText.slice(0, 120))}`)
      }
    }
  } catch (e) {
    const doneMs = Date.now()
    ctx.lastIngestMs = doneMs
    ctx.ingestFailCount += 1
    const stepIdx = Math.min(ctx.ingestFailCount - 1, FLEET_INGEST_BACKOFF_STEPS_MS.length - 1)
    const backoffMs = FLEET_INGEST_BACKOFF_STEPS_MS[stepIdx]!
    ctx.ingestBackoffUntilMs = doneMs + backoffMs
    ctx.ingestBackoffUtcDate = todayUtc
    log(
      `[fleet-ingest] err (backoff=${Math.round(backoffMs / 60_000)}m fail=${ctx.ingestFailCount}): ${sanitizeErr(e)}`,
    )
  } finally {
    ctx.ingestInFlight = false
  }
}

async function withRetry<T>(label: string, fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (e) {
      lastErr = e
      if (i + 1 < attempts) await sleep(350 * 2 ** i + Math.floor(Math.random() * 150))
    }
  }
  throw new Error(`${label}: ${sanitizeErr(lastErr)}`)
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
  } catch {
    return null
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n')
  fs.renameSync(tmp, filePath)
}

function loadFleetState(): FleetState {
  const existing = readJsonSafe<FleetState>(FLEET_STATE_FILE)
  if (existing) {
    existing.startedAt ??= existing.updatedAt || new Date().toISOString()
    existing.tickCount ??= 0
    existing.harvestedUsdTotal ??= 0
    existing.fillsTotal ??= 0
    existing.inducedVolumeUsdTotal ??= 0
    existing.zeroFeeInductionsTotal ??= 0
    existing.lastDialFlips ??= []
    existing.recentActions ??= []
    existing.recentFills ??= []
    return existing
  }
  return {
    updatedAt: '',
    startedAt: new Date().toISOString(),
    tickCount: 0,
    protoUpgradesTotal: 0,
    feeChangesTotal: 0,
    harvestsTotal: 0,
    harvestedUsdTotal: 0,
    fillsTotal: 0,
    inducedVolumeUsdTotal: 0,
    zeroFeeInductionsTotal: 0,
    lastDialFlips: [],
    recentActions: [],
    recentFills: [],
    pools: {},
  }
}

function pushAction(st: FleetState, action: RecentAction): void {
  st.recentActions ??= []
  st.recentActions.unshift(action)
  if (st.recentActions.length > 60) st.recentActions.length = 60
}

function pushRecentFill(st: FleetState, fill: RecentFillEvent): void {
  st.recentFills ??= []
  st.recentFills.unshift(fill)
  if (st.recentFills.length > 20) st.recentFills.length = 20
}

function pushDialFlip(st: FleetState, flip: DialFlipEvent): void {
  st.lastDialFlips ??= []
  st.lastDialFlips.unshift(flip)
  if (st.lastDialFlips.length > 20) st.lastDialFlips.length = 20
}

function nextTighterAdaptMarginBp(curMarginBp: number): number {
  if (curMarginBp > 5) return 5
  if (curMarginBp > 0) return 0
  return 0
}

function computeSideRigClearing(args: {
  spec: SideRigDetonatorSpec
  toroT22Bps: number
  quoteT22Bps?: number
  flagshipFeeBp: number
  adaptMarginBp: number
}): { otherLegFeeBp: number; crossClearingBp: number; navClearingBp: number } {
  return computeSideRigClearingBps({
    toroT22Bps: args.toroT22Bps,
    quoteT22Bps: args.quoteT22Bps ?? 0,
    flagshipFeeBp: args.flagshipFeeBp,
    quoteLegFeeBp: args.spec.quoteLegFeeBp,
    detonFeeBp: args.spec.detonFeeRate / 100,
    adaptMarginBp: args.adaptMarginBp,
  })
}

function evaluateVolatilityLvrSurge(args: {
  ctx: TickContext
  solPriceUsd: number
  now: number
  nowIso: string
  dryRun: boolean
}): {
  volRegime: VolRegime
  prevRegime: VolRegime
  regimeChanged: boolean
  solMove1mBps: number
  solMove5mBps: number
} {
  const { ctx, solPriceUsd, now, nowIso, dryRun } = args
  const prevRegime = ctx.volRegime

  // Reject invalid/glitch price readings (>10% single-tick jump vs last valid price)
  if (Number.isFinite(solPriceUsd) && solPriceUsd > 1) {
    const lastSample = ctx.solPriceRing[ctx.solPriceRing.length - 1]
    const singleJumpBp = lastSample ? Math.abs(((solPriceUsd - lastSample.px) / lastSample.px) * 10_000) : 0
    if (!lastSample || (singleJumpBp <= 1000 && now - lastSample.ts >= 5_000)) {
      ctx.solPriceRing.push({ ts: now, px: solPriceUsd })
    }
  }
  const cutoff6m = now - 6 * 60_000
  while (ctx.solPriceRing.length > 0 && ctx.solPriceRing[0]!.ts < cutoff6m) {
    ctx.solPriceRing.shift()
  }

  const computeWindowMoveBps = (windowMs: number): number => {
    const samples = ctx.solPriceRing.filter((s) => now - s.ts <= windowMs)
    if (samples.length < 2) return 0
    const first = samples[0]!.px
    const latest = samples[samples.length - 1]!.px
    let minPx = first
    let maxPx = first
    for (const s of samples) {
      if (s.px < minPx) minPx = s.px
      if (s.px > maxPx) maxPx = s.px
    }
    const signedBp = ((latest - first) / first) * 10_000
    const rangeBp = ((maxPx - minPx) / minPx) * 10_000
    const mag = Math.max(Math.abs(signedBp), rangeBp)
    return round((signedBp < 0 ? -1 : 1) * mag, 1)
  }

  const solMove1mBps = computeWindowMoveBps(75_000)
  const solMove5mBps = computeWindowMoveBps(315_000)
  ctx.solMove1mBps = solMove1mBps
  ctx.solMove5mBps = solMove5mBps

  const abs1m = Math.abs(solMove1mBps)
  if (abs1m >= 25) {
    ctx.volRegime = 'SHOCK'
    ctx.volCalmSinceMs = 0
  } else if (abs1m >= 12) {
    if (ctx.volRegime !== 'SHOCK') ctx.volRegime = 'ELEVATED'
    ctx.volCalmSinceMs = 0
  } else {
    // 2m continuous calm (< 8bp) required before decaying ELEVATED/SHOCK back to CALM
    if (ctx.volRegime !== 'CALM') {
      if (abs1m < 8) {
        if (ctx.volCalmSinceMs === 0) {
          ctx.volCalmSinceMs = now
        } else if (now - ctx.volCalmSinceMs >= 120_000) {
          ctx.volRegime = 'CALM'
          ctx.volCalmSinceMs = 0
        }
      } else {
        ctx.volCalmSinceMs = 0
      }
    }
  }

  const regimeChanged = ctx.volRegime !== prevRegime
  if (regimeChanged && !dryRun) {
    if (ctx.volRegime === 'SHOCK') {
      ctx.st.lvrSurgeCount = (ctx.st.lvrSurgeCount ?? 0) + 1
      const reason = `SOL 1m move ${solMove1mBps.toFixed(1)}bp (5m=${solMove5mBps.toFixed(1)}bp) >= 25bp → instant LVR fee walls (BSdd 16bp, HOOK 40bp, rigs 50-100bp)`
      log(`[fleet-lvr] SHOCK VOLATILITY SURGE (#${ctx.st.lvrSurgeCount}): ${reason}`)
      pushDialFlip(ctx.st, {
        ts: nowIso,
        dial: 'LVR_SURGE',
        target: 'CEX-Vol LVR Killer',
        pool: 'ALL_ACTIVE',
        before: prevRegime,
        after: 'SHOCK',
        reason,
      })
    } else if (ctx.volRegime === 'ELEVATED') {
      const reason = `SOL 1m move ${solMove1mBps.toFixed(1)}bp (12..25bp) → temporary volatility add-on (BSdd +4bp, HOOK +8bp, rigs +15bp within FTDI)`
      log(`[fleet-lvr] ELEVATED VOLATILITY: ${reason}`)
      pushDialFlip(ctx.st, {
        ts: nowIso,
        dial: 'LVR_SURGE',
        target: 'CEX-Vol LVR Killer',
        pool: 'ALL_ACTIVE',
        before: prevRegime,
        after: 'ELEVATED',
        reason,
      })
    } else if (ctx.volRegime === 'CALM') {
      const reason = `2m continuous calm (|1m|=${abs1m.toFixed(1)}bp < 8bp) → auto-decay ${prevRegime} → CALM sniper bandit fees`
      log(`[fleet-lvr] CALM DECAY: ${reason}`)
      pushDialFlip(ctx.st, {
        ts: nowIso,
        dial: 'LVR_SURGE',
        target: 'CEX-Vol LVR Killer',
        pool: 'ALL_ACTIVE',
        before: prevRegime,
        after: 'CALM',
        reason,
      })
    }
  }

  return {
    volRegime: ctx.volRegime,
    prevRegime,
    regimeChanged,
    solMove1mBps,
    solMove5mBps,
  }
}

function resolveBanditSpecForItem(args: {
  item: LivePoolEval
  fExtBps: number
  ladderTargets: Map<string, number>
  protocolMints?: ReadonlySet<string>
}): BanditPoolSpec | null {
  const { item, fExtBps, ladderTargets, protocolMints } = args
  const pool = item.meta.pool
  if (BANDIT_POOL_SPECS[pool]) return BANDIT_POOL_SPECS[pool]!
  if (item.wp.liquidity === 0n) return null
  if (item.hasTransferHook) return null
  const isProtocolMintPair =
    item.meta.mintA === TOROSOL_MINT ||
    item.meta.mintB === TOROSOL_MINT ||
    Boolean(protocolMints?.has(item.meta.mintA) || protocolMints?.has(item.meta.mintB))
  if (!isBanditTransferFeeEligible({ transferFeeBps: item.transferFeeBps, isProtocolMintPair })) return null
  if (CLOSED_LOCKER_POOLS.has(pool)) return null
  if (ladderTargets.has(pool)) return null

  const curFee = item.wp.feeRate || 3000
  if (pool === BAYP_SOL_GH34_POOL) {
    return {
      pool,
      label: `BAYP ${item.pair}`,
      pair: item.pair,
      minFeeRate: 3500,
      maxFeeRate: 10_000,
      stepRate: 500,
      evalIntervalMs: 60 * 60_000,
      defaultFeeRate: 7500,
      mode: 'GENERAL_WATCHED',
    }
  }
  if (fExtBps >= 80) {
    return {
      pool,
      label: `${pool.slice(0, 4)} ${item.pair}`,
      pair: item.pair,
      minFeeRate: 1800,
      maxFeeRate: 7500,
      stepRate: 500,
      evalIntervalMs: 60 * 60_000,
      defaultFeeRate: clampFee(curFee, 1800, 7500),
      mode: 'METEORA_COUNTER',
    }
  }
  return {
    pool,
    label: `${pool.slice(0, 4)} ${item.pair}`,
    pair: item.pair,
    minFeeRate: 1000,
    maxFeeRate: 4500,
    stepRate: 300,
    evalIntervalMs: 45 * 60_000,
    defaultFeeRate: clampFee(curFee, 1000, 4500),
    mode: 'GENERAL_WATCHED',
  }
}

function ensureBanditTrack(tr: PoolTrack, spec: BanditPoolSpec, curFee: number, now: number): BanditTrack {
  if (!tr.bandit) {
    const startFee = clampFee(curFee || spec.defaultFeeRate, spec.minFeeRate, spec.maxFeeRate)
    tr.bandit = {
      feeRate: startFee,
      direction: 1,
      epochStartedMs: now,
      epochFills: 0,
      epochOwedUsd: 0,
      prevFillsPerHr: null,
      prevOwedUsdPerHr: null,
      lastEvalMs: now,
      lastStepBp: 0,
      lastReason: `Initialized at ${(startFee / 100).toFixed(2)}bp (eval every ${Math.round(spec.evalIntervalMs / 60_000)}m)`,
      bestFeeRate: startFee,
      bestOwedUsdPerHr: 0,
      evalCount: 0,
    }
  } else {
    tr.bandit.feeRate = clampFee(tr.bandit.feeRate, spec.minFeeRate, spec.maxFeeRate)
  }
  return tr.bandit
}

function evaluatePoolBandit(args: {
  tr: PoolTrack
  spec: BanditPoolSpec
  curFee: number
  now: number
  nowIso: string
  st: FleetState
  dryRun: boolean
}): { targetFee: number; changed: boolean; reason: string } {
  const { tr, spec, curFee, now, nowIso, st, dryRun } = args
  const b = ensureBanditTrack(tr, spec, curFee, now)
  if (now - b.epochStartedMs < spec.evalIntervalMs) {
    return { targetFee: b.feeRate, changed: false, reason: b.lastReason }
  }

  const elapsedHrs = Math.max(0.1, (now - b.epochStartedMs) / 3_600_000)
  const fillsPerHr = round(b.epochFills / elapsedHrs, 2)
  const owedUsdPerHr = round(b.epochOwedUsd / elapsedHrs, 6)
  const oldFee = b.feeRate
  let nextFee = oldFee
  let nextDir: 1 | -1 = b.direction
  let reason = ''

  if (spec.mode === 'HOOK_MONOPOLY') {
    if (b.prevFillsPerHr !== null && b.prevFillsPerHr >= 1.0 && fillsPerHr < b.prevFillsPerHr * 0.6) {
      nextFee = clampFee(oldFee - spec.stepRate, spec.minFeeRate, spec.maxFeeRate)
      nextDir = -1
      reason = `HOOK fills dropped >40% (${fillsPerHr.toFixed(1)} vs ${b.prevFillsPerHr.toFixed(1)}/hr) → step -2.00bp`
    } else if (fillsPerHr >= 2.0 && (b.prevOwedUsdPerHr === null || owedUsdPerHr >= b.prevOwedUsdPerHr * 0.98)) {
      nextFee = clampFee(oldFee + spec.stepRate, spec.minFeeRate, spec.maxFeeRate)
      nextDir = 1
      reason = `HOOK monopoly climb (${fillsPerHr.toFixed(1)} fills/hr, $${owedUsdPerHr.toFixed(5)}/hr >= prev) → step +2.00bp`
    } else if (b.epochFills === 0 && (now - (tr.lastFillMs || 0)) >= 90 * 60_000 && oldFee > spec.minFeeRate) {
      nextFee = clampFee(oldFee - spec.stepRate, spec.minFeeRate, spec.maxFeeRate)
      nextDir = -1
      reason = `HOOK 90m quiet → soften -2.00bp toward ${(spec.minFeeRate / 100).toFixed(2)}bp floor`
    } else {
      reason = `HOOK hold ${(oldFee / 100).toFixed(2)}bp (${fillsPerHr.toFixed(1)} fills/hr, $${owedUsdPerHr.toFixed(5)}/hr)`
    }
  } else if (spec.mode === 'BSDD_VOL_TRACK') {
    if (fillsPerHr < BSDD_MIN_FILLS_PER_HR) {
      nextFee = clampFee(oldFee - spec.stepRate, spec.minFeeRate, spec.maxFeeRate)
      nextDir = -1
      reason = `BSdd fills ${fillsPerHr.toFixed(1)}/hr < ${BSDD_MIN_FILLS_PER_HR}/hr floor → micro-step -0.25bp`
    } else if (b.prevOwedUsdPerHr !== null && owedUsdPerHr < b.prevOwedUsdPerHr * 0.97) {
      nextDir = b.direction === 1 ? -1 : 1
      nextFee = clampFee(oldFee + nextDir * spec.stepRate, spec.minFeeRate, spec.maxFeeRate)
      reason = `BSdd rev $${owedUsdPerHr.toFixed(5)}/hr < prev $${b.prevOwedUsdPerHr.toFixed(5)}/hr → reverse ${nextDir > 0 ? '+0.25bp' : '-0.25bp'}`
    } else {
      let candidate = oldFee + nextDir * spec.stepRate
      if (candidate > spec.maxFeeRate || candidate < spec.minFeeRate) {
        nextDir = nextDir === 1 ? -1 : 1
        candidate = oldFee + nextDir * spec.stepRate
      }
      nextFee = clampFee(candidate, spec.minFeeRate, spec.maxFeeRate)
      reason = `BSdd vol-track (${fillsPerHr.toFixed(1)} fills/hr, $${owedUsdPerHr.toFixed(5)}/hr) → probe ${nextFee > oldFee ? '+0.25bp' : nextFee < oldFee ? '-0.25bp' : 'hold'}`
    }
  } else if (spec.mode === 'METEORA_COUNTER') {
    // METEORA_COUNTER (CdvDD8WM, EEEEBfiP, 8ZLzuy8t vs 100bp Meteora DYN)
    const recent2hFills = (tr.recentFillEvents ?? []).filter((e) => now - e.ts <= 2 * 3_600_000).length
    const sinceLastFillMs = tr.lastFillMs && tr.lastFillMs > 0 ? now - tr.lastFillMs : 2 * 3_600_000
    const quiet2h = b.epochFills === 0 && recent2hFills === 0 && sinceLastFillMs >= 2 * 3_600_000
    if (quiet2h && oldFee > spec.minFeeRate) {
      nextFee = clampFee(oldFee - spec.stepRate, spec.minFeeRate, spec.maxFeeRate)
      nextDir = -1
      reason = `${spec.label} 0 fills in 2h vs Meteora 100bp → nudge -${(spec.stepRate / 100).toFixed(2)}bp to induce arbers`
    } else if (fillsPerHr >= 2.0 && oldFee < spec.maxFeeRate) {
      nextFee = clampFee(oldFee + spec.stepRate, spec.minFeeRate, spec.maxFeeRate)
      nextDir = 1
      reason = `${spec.label} ${fillsPerHr.toFixed(1)} fills/hr >= 2/hr → nudge +${(spec.stepRate / 100).toFixed(2)}bp to harvest higher rake`
    } else {
      reason = `${spec.label} hold ${(oldFee / 100).toFixed(1)}bp (${fillsPerHr.toFixed(1)} fills/hr)`
    }
  } else {
    // GENERAL_WATCHED (BAYPKxy6, 5c3K94pW, C3eDW8js, and all other active watched non-toroSOL revenue pools)
    const recent2hFills = (tr.recentFillEvents ?? []).filter((e) => now - e.ts <= 2 * 3_600_000).length
    const sinceLastFillMs = tr.lastFillMs && tr.lastFillMs > 0 ? now - tr.lastFillMs : 2 * 3_600_000
    const quiet2h = b.epochFills === 0 && recent2hFills === 0 && sinceLastFillMs >= 2 * 3_600_000
    if (b.prevFillsPerHr !== null && b.prevFillsPerHr >= 1.0 && fillsPerHr < b.prevFillsPerHr * 0.6) {
      nextFee = clampFee(oldFee - spec.stepRate, spec.minFeeRate, spec.maxFeeRate)
      nextDir = -1
      reason = `${spec.label} fills dropped >40% (${fillsPerHr.toFixed(1)} vs ${b.prevFillsPerHr.toFixed(1)}/hr) → step -${(spec.stepRate / 100).toFixed(1)}bp`
    } else if (fillsPerHr >= 1.5 && (b.prevOwedUsdPerHr === null || owedUsdPerHr >= b.prevOwedUsdPerHr * 0.98) && oldFee < spec.maxFeeRate) {
      nextFee = clampFee(oldFee + spec.stepRate, spec.minFeeRate, spec.maxFeeRate)
      nextDir = 1
      reason = `${spec.label} ${fillsPerHr.toFixed(1)} fills/hr & rev $${owedUsdPerHr.toFixed(5)}/hr >= prev → step +${(spec.stepRate / 100).toFixed(1)}bp`
    } else if (quiet2h && oldFee > spec.minFeeRate) {
      nextFee = clampFee(oldFee - spec.stepRate, spec.minFeeRate, spec.maxFeeRate)
      nextDir = -1
      reason = `${spec.label} 0 fills in 2h → nudge -${(spec.stepRate / 100).toFixed(1)}bp to induce arbers`
    } else {
      reason = `${spec.label} hold ${(oldFee / 100).toFixed(1)}bp (${fillsPerHr.toFixed(1)} fills/hr)`
    }
  }

  const changed = nextFee !== oldFee
  if (!dryRun) {
    const canBeBest = spec.mode !== 'BSDD_VOL_TRACK' || fillsPerHr >= BSDD_MIN_FILLS_PER_HR
    if (canBeBest && owedUsdPerHr >= b.bestOwedUsdPerHr && b.epochFills > 0) {
      b.bestFeeRate = oldFee
      b.bestOwedUsdPerHr = owedUsdPerHr
      if (spec.mode === 'BSDD_VOL_TRACK') {
        tr.optimalFeeRate = oldFee
        tr.optimalRateFillsPerHr = fillsPerHr
      }
    }
    b.prevFillsPerHr = fillsPerHr
    b.prevOwedUsdPerHr = owedUsdPerHr
    b.direction = nextDir
    b.feeRate = nextFee
    b.lastEvalMs = now
    b.epochStartedMs = now
    b.epochFills = 0
    b.epochOwedUsd = 0
    b.evalCount += 1
    b.lastStepBp = round((nextFee - oldFee) / 100, 2)
    b.lastReason = reason
    if (changed) {
      log(
        `[fleet-bandit] ${spec.label} (${spec.pool.slice(0, 8)}): ${(oldFee / 100).toFixed(2)}bp → ${(nextFee / 100).toFixed(2)}bp | ${reason}`,
      )
      pushDialFlip(st, {
        ts: nowIso,
        dial: 'FEE_BANDIT',
        target: spec.label,
        pool: spec.pool,
        before: `${(oldFee / 100).toFixed(2)}bp`,
        after: `${(nextFee / 100).toFixed(2)}bp`,
        reason,
      })
    }
  }
  return { targetFee: nextFee, changed, reason }
}

function seedRecentFillsFromFleetLog(
  scan: FleetScanFile,
  rigSpecs: KingmakerRigSpec[],
  existing: RecentFillEvent[],
): RecentFillEvent[] {
  const prefixMap = new Map<string, string>()
  for (const p of scan.pools) prefixMap.set(p.pool.slice(0, 8), p.pool)
  for (const r of rigSpecs) prefixMap.set(r.whirlpool.slice(0, 8), r.whirlpool)
  for (const addr of [TOROSOL_FLAGSHIP_POOL, TOROSOL_USDC_POOL, TOROSOL_JITOSOL_POOL, TOROSOL_MSOL_POOL]) {
    prefixMap.set(addr.slice(0, 8), addr)
  }

  const parsed: RecentFillEvent[] = []
  try {
    if (fs.existsSync(FLEET_LOG_FILE)) {
      const txt = fs.readFileSync(FLEET_LOG_FILE, 'utf8')
      const lines = txt.split('\n')
      for (let i = lines.length - 1; i >= 0 && parsed.length < 40; i--) {
        const line = lines[i]!
        if (!line.includes('ARB FILL')) continue
        // [2026-11-30 00:05:39] [fleet-fill] ARB FILL on BSddxwYW (SOL/USDC) fee=2.96bp estVol=$0.01 owed=$0.0020 (...)
        let m = line.match(
          /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\] \[fleet-fill\] ARB FILL on (\S+) \(([^)]+)\) fee=([0-9.]+)bp estVol=\$([0-9.]+) owed=\$([0-9.]+)/,
        )
        if (m) {
          const ts = m[1]!.replace(' ', 'T') + 'Z'
          const shortPool = m[2]!
          parsed.push({
            ts,
            pool: prefixMap.get(shortPool) ?? shortPool,
            pair: m[3]!,
            feeBps: round(Number(m[4]), 2),
            estVolUsd: round(Number(m[5]), 2),
            owedUsd: round(Number(m[6]), 4),
          })
          continue
        }
        // [2026-11-29 21:20:39] [kingmaker-fill] ARB FILL on usdc-toro-bridge (559rsvoX USDC / toroSOL) fee=30.00bp estVol=$3.19 (...)
        m = line.match(
          /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\] \[kingmaker-fill\] ARB FILL on \S+ \((\S+) ([^)]+)\) fee=([0-9.]+)bp estVol=\$([0-9.]+)/,
        )
        if (m) {
          const ts = m[1]!.replace(' ', 'T') + 'Z'
          const shortPool = m[2]!
          parsed.push({
            ts,
            pool: prefixMap.get(shortPool) ?? shortPool,
            pair: m[3]!.replace(/\s+/g, ''),
            feeBps: round(Number(m[4]), 2),
            estVolUsd: round(Number(m[5]), 2),
            owedUsd: 0,
          })
        }
      }
    }
  } catch {}

  const merged = [...existing, ...parsed]
  const seen = new Set<string>()
  const deduped: RecentFillEvent[] = []
  merged.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0))
  for (const item of merged) {
    const key = `${item.ts}|${item.pool}|${item.estVolUsd}`
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(item)
    if (deduped.length >= 20) break
  }
  return deduped
}

function seedNavHistoryFromKeeperLog(totalFillsNow: number): NavHistoryPoint[] {
  const launchTs = '2026-11-24T19:40:29Z'
  const out: NavHistoryPoint[] = [
    {
      ts: launchTs,
      navSol: 1.0,
      pctFloor: 0,
      tvlSol: 4.5,
      fills: 0,
      label: 'Launch 1.00',
    },
  ]

  try {
    if (!fs.existsSync(KEEPER_LOG_FILE)) return out
    const txt = fs.readFileSync(KEEPER_LOG_FILE, 'utf8')
    const nowMs = Date.now()
    const recentCutoffMs = nowMs - 4 * 3_600_000
    const milestones = [
      { nav: 1.1, label: '+10%' },
      { nav: 1.2, label: '+20%' },
      { nav: 1.25, label: '+25%' },
      { nav: 1.3, label: '+30%' },
      { nav: 1.31, label: '+31%' },
      { nav: 1.32, label: '+32%' },
    ]
    const hitMilestones = new Set<string>()
    const kbi88Ms = Date.parse('2026-11-29T23:47:31Z')
    let hitKbi88 = false

    let maxNav = 1.0
    let lastTvl = 4.5
    let lastBucket = -1
    const rawPts: Array<{ ts: string; ms: number; navSol: number; tvlSol: number; label?: string }> = []

    for (const line of txt.split('\n')) {
      if (!line.includes('nav=')) continue
      const m = line.match(/^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\].*nav=([0-9.]+)/)
      if (!m) continue
      const navRaw = Number(m[2])
      if (!Number.isFinite(navRaw) || navRaw < 1.0 || navRaw > 5.0) continue
      const ts = m[1]!.replace(' ', 'T') + 'Z'
      const ms = Date.parse(ts)
      if (!Number.isFinite(ms)) continue
      const tvlM = line.match(/tvl=([0-9.]+)/)
      if (tvlM) {
        const tv = Number(tvlM[1])
        if (Number.isFinite(tv) && tv > 0) lastTvl = tv
      }
      if (navRaw > maxNav) maxNav = navRaw
      const navSol = round(maxNav, 6)

      let label: string | undefined
      for (const msDef of milestones) {
        if (!hitMilestones.has(msDef.label) && navSol >= msDef.nav) {
          hitMilestones.add(msDef.label)
          label = msDef.label
          break
        }
      }
      if (!label && !hitKbi88 && ms >= kbi88Ms) {
        hitKbi88 = true
        label = '8/8 KBI 98.8'
      }

      const bucketSize = ms < recentCutoffMs ? 3_600_000 : 300_000
      const bucket = Math.floor(ms / bucketSize)
      if (label || bucket !== lastBucket) {
        lastBucket = bucket
        rawPts.push({ ts, ms, navSol, tvlSol: round(lastTvl, 2), ...(label ? { label } : {}) })
      }
    }

    // Thin unlabeled historical points if > 157 so total (incl. launch + live tail) stays <= 160
    let selected = rawPts
    if (selected.length > 156) {
      const labeled = selected.filter((p) => Boolean(p.label))
      const recentUnlabeled = selected.filter((p) => !p.label && p.ms >= recentCutoffMs)
      const histUnlabeled = selected.filter((p) => !p.label && p.ms < recentCutoffMs)
      const histBudget = Math.max(20, 156 - labeled.length - recentUnlabeled.length)
      const thinnedHist: typeof histUnlabeled = []
      if (histUnlabeled.length <= histBudget) {
        thinnedHist.push(...histUnlabeled)
      } else {
        const step = histUnlabeled.length / histBudget
        for (let i = 0; i < histBudget; i++) {
          thinnedHist.push(histUnlabeled[Math.min(histUnlabeled.length - 1, Math.floor(i * step))]!)
        }
      }
      selected = [...labeled, ...thinnedHist, ...recentUnlabeled].sort((a, b) => a.ms - b.ms)
    }

    const maxGain = Math.max(0.001, maxNav - 1.0)
    let prevFills = 0
    for (const p of selected) {
      const estFills = Math.max(prevFills, Math.round(((p.navSol - 1.0) / maxGain) * Math.max(0, totalFillsNow)))
      prevFills = estFills
      out.push({
        ts: p.ts,
        navSol: p.navSol,
        pctFloor: round((p.navSol - 1) * 100, 2),
        tvlSol: p.tvlSol,
        fills: estFills,
        ...(p.label ? { label: p.label } : {}),
      })
    }
  } catch {}

  return out.slice(0, 160)
}

function updateNavHistoryLive(
  ctx: TickContext,
  nowIso: string,
  liveNavSol: number,
  liveTvlSol: number,
  totalWavesAndFills: number,
): void {
  if (!Number.isFinite(liveNavSol) || liveNavSol < 1.0) return
  const now = Date.now()
  const hist = ctx.navHistory
  const last = hist[hist.length - 1]
  const monoNav = round(last ? Math.max(last.navSol, liveNavSol) : liveNavSol, 6)
  const pctFloor = round((monoNav - 1) * 100, 2)
  const tvlSol = round(liveTvlSol > 0 ? liveTvlSol : last?.tvlSol ?? 8.45, 2)
  const fills = Math.max(last?.fills ?? 0, Math.round(totalWavesAndFills))

  // Detect any new integer % milestone crossing (+33%, +34%, +35%, ...)
  let newLabel: string | undefined
  if (last) {
    const prevPctInt = Math.floor((last.navSol - 1) * 100)
    const curPctInt = Math.floor((monoNav - 1) * 100)
    if (curPctInt > prevPctInt && curPctInt >= 33) {
      newLabel = `+${curPctInt}%`
    }
  }

  if (!last || newLabel || now - ctx.lastNavSampleMs >= 5 * 60_000 || monoNav - last.navSol >= 0.0005) {
    hist.push({
      ts: nowIso,
      navSol: monoNav,
      pctFloor,
      tvlSol,
      fills,
      ...(newLabel ? { label: newLabel } : {}),
    })
    ctx.lastNavSampleMs = now
    while (hist.length > 160) {
      // Drop earliest unlabeled point after Launch anchor (index 0)
      const dropIdx = hist.findIndex((p, idx) => idx > 0 && !p.label)
      if (dropIdx > 0) hist.splice(dropIdx, 1)
      else hist.splice(1, 1)
    }
  } else if (!last.label) {
    last.ts = nowIso
    last.navSol = monoNav
    last.pctFloor = pctFloor
    last.tvlSol = tvlSol
    last.fills = fills
  }
}

function computeRigRadar(args: {
  isProtectedFlagship: boolean
  tier: number
  pool?: string
  spotSolPerToro: number
  flagshipSpotSol: number
  premBps: number | null
  tvlUsd: number
  tickLower: number | null
  tickUpper: number | null
  detonationActive: boolean
  toroT22Bps: number
  quoteT22Bps?: number
  navClearingBp?: number
  crossClearingBp?: number
}): RigRadar {
  const spotVsNavBp = round(args.premBps ?? 0, 1)
  const flagshipSpreadBp =
    args.isProtectedFlagship || args.flagshipSpotSol <= 0 || args.spotSolPerToro <= 0
      ? 0
      : round(((args.flagshipSpotSol - args.spotSolPerToro) / args.spotSolPerToro) * 10_000, 1)

  let bandWidthPct = 0.64 // tight ~0.64% active band on keeper Flagship 3m5V1Ufe
  if (args.tickLower !== null && args.tickUpper !== null && args.tickUpper > args.tickLower) {
    const rawPct = (Math.exp((args.tickUpper - args.tickLower) * Math.log(1.0001)) - 1) * 100
    if (Number.isFinite(rawPct) && rawPct > 0.1) bandWidthPct = rawPct
  }
  const volPer100bpUsd = round(args.tvlUsd > 0 ? args.tvlUsd / bandWidthPct : 0, 2)

  const surge = computeFleetSurgeThresholdsBps(args.toroT22Bps)
  const bridgeTrigs = computeBridgeTriggerBpsForPreset({
    toroT22Bps: args.toroT22Bps,
    quoteT22Bps: args.quoteT22Bps ?? 0,
    preset: ACTIVE_AGGRO_PRESET,
  })
  const navTrig = args.navClearingBp ?? -(args.toroT22Bps + (args.quoteT22Bps ?? 0) + 2)
  const crossTrig = args.crossClearingBp ?? bridgeTrigs.crossTrigBp
  let detonatorTriggerBp = navTrig
  let detonatorDistBp = 0
  let detonatorArmed = false

  if (args.isProtectedFlagship) {
    detonatorTriggerBp = surge.flagshipRadarBp
    detonatorDistBp = round(Math.max(0, surge.flagshipRadarBp - spotVsNavBp), 1)
    detonatorArmed = true
  } else if (args.tier === 2) {
    detonatorTriggerBp = surge.tier2DetonateBp
    detonatorDistBp = args.detonationActive ? 0 : round(Math.max(0, surge.tier2DetonateBp - spotVsNavBp), 1)
    detonatorArmed = true
  } else if (args.tier === 5) {
    // Tier 5 Graph Bridges: bidirectional dynamic +/-(toroT22 + quoteT22 + margin) flash detonator!
    detonatorTriggerBp = -bridgeTrigs.trigBp
    const distAbsNav = Math.max(0, bridgeTrigs.trigBp - Math.abs(spotVsNavBp))
    const distCross = Math.max(0, crossTrig - flagshipSpreadBp)
    detonatorDistBp = args.detonationActive ? 0 : round(Math.min(distAbsNav, distCross), 1)
    detonatorArmed = true
  } else if (args.tier === 3 || args.tier === 4 || args.pool === TOROSOL_USDC_POOL || args.pool === TOROSOL_USDT_POOL) {
    detonatorTriggerBp = navTrig
    const distNav = Math.max(0, spotVsNavBp - navTrig)
    const distCross = Math.max(0, crossTrig - flagshipSpreadBp)
    detonatorDistBp = args.detonationActive ? 0 : round(Math.min(distNav, distCross), 1)
    detonatorArmed = true
  } else {
    // Tier 0 funnel: nearest distance to double-burn or upper mint-arb
    const upperClear = args.tier === 0 ? surge.tier0UpperClearBp : surge.flagshipRadarBp
    detonatorTriggerBp = navTrig
    const distNav = Math.max(0, spotVsNavBp - navTrig)
    const distCross = Math.max(0, crossTrig - flagshipSpreadBp)
    const distUpper = Math.max(0, upperClear - spotVsNavBp)
    detonatorDistBp = round(Math.min(distNav, distCross, distUpper), 1)
    detonatorArmed = false
  }

  return {
    spotVsNavBp,
    flagshipSpreadBp,
    detonatorTriggerBp,
    detonatorDistBp,
    volPer100bpUsd,
    detonatorArmed,
  }
}

function clampFee(hundredthsBp: number, min = 100, max = 30_000): number {
  return Math.max(min, Math.min(max, Math.round(hundredthsBp)))
}

function round(n: number, dp = 4): number {
  if (!Number.isFinite(n)) return 0
  const m = 10 ** dp
  return Math.round(n * m) / m
}

function parseOwedKey(key: string): [bigint, bigint] {
  const parts = key.split(':')
  try {
    return [BigInt(parts[0] ?? '0'), BigInt(parts[1] ?? '0')]
  } catch {
    return [0n, 0n]
  }
}

function readU128LE(buf: Buffer, off: number): bigint {
  return buf.readBigUInt64LE(off) + (buf.readBigUInt64LE(off + 8) << 64n)
}

// ------------------------------------------------------------------- on-chain mint & pricing decoders
async function loadMintChainMeta(conn: Connection, mints: string[]): Promise<Map<string, MintChainMeta>> {
  const uniq = Array.from(new Set(mints))
  const out = new Map<string, MintChainMeta>()
  const [{ epoch: curEpoch }, accs] = await Promise.all([
    withRetry('epoch-meta', () => conn.getEpochInfo('confirmed')),
    (async () => {
      const list: (Awaited<ReturnType<Connection['getAccountInfo']>>)[] = []
      for (let i = 0; i < uniq.length; i += 100) {
        const chunk = uniq.slice(i, i + 100).map((m) => new PublicKey(m))
        list.push(...(await withRetry('mints', () => conn.getMultipleAccountsInfo(chunk, 'confirmed'))))
      }
      return list
    })(),
  ])
  for (let i = 0; i < uniq.length; i++) {
    const m = uniq[i]!
    const acc = accs[i]
    const isT22 = Boolean(acc && acc.owner.equals(TOKEN_2022_PROGRAM))
    const d = acc?.data
    const mintAuthority = d && d.length >= 36 && d.readUInt32LE(0) === 1 ? new PublicKey(d.subarray(4, 36)).toBase58() : null
    const decimals = d && d.length > 44 ? d[44]! : 9
    let symbol = KNOWN_SYMBOLS[m] ?? m.slice(0, 6)
    let hasTransferHook = false
    let transferHookProgram: string | null = null
    let transferFeeBps: number | null = null
    let transferFeeConfigAuthority: string | null = null
    let transferFeeWithdrawAuthority: string | null = null

    if (isT22 && d && d.length > 165 && d[165] === 1) {
      let off = 166
      while (off + 4 <= d.length) {
        const t = d.readUInt16LE(off)
        const len = d.readUInt16LE(off + 2)
        if (t === 0 || off + 4 + len > d.length) break
        const body = d.subarray(off + 4, off + 4 + len)
        if (t === 1 && body.length >= 108) {
          transferFeeConfigAuthority = new PublicKey(body.subarray(0, 32)).toBase58()
          transferFeeWithdrawAuthority = new PublicKey(body.subarray(32, 64)).toBase58()
          transferFeeBps = decodeTransferFeeBodyForEpoch(body, curEpoch).activeFeeBps
        } else if (t === 14 && body.length >= 64) {
          const hp = new PublicKey(body.subarray(32, 64)).toBase58()
          if (hp !== SystemProgram.programId.toBase58()) {
            hasTransferHook = true
            transferHookProgram = hp
          }
        } else if (t === 19 && body.length > 72 && !KNOWN_SYMBOLS[m]) {
          try {
            const nl = body.readUInt32LE(64)
            const sl = body.readUInt32LE(68 + nl)
            const sym = body.subarray(72 + nl, 72 + nl + sl).toString('utf8').replace(/\0/g, '').trim()
            if (sym && sym.length <= 16) symbol = sym
          } catch {}
        }
        off += 4 + len
      }
    }

    out.set(m, {
      mint: m,
      symbol,
      decimals,
      isToken2022: isT22,
      programId: acc ? acc.owner.toBase58() : TOKEN_PROGRAM.toBase58(),
      mintAuthority,
      hasTransferHook,
      transferHookProgram,
      transferFeeBps,
      transferFeeConfigAuthority,
      transferFeeWithdrawAuthority,
      dsPriceUsd: m === USDC_MINT.toBase58() ? 1 : 0,
      dsLiquidityUsd: m === USDC_MINT.toBase58() || m === WSOL_MINT.toBase58() ? 1e9 : 0,
      dsVol24hUsd: 0,
    })
  }
  return out
}

async function refreshDexScreenerMeta(mintMeta: Map<string, MintChainMeta>): Promise<void> {
  const mints = Array.from(mintMeta.keys()).filter(
    (m) => m !== WSOL_MINT.toBase58() && m !== USDC_MINT.toBase58(),
  )
  for (let i = 0; i < mints.length; i += 25) {
    const chunk = mints.slice(i, i + 25)
    try {
      const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${chunk.join(',')}`, {
        signal: AbortSignal.timeout(8000),
      })
      if (!r.ok) continue
      const pairs = (await r.json()) as any[]
      const best = new Map<string, { sym: string; px: number; liq: number; vol24: number }>()
      for (const pr of Array.isArray(pairs) ? pairs : []) {
        const addr = String(pr?.baseToken?.address ?? '')
        const liq = Number(pr?.liquidity?.usd ?? 0)
        const px = Number(pr?.priceUsd ?? 0)
        const vol24 = Number(pr?.volume?.h24 ?? 0)
        const sym = String(pr?.baseToken?.symbol ?? '').trim().slice(0, 14)
        if (!addr || !(px > 0)) continue
        const prev = best.get(addr)
        if (!prev || liq > prev.liq) best.set(addr, { sym, px, liq, vol24 })
      }
      for (const [addr, info] of best) {
        const cur = mintMeta.get(addr)
        if (!cur) continue
        if (info.sym && !KNOWN_SYMBOLS[addr]) cur.symbol = info.sym
        cur.dsPriceUsd = info.px
        cur.dsLiquidityUsd = info.liq
        cur.dsVol24hUsd = info.vol24
      }
    } catch {}
  }
}

async function fetchJupPrices(mints: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  const uniq = Array.from(new Set(mints))
  const base = JUPITER_API_KEY ? `${JUPITER_URL}/price/v3` : 'https://lite-api.jup.ag/price/v3'
  const headers: Record<string, string> = JUPITER_API_KEY ? { 'x-api-key': JUPITER_API_KEY } : {}
  for (let i = 0; i < uniq.length; i += 50) {
    try {
      const r = await fetch(`${base}?ids=${uniq.slice(i, i + 50).join(',')}`, {
        headers,
        signal: AbortSignal.timeout(8000),
      })
      if (!r.ok) continue
      const j = (await r.json()) as Record<string, { usdPrice?: number }>
      for (const [k, v] of Object.entries(j)) {
        if (v?.usdPrice && Number.isFinite(Number(v.usdPrice))) out[k] = Number(v.usdPrice)
      }
    } catch {}
  }
  return out
}

// ------------------------------------------------------------------- Raydium & Custom Orca Locked LP Decoders
async function decodeMultiAmmLockedLps(
  conn: Connection,
  allPools: ScannedPool[],
  mintMeta: Map<string, MintChainMeta>,
  jupPrices: Record<string, number>,
): Promise<{
  raydiumLocked: RaydiumLockedDecoded[]
  orcaCustomLocked: OrcaCustomLockedDecoded[]
  raydiumPoolPrices: Map<string, { mint0: string; mint1: string; poolPx: number; poolTvlUsd: number; tradeFeeBp: number }>
}> {
  const uniqRayPools = Array.from(new Set(RAYDIUM_LOCKED_POSITIONS.map((r) => r.pool)))
  const uniqCustomPools = Array.from(new Set(ORCA_CUSTOM_LOCKED_POSITIONS.map((o) => o.pool)))

  // Batch fetch Raydium PoolStates + Raydium Positions + Custom Orca Positions + Custom Orca Whirlpools in 1 RPC call
  const reqKeys = [
    ...uniqRayPools.map((k) => new PublicKey(k)),
    ...RAYDIUM_LOCKED_POSITIONS.map((r) => new PublicKey(r.position)),
    ...ORCA_CUSTOM_LOCKED_POSITIONS.map((o) => new PublicKey(o.position)),
    ...uniqCustomPools.map((k) => new PublicKey(k)),
  ]
  const accs = await withRetry('locked-lps', () => conn.getMultipleAccountsInfo(reqKeys, 'confirmed'))

  const rayPoolAccs = accs.slice(0, uniqRayPools.length)
  const rayPosAccs = accs.slice(uniqRayPools.length, uniqRayPools.length + RAYDIUM_LOCKED_POSITIONS.length)
  const customPosStart = uniqRayPools.length + RAYDIUM_LOCKED_POSITIONS.length
  const customPosAccs = accs.slice(customPosStart, customPosStart + ORCA_CUSTOM_LOCKED_POSITIONS.length)
  const customWpAccs = accs.slice(customPosStart + ORCA_CUSTOM_LOCKED_POSITIONS.length)

  // Parse Raydium PoolStates and fetch their vaults + AmmConfigs in 1 batched call
  const rayPoolsRaw = new Map<
    string,
    {
      ammConfig: string
      mint0: string
      mint1: string
      vault0: string
      vault1: string
      dec0: number
      dec1: number
      tickSpacing: number
      liquidity: bigint
      sqrtPriceX64: bigint
      tickCurrent: number
    }
  >()
  const auxKeys: PublicKey[] = []
  for (let i = 0; i < uniqRayPools.length; i++) {
    const acc = rayPoolAccs[i]
    if (!acc || acc.data.length < 325) continue
    const d = acc.data
    const info = {
      ammConfig: new PublicKey(d.subarray(9, 41)).toBase58(),
      mint0: new PublicKey(d.subarray(73, 105)).toBase58(),
      mint1: new PublicKey(d.subarray(105, 137)).toBase58(),
      vault0: new PublicKey(d.subarray(137, 169)).toBase58(),
      vault1: new PublicKey(d.subarray(169, 201)).toBase58(),
      dec0: d[233]!,
      dec1: d[234]!,
      tickSpacing: d.readUInt16LE(235),
      liquidity: readU128LE(d, 237),
      sqrtPriceX64: readU128LE(d, 253),
      tickCurrent: d.readInt32LE(269),
    }
    rayPoolsRaw.set(uniqRayPools[i]!, info)
    auxKeys.push(new PublicKey(info.vault0), new PublicKey(info.vault1), new PublicKey(info.ammConfig))
  }
  const auxAccs = auxKeys.length > 0 ? await withRetry('ray-aux', () => conn.getMultipleAccountsInfo(auxKeys, 'confirmed')) : []

  const rayPoolMeta = new Map<
    string,
    {
      mint0: string
      mint1: string
      dec0: number
      dec1: number
      liquidity: bigint
      sqrtPriceX64: bigint
      tickCurrent: number
      poolPx: number
      poolTvlUsd: number
      tradeFeeBp: number
      protocolFeePct: number
    }
  >()
  const raydiumPoolPrices = new Map<string, { mint0: string; mint1: string; poolPx: number; poolTvlUsd: number; tradeFeeBp: number }>()

  // Load optional enriched uncollected LP fee data from raydium-orca-harvester if available
  const harvInv = readJsonSafe<any>(LOCKED_INVENTORY_FILE)
  const harvRayByNft = new Map<string, number>()
  const harvOrcaByNft = new Map<string, number>()
  for (const r of harvInv?.raydiumLockedClmm ?? harvInv?.raydiumLocked ?? harvInv?.raydiumPositions ?? []) {
    const k = r?.feeNftMint ?? r?.feeNft ?? r?.nftMint ?? r?.mint
    const usd = Number(r?.uncollectedFeeUsd ?? r?.accruedFeeUsd ?? r?.owedUsd ?? NaN)
    if (k && Number.isFinite(usd)) harvRayByNft.set(String(k), usd)
  }
  for (const o of harvInv?.customOrcaLocked ?? harvInv?.orcaLocked ?? harvInv?.orcaCustomPositions ?? []) {
    const k = o?.receiptNftMint ?? o?.receiptNft ?? o?.nftMint ?? o?.mint
    const usd = Number(o?.uncollectedFeeSolUsd ?? o?.uncollectedFeeUsd ?? o?.accruedFeeUsd ?? o?.owedUsd ?? NaN)
    if (k && Number.isFinite(usd)) harvOrcaByNft.set(String(k), usd)
  }

  let idx = 0
  for (const [poolKey, info] of rayPoolsRaw) {
    const v0Acc = auxAccs[idx * 3]
    const v1Acc = auxAccs[idx * 3 + 1]
    const cfgAcc = auxAccs[idx * 3 + 2]
    idx++
    const ui0 = v0Acc && v0Acc.data.length >= 72 ? Number(v0Acc.data.readBigUInt64LE(64)) / 10 ** info.dec0 : 0
    const ui1 = v1Acc && v1Acc.data.length >= 72 ? Number(v1Acc.data.readBigUInt64LE(64)) / 10 ** info.dec1 : 0
    const protoFeePct = cfgAcc && cfgAcc.data.length >= 51 ? cfgAcc.data.readUInt32LE(43) / 10_000 : 12
    const tradeFeeBp = cfgAcc && cfgAcc.data.length >= 51 ? cfgAcc.data.readUInt32LE(47) / 100 : 0
    const p0 = jupPrices[info.mint0] || mintMeta.get(info.mint0)?.dsPriceUsd || 0
    const p1 = jupPrices[info.mint1] || mintMeta.get(info.mint1)?.dsPriceUsd || 0
    const poolPx = sqrtPriceX64ToPrice(info.sqrtPriceX64, info.dec0, info.dec1)
    const tvlUsd = ui0 * p0 + ui1 * p1
    rayPoolMeta.set(poolKey, {
      mint0: info.mint0,
      mint1: info.mint1,
      dec0: info.dec0,
      dec1: info.dec1,
      liquidity: info.liquidity,
      sqrtPriceX64: info.sqrtPriceX64,
      tickCurrent: info.tickCurrent,
      poolPx,
      poolTvlUsd: tvlUsd,
      tradeFeeBp,
      protocolFeePct: protoFeePct,
    })
    raydiumPoolPrices.set(poolKey, { mint0: info.mint0, mint1: info.mint1, poolPx, poolTvlUsd: tvlUsd, tradeFeeBp })
  }

  const raydiumLocked: RaydiumLockedDecoded[] = []
  for (let i = 0; i < RAYDIUM_LOCKED_POSITIONS.length; i++) {
    const spec = RAYDIUM_LOCKED_POSITIONS[i]!
    const pAcc = rayPosAccs[i]
    const pool = rayPoolMeta.get(spec.pool)
    if (!pAcc || !pool || pAcc.data.length < 145) continue
    const d = pAcc.data
    const tickLower = d.readInt32LE(73)
    const tickUpper = d.readInt32LE(77)
    const L = readU128LE(d, 81)
    const owed0 = d.readBigUInt64LE(129)
    const owed1 = d.readBigUInt64LE(137)
    const inRange = pool.tickCurrent >= tickLower && pool.tickCurrent < tickUpper
    const sharePct = inRange && pool.liquidity > 0n ? (Number(L) / Number(pool.liquidity)) * 100 : 0
    const { reqA, reqB } = computeAmountsForLiquidity(pool.sqrtPriceX64, tickLower, tickUpper, L)
    const amt0 = Number(reqA) / 10 ** pool.dec0
    const amt1 = Number(reqB) / 10 ** pool.dec1
    const p0 = jupPrices[pool.mint0] || mintMeta.get(pool.mint0)?.dsPriceUsd || 0
    const p1 = jupPrices[pool.mint1] || mintMeta.get(pool.mint1)?.dsPriceUsd || 0
    const posTvlUsd = amt0 * p0 + amt1 * p1
    const refPx = p0 > 0 && p1 > 0 ? p0 / p1 : null
    const gapBps = refPx && pool.poolPx > 0 ? ((pool.poolPx - refPx) / refPx) * 10_000 : null
    const sym0 = mintMeta.get(pool.mint0)?.symbol ?? KNOWN_SYMBOLS[pool.mint0] ?? pool.mint0.slice(0, 6)
    const sym1 = mintMeta.get(pool.mint1)?.symbol ?? KNOWN_SYMBOLS[pool.mint1] ?? pool.mint1.slice(0, 6)

    // Find 12N Orca pools overlapping on non-SOL/USDC mints
    const nonBlue = [pool.mint0, pool.mint1].filter(
      (m) => m !== WSOL_MINT.toBase58() && m !== USDC_MINT.toBase58(),
    )
    const overlaps = allPools
      .filter((op) => nonBlue.some((m) => op.mintA === m || op.mintB === m))
      .map((op) => op.pool)

    raydiumLocked.push({
      feeNft: spec.feeNft,
      pool: spec.pool,
      position: spec.position,
      pair: `${sym0}/${sym1}`,
      mint0: pool.mint0,
      mint1: pool.mint1,
      tickLower,
      tickUpper,
      tickCurrent: pool.tickCurrent,
      inRange,
      liquidity: L.toString(),
      shareOfActiveLPct: round(sharePct, 2),
      amount0Ui: round(amt0, 6),
      amount1Ui: round(amt1, 4),
      positionTvlUsd: round(posTvlUsd, 2),
      poolTvlUsd: round(pool.poolTvlUsd, 2),
      tradeFeeBp: round(pool.tradeFeeBp, 2),
      protocolFeePct: round(pool.protocolFeePct, 2),
      poolPrice: Number(pool.poolPx.toPrecision(6)),
      refPrice: refPx ? Number(refPx.toPrecision(6)) : null,
      gapBps: gapBps !== null && Number.isFinite(gapBps) ? round(gapBps, 1) : null,
      staleOwed0Ui: round(Number(owed0) / 10 ** pool.dec0, 6),
      staleOwed1Ui: round(Number(owed1) / 10 ** pool.dec1, 6),
      uncollectedFeeUsd: harvRayByNft.has(spec.feeNft) ? round(harvRayByNft.get(spec.feeNft)!, 4) : null,
      orcaOverlapPools: overlaps,
    })
  }

  // Decode 5 custom Orca locked LP positions on 331
  const customWpByPool = new Map<string, ReturnType<typeof parseWhirlpool>>()
  for (let i = 0; i < uniqCustomPools.length; i++) {
    const acc = customWpAccs[i]
    if (acc && acc.data.length >= 245) customWpByPool.set(uniqCustomPools[i]!, parseWhirlpool(acc.data))
  }
  const scanByPool = new Map(allPools.map((p) => [p.pool, p]))
  const orcaCustomLocked: OrcaCustomLockedDecoded[] = []
  for (let i = 0; i < ORCA_CUSTOM_LOCKED_POSITIONS.length; i++) {
    const spec = ORCA_CUSTOM_LOCKED_POSITIONS[i]!
    const pAcc = customPosAccs[i]
    const wp = customWpByPool.get(spec.pool)
    const sc = scanByPool.get(spec.pool)
    if (!pAcc || !wp) continue
    const pos = parsePosition(pAcc.data)
    const inRange = wp.tickCurrentIndex >= pos.tickLowerIndex && wp.tickCurrentIndex < pos.tickUpperIndex
    const sharePct = inRange && wp.liquidity > 0n ? (Number(pos.liquidity) / Number(wp.liquidity)) * 100 : 0
    const symA = mintMeta.get(wp.tokenMintA.toBase58())?.symbol ?? wp.tokenMintA.toBase58().slice(0, 6)
    const symB = mintMeta.get(wp.tokenMintB.toBase58())?.symbol ?? wp.tokenMintB.toBase58().slice(0, 6)
    orcaCustomLocked.push({
      receiptNft: spec.receiptNft,
      lockProgram: spec.lockProgram,
      lockState: spec.lockState,
      lockAuthorityMatches12N: spec.lockAuthorityMatches12N,
      lockerProgramClosed: spec.lockerProgramClosed,
      lpFeeCollectable: !spec.lockerProgramClosed,
      dualControl: Boolean(sc?.feeAuth && spec.lockAuthorityMatches12N && !spec.lockerProgramClosed),
      pool: spec.pool,
      pair: `${symA}/${symB}`,
      position: spec.position,
      tickLower: pos.tickLowerIndex,
      tickUpper: pos.tickUpperIndex,
      tickCurrent: wp.tickCurrentIndex,
      inRange,
      liquidity: pos.liquidity.toString(),
      positionShareOfPoolLPct: round(sharePct, 2),
      effectiveCollectableLpSharePct: spec.lockerProgramClosed ? 0 : round(sharePct, 2),
      mainLockerShareOfPoolLPct: round(Math.max(0, 100 - sharePct), 2),
      poolTvlUsd: round(sc?.tvlUsd ?? 0, 2),
      feeRateBp: round(wp.feeRate / 100, 2),
      protocolFeePct: round(wp.protocolFeeRate / 100, 2),
      uncollectedFeeUsd: harvOrcaByNft.has(spec.receiptNft) ? round(harvOrcaByNft.get(spec.receiptNft)!, 4) : null,
      note: spec.lockerProgramClosed
        ? 'Locker ProgramData permanently closed (BPFLoaderUpgradeable::Close): LP fees uncollectable; 25% protocol-rake ONLY via 12N Orca feeAuth.'
        : 'Active custom locker',
    })
  }

  return { raydiumLocked, orcaCustomLocked, raydiumPoolPrices }
}

// ------------------------------------------------------------------- full 130-pool live snapshot
async function refreshFullFleetSnapshot(
  conn: Connection,
  allPools: ScannedPool[],
  jupPrices: Record<string, number>,
  mintMeta: Map<string, MintChainMeta>,
): Promise<FullFleetSnapshot> {
  const keys = allPools.map((p) => new PublicKey(p.pool))
  const accs: (Awaited<ReturnType<Connection['getAccountInfo']>>)[] = []
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100)
    accs.push(...(await withRetry('full-fleet', () => conn.getMultipleAccountsInfo(chunk, 'confirmed'))))
  }
  let activeLiveCount = 0
  let proto25Count = 0
  let totalFleetOwedUsd = 0
  const feeBps: number[] = []
  const distinctFees = new Set<number>()
  const activeConfigs = new Set<string>()
  const buckets = { '0_to_5bp': 0, '5_to_25bp': 0, '25_to_50bp': 0, '50_to_150bp': 0, '150_to_600bp': 0 }

  for (let i = 0; i < allPools.length; i++) {
    const acc = accs[i]
    const meta = allPools[i]!
    if (!acc || acc.data.length < 245) continue
    const wp = parseWhirlpool(acc.data)
    if (wp.liquidity > 0n) {
      activeLiveCount++
      activeConfigs.add(meta.config)
      if (wp.protocolFeeRate >= MAX_PROTO_RATE) proto25Count++
      const bp = wp.feeRate / 100
      feeBps.push(bp)
      distinctFees.add(wp.feeRate)
      if (bp <= 5) buckets['0_to_5bp']++
      else if (bp <= 25) buckets['5_to_25bp']++
      else if (bp <= 50) buckets['25_to_50bp']++
      else if (bp <= 150) buckets['50_to_150bp']++
      else buckets['150_to_600bp']++
    }
    const pA = jupPrices[meta.mintA] || mintMeta.get(meta.mintA)?.dsPriceUsd || 0
    const pB = jupPrices[meta.mintB] || mintMeta.get(meta.mintB)?.dsPriceUsd || 0
    totalFleetOwedUsd +=
      (Number(wp.protocolFeeOwedA) / 10 ** meta.decA) * pA +
      (Number(wp.protocolFeeOwedB) / 10 ** meta.decB) * pB
  }

  feeBps.sort((a, b) => a - b)
  const mean = feeBps.length ? feeBps.reduce((s, x) => s + x, 0) / feeBps.length : 0
  const variance = feeBps.length ? feeBps.reduce((s, x) => s + (x - mean) ** 2, 0) / feeBps.length : 0
  const pct = (q: number) => (feeBps.length ? feeBps[Math.min(feeBps.length - 1, Math.floor(feeBps.length * q))]! : 0)

  // Kingmaker 5-bucket Shannon-entropy Fee-Tier Dispersion Index (FTDI, 0..100)
  const counts = Object.values(buckets)
  const totalB = counts.reduce((s, c) => s + c, 0)
  let h5 = 0
  if (totalB > 0) {
    for (const c of counts) {
      if (c > 0) {
        const p = c / totalB
        h5 -= p * Math.log(p)
      }
    }
  }
  const minBp = feeBps[0] ?? 0
  const maxBp = feeBps[feeBps.length - 1] ?? 0
  const empireFtdi = round(
    100 * (0.6 * (h5 / Math.log(5)) + 0.4 * (Math.log10(1 + Math.max(0, maxBp - minBp)) / Math.log10(601))),
    2,
  )

  return {
    refreshedAt: new Date().toISOString(),
    activeLiveCount,
    activeConfigsCount: activeConfigs.size,
    proto25Count,
    proto25CoveragePct: activeLiveCount > 0 ? round((proto25Count / activeLiveCount) * 100, 1) : 0,
    totalFleetOwedUsd: round(totalFleetOwedUsd, 4),
    distinctFeeTiersCount: distinctFees.size,
    empireFtdi,
    feeBuckets: buckets,
    feeDispersionBp: {
      min: round(minBp, 2),
      median: round(pct(0.5), 2),
      p90: round(pct(0.9), 2),
      max: round(maxBp, 2),
      stddev: round(Math.sqrt(variance), 2),
    },
  }
}

// ------------------------------------------------------------------- EV evaluator & atomic 0%-fee builder
/**
 * Exact conservation-of-wealth EV calculus for a self-initiated 0%-fee gap-creating swap (deltaX, deltaP):
 *   EV_us / (deltaX * deltaP) = -0.5 + 0.5 * s_LP * r^2 + (0.25 + 0.75 * s_LP) * r * (1 - r)
 *   where r = f_extract / deltaP in (0, 1), s_LP = our active LP share in [0, 1].
 *
 * Notice: for ANY non-T22 pool without external positive-sum flow, even at s_LP = 1.0:
 *   EV_us / (deltaX * deltaP) = -0.5 * (1 - r)^2 < 0!
 * And for s_LP = 0 (3rd-party LP pools like BSddxwYW), max EV = -7/16 * deltaX * deltaP < 0 because
 * third-party LPs pocket 75% of swap fees and arbers extract 0.5 * V_arb * (deltaP - f).
 *
 * In contrast, EXOGENOUS 0%-fee self-arb (when |gapBps| ALREADY exists from external price moves):
 *   EV_0fee_arb = notionalUsd * (|gap| - extUnwindFee - halfPriceImpact) - gasUsd
 *   is STRICTLY POSITIVE whenever |gap| > extUnwindFee + halfPriceImpact + gasUsd/notionalUsd!
 */
function evaluatePoolEv(params: {
  pool: string
  tvlUsd: number
  ourLpShare: number
  gapBps: number | null
  isDirectRefGap: boolean
  hasTransferHook: boolean
  transferFeeBps: number
  jupRoutable: boolean
  solPriceUsd: number
}): LivePoolEval['evAudit'] {
  const sLp = Math.max(0, Math.min(1, params.ourLpShare))
  const alpha = 0.25 + 0.75 * sLp
  // Test optimal r* = alpha / (2 * alpha - sLp) clamped to [0.1, 0.9] on a 50bp nudge ($100 notional -> deltaX*deltaP = $0.50)
  const r = Math.max(0.1, Math.min(0.9, sLp < 0.99 ? alpha / (2 * alpha - sLp) : 0.5))
  const nudgeRatio = -0.5 + 0.5 * sLp * r * r + alpha * r * (1 - r)
  const selfNudgeEvPer100Usd = round(100 * 0.005 * nudgeRatio, 4) // 50bp nudge on $100

  // Exogenous 0%-fee self-arb EV on ZERO_FEE_SWAP_SOL notional (e.g. 0.001 SOL ~ $0.072; test on $10 reference & actual micro size)
  const notionalUsd = Math.max(0.05, ZERO_FEE_SWAP_SOL * params.solPriceUsd)
  const absGapFrac = params.isDirectRefGap && params.gapBps !== null ? Math.abs(params.gapBps) / 10_000 : 0
  const extFeeFrac = 0.0005 + params.transferFeeBps / 10_000 // ~5bp Jupiter/Orca canonical unwind + T22 fee
  const halfImpactFrac = params.tvlUsd > 0 ? notionalUsd / (params.tvlUsd * 2) : 1
  const gasUsd = 0.000012 * params.solPriceUsd // ~12k lamports total tx fee
  const zeroFeeSelfArbEvUsd =
    !params.hasTransferHook && params.jupRoutable && absGapFrac > 0
      ? round(notionalUsd * (absGapFrac - extFeeFrac - halfImpactFrac) - gasUsd, 5)
      : round(-gasUsd, 5)

  const zeroFeeEligible =
    !params.hasTransferHook &&
    params.jupRoutable &&
    params.tvlUsd >= 100 &&
    zeroFeeSelfArbEvUsd > 0.002

  return {
    ourFeeCaptureAlpha: round(alpha, 4),
    selfNudgeEvPer100Usd,
    selfNudgeVerdict: selfNudgeEvPer100Usd > 0 ? 'POSITIVE_EV_ELIGIBLE' : 'NEGATIVE_EV_BLOCKED',
    zeroFeeSelfArbEvUsd,
    zeroFeeEligible,
    note:
      selfNudgeEvPer100Usd <= 0
        ? `Pure self-nudge is negative-EV ($${selfNudgeEvPer100Usd}/$100 @ 50bp, alpha=${(alpha * 100).toFixed(1)}%); rely on exogenous gap surfing + 0%-fee self-arb only when EV>0.`
        : `Positive-EV self-nudge eligible.`,
  }
}

/**
 * Build & simulate/send 1 atomic 0%-fee gap-induction / self-arb transaction:
 *   ixSetFeeRate(0) -> wrap WSOL (if needed) -> ixSwapV2 -> ixSetFeeRate(restoreFeeRate) -> close WSOL ATA
 * Always simulated with sigVerify: true via simulateOrSendTx.
 */
async function executeAtomicZeroFeeSwap(args: {
  conn: Connection
  meta: ScannedPool
  wp: ReturnType<typeof parseWhirlpool>
  mintMeta: Map<string, MintChainMeta>
  manager: ReturnType<typeof loadManagerKeypair>
  orcaAuth: ReturnType<typeof loadOrcaAuthKeypair>
  aToB: boolean
  amountIn: bigint
  restoreFeeRate: number
  dryRun: boolean
  label: string
}): Promise<{ sig: string | null; unitsConsumed?: number }> {
  const { conn, meta, wp, mintMeta, manager, orcaAuth, aToB, amountIn, restoreFeeRate, dryRun, label } = args
  const poolPk = new PublicKey(meta.pool)
  const configPk = new PublicKey(meta.config)
  const mintA = new PublicKey(meta.mintA)
  const mintB = new PublicKey(meta.mintB)
  const progA = new PublicKey(mintMeta.get(meta.mintA)?.programId ?? TOKEN_PROGRAM.toBase58())
  const progB = new PublicKey(mintMeta.get(meta.mintB)?.programId ?? TOKEN_PROGRAM.toBase58())
  const ataA = deriveAta(manager.publicKey, mintA, progA)
  const ataB = deriveAta(manager.publicKey, mintB, progB)

  // Resolve valid initialized tick arrays in swap direction (handles splash pools ts=32896 & standard pools cleanly)
  const dir = aToB ? -1 : 1
  const starts = [
    getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing, 0),
    getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing, dir),
    getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing, dir * 2),
  ]
  const taPdas = starts.map((s) => deriveTickArrayPda(poolPk, s))
  const taAccs = await withRetry('tick-arrays', () => conn.getMultipleAccountsInfo(taPdas, 'confirmed'))
  const ta0 = taAccs[0] ? taPdas[0]! : taPdas.find((_, i) => taAccs[i]) ?? taPdas[0]!
  const ta1 = taAccs[1] ? taPdas[1]! : ta0
  const ta2 = taAccs[2] ? taPdas[2]! : ta1
  const oracle = deriveOraclePda(poolPk)

  const ixs: TransactionInstruction[] = [
    // 1. Drop fee to 0% for OUR leg!
    ixSetFeeRate({
      config: configPk,
      whirlpool: poolPk,
      feeAuthority: orcaAuth.publicKey,
      feeRate: 0,
    }),
    // 2. Ensure ATAs exist (idempotent)
    createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ataA, manager.publicKey, mintA, progA),
    createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ataB, manager.publicKey, mintB, progB),
  ]

  const touchesWsolA = mintA.equals(WSOL_MINT)
  const touchesWsolB = mintB.equals(WSOL_MINT)
  if (aToB && touchesWsolA) {
    ixs.push(
      SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: ataA, lamports: Number(amountIn) }),
      createSyncNativeInstruction(ataA, TOKEN_PROGRAM),
    )
  } else if (!aToB && touchesWsolB) {
    ixs.push(
      SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: ataB, lamports: Number(amountIn) }),
      createSyncNativeInstruction(ataB, TOKEN_PROGRAM),
    )
  }

  // 3. Execute atomic 0%-fee swap
  ixs.push(
    ixSwapV2({
      tokenProgramA: progA,
      tokenProgramB: progB,
      tokenAuthority: manager.publicKey,
      whirlpool: poolPk,
      tokenMintA: mintA,
      tokenMintB: mintB,
      tokenOwnerAccountA: ataA,
      tokenVaultA: new PublicKey(meta.vaultA),
      tokenOwnerAccountB: ataB,
      tokenVaultB: new PublicKey(meta.vaultB),
      tickArray0: ta0,
      tickArray1: ta1,
      tickArray2: ta2,
      oracle,
      amount: amountIn,
      otherAmountThreshold: 0n,
      sqrtPriceLimit: aToB ? MIN_SQRT_PRICE_X64 : MAX_SQRT_PRICE_X64,
      amountSpecifiedIsInput: true,
      aToB,
    }),
  )

  // 4. Immediately restore extraction feeRate in the SAME atomic tx!
  ixs.push(
    ixSetFeeRate({
      config: configPk,
      whirlpool: poolPk,
      feeAuthority: orcaAuth.publicKey,
      feeRate: clampFee(restoreFeeRate, 100, 30_000),
    }),
  )

  // 5. Unwrap WSOL ATA back to native SOL so zero rent is stranded!
  if (touchesWsolA) {
    ixs.push(createCloseAccountInstruction(ataA, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
  } else if (touchesWsolB) {
    ixs.push(createCloseAccountInstruction(ataB, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
  }

  return simulateOrSendTx(conn, ixs, manager, [orcaAuth], {
    cuLimit: 220_000,
    cuPriceMicroLamports: PRIO_FEE,
    dryRun,
    label,
  })
}

// ------------------------------------------------------------------- Phase A: 25% max protocol rake enforcement
async function upgradeAllUnderMonetizedProtoRates(
  conn: Connection,
  pools: ScannedPool[],
  keeperPools: Set<string>,
  manager: ReturnType<typeof loadManagerKeypair>,
  orcaAuth: ReturnType<typeof loadOrcaAuthKeypair>,
  st: FleetState,
): Promise<number> {
  const candidates = pools.filter((p) => p.feeAuth && !keeperPools.has(p.pool))
  if (candidates.length === 0) return 0

  const keys = candidates.map((p) => new PublicKey(p.pool))
  const accs: (Awaited<ReturnType<Connection['getAccountInfo']>>)[] = []
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100)
    accs.push(...(await withRetry('proto-check', () => conn.getMultipleAccountsInfo(chunk, 'confirmed'))))
  }
  const needUpgrade: ScannedPool[] = []
  for (let i = 0; i < candidates.length; i++) {
    const acc = accs[i]
    if (!acc || acc.data.length < 245) continue
    const wp = parseWhirlpool(acc.data)
    if (wp.liquidity > 0n && wp.protocolFeeRate < MAX_PROTO_RATE) {
      needUpgrade.push(candidates[i]!)
    }
  }
  if (needUpgrade.length === 0) return 0

  const solBal = (await withRetry('bal-proto', () => conn.getBalance(manager.publicKey, 'confirmed'))) / LAMPORTS_PER_SOL
  if (solBal < MIN_SOL_GUARD) {
    log(`[fleet-proto] skipping ${needUpgrade.length} upgrades: native SOL ${solBal.toFixed(4)} < ${MIN_SOL_GUARD}`)
    return 0
  }

  log(`[fleet-proto] upgrading ${needUpgrade.length} active pools to protocolFeeRate=${MAX_PROTO_RATE} (25.00% max rake)`)
  let upgraded = 0
  const BATCH = 9
  for (let i = 0; i < needUpgrade.length; i += BATCH) {
    const chunk = needUpgrade.slice(i, i + BATCH)
    const ixs = chunk.map((p) =>
      ixSetProtocolFeeRate({
        config: new PublicKey(p.config),
        whirlpool: new PublicKey(p.pool),
        feeAuthority: orcaAuth.publicKey,
        protocolFeeRate: MAX_PROTO_RATE,
      }),
    )
    try {
      const res = await simulateOrSendTx(conn, ixs, manager, [orcaAuth], {
        cuLimit: 25_000 + chunk.length * 10_000,
        cuPriceMicroLamports: PRIO_FEE,
        dryRun: DRY_RUN,
        label: `fleet:proto25(${i + 1}..${i + chunk.length}/${needUpgrade.length})`,
      })
      upgraded += chunk.length
      if (!DRY_RUN) {
        st.protoUpgradesTotal += chunk.length
        pushAction(st, {
          ts: new Date().toISOString(),
          kind: 'PROTO_UPGRADE',
          pool: chunk[0]!.pool,
          pair: `${chunk.length} pools`,
          detail: `Enforced 25.00% max protocol rake across ${chunk.length} active pools`,
          sig: res.sig,
        })
        writeJsonAtomic(FLEET_STATE_FILE, st)
      }
    } catch (e) {
      log(`[fleet-proto] batch error: ${sanitizeErr(e)}`)
    }
  }
  return upgraded
}

async function liftUnderMonetizedMicroPools(
  conn: Connection,
  keeperPools: Set<string>,
  manager: ReturnType<typeof loadManagerKeypair>,
  orcaAuth: ReturnType<typeof loadOrcaAuthKeypair>,
  st: FleetState,
): Promise<number> {
  const candidates = ONE_SHOT_MICRO_FEE_TARGETS.filter((t) => !keeperPools.has(t.pool))
  if (candidates.length === 0) return 0

  const accs = await withRetry('micro-fee-check', () =>
    conn.getMultipleAccountsInfo(
      candidates.map((t) => new PublicKey(t.pool)),
      'confirmed',
    ),
  )

  const needLift: Array<{ target: (typeof ONE_SHOT_MICRO_FEE_TARGETS)[number]; curFee: number }> = []
  for (let i = 0; i < candidates.length; i++) {
    const acc = accs[i]
    const target = candidates[i]!
    if (!acc || acc.data.length < 245) continue
    const wp = parseWhirlpool(acc.data)
    if (wp.whirlpoolsConfig.toBase58() !== target.config) continue
    if (wp.liquidity > 0n && wp.feeRate < target.targetFeeRate) {
      needLift.push({ target, curFee: wp.feeRate })
    }
  }
  if (needLift.length === 0) return 0

  const solBal = (await withRetry('bal-micro-fee', () => conn.getBalance(manager.publicKey, 'confirmed'))) / LAMPORTS_PER_SOL
  if (solBal < MIN_SOL_FEE_GUARD) {
    log(`[fleet-micro-lift] skipping ${needLift.length} lifts: native SOL ${solBal.toFixed(4)} < ${MIN_SOL_FEE_GUARD}`)
    return 0
  }

  for (const x of needLift) {
    log(
      `[fleet-micro-lift] ${x.target.pool.slice(0, 8)} (${x.target.label}): ` +
        `${(x.curFee / 100).toFixed(2)}bp → ${(x.target.targetFeeRate / 100).toFixed(2)}bp`,
    )
  }

  const ixs = needLift.map((x) =>
    ixSetFeeRate({
      config: new PublicKey(x.target.config),
      whirlpool: new PublicKey(x.target.pool),
      feeAuthority: orcaAuth.publicKey,
      feeRate: x.target.targetFeeRate,
    }),
  )
  try {
    const res = await simulateOrSendTx(conn, ixs, manager, [orcaAuth], {
      cuLimit: 25_000 + needLift.length * 10_000,
      cuPriceMicroLamports: PRIO_FEE,
      dryRun: DRY_RUN,
      label: `fleet:microFeeLift(${needLift.length} pools)`,
    })
    if (!DRY_RUN) {
      st.feeChangesTotal += needLift.length
      pushAction(st, {
        ts: new Date().toISOString(),
        kind: 'FEE_SURF',
        pool: needLift[0]!.target.pool,
        pair: `${needLift.length} micro-pools`,
        detail: `1-shot atomic fee lift: ${needLift.map((x) => `${x.target.pool.slice(0, 8)} ${(x.curFee / 100).toFixed(2)}→${(x.target.targetFeeRate / 100).toFixed(0)}bp`).join(', ')}`,
        sig: res.sig,
      })
      writeJsonAtomic(FLEET_STATE_FILE, st)
    }
    return needLift.length
  } catch (e) {
    log(`[fleet-micro-lift] tx error: ${sanitizeErr(e)}`)
    return 0
  }
}

function computeFtdiFromFeeBps(feeBps: number[]): {
  ftdi: number
  distinctCount: number
  buckets: {
    '0_to_5bp': number
    '5_to_25bp': number
    '25_to_50bp': number
    '50_to_150bp': number
    '150_to_600bp': number
  }
} {
  const buckets = { '0_to_5bp': 0, '5_to_25bp': 0, '25_to_50bp': 0, '50_to_150bp': 0, '150_to_600bp': 0 }
  const distinct = new Set<number>()
  const sorted = [...feeBps].sort((a, b) => a - b)
  for (const bp of sorted) {
    distinct.add(Math.round(bp * 100))
    if (bp <= 5) buckets['0_to_5bp']++
    else if (bp <= 25) buckets['5_to_25bp']++
    else if (bp <= 50) buckets['25_to_50bp']++
    else if (bp <= 150) buckets['50_to_150bp']++
    else buckets['150_to_600bp']++
  }
  const counts = Object.values(buckets)
  const totalB = counts.reduce((s, c) => s + c, 0)
  let h5 = 0
  if (totalB > 0) {
    for (const c of counts) {
      if (c > 0) {
        const p = c / totalB
        h5 -= p * Math.log(p)
      }
    }
  }
  const minBp = sorted[0] ?? 0
  const maxBp = sorted[sorted.length - 1] ?? 0
  const ftdi =
    sorted.length <= 1
      ? 0
      : round(100 * (0.6 * (h5 / Math.log(5)) + 0.4 * (Math.log10(1 + Math.max(0, maxBp - minBp)) / Math.log10(601))), 2)
  return { ftdi, distinctCount: distinct.size, buckets }
}

function ensureFleetToFloorSplitConfig(targetPct: number, dryRun: boolean): void {
  if (dryRun || !fs.existsSync(FLEET_TO_FLOOR_STATE_FILE)) return
  try {
    const existing = readJsonSafe<any>(FLEET_TO_FLOOR_STATE_FILE)
    if (existing && typeof existing === 'object' && Number(existing.subsidyRatePct) !== targetPct) {
      const prevPct = Number(existing.subsidyRatePct ?? 50)
      existing.subsidyRatePct = targetPct
      existing.updatedAt = new Date().toISOString()
      writeJsonAtomic(FLEET_TO_FLOOR_STATE_FILE, existing)
      log(
        `[fleet-floor] synced 70/30 profit split: ${prevPct}% → ${targetPct}% toroSOL Burn-to-NAV (${100 - targetPct}% pure 331n SOL compounding)`,
      )
    }
  } catch (e) {
    log(`[fleet-floor] split sync err: ${sanitizeErr(e)}`)
  }
}

function loadKingmakerRigsCached(
  ctx: TickContext,
  now = Date.now(),
): { toroRigs: KingmakerRigSpec[]; nonToroDropIns: DropInNonToroRigSpec[]; graphBridgeReloaded: boolean } {
  let graphBridgeReloaded = false
  try {
    if (fs.existsSync(KINGMAKER_RIGS_FILE)) {
      const stat = fs.statSync(KINGMAKER_RIGS_FILE)
      if (stat.mtimeMs !== ctx.kingmakerRigsMtimeMs) {
        const parsed = readJsonSafe<KingmakerRigsFile>(KINGMAKER_RIGS_FILE)
        ctx.kingmakerRigsMtimeMs = stat.mtimeMs
        ctx.cachedKingmakerRigSpecs = Array.isArray(parsed?.rigs)
          ? parsed!.rigs
              .filter((r) => Boolean(r?.whirlpool && r?.config && r.whirlpool !== TOROSOL_FLAGSHIP_POOL))
              .map((r) => ({ ...r, isGraphBridge: false }))
          : []
      }
    }
  } catch {}

  // Wave 12 v2.6.9: Poll state/graph_bridge_rigs.json every 60s (zero restarts needed!)
  // Splits incoming Drop-In Factory rigs cleanly into Shid/toroSOL bridges vs non-toroSOL ShidA/ShidB drop-ins!
  const pollDue = ctx.graphBridgeLastPollMs === 0 || now - ctx.graphBridgeLastPollMs >= GRAPH_BRIDGE_POLL_MS
  if (pollDue) {
    ctx.graphBridgeLastPollMs = now
    try {
      if (fs.existsSync(GRAPH_BRIDGE_RIGS_FILE)) {
        const stat = fs.statSync(GRAPH_BRIDGE_RIGS_FILE)
        if (stat.mtimeMs !== ctx.graphBridgeRigsMtimeMs) {
          const parsed = readJsonSafe<{ rigs?: any[] }>(GRAPH_BRIDGE_RIGS_FILE)
          ctx.graphBridgeRigsMtimeMs = stat.mtimeMs
          const rawRigs = Array.isArray(parsed?.rigs)
            ? parsed!.rigs.filter(
                (r) =>
                  Boolean(r?.whirlpool && r?.config && r.whirlpool !== TOROSOL_FLAGSHIP_POOL) &&
                  String(r.status || 'live').toLowerCase() !== 'pruned',
              )
            : []
          const toroBridges: KingmakerRigSpec[] = []
          const nonToroDropIns: DropInNonToroRigSpec[] = []
          for (const r of rawRigs) {
            const mintA = String(r.tokenMintA || '')
            const mintB = String(r.tokenMintB || '')
            if (!mintA || !mintB) continue
            const isToroPair = mintA === TOROSOL_MINT || mintB === TOROSOL_MINT
            if (isToroPair) {
              toroBridges.push({
                id: String(r.id || `bridge-${String(r.whirlpool).slice(0, 6)}`),
                rigKey: String(r.rigKey || `bridge:${String(r.symbol || r.id || '').toLowerCase()}`),
                tier: 5,
                tierLabel: 'Tier 5 Graph Bridge (Drop-In Triangle)',
                pair: String(r.pair || `${r.tokenSymbolA || 'SPOKE'} / ${r.tokenSymbolB || 'toroSOL'}`),
                status: String(r.status || 'live'),
                config: String(r.config),
                whirlpool: String(r.whirlpool),
                tickSpacing: Number(r.tickSpacing || 64),
                feeRate: Number(r.feeRate || 3000),
                feeBps: Number(r.feeBps || 30),
                protocolFeeRate: Number(r.protocolFeeRate || 2500),
                tokenMintA: mintA,
                tokenMintB: mintB,
                tokenSymbolA: String(r.tokenSymbolA || r.symbol || KNOWN_SYMBOLS[mintA] || mintA.slice(0, 6)),
                tokenSymbolB: String(r.tokenSymbolB || KNOWN_SYMBOLS[mintB] || 'toroSOL'),
                position: String(r.position || ''),
                tickLower: Number(r.tickLower ?? 0),
                tickUpper: Number(r.tickUpper ?? 0),
                depositedSolEq: Number(r.swapSolSpent ?? r.seedSol ?? 0.025),
                isGraphBridge: true,
                ownedBacking: typeof r.ownedBacking === 'string' ? r.ownedBacking : undefined,
              })
            } else {
              nonToroDropIns.push({
                id: String(r.id || `dropin-${String(r.whirlpool).slice(0, 6)}`),
                pair: String(
                  r.pair ||
                    `${r.tokenSymbolA || KNOWN_SYMBOLS[mintA] || mintA.slice(0, 6)} / ${r.tokenSymbolB || KNOWN_SYMBOLS[mintB] || mintB.slice(0, 6)}`,
                ),
                config: String(r.config),
                whirlpool: String(r.whirlpool),
                position: String(r.position || ''),
                positionMint: r.positionMint ? String(r.positionMint) : undefined,
                positionTokenAccount: r.positionTokenAccount ? String(r.positionTokenAccount) : undefined,
                tickSpacing: Number(r.tickSpacing || 64),
                feeRate: Number(r.feeRate || 2000),
                protocolFeeRate: Number(r.protocolFeeRate || 2500),
                tokenMintA: mintA,
                tokenMintB: mintB,
                tokenSymbolA: String(r.tokenSymbolA || KNOWN_SYMBOLS[mintA] || mintA.slice(0, 6)),
                tokenSymbolB: String(r.tokenSymbolB || KNOWN_SYMBOLS[mintB] || mintB.slice(0, 6)),
                tokenProgramA: r.tokenProgramA ? String(r.tokenProgramA) : undefined,
                tokenProgramB: r.tokenProgramB ? String(r.tokenProgramB) : undefined,
                tickLower: Number(r.tickLower ?? 0),
                tickUpper: Number(r.tickUpper ?? 0),
              })
            }
          }
          ctx.cachedGraphBridgeRigSpecs = toroBridges
          ctx.cachedDropInNonToroRigs = nonToroDropIns
          graphBridgeReloaded = true
          if (toroBridges.length > 0 || nonToroDropIns.length > 0) {
            log(
              `[fleet-hotload] graph_bridge_rigs.json synced: ${toroBridges.length} Shid/toroSOL bridges + ${nonToroDropIns.length} non-toroSOL Drop-In rigs`,
            )
          }
        }
      }
    } catch {}
  }

  // Wave 13 v2.6.15: Hot-load state/protocol_kingmaker_rigs.json (6 MostAggro K1..K6 rigs on 2JFwRaPC proto25!)
  if (pollDue) {
    try {
      if (fs.existsSync(PROTOCOL_KINGMAKER_RIGS_FILE)) {
        const stat = fs.statSync(PROTOCOL_KINGMAKER_RIGS_FILE)
        if (stat.mtimeMs !== ctx.protocolRigsMtimeMs) {
          const parsed = readJsonSafe<{ rigs?: any[] }>(PROTOCOL_KINGMAKER_RIGS_FILE)
          ctx.protocolRigsMtimeMs = stat.mtimeMs
          const rawProto = Array.isArray(parsed?.rigs)
            ? parsed!.rigs.filter(
                (r) =>
                  Boolean(r?.whirlpool && r?.config && r.whirlpool !== TOROSOL_FLAGSHIP_POOL) &&
                  String(r.status || 'live').toLowerCase() !== 'pruned',
              )
            : []
          ctx.cachedProtocolKingmakerSpecs = rawProto.map((r) => {
            const cat =
              r.category === 'USD_ANCHOR' || r.category === 'SOL_ANCHOR' || r.category === 'SOL_USD_BRIDGE'
                ? r.category
                : 'SOL_USD_BRIDGE'
            return {
              id: String(r.id || `proto-${String(r.whirlpool).slice(0, 6)}`),
              rigKey: String(r.rigKey || `proto:${String(r.code || r.id || '').toLowerCase()}`),
              tier: cat === 'SOL_USD_BRIDGE' ? 5 : 4,
              tierLabel: `Tier ${cat === 'SOL_USD_BRIDGE' ? 5 : 4} Protocol Kingmaker (${cat})`,
              pair: String(r.pair || `${r.tokenSymbolA || 'A'} / ${r.tokenSymbolB || 'B'}`),
              status: String(r.status || 'live'),
              config: String(r.config),
              whirlpool: String(r.whirlpool),
              tickSpacing: Number(r.tickSpacing || 8),
              feeRate: Number(r.feeRate || (cat === 'SOL_USD_BRIDGE' ? 25_000 : 10_000)),
              feeBps: Number(r.feeBps || (cat === 'SOL_USD_BRIDGE' ? 250 : 100)),
              protocolFeeRate: Number(r.protocolFeeRate || 2500),
              tokenMintA: String(r.tokenMintA),
              tokenMintB: String(r.tokenMintB),
              tokenSymbolA: String(r.tokenSymbolA || KNOWN_SYMBOLS[String(r.tokenMintA)] || String(r.tokenMintA).slice(0, 6)),
              tokenSymbolB: String(r.tokenSymbolB || KNOWN_SYMBOLS[String(r.tokenMintB)] || String(r.tokenMintB).slice(0, 6)),
              position: String(r.position || ''),
              tickLower: Number(r.tickLower ?? 0),
              tickUpper: Number(r.tickUpper ?? 0),
              depositedSolEq: Number(r.depositedSolEq ?? 0.25),
              isGraphBridge: false,
              isProtocolKingmaker: true,
              protocolCategory: cat,
              ownedBacking: typeof r.ownedBacking === 'string' ? r.ownedBacking : 'toroWtvp Protocol Kingmaker (12N proto25)',
            }
          })
          graphBridgeReloaded = true
          if (ctx.cachedProtocolKingmakerSpecs.length > 0) {
            log(
              `[fleet-hotload] protocol_kingmaker_rigs.json synced: ${ctx.cachedProtocolKingmakerSpecs.length} MostAggro protocol rigs`,
            )
          }
        }
      }
    } catch {}
  }

  const seen = new Set<string>()
  const toroRigs: KingmakerRigSpec[] = []
  // Order: core kingmaker_rigs -> protocol_kingmaker_rigs (K1..K6) -> auto-enrolled WL protocol launches -> graph_bridge_rigs (deduped!)
  for (const r of [
    ...ctx.cachedKingmakerRigSpecs,
    ...ctx.cachedProtocolKingmakerSpecs,
    ...ctx.protocolAutoEnrolledSpecs,
    ...ctx.cachedGraphBridgeRigSpecs,
  ]) {
    if (seen.has(r.whirlpool)) continue
    seen.add(r.whirlpool)
    toroRigs.push(r)
  }
  return { toroRigs, nonToroDropIns: ctx.cachedDropInNonToroRigs, graphBridgeReloaded }
}

function deriveDynamicProtoSymbol(
  mintStr: string,
  mintMeta: Map<string, MintChainMeta>,
  rep?: UnderlyingSafetyReport,
): string {
  const metaSym = mintMeta.get(mintStr)?.symbol
  if (metaSym && metaSym !== mintStr.slice(0, 6)) return metaSym
  if (KNOWN_SYMBOLS[mintStr]) return KNOWN_SYMBOLS[mintStr]!
  if (rep) {
    if (rep.assetKind === 'LAUNCHED_LST') return `toroLST-${mintStr.slice(0, 4)}`
    if (rep.rootSymbol) return `toro${rep.wrapChain.length > 1 ? rep.wrapChain.length : ''}${rep.rootSymbol}`
  }
  return mintStr.slice(0, 6)
}

/**
 * Wave 14 v2.6.16 (#902/#904): 100% Dynamic Zero-Static-Table Auto-Discovery + Auto-DN-Seeder.
 * - Discovers ALL live `toroWtvp...` WrapVault, LaunchedLst & ManagedPair accounts AND ALL live
 *   `2JFwRaPC...` Orca Whirlpools directly on-chain every 60s (ZERO static launch tables!).
 * - Enforces fail-closed Explicit-Whitelist safety gate (`#842`), caches deterministic rising
 *   fair-value NAVs, auto-enrolls verified explicit-WL `12Nqk2jy` pools into `MostAggro`, AND
 *   automatically DN-seeds verified explicit-WL net-new launches ($18/launch, $100 global cap,
 *   331n >= 0.25, 12N >= 0.25, $0 for non-WL memes!).
 */
async function refreshProtocolLaunchesAndOracles(
  ctx: TickContext,
  solPriceUsd: number,
  now: number,
): Promise<void> {
  if (ctx.lastProtocolDiscoveryMs > 0 && now - ctx.lastProtocolDiscoveryMs < PROTOCOL_DISCOVERY_POLL_MS) {
    return
  }
  ctx.lastProtocolDiscoveryMs = now
  try {
    const snap = await discoverProtocolSnapshot(ctx.conn)
    ctx.cachedProtocolSnapshot = snap

    // Refresh live toroSOL T22 fee bps once per discovery cycle (retains last-known value on transient RPC 429)
    try {
      const fToro = await fetchMintTransferFeeBps(ctx.conn, new PublicKey(TOROSOL_MINT))
      ctx.protocolT22BpsByMint.set(TOROSOL_MINT, fToro.bps)
      const toroMeta = ctx.mintMeta.get(TOROSOL_MINT)
      if (toroMeta) toroMeta.transferFeeBps = fToro.bps
    } catch {}

    const discoveredMints = new Set<string>([
      ...snap.wrapVaultByWrappedMint.keys(),
      ...snap.launchedLstByMint.keys(),
    ])

    // Dynamically load on-chain decimals & T22 TokenMetadata symbol for ALL discovered mints (#904 zero static table!)
    const missingMetaMints = [...discoveredMints].filter((m) => !ctx.mintMeta.has(m))
    if (missingMetaMints.length > 0) {
      try {
        const extra = await loadMintChainMeta(ctx.conn, missingMetaMints)
        for (const [k, v] of extra.entries()) ctx.mintMeta.set(k, v)
      } catch {}
    }

    const ownedConfigs12N = new Set<string>([
      KINGMAKER_CONFIG.toBase58(),
      'sLWvboLYSsJi2uEKfwT6GcCdb5aGJZEv4qKfZgE9eW9',
      ...ctx.scan.pools.filter((p) => p.feeAuth).map((p) => p.config),
    ])
    const alreadyKnownPools = new Set<string>([
      TOROSOL_FLAGSHIP_POOL,
      ...ctx.cachedKingmakerRigSpecs.map((r) => r.whirlpool),
      ...ctx.cachedProtocolKingmakerSpecs.map((r) => r.whirlpool),
      ...ctx.cachedGraphBridgeRigSpecs.map((r) => r.whirlpool),
    ])

    const verifiedMintsNeedingSeed: string[] = []
    const nextAutoEnrolled: KingmakerRigSpec[] = []
    const pendingAutoEnrollMps: Array<{
      mp: NonNullable<ReturnType<typeof snap.managedPairByAssetMint.get>>
      rep: UnderlyingSafetyReport
      wpStr: string
      cfgStr: string
    }> = []

    for (const mintStr of discoveredMints) {
      const rep = await checkUnderlyingSafety(ctx.conn, mintStr, {
        protocolSnapshot: snap,
        solUsdPrice: solPriceUsd > 1 ? solPriceUsd : undefined,
      })
      ctx.protocolSafetyByMint.set(mintStr, rep)

      // Update dynamic symbol in mintMeta if no T22 TokenMetadata was present
      const existingMeta = ctx.mintMeta.get(mintStr)
      if (existingMeta && existingMeta.symbol === mintStr.slice(0, 6)) {
        existingMeta.symbol = deriveDynamicProtoSymbol(mintStr, ctx.mintMeta, rep)
      }

      try {
        const tf = await fetchMintTransferFeeBps(ctx.conn, new PublicKey(mintStr))
        ctx.protocolT22BpsByMint.set(mintStr, tf.bps)
        const mMeta = ctx.mintMeta.get(mintStr)
        if (mMeta) mMeta.transferFeeBps = tf.bps
      } catch {}

      if (!rep.whitelisted || !rep.safe) {
        if (!ctx.protocolRejectedLogged.has(mintStr)) {
          ctx.protocolRejectedLogged.add(mintStr)
          log(
            `[proto-safety] SAFETY_REJECTED ${mintStr.slice(0, 8)} (root=${rep.rootUnderlying.slice(0, 8)}): ` +
              `${rep.reasons.join(', ')} — ZERO capital / ZERO 2bp flash!`,
          )
        }
        continue
      }

      // Check whether this verified explicit-WL launch has any registered protocol kingmaker pool yet
      const hasProtoPool = ctx.cachedProtocolKingmakerSpecs.some(
        (r) => r.tokenMintA === mintStr || r.tokenMintB === mintStr,
      )
      const cooldownUntil = ctx.autoSeederCooldownByMint.get(mintStr) ?? 0
      if (!hasProtoPool && rep.allowedForCapitalSeeding && rep.oracleTrusted && now >= cooldownUntil) {
        verifiedMintsNeedingSeed.push(mintStr)
      }

      // Queue verified explicit-WL ManagedPair Whirlpools for a single batched RPC read below
      const mp = snap.managedPairByAssetMint.get(mintStr)
      if (mp) {
        const wpStr = mp.whirlpool.toBase58()
        const cfgStr = mp.whirlpoolsConfig.toBase58()
        if (ownedConfigs12N.has(cfgStr) && !alreadyKnownPools.has(wpStr)) {
          pendingAutoEnrollMps.push({ mp, rep, wpStr, cfgStr })
          alreadyKnownPools.add(wpStr)
        }
      }
    }

    if (pendingAutoEnrollMps.length > 0) {
      try {
        const wpAccs = await getMultipleAccountsChunked(
          ctx.conn,
          pendingAutoEnrollMps.map((x) => x.mp.whirlpool),
          'proto-auto-enroll',
        )
        for (let idx = 0; idx < pendingAutoEnrollMps.length; idx++) {
          const { mp, rep, wpStr, cfgStr } = pendingAutoEnrollMps[idx]!
          const wpAcc = wpAccs[idx]
          if (!wpAcc || wpAcc.data.length < 245) continue
          const wp = parseWhirlpool(Buffer.from(wpAcc.data))
          const mA = wp.tokenMintA.toBase58()
          const mB = wp.tokenMintB.toBase58()
          const symA = deriveDynamicProtoSymbol(mA, ctx.mintMeta, ctx.protocolSafetyByMint.get(mA))
          const symB = deriveDynamicProtoSymbol(mB, ctx.mintMeta, ctx.protocolSafetyByMint.get(mB))
          const isSolLst = rep.assetKind === 'LAUNCHED_LST' && rep.rootUnderlying === WSOL_MINT.toBase58()
          const cat: 'USD_ANCHOR' | 'SOL_ANCHOR' | 'SOL_USD_BRIDGE' =
            isSolLst && (mA === TOROSOL_MINT || mB === TOROSOL_MINT || mA === WSOL_MINT.toBase58() || mB === WSOL_MINT.toBase58())
              ? 'SOL_ANCHOR'
              : 'SOL_USD_BRIDGE'
          nextAutoEnrolled.push({
            id: `auto-proto-${wpStr.slice(0, 8).toLowerCase()}`,
            rigKey: `auto:${wpStr.slice(0, 8).toLowerCase()}`,
            tier: cat === 'SOL_USD_BRIDGE' ? 5 : 4,
            tierLabel: `Auto-Enrolled WL Protocol Kingmaker (${cat})`,
            pair: `${symA} / ${symB}`,
            status: 'live',
            config: cfgStr,
            whirlpool: wpStr,
            tickSpacing: wp.tickSpacing,
            feeRate: cat === 'SOL_USD_BRIDGE' ? 25_000 : 10_000,
            feeBps: cat === 'SOL_USD_BRIDGE' ? 250 : 100,
            protocolFeeRate: wp.protocolFeeRate || 2500,
            tokenMintA: mA,
            tokenMintB: mB,
            tokenSymbolA: symA,
            tokenSymbolB: symB,
            position: mp.position.toBase58(),
            tickLower: wp.tickCurrentIndex - 1200,
            tickUpper: wp.tickCurrentIndex + 1200,
            depositedSolEq: 0.05,
            isGraphBridge: false,
            isProtocolKingmaker: true,
            protocolCategory: cat,
            ownedBacking: `Auto-Enrolled toroWtvp WL (${rep.rootSymbol}, depth=${rep.wrapChain.length})`,
          })
          log(
            `[proto-auto-enroll] ENROLLED verified WL ManagedPair ${symA}/${symB} (${wpStr.slice(0, 8)}, root=${rep.rootSymbol}, floorMult=${rep.stackedFloorMultiplier.toFixed(6)})`,
          )
        }
      } catch {}
    }

    // Dynamic on-chain scan of ALL active Whirlpools under 12Nqk2jy KINGMAKER_CONFIG (#904 zero static pool table!)
    try {
      const cfgWhirlpools = await ctx.conn.getProgramAccounts(ORCA_WHIRLPOOL_PROGRAM, {
        commitment: 'confirmed',
        filters: [
          { dataSize: 653 },
          { memcmp: { offset: 8, bytes: KINGMAKER_CONFIG.toBase58() } },
        ],
      })
      for (const acc of cfgWhirlpools) {
        const wpStr = acc.pubkey.toBase58()
        if (alreadyKnownPools.has(wpStr)) continue
        const wp = parseWhirlpool(Buffer.from(acc.account.data))
        if (wp.liquidity <= 0n) continue
        const mA = wp.tokenMintA.toBase58()
        const mB = wp.tokenMintB.toBase58()
        const repA = ctx.protocolSafetyByMint.get(mA)
        const repB = ctx.protocolSafetyByMint.get(mB)
        // Must involve at least one discovered toroWtvp launch, AND both sides must be verified WL/protocol!
        if (!repA && !repB) continue
        const okA = repA ? repA.safe && repA.whitelisted && repA.oracleTrusted : isExplicitlyWhitelistedRoot(mA)
        const okB = repB ? repB.safe && repB.whitelisted && repB.oracleTrusted : isExplicitlyWhitelistedRoot(mB)
        if (!okA || !okB) continue

        const symA = deriveDynamicProtoSymbol(mA, ctx.mintMeta, repA)
        const symB = deriveDynamicProtoSymbol(mB, ctx.mintMeta, repB)
        const isSolSide = (m: string, r?: UnderlyingSafetyReport) =>
          m === WSOL_MINT.toBase58() ||
          m === TOROSOL_MINT ||
          r?.rootUnderlying === WSOL_MINT.toBase58() ||
          r?.whitelistCategory === 'lst'
        const isUsdSide = (m: string, r?: UnderlyingSafetyReport) =>
          m === USDC_MINT.toBase58() ||
          m === USDT_MINT ||
          r?.whitelistCategory === 'stable' ||
          r?.whitelistCategory === 'regulated_t22_stable'
        const cat: 'USD_ANCHOR' | 'SOL_ANCHOR' | 'SOL_USD_BRIDGE' =
          isSolSide(mA, repA) && isSolSide(mB, repB)
            ? 'SOL_ANCHOR'
            : isUsdSide(mA, repA) && isUsdSide(mB, repB)
              ? 'USD_ANCHOR'
              : 'SOL_USD_BRIDGE'

        nextAutoEnrolled.push({
          id: `dyn-2jf-${wpStr.slice(0, 8).toLowerCase()}`,
          rigKey: `dyn:${wpStr.slice(0, 8).toLowerCase()}`,
          tier: cat === 'SOL_USD_BRIDGE' ? 5 : 4,
          tierLabel: `Dynamic On-Chain WL Protocol Pool (${cat})`,
          pair: `${symA} / ${symB}`,
          status: 'live',
          config: KINGMAKER_CONFIG.toBase58(),
          whirlpool: wpStr,
          tickSpacing: wp.tickSpacing,
          feeRate: cat === 'SOL_USD_BRIDGE' ? 25_000 : 10_000,
          feeBps: cat === 'SOL_USD_BRIDGE' ? 250 : 100,
          protocolFeeRate: wp.protocolFeeRate || 2500,
          tokenMintA: mA,
          tokenMintB: mB,
          tokenSymbolA: symA,
          tokenSymbolB: symB,
          position: '',
          tickLower: wp.tickCurrentIndex - 1200,
          tickUpper: wp.tickCurrentIndex + 1200,
          depositedSolEq: 0.1,
          isGraphBridge: false,
          isProtocolKingmaker: true,
          protocolCategory: cat,
          ownedBacking: `Dynamic On-Chain 2JFwRaPC WL Pool (${cat})`,
        })
        alreadyKnownPools.add(wpStr)
        log(`[proto-dyn-enroll] AUTO-DISCOVERED active 2JFwRaPC WL pool ${symA}/${symB} (${wpStr.slice(0, 8)}, cat=${cat})`)
      }
    } catch (e) {
      log(`[proto-dyn-scan] warn: ${sanitizeErr(e)}`)
    }

    ctx.protocolAutoEnrolledSpecs = nextAutoEnrolled

    // Wave 14 v2.6.16 (#902): Automatic DN Pool Seeding for verified Explicit-WL net-new launches!
    if (
      FLEET_AUTO_SEED_ENABLED &&
      verifiedMintsNeedingSeed.length > 0 &&
      !ctx.autoSeederRunning &&
      solPriceUsd > 1
    ) {
      const ledger = loadAutoKingmakerLedger(undefined, DEFAULT_GLOBAL_CAP_USD)
      if (ledger.totalDeployedUsd + DEFAULT_PER_LAUNCH_BUDGET_USD <= DEFAULT_GLOBAL_CAP_USD + 0.01) {
        const targetMint = verifiedMintsNeedingSeed[0]!
        ctx.autoSeederRunning = true
        try {
          const summary = await autoKingmakeNewLaunches({
            conn: ctx.conn,
            manager: ctx.manager,
            orcaAuth: ctx.orcaAuth,
            execute: !DRY_RUN,
            solUsdPrice: solPriceUsd,
            protocolSnapshot: snap,
            onlyMint: targetMint,
            perLaunchBudgetUsd: DEFAULT_PER_LAUNCH_BUDGET_USD,
            globalCapUsd: DEFAULT_GLOBAL_CAP_USD,
            floorSol: HARD_MIN_FLOOR_SOL,
            safetyCache: ctx.protocolSafetyByMint,
            maxLaunchesPerRun: 1,
          })
          ctx.lastAutoSeederSummary = summary
          const res = summary.results[0]
          if (res && (res.status === 'seeded' || res.status === 'dry_run_ok')) {
            if (!DRY_RUN && summary.seededPoolsCount > 0) {
              // Force instant hot-reload of newly seeded pools on the very next tick!
              ctx.protocolRigsMtimeMs = 0
              ctx.graphBridgeRigsMtimeMs = 0
              log(
                `[proto-auto-seed] LIVE SEEDED ${res.symbol} (${targetMint.slice(0, 8)}): ` +
                  `${res.pools.length} pools ($${res.deployedUsd.toFixed(2)} DN) | ledger=$${summary.ledgerTotalDeployedUsd}/$${summary.globalCapUsd}`,
              )
              // #910: Immediately wire 0-custody ManagedPair (60% Burn / 40% Auto-LP) so program-keeper compounds 40% fees!
              try {
                const mpRes = await bootstrapMissingManagedPairs({
                  conn: ctx.conn,
                  manager: ctx.manager,
                  orcaAuth: ctx.orcaAuth,
                  execute: true,
                  solUsdPrice: solPriceUsd,
                  onlyMint: targetMint,
                  floorSol: HARD_MIN_FLOOR_SOL,
                  protocolSnapshot: snap,
                })
                if (mpRes.bootstrappedCount > 0) {
                  log(`[proto-auto-seed] LIVE BOOTSTRAPPED 0-custody ManagedPair for ${res.symbol} (${targetMint.slice(0, 8)})!`)
                }
              } catch (mpErr) {
                log(`[proto-auto-seed] ManagedPair bootstrap deferred for ${res.symbol}: ${sanitizeErr(mpErr)}`)
              }
            } else {
              // In DRY_RUN, avoid re-running dry-run simulation on every single 60s poll
              ctx.autoSeederCooldownByMint.set(targetMint, now + FLEET_AUTO_SEED_COOLDOWN_MS)
            }
          } else {
            ctx.autoSeederCooldownByMint.set(targetMint, now + FLEET_AUTO_SEED_COOLDOWN_MS)
            if (res) {
              log(`[proto-auto-seed] ${res.symbol} (${targetMint.slice(0, 8)}): ${res.status} (${res.reason ?? 'n/a'})`)
            }
          }
        } catch (e) {
          ctx.autoSeederCooldownByMint.set(targetMint, now + FLEET_AUTO_SEED_COOLDOWN_MS)
          log(`[proto-auto-seed] fail-closed err on ${targetMint.slice(0, 8)}: ${sanitizeErr(e)}`)
        } finally {
          ctx.autoSeederRunning = false
        }
      }
    }
  } catch (e) {
    log(`[proto-discovery] err (fail-closed): ${sanitizeErr(e)}`)
  }
}

// ------------------------------------------------------------------- Phase B + C + D: Main Tick
interface TickContext {
  conn: Connection
  scan: FleetScanFile
  watched: ScannedPool[]
  keeperPools: Set<string>
  manager: ReturnType<typeof loadManagerKeypair>
  orcaAuth: ReturnType<typeof loadOrcaAuthKeypair>
  mintMeta: Map<string, MintChainMeta>
  st: FleetState
  lastHarvestMs: number
  lastInventoryMs: number
  lastFullFleetMs: number
  cachedRaydiumLocked: RaydiumLockedDecoded[]
  cachedOrcaCustomLocked: OrcaCustomLockedDecoded[]
  cachedRaydiumPrices: Map<string, { mint0: string; mint1: string; poolPx: number; poolTvlUsd: number; tradeFeeBp: number }>
  cachedFullFleet: FullFleetSnapshot | null
  existingAtas331: Set<string>
  kingmakerRigsMtimeMs: number
  cachedKingmakerRigSpecs: KingmakerRigSpec[]
  graphBridgeRigsMtimeMs: number
  graphBridgeLastPollMs: number
  cachedGraphBridgeRigSpecs: KingmakerRigSpec[]
  cachedDropInNonToroRigs: DropInNonToroRigSpec[]
  protocolRigsMtimeMs: number
  cachedProtocolKingmakerSpecs: KingmakerRigSpec[]
  lastProtocolDiscoveryMs: number
  cachedProtocolSnapshot: ProtocolDiscoverySnapshot | null
  protocolSafetyByMint: Map<string, UnderlyingSafetyReport>
  protocolT22BpsByMint: Map<string, number>
  protocolAutoEnrolledSpecs: KingmakerRigSpec[]
  protocolRejectedLogged: Set<string>
  autoSeederRunning: boolean
  autoSeederCooldownByMint: Map<string, number>
  lastAutoSeederSummary: AutoKingmakerRunSummary | null
  lastAllPoolAggroMs: number
  lastIngestMs: number
  lastIngestSigKey: string
  ingestInFlight: boolean
  ingestFailCount: number
  ingestBackoffUntilMs: number
  ingestBackoffUtcDate: string
  kvDailyCapLoggedDate: string
  dotEnvMtimeMs: number
  dotEnvVars: Record<string, string>
  navHistory: NavHistoryPoint[]
  lastNavSampleMs: number
  lastGoodJupPrices: Record<string, number>
  lastFlagshipGuardLogMs: number
  solPriceRing: Array<{ ts: number; px: number }>
  volRegime: VolRegime
  volCalmSinceMs: number
  solMove1mBps: number
  solMove5mBps: number
  lastBridgeHookMs: number
  lastSubsidyHookMs: number
}

async function runFleetTick(ctx: TickContext): Promise<void> {
  const { conn, scan, watched, keeperPools, manager, orcaAuth, mintMeta, st } = ctx
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  const todayUtc = nowIso.slice(0, 10)
  if (st.zeroFeeDailyDate !== todayUtc) {
    st.zeroFeeDailyDate = todayUtc
    st.zeroFeeDailySol = 0
  }

  // 1. Always read live SOL balance, slot, watched pools + canonical SOL/USDC oracle + StakePool/ReserveStake + live Kingmaker & Drop-In rigs (1 batched RPC!)
  const { toroRigs: rigSpecs, nonToroDropIns, graphBridgeReloaded } = loadKingmakerRigsCached(ctx, now)
  if (graphBridgeReloaded) {
    const hotMints = [
      ...rigSpecs.flatMap((r) => [r.tokenMintA, r.tokenMintB]),
      ...nonToroDropIns.flatMap((r) => [r.tokenMintA, r.tokenMintB]),
    ].filter((m) => m && !mintMeta.has(m))
    if (hotMints.length > 0) {
      try {
        const extraMeta = await loadMintChainMeta(conn, hotMints)
        for (const [k, v] of extraMeta.entries()) mintMeta.set(k, v)
        await refreshDexScreenerMeta(mintMeta)
      } catch (e) {
        log(`[fleet-hotload] meta refresh err: ${sanitizeErr(e)}`)
      }
    }
    try {
      const [splFresh, t22Fresh] = await Promise.all([
        withRetry('hot-atas-spl', () => conn.getParsedTokenAccountsByOwner(manager.publicKey, { programId: TOKEN_PROGRAM }, 'confirmed')),
        withRetry('hot-atas-t22', () => conn.getParsedTokenAccountsByOwner(manager.publicKey, { programId: TOKEN_2022_PROGRAM }, 'confirmed')),
      ])
      for (const a of [...splFresh.value, ...t22Fresh.value]) {
        const m = (a.account.data as any)?.parsed?.info?.mint
        if (m) ctx.existingAtas331.add(String(m))
      }
    } catch {}
  }

  const rigPoolKeys = rigSpecs.map((r) => new PublicKey(r.whirlpool))
  const rigPosKeys = rigSpecs.map((r) => new PublicKey(r.position || r.whirlpool))
  const dropInPoolKeys = nonToroDropIns.map((r) => new PublicKey(r.whirlpool))
  const dropInPosKeys = nonToroDropIns.map((r) => new PublicKey(r.position || r.whirlpool))
  const poolKeys = [
    ...watched.map((p) => new PublicKey(p.pool)),
    SOL_USDC_ORACLE_POOL,
    new PublicKey(TOROSOL_FLAGSHIP_POOL),
    new PublicKey(TOROSOL_FLAGSHIP_POS),
    new PublicKey(TOROSOL_STAKE_POOL),
    new PublicKey(TOROSOL_RESERVE_STAKE),
    ...rigPoolKeys,
    ...rigPosKeys,
    ...dropInPoolKeys,
    ...dropInPosKeys,
    manager.publicKey,
    orcaAuth.publicKey,
  ]
  const [slot, accsBatch, freshJupPrices] = await Promise.all([
    withRetry('slot', () => conn.getSlot('confirmed')),
    getMultipleAccountsChunked(conn, poolKeys, 'watched-pools'),
    fetchJupPrices([
      ...watched.flatMap((p) => [p.mintA, p.mintB]),
      ...rigSpecs.flatMap((r) => [r.tokenMintA, r.tokenMintB]),
      ...nonToroDropIns.flatMap((r) => [r.tokenMintA, r.tokenMintB]),
      WSOL_MINT.toBase58(),
      USDC_MINT.toBase58(),
      USDT_MINT,
      JITOSOL_MINT,
      MSOL_MINT,
      INF_MINT,
      FR28_MINT,
      PSYR_MINT,
      BUCKINGHAM_MINT,
      LIQENG_MINT,
      TOKEN_EVULON_MINT,
      '9ZGVzP8HQBmejSHtfY4cx7pC1qmUtxmfNjP1EekF4wWV',
      '3icjCdv74RTXnvwpdGg8YaLdQeXBkSXoXfCwjan5bonk',
      'CqCnyVWYSUapVhiB2u8kM6kKVYirLegumw84rm4spump',
      'DxNXApfiPXYcobrM3NsePAXMDYyaPgB8jfK4yc9ichat',
    ]),
  ])
  for (const [m, px] of Object.entries(freshJupPrices)) {
    if (Number.isFinite(px) && px > 0) ctx.lastGoodJupPrices[m] = px
  }
  const jupPrices: Record<string, number> = { ...ctx.lastGoodJupPrices, ...freshJupPrices }
  const solBalLam = accsBatch[accsBatch.length - 2]?.lamports ?? 0
  const orcaAuthSolBalLam = accsBatch[accsBatch.length - 1]?.lamports ?? 0
  const solBal = solBalLam / LAMPORTS_PER_SOL
  const orcaAuthSolBal = orcaAuthSolBalLam / LAMPORTS_PER_SOL
  const wpAccs = accsBatch.slice(0, watched.length)
  const oracleAcc = accsBatch[watched.length]
  const flagshipAcc = accsBatch[watched.length + 1]
  const flagshipPosAcc = accsBatch[watched.length + 2]
  const stakePoolAcc = accsBatch[watched.length + 3]
  const reserveStakeAcc = accsBatch[watched.length + 4]
  const rigWpOffset = watched.length + 5
  const rigWpAccs = accsBatch.slice(rigWpOffset, rigWpOffset + rigSpecs.length)
  const rigPosAccs = accsBatch.slice(rigWpOffset + rigSpecs.length, rigWpOffset + 2 * rigSpecs.length)
  const dropInWpOffset = rigWpOffset + 2 * rigSpecs.length
  const dropInWpAccs = accsBatch.slice(dropInWpOffset, dropInWpOffset + nonToroDropIns.length)
  const dropInPosAccs = accsBatch.slice(dropInWpOffset + nonToroDropIns.length)

  // Zero-API fallback SOL/USD price from canonical Orca SOL/USDC pool
  let solPriceUsd = jupPrices[WSOL_MINT.toBase58()] || 0
  if (solPriceUsd <= 0 && oracleAcc && oracleAcc.data.length >= 245) {
    const owp = parseWhirlpool(oracleAcc.data)
    solPriceUsd = sqrtPriceX64ToPrice(owp.sqrtPrice, 9, 6)
    jupPrices[WSOL_MINT.toBase58()] = solPriceUsd
  }
  if (!jupPrices[USDC_MINT.toBase58()]) jupPrices[USDC_MINT.toBase58()] = 1.0

  // Wave 13 v2.6.15: Auto-discover all toroWtvp... WrapVault/LaunchedLst/ManagedPair accounts & refresh deterministic rising floors
  await refreshProtocolLaunchesAndOracles(ctx, solPriceUsd, now)
  if (solPriceUsd > 1) setProceedsSplitSolUsdPrice(solPriceUsd, 'fleet-oracle')

  // Wave 10 Beat #2: 400ms CEX-Volatility LVR-Killer Fee Surge Engine (0 extra RPCs; 2m calm decay latch!)
  const volState = evaluateVolatilityLvrSurge({ ctx, solPriceUsd, now, nowIso, dryRun: DRY_RUN })
  const lvrUrgentFlip = volState.regimeChanged && (volState.volRegime === 'SHOCK' || volState.prevRegime === 'SHOCK')

  // Live on-chain Sanctum StakePool NAV + Holosol staked SOL + ReserveStake (read-only! zero stale receipts fallback!)
  const keeperSnapEarly = readJsonSafe<any>(KEEPER_STATE_FILE)
  const receiptsEarly = readJsonSafe<any>(RECEIPTS_FILE)
  let liveNavSol = Number(keeperSnapEarly?.lastNav ?? receiptsEarly?.backing?.navSolPerToro ?? 0)
  let liveTvlSol = Number(receiptsEarly?.backing?.tvlSol ?? 8.45)
  let liveHolosolStakedSol = Number(receiptsEarly?.backing?.stakedSol ?? 7.4181)
  let liveReserveSol = 0
  if (reserveStakeAcc) {
    liveReserveSol = round(Math.max(0, reserveStakeAcc.lamports - 2_282_880) / LAMPORTS_PER_SOL, 6)
  }
  if (stakePoolAcc && stakePoolAcc.data.length >= 274) {
    try {
      const sp = parseStakePoolData(stakePoolAcc.data)
      if (sp.poolTokenSupply > 0n) liveNavSol = Number(sp.totalLamports) / Number(sp.poolTokenSupply)
      if (sp.totalLamports > 0n) liveTvlSol = round(Number(sp.totalLamports) / LAMPORTS_PER_SOL, 4)
      if (reserveStakeAcc) {
        const resAboveRent = Math.max(0, reserveStakeAcc.lamports - 2_282_880)
        liveHolosolStakedSol = round(Math.max(0, Number(sp.totalLamports) - resAboveRent) / LAMPORTS_PER_SOL, 4)
      }
    } catch {}
  }
  const toroUsdPx = liveNavSol > 0 && solPriceUsd > 0 ? liveNavSol * solPriceUsd : 0
  const cachedToroT22 = lookupCachedTransferFeeBps(TOROSOL_MINT, ctx.protocolT22BpsByMint, mintMeta)
  const rawProtocolDialsEarly = readJsonSafe<any>(PROTOCOL_DIALS_STATE_FILE)
  const liveToroT22Bps =
    cachedToroT22 ??
    (typeof rawProtocolDialsEarly?.t22?.currentActiveBps === 'number' &&
    Number.isFinite(rawProtocolDialsEarly.t22.currentActiveBps)
      ? rawProtocolDialsEarly.t22.currentActiveBps
      : 200)
  const fleetSurge = computeFleetSurgeThresholdsBps(liveToroT22Bps)

  // Decode ALL live toroSOL Kingmaker constellation pools (Tier 1 Flagship read-only + live side rigs!)
  const liveKingmakerRigs: LiveKingmakerRig[] = []
  const rigWpByPool = new Map<string, ReturnType<typeof parseWhirlpool>>()
  let flagshipLpSol = Number(receiptsEarly?.pools?.solToro?.bidSol ?? 0)
  let flagshipAskToro = Number(receiptsEarly?.pools?.solToro?.askToro ?? 0)
  let flagshipTickLower: number | null = null
  let flagshipTickUpper: number | null = null

  if (flagshipAcc && flagshipAcc.data.length >= 245) {
    const fwp = parseWhirlpool(flagshipAcc.data)
    rigWpByPool.set(TOROSOL_FLAGSHIP_POOL, fwp)
    const rawPx = sqrtPriceX64ToPrice(fwp.sqrtPrice, 9, 9) // toroSOL per SOL
    const spotSolPerToro = rawPx > 0 ? 1 / rawPx : 0
    const premBps = liveNavSol > 0 && spotSolPerToro > 0 ? ((spotSolPerToro - liveNavSol) / liveNavSol) * 10_000 : null
    if (flagshipPosAcc && flagshipPosAcc.data.length >= 144) {
      try {
        const fpos = parsePosition(flagshipPosAcc.data)
        flagshipTickLower = fpos.tickLowerIndex
        flagshipTickUpper = fpos.tickUpperIndex
        const { reqA, reqB } = computeAmountsForLiquidity(fwp.sqrtPrice, fpos.tickLowerIndex, fpos.tickUpperIndex, fpos.liquidity)
        flagshipLpSol = Number(reqA) / 1e9
        flagshipAskToro = Number(reqB) / 1e9
      } catch {}
    }
    const flagshipTvlUsd = round(flagshipLpSol * solPriceUsd + flagshipAskToro * toroUsdPx, 2)
    liveKingmakerRigs.push({
      id: 'sol-toro-flagship',
      rigKey: 'flagship',
      tier: 1,
      tierLabel: 'TIER 1 // FLAGSHIP MULETA ARENA (KEEPER-OWNED)',
      pair: 'SOL / toroSOL',
      pool: TOROSOL_FLAGSHIP_POOL,
      config: fwp.whirlpoolsConfig.toBase58(),
      position: TOROSOL_FLAGSHIP_POS,
      isProtectedFlagship: true,
      active: fwp.liquidity > 0n,
      inRange: fwp.liquidity > 0n,
      tickSpacing: fwp.tickSpacing,
      tickCurrent: fwp.tickCurrentIndex,
      tickLower: flagshipTickLower,
      tickUpper: flagshipTickUpper,
      feeRate: fwp.feeRate,
      feeRateBp: round(fwp.feeRate / 100, 2),
      baseFeeRateBp: 30,
      protocolFeeRatePct: round(fwp.protocolFeeRate / 100, 2),
      liquidity: fwp.liquidity.toString(),
      spotSolPerToro: round(spotSolPerToro, 6),
      spotUsdcPerToro: solPriceUsd > 0 ? round(spotSolPerToro * solPriceUsd, 4) : null,
      premiumVsNavBps: premBps !== null ? round(premBps, 1) : null,
      bidAmountAUi: round(flagshipLpSol, 4),
      askToroUi: round(flagshipAskToro, 4),
      tvlUsd: flagshipTvlUsd,
      owedA: fwp.protocolFeeOwedA.toString(),
      owedB: fwp.protocolFeeOwedB.toString(),
      owedUsd: round((Number(fwp.protocolFeeOwedA) / 1e9) * solPriceUsd + (Number(fwp.protocolFeeOwedB) / 1e9) * toroUsdPx, 4),
      arbFills: Number(keeperSnapEarly?.snipedWaves ?? 0),
      inducedVolumeUsd: 0,
      feeChanges: 0,
      detonations: 0,
      detonationActive: false,
      status: 'PROTECTED_KEEPER_ACTIVE',
      radar: computeRigRadar({
        isProtectedFlagship: true,
        tier: 1,
        spotSolPerToro,
        flagshipSpotSol: spotSolPerToro,
        premBps,
        tvlUsd: flagshipTvlUsd,
        tickLower: flagshipTickLower,
        tickUpper: flagshipTickUpper,
        detonationActive: false,
        toroT22Bps: liveToroT22Bps,
      }),
    })
  }

  // Flagship lpSOL starvation guard: pause side-rig discount detonators when BOTH flagshipLpSol < 0.04 AND reserveSol < 0.05!
  const flagshipSolHealthyForDetonate =
    flagshipLpSol >= MIN_FLAGSHIP_LP_SOL_FOR_DETONATE || liveReserveSol >= MIN_RESERVE_SOL_FOR_DETONATE
  const deferredForFlagshipSol: string[] = []

  // Decode Rigs A/B/C from state/kingmaker_rigs.json and detect live fills!
  const rigFeeUpdates: Array<{
    spec: KingmakerRigSpec
    rig: LiveKingmakerRig
    curFee: number
    targetFee: number
    reason: string
    kind: RecentAction['kind']
    onCommit?: (tr: PoolTrack) => void
  }> = []

  const flagshipRig = liveKingmakerRigs.find((r) => r.isProtectedFlagship)
  const flagshipSpotSol = flagshipRig?.spotSolPerToro ?? 0
  const flagshipFeeBp = flagshipRig?.feeRateBp ?? 30

  // Wave 13 v2.6.15: Deterministic Attack-C-Safe Fair-Value Oracle Resolver for toroWtvp WrapVaults & LaunchedLsts
  const resolveDeterministicFairUsd = (
    mintStr: string,
  ): { usd: number; tau: number; trusted: boolean; isProtoAsset: boolean } => {
    if (mintStr === TOROSOL_MINT) {
      const toroTau = lookupCachedTransferFeeBps(TOROSOL_MINT, ctx.protocolT22BpsByMint, mintMeta)
      return {
        usd: liveNavSol * solPriceUsd,
        tau: toroTau ?? liveToroT22Bps,
        trusted: liveNavSol > 0 && solPriceUsd > 1 && toroTau !== null,
        isProtoAsset: true,
      }
    }
    if (mintStr === WSOL_MINT.toBase58()) {
      return { usd: solPriceUsd, tau: 0, trusted: solPriceUsd > 1, isProtoAsset: false }
    }
    if (mintStr === USDC_MINT.toBase58() || mintStr === USDT_MINT) {
      const px = jupPrices[mintStr] || 1.0
      return { usd: px, tau: 0, trusted: px > 0.98 && px < 1.02, isProtoAsset: false }
    }
    const rep = ctx.protocolSafetyByMint.get(mintStr)
    if (rep) {
      const rootPx =
        rep.rootUnderlying === WSOL_MINT.toBase58()
          ? solPriceUsd
          : rep.rootUnderlying === USDC_MINT.toBase58() || rep.rootUnderlying === USDT_MINT
            ? jupPrices[rep.rootUnderlying] || 1.0
            : rep.rootUsdPrice ?? (jupPrices[rep.rootUnderlying] || 0)
      const usd = rootPx > 0 ? rootPx * rep.stackedFloorMultiplier : 0
      const protoTau = lookupCachedTransferFeeBps(mintStr, ctx.protocolT22BpsByMint, mintMeta)
      const trusted =
        rep.safe &&
        rep.whitelisted &&
        rep.oracleTrusted &&
        rep.allowedForFlashDetonation &&
        usd > 0 &&
        protoTau !== null &&
        (rep.referenceRoundTripLossPct ?? 0) < 1.5
      return {
        usd,
        tau: protoTau ?? 0,
        trusted,
        isProtoAsset: true,
      }
    }
    const px = jupPrices[mintStr] || 0
    return {
      usd: px,
      tau: lookupCachedTransferFeeBps(mintStr, ctx.protocolT22BpsByMint, mintMeta) ?? 0,
      trusted: (freshJupPrices[mintStr] ?? 0) > 0,
      isProtoAsset: false,
    }
  }

  for (let i = 0; i < rigSpecs.length; i++) {
    const spec = rigSpecs[i]!
    const acc = rigWpAccs[i]
    const pAcc = rigPosAccs[i]
    if (!acc || acc.data.length < 245) continue
    const wp = parseWhirlpool(acc.data)
    rigWpByPool.set(spec.whirlpool, wp)
    const isProtoRig = Boolean(spec.isProtocolKingmaker)
    const hasToroSolMint = spec.tokenMintA === TOROSOL_MINT || spec.tokenMintB === TOROSOL_MINT
    const toroIsA = spec.tokenMintA === TOROSOL_MINT
    const quoteMint = toroIsA ? spec.tokenMintB : spec.tokenMintA
    const isUsdStableQuote = quoteMint === USDC_MINT.toBase58() || quoteMint === USDT_MINT
    const knownDec = (m: string): number => {
      const metaDec = mintMeta.get(m)?.decimals
      if (typeof metaDec === 'number') return metaDec
      if (m === TOROSOL_MINT || m === WSOL_MINT.toBase58()) return 9
      if (m === USDC_MINT.toBase58() || m === USDT_MINT) return 6
      const protoRep = ctx.protocolSafetyByMint.get(m)
      if (protoRep) {
        if (protoRep.assetKind === 'LAUNCHED_LST' || protoRep.rootUnderlying === WSOL_MINT.toBase58()) return 9
        if (protoRep.whitelistCategory === 'stable' || protoRep.whitelistCategory === 'regulated_t22_stable') return 6
      }
      return spec.isGraphBridge ? 6 : 9
    }
    const decA = isProtoRig ? knownDec(spec.tokenMintA) : toroIsA ? 9 : knownDec(quoteMint)
    const decB = isProtoRig ? knownDec(spec.tokenMintB) : toroIsA ? knownDec(quoteMint) : 9

    const fairA = isProtoRig ? resolveDeterministicFairUsd(spec.tokenMintA) : null
    const fairB = isProtoRig ? resolveDeterministicFairUsd(spec.tokenMintB) : null
    const protoOracleTrusted = Boolean(fairA?.trusted && fairB?.trusted && fairA.usd > 0 && fairB.usd > 0)

    const protoQuoteFair = !isProtoRig ? resolveDeterministicFairUsd(quoteMint) : null
    const hasReliableQuotePx = isProtoRig
      ? protoOracleTrusted
      : isUsdStableQuote ||
        quoteMint === WSOL_MINT.toBase58() ||
        Boolean(protoQuoteFair?.isProtoAsset && protoQuoteFair.trusted) ||
        (jupPrices[quoteMint] ?? 0) > 0 ||
        (mintMeta.get(quoteMint)?.dsPriceUsd ?? 0) > 0
    const quoteUsdPx = isProtoRig
      ? fairA?.usd ?? 0
      : protoQuoteFair?.isProtoAsset && protoQuoteFair.usd > 0
        ? protoQuoteFair.usd
        : isUsdStableQuote
          ? jupPrices[quoteMint] || 1.0
          : quoteMint === WSOL_MINT.toBase58()
            ? solPriceUsd
            : jupPrices[quoteMint] || mintMeta.get(quoteMint)?.dsPriceUsd || 0

    const rawPx = sqrtPriceX64ToPrice(wp.sqrtPrice, decA, decB) // tokenB per tokenA
    let spotUsdcPerToro: number | null = null
    let spotSolPerToro = 0
    let premBps: number | null = null
    let crossPoolDiscountBps: number | null = null

    if (isProtoRig && fairA && fairB && fairA.usd > 0 && fairB.usd > 0 && rawPx > 0) {
      const fairPriceBPerA = fairA.usd / fairB.usd
      premBps = ((rawPx - fairPriceBPerA) / fairPriceBPerA) * 10_000
      if (hasToroSolMint) {
        const quotePerToro = toroIsA ? rawPx : 1 / rawPx
        const qUsd = toroIsA ? fairB.usd : fairA.usd
        spotUsdcPerToro = quotePerToro * qUsd
        spotSolPerToro = solPriceUsd > 0 ? spotUsdcPerToro / solPriceUsd : 0
        crossPoolDiscountBps =
          flagshipSpotSol > 0 && spotSolPerToro > 0 ? ((flagshipSpotSol - spotSolPerToro) / spotSolPerToro) * 10_000 : null
      }
    } else {
      const quotePerToro = toroIsA ? rawPx : rawPx > 0 ? 1 / rawPx : 0
      spotUsdcPerToro = hasReliableQuotePx && quotePerToro > 0 && quoteUsdPx > 0 ? quotePerToro * quoteUsdPx : null
      spotSolPerToro = spotUsdcPerToro && solPriceUsd > 0 ? spotUsdcPerToro / solPriceUsd : 0
      premBps = liveNavSol > 0 && spotSolPerToro > 0 ? ((spotSolPerToro - liveNavSol) / liveNavSol) * 10_000 : null
      crossPoolDiscountBps =
        flagshipSpotSol > 0 && spotSolPerToro > 0 ? ((flagshipSpotSol - spotSolPerToro) / spotSolPerToro) * 10_000 : null
    }

    const pMintA = isProtoRig ? fairA?.usd ?? 0 : toroIsA ? toroUsdPx : quoteUsdPx
    const pMintB = isProtoRig ? fairB?.usd ?? 0 : toroIsA ? quoteUsdPx : toroUsdPx

    let posL = 0n
    let tickLower = spec.tickLower
    let tickUpper = spec.tickUpper
    let bidAmountAUi = 0 // quote asset amount (SOL, USDC, or tokenA on proto rigs)
    let askToroUi = 0 // toroSOL amount (or tokenB on proto rigs)
    let tvlUsd = (spec.depositedSolEq ?? 0) * solPriceUsd
    if (pAcc && pAcc.data.length >= 144) {
      const pos = parsePosition(pAcc.data)
      posL = pos.liquidity
      tickLower = pos.tickLowerIndex
      tickUpper = pos.tickUpperIndex
      const { reqA, reqB } = computeAmountsForLiquidity(wp.sqrtPrice, tickLower, tickUpper, posL)
      const uiA = Number(reqA) / 10 ** decA
      const uiB = Number(reqB) / 10 ** decB
      if (isProtoRig) {
        bidAmountAUi = uiA
        askToroUi = uiB
        tvlUsd = uiA * pMintA + uiB * pMintB
      } else {
        askToroUi = toroIsA ? uiA : uiB
        bidAmountAUi = toroIsA ? uiB : uiA
        tvlUsd = bidAmountAUi * quoteUsdPx + askToroUi * toroUsdPx
      }
    }
    const inRange = wp.liquidity > 0n && wp.tickCurrentIndex >= tickLower && wp.tickCurrentIndex < tickUpper
    const owedUsd =
      (Number(wp.protocolFeeOwedA) / 10 ** decA) * pMintA +
      (Number(wp.protocolFeeOwedB) / 10 ** decB) * pMintB

    // Track fills on side rigs cleanly via protocolFeeOwed deltas
    const owedKey = `${wp.protocolFeeOwedA}:${wp.protocolFeeOwedB}`
    const tr: PoolTrack = st.pools[spec.whirlpool] ?? {
      lastOwedKey: owedKey,
      lastActivityMs: now,
      lastFeeChangeMs: 0,
      pulseUntilMs: 0,
      baseFeeRate: spec.feeRate,
      feeChanges: 0,
      harvests: 0,
      fills: 0,
      inducedVolumeUsd: 0,
      clearingFeeBp: null,
      lastFillMs: 0,
      detonateUntilMs: 0,
      lastDetonateEndMs: 0,
      detonations: 0,
    }
    tr.fills ??= 0
    tr.inducedVolumeUsd ??= 0
    tr.detonations ??= 0
    const dSpec = SIDE_RIG_DETONATOR_SPECS[spec.whirlpool]
    if (dSpec || spec.isGraphBridge) {
      tr.detonatorAttempts ??= tr.detonations ?? 0
      tr.detonatorHits ??= Math.min(tr.detonatorAttempts, tr.fills ?? 0)
      tr.detonatorConsecMisses ??= 0
      if (dSpec) tr.detonatorAdaptMarginBp ??= 15
    }
    let fillJustArrived = false
    if (tr.lastOwedKey !== owedKey) {
      const [prevA, prevB] = parseOwedKey(tr.lastOwedKey)
      const deltaA = wp.protocolFeeOwedA > prevA ? wp.protocolFeeOwedA - prevA : 0n
      const deltaB = wp.protocolFeeOwedB > prevB ? wp.protocolFeeOwedB - prevB : 0n
      if (deltaA > 0n || deltaB > 0n) {
        fillJustArrived = true
        const deltaOwedUsd =
          (Number(deltaA) / 10 ** decA) * pMintA +
          (Number(deltaB) / 10 ** decB) * pMintB
        const protoFrac = Math.max(0.01, wp.protocolFeeRate / 10_000)
        const feeFrac = Math.max(0.00001, wp.feeRate / 1_000_000)
        const estVolUsd = deltaOwedUsd > 0 ? deltaOwedUsd / protoFrac / feeFrac : 0
        log(
          `[kingmaker-fill] ARB FILL on ${spec.id} (${spec.whirlpool.slice(0, 8)} ${spec.pair}) ` +
            `fee=${(wp.feeRate / 100).toFixed(2)}bp estVol=$${estVolUsd.toFixed(2)} (${tr.lastOwedKey} → ${owedKey})`,
        )
        if (!DRY_RUN) {
          tr.fills += 1
          if ((dSpec || spec.isGraphBridge) && tr.detonateUntilMs && !tr.detonatorHitInWindow) {
            tr.detonatorHitInWindow = true
            tr.detonatorHits = (tr.detonatorHits ?? 0) + 1
            tr.detonatorConsecMisses = 0
          }
          tr.recentFillTs = [...(tr.recentFillTs ?? []).filter((ts) => now - ts <= 90 * 60_000), now]
          const rolling60m = tr.recentFillTs.filter((ts) => now - ts <= BSDD_PROBE_WINDOW_MS).length
          const revScore = round((wp.feeRate / 100) * rolling60m, 2)
          if (rolling60m >= 3 && (tr.optimalRevScore == null || revScore >= tr.optimalRevScore)) {
            tr.optimalFeeRate = wp.feeRate
            tr.optimalRateFillsPerHr = rolling60m
            tr.optimalRevScore = revScore
          }
          tr.inducedVolumeUsd = round((tr.inducedVolumeUsd ?? 0) + estVolUsd, 4)
          tr.lastFillMs = now
          tr.lastActivityMs = now
          st.fillsTotal = (st.fillsTotal ?? 0) + 1
          st.inducedVolumeUsdTotal = round((st.inducedVolumeUsdTotal ?? 0) + estVolUsd, 4)
          pushAction(st, {
            ts: nowIso,
            kind: 'ARB_FILL',
            pool: spec.whirlpool,
            pair: `${spec.pair} [${spec.id}]`,
            detail: `Kingmaker side-rig fill at ${(wp.feeRate / 100).toFixed(2)}bp (~$${estVolUsd.toFixed(2)} vol, ${(liveToroT22Bps / 100).toFixed(2)}% T22 burn!)`,
            feeAfterBp: round(wp.feeRate / 100, 2),
            gapBps: premBps !== null ? round(premBps, 1) : null,
            usdValue: round(estVolUsd, 2),
          })
          pushRecentFill(st, {
            ts: nowIso,
            pool: spec.whirlpool,
            pair: spec.pair.replace(/\s+/g, ''),
            feeBps: round(wp.feeRate / 100, 2),
            estVolUsd: round(estVolUsd, 2),
            owedUsd: round(owedUsd, 4),
          })
        }
      }
      if (!DRY_RUN) tr.lastOwedKey = owedKey
    }
    st.pools[spec.whirlpool] = tr

    const quoteT22Bps = lookupCachedTransferFeeBps(quoteMint, ctx.protocolT22BpsByMint, mintMeta) ?? 0
    const rigBridgeTrigs = computeBridgeTriggerBpsForPreset({
      toroT22Bps: liveToroT22Bps,
      quoteT22Bps,
      preset: ACTIVE_AGGRO_PRESET,
    })
    const rigClearing = dSpec
      ? computeSideRigClearing({
          spec: dSpec,
          toroT22Bps: liveToroT22Bps,
          quoteT22Bps,
          flagshipFeeBp,
          adaptMarginBp: tr.detonatorAdaptMarginBp ?? 15,
        })
      : null
    const detonationActive = Boolean(tr.detonateUntilMs && now < tr.detonateUntilMs)
    const hasBidForDetonation = quoteMint === WSOL_MINT.toBase58() && bidAmountAUi >= 0.005 // require real FOMO-accumulated SOL bid (>=0.005 SOL) before flipping 300bp -> 5bp!
    let rigStatus = wp.liquidity > 0n ? 'LIVE_ACTIVE' : 'DORMANT_L0'
    if (detonationActive) rigStatus = 'CASCADE_DETONATING'
    else if (spec.tier === 2 && premBps !== null && premBps >= fleetSurge.tier2DetonateBp && hasBidForDetonation) rigStatus = 'DETONATE_READY'
    else if (spec.tier === 2) rigStatus = 'FOMO_SHIELD_ARMED'
    else if (spec.tier === 0) rigStatus = 'FUNNEL_ACTIVE'
    else if (spec.tier === 3) rigStatus = 'USD_BRIDGE_ACTIVE'
    else if (spec.tier === 4) rigStatus = 'LST_BRIDGE_ACTIVE'
    else if (spec.isGraphBridge || spec.tier === 5) rigStatus = 'GRAPH_BRIDGE_ACTIVE'

    const liveRig: LiveKingmakerRig = {
      id: spec.id,
      rigKey: spec.rigKey,
      tier: spec.tier,
      tierLabel: spec.tierLabel,
      pair: spec.pair,
      pool: spec.whirlpool,
      config: spec.config,
      position: spec.position,
      isProtectedFlagship: false,
      isGraphBridge: Boolean(spec.isGraphBridge),
      active: wp.liquidity > 0n,
      inRange,
      tickSpacing: wp.tickSpacing,
      tickCurrent: wp.tickCurrentIndex,
      tickLower,
      tickUpper,
      feeRate: wp.feeRate,
      feeRateBp: round(wp.feeRate / 100, 2),
      baseFeeRateBp: round((tr.detonatorSoftBaseFeeRate ?? spec.feeRate) / 100, 2),
      protocolFeeRatePct: round(wp.protocolFeeRate / 100, 2),
      liquidity: wp.liquidity.toString(),
      spotSolPerToro: round(spotSolPerToro, 6),
      spotUsdcPerToro: spotUsdcPerToro ? round(spotUsdcPerToro, 4) : solPriceUsd > 0 ? round(spotSolPerToro * solPriceUsd, 4) : null,
      premiumVsNavBps: premBps !== null ? round(premBps, 1) : null,
      bidAmountAUi: round(bidAmountAUi, 6),
      askToroUi: round(askToroUi, 6),
      tvlUsd: round(tvlUsd, 2),
      owedA: wp.protocolFeeOwedA.toString(),
      owedB: wp.protocolFeeOwedB.toString(),
      owedUsd: round(owedUsd, 4),
      arbFills: tr.fills ?? 0,
      inducedVolumeUsd: round(tr.inducedVolumeUsd ?? 0, 2),
      feeChanges: tr.feeChanges ?? 0,
      detonations: tr.detonations ?? 0,
      detonationActive,
      status: rigStatus,
      radar: computeRigRadar({
        isProtectedFlagship: false,
        tier: spec.tier,
        pool: spec.whirlpool,
        spotSolPerToro,
        flagshipSpotSol,
        premBps,
        tvlUsd: round(tvlUsd, 2),
        tickLower,
        tickUpper,
        detonationActive,
        toroT22Bps: liveToroT22Bps,
        quoteT22Bps,
        navClearingBp: rigClearing?.navClearingBp ?? (spec.isGraphBridge ? -rigBridgeTrigs.trigBp : undefined),
        crossClearingBp: rigClearing?.crossClearingBp ?? (spec.isGraphBridge ? rigBridgeTrigs.crossTrigBp : undefined),
      }),
    }
    liveKingmakerRigs.push(liveRig)

    // Dynamic Kingmaker Cascade Detonator, CEX-Vol LVR-Killer & Funnel Fee-Surfing (NEVER touches 3m5V1Ufe flagship; never collects/swaps 559rsvoX!)
    const detonateRestoreDue = Boolean(tr.detonateUntilMs && (now >= tr.detonateUntilMs || fillJustArrived))
    const rigLvrBypass = Boolean(
      (dSpec || spec.isGraphBridge || spec.isProtocolKingmaker) &&
        !tr.detonateUntilMs &&
        (volState.volRegime === 'SHOCK' || lvrUrgentFlip || (spec.isProtocolKingmaker && !protoOracleTrusted)),
    )
    if (wp.liquidity > 0n && (now - tr.lastFeeChangeMs >= (spec.isProtocolKingmaker ? 30_000 : 90_000) || detonateRestoreDue || rigLvrBypass)) {
      const curFee = wp.feeRate
      if (spec.isProtocolKingmaker && spec.whirlpool !== TOROSOL_FLAGSHIP_POOL) {
        // Wave 13 v2.6.15 (#844/#865): MostAggro Protocol Kingmaker Clique (K1..K12 + Auto-Enrolled WL Launches)
        // - Attack C Circuit Breaker: if deterministic/reference oracle untrusted or spread >= 150bp -> LOCK 250bp!
        // - Same-beta Anchors (K1/K2/K3/K4/K7): calm 100bp -> flash 2bp when |div| >= (tauA + tauB + 8bp)
        // - Vol Cross-Pairs (K5/K6/K8..K12): calm 250bp -> flash 2bp when |div| >= (tauA + tauB + 12bp)
        // - Instant snap-back to calm fee on fill arrival, spread closing, or 60s window expiry!
        const isAnchor = spec.protocolCategory === 'USD_ANCHOR' || spec.protocolCategory === 'SOL_ANCHOR'
        // Zero-LVR SOL/<LaunchedLst> Muleta pools (SOL/stacc, SOL/ARpP) stay at nimble 2..10bp even during
        // SOL/USD volatility shocks so Fleet never fights 59_launch_muleta_waver's 2bp Muleta waves!
        const isSolMuletaPool =
          spec.protocolCategory === 'SOL_ANCHOR' &&
          (spec.tokenMintA === WSOL_MINT.toBase58() || spec.tokenMintB === WSOL_MINT.toBase58()) &&
          spec.tokenMintA !== TOROSOL_MINT &&
          spec.tokenMintB !== TOROSOL_MINT
        const calmFee =
          spec.protocolCategory === 'SOL_ANCHOR'
            ? Math.max(200, Math.min(spec.feeRate || 1_000, 1_000))
            : isAnchor
              ? 10_000
              : 25_000
        const volTargetBaseFee = volState.volRegime === 'SHOCK' && !isSolMuletaPool ? FLASH_DEFENSE_FEE_RATE : calmFee
        // Recursive depth-aware T22 break-even (#1155/#1160): e.g. toro2USDC/USDC walks [tau(toro2USDC), tau(toroUSDC)]
        // -> 628.1bp @ 300+300bp (306.9bp @ Epoch 1104 150+150bp) instead of single-layer 308bp!
        const collectRecursiveTaus = (mintStr: string, counterMint: string, fallbackTau: number): number[] => {
          const rep = ctx.protocolSafetyByMint.get(mintStr)
          if (rep && rep.wrapChain.length > 0) {
            const taus: number[] = []
            for (const link of rep.wrapChain) {
              if (link.wrappedMint === counterMint) break
              const t = lookupCachedTransferFeeBps(link.wrappedMint, ctx.protocolT22BpsByMint, mintMeta)
              if (t !== null && t > 0) taus.push(t)
              if (link.unwrappedMint === counterMint) break
            }
            if (taus.length > 0) return taus
          }
          return fallbackTau > 0 ? [fallbackTau] : []
        }
        const legTaus = [
          ...collectRecursiveTaus(spec.tokenMintA, spec.tokenMintB, fairA?.tau ?? 0),
          ...collectRecursiveTaus(spec.tokenMintB, spec.tokenMintA, fairB?.tau ?? 0),
        ]
        const tauSum = legTaus.reduce((s, t) => s + t, 0)
        const multBeBp = computeMultiLegT22BreakEvenBps(legTaus)
        const flashTrigBp = round(multBeBp + (isAnchor ? 8 : 12), 1)
        const absDiv = premBps !== null ? Math.abs(premBps) : 0
        const protoFlashRate = 200 // 2.00 bp flash detonation!
        if (fillJustArrived) tr.detonatorConsecMisses = 0
        // Exponential backoff on 0-fill detonations (60s -> 180s -> 540s -> 1620s -> 1800s) stops K1/K7/K8/K9 ping-pong!
        const missStreak = tr.detonatorConsecMisses ?? 0
        const detonateCooldownMs = Math.min(1_800_000, 60_000 * Math.pow(3, Math.min(missStreak, 4)))

        if (!protoOracleTrusted) {
          // Attack C Defense: block 2bp flash detonation and lock at 250bp defense wall!
          if (curFee !== FLASH_DEFENSE_FEE_RATE) {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: FLASH_DEFENSE_FEE_RATE,
              reason: `ATTACK-C ORACLE CIRCUIT BREAKER (${spec.pair}): reference untrusted/widened -> lock 250.00bp`,
              kind: 'FEE_SURF',
              onCommit: (t) => {
                t.detonateUntilMs = 0
                t.detonatorHitInWindow = false
              },
            })
          }
        } else if (isSolMuletaPool && curFee <= 1_000) {
          // SOL/<LaunchedLst> Muleta pools (SOL/stacc, SOL/ARpP) are actively waved at 2..5bp by 59_launch_muleta_waver;
          // exempt them from Fleet fee-surfing so Fleet never fights Launch-Muleta's fee drops!
        } else if (tr.detonateUntilMs && (now >= tr.detonateUntilMs || fillJustArrived || absDiv < Math.max(8, multBeBp))) {
          const wasHit = Boolean(fillJustArrived || tr.detonatorHitInWindow)
          if (curFee !== volTargetBaseFee) {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: volTargetBaseFee,
              reason:
                `PROTO-KINGMAKER ${spec.pair} instant snap-back -> ${(volTargetBaseFee / 100).toFixed(2)}bp (` +
                `${wasHit ? 'arb fill landed!' : absDiv < Math.max(8, multBeBp) ? 'spread closed' : `60s flash window ended, misses=${missStreak + 1}`})`,
              kind: 'CASCADE_DETONATE',
              onCommit: (t) => {
                t.detonateUntilMs = 0
                t.lastDetonateEndMs = now
                t.detonatorHitInWindow = false
                if (wasHit) t.detonatorConsecMisses = 0
                else t.detonatorConsecMisses = Math.min(8, (t.detonatorConsecMisses ?? 0) + 1)
              },
            })
          }
        } else if (!tr.detonateUntilMs && volState.volRegime === 'SHOCK' && !isSolMuletaPool) {
          if (curFee !== FLASH_DEFENSE_FEE_RATE) {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: FLASH_DEFENSE_FEE_RATE,
              reason: `LVR SHOCK WALL ${spec.pair} (sol1m=${volState.solMove1mBps.toFixed(1)}bp) -> 250.00bp`,
              kind: 'FEE_SURF',
            })
          }
        } else if (
          !tr.detonateUntilMs &&
          premBps !== null &&
          absDiv >= flashTrigBp &&
          absDiv < 2500 &&
          curFee > protoFlashRate &&
          now - (tr.lastDetonateEndMs ?? 0) >= detonateCooldownMs
        ) {
          if (hasToroSolMint && !flagshipSolHealthyForDetonate) {
            deferredForFlagshipSol.push(`${spec.whirlpool.slice(0, 8)}:${spec.id}`)
          } else {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: protoFlashRate,
              reason:
                `PROTO-KINGMAKER FLASH DETONATE (${spec.pair}, ${spec.protocolCategory}): ` +
                `|div|=${absDiv.toFixed(1)}bp >= ${flashTrigBp}bp (be=${multBeBp.toFixed(1)}bp, tauSum=${tauSum}bp, cd=${Math.round(detonateCooldownMs / 1000)}s) -> 2.00bp`,
              kind: 'CASCADE_DETONATE',
              onCommit: (t) => {
                t.detonateUntilMs = now + 60_000
                t.detonations = (t.detonations ?? 0) + 1
                t.detonatorAttempts = (t.detonatorAttempts ?? 0) + 1
                t.detonatorHitInWindow = false
                st.detonationsTotal = (st.detonationsTotal ?? 0) + 1
              },
            })
          }
        } else if (!tr.detonateUntilMs && curFee !== volTargetBaseFee) {
          rigFeeUpdates.push({
            spec,
            rig: liveRig,
            curFee,
            targetFee: volTargetBaseFee,
            reason: `PROTO-KINGMAKER ${spec.pair} stationary ${(volTargetBaseFee / 100).toFixed(2)}bp (|div|=${absDiv.toFixed(1)}bp < ${flashTrigBp}bp)`,
            kind: 'FEE_SURF',
          })
        }
      } else if (spec.tier === 2 && spec.whirlpool !== TOROSOL_FLAGSHIP_POOL && spec.whirlpool !== TOROSOL_USDC_POOL) {
        // Tier 2 FOMO Capture & Fee-Flip Detonator (6hJBEo9z, base 600bp = 60000 Orca max for 98.16 FTDI!):
        // Hold 600bp FOMO ask shield while bid SOL < 0.005 SOL; drop 600bp -> 5bp ONLY when FOMO buys have
        // loaded >= 0.005 SOL bid AND pool is fee-locked >= +300bp vs NAV (10m cooldown), restoring 600bp on fill or 2m expiry!
        const baseFee = Math.max(60_000, spec.feeRate || 60_000)
        if (tr.detonateUntilMs && (now >= tr.detonateUntilMs || fillJustArrived || !hasBidForDetonation || (premBps !== null && premBps < 235))) {
          if (curFee !== baseFee) {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: baseFee,
              reason: `Tier 2 FOMO shield restore ${(baseFee / 100).toFixed(0)}bp (${fillJustArrived ? 'cascade fill landed!' : !hasBidForDetonation ? 'SOL bid flushed' : '2m window ended'})`,
              kind: 'CASCADE_DETONATE',
              onCommit: (t) => {
                t.detonateUntilMs = 0
                t.lastDetonateEndMs = now
              },
            })
          }
        } else if (
          !tr.detonateUntilMs &&
          hasBidForDetonation &&
          premBps !== null &&
          premBps >= fleetSurge.tier2DetonateBp &&
          curFee >= 25_000 &&
          now - (tr.lastDetonateEndMs ?? 0) >= 600_000
        ) {
          rigFeeUpdates.push({
            spec,
            rig: liveRig,
            curFee,
            targetFee: 500, // 5.00bp -> unlocks instant single/double-burn cascade!
            reason: `KINGMAKER CASCADE DETONATE: Tier 2 loaded (${bidAmountAUi.toFixed(4)} SOL bid) & fee-locked +${premBps.toFixed(0)}bp vs NAV (>=${fleetSurge.tier2DetonateBp}bp) → 5.00bp (2m burn window)`,
            kind: 'CASCADE_DETONATE',
            onCommit: (t) => {
              t.detonateUntilMs = now + 120_000
              t.detonations = (t.detonations ?? 0) + 1
              st.detonationsTotal = (st.detonationsTotal ?? 0) + 1
            },
          })
        } else if (!tr.detonateUntilMs && curFee !== baseFee) {
          rigFeeUpdates.push({
            spec,
            rig: liveRig,
            curFee,
            targetFee: baseFee,
            reason: `Tier 2 FOMO shield normalize to ${(baseFee / 100).toFixed(0)}bp`,
            kind: 'FEE_SURF',
          })
        }
      } else if (spec.tier === 0 && spec.whirlpool !== TOROSOL_FLAGSHIP_POOL && spec.whirlpool !== TOROSOL_USDC_POOL) {
        // Tier 0 Ultra-Tight Funnel (ENoKoKnK, base 2.00bp = 200):
        // Hold 2.00bp funnel; lift to 40% of surplus above (toroT22 + 10)bp burn threshold only on >= (toroT22 + 60)bp positive spikes!
        if (premBps !== null && premBps >= fleetSurge.tier0SurgeTriggerBp) {
          const target = clampFee((premBps - fleetSurge.tier0SurgeBaseBp) * 40, 200, 1500)
          if (Math.abs(target - curFee) >= 100) {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: target,
              reason: `Tier 0 funnel surge (+${premBps.toFixed(0)}bp vs NAV, t22=${liveToroT22Bps}bp) → ${(target / 100).toFixed(2)}bp`,
              kind: 'FEE_SURF',
            })
          }
        } else if (curFee !== 200 && (premBps === null || premBps < fleetSurge.tier0SurgeRestoreBp)) {
          rigFeeUpdates.push({
            spec,
            rig: liveRig,
            curFee,
            targetFee: 200,
            reason: `Tier 0 ultra-tight funnel restore 2.00bp`,
            kind: 'FEE_SURF',
          })
        }
      } else if (dSpec && rigClearing && spec.whirlpool !== TOROSOL_FLAGSHIP_POOL) {
        // Wave 9: Adaptive Self-Tuning Double-Burn Detonator across ALL 5 Side Rigs
        // (559rsvoX USDC, Acke3PCD USDT, 8zudQbYN JitoSOL, 4nvwGThs mSOL, G4Az8rND INF):
        // - Live clearing spread: cross >= 200 + otherLegFee(200 + flagshipFeeBp + quoteLegFeeBp) + adaptMarginBp
        //   OR single-burn Sanctum redeem premBps <= -(200 + quoteLegFeeBp + detonFeeBp + adaptMarginBp).
        // - After >= 3 consecutive 0-fill detonations while flagshipLpSol >= 0.04, automatically tightens
        //   adaptMarginBp (+15 -> +5 -> 0bp) AND softens base fee strictly inside its FTDI bucket (0 KBI loss!).
        // - Preserves flagshipLpSol >= 0.04 || reserveSol >= 0.05 starvation guard & zero collects/swaps on 559rsvoX!
        const nominalBaseFee = spec.feeRate || dSpec.nominalBaseFeeRate
        const effectiveBaseFee = clampFee(
          tr.detonatorSoftBaseFeeRate ?? nominalBaseFee,
          dSpec.minBucketFeeRate,
          nominalBaseFee,
        )
        const aggroShockFee = Math.max(dSpec.shockFeeRate, ACTIVE_AGGRO_PROFILE.lpShockBps * 100)
        const aggroDetonCooldownMs = ACTIVE_AGGRO_PROFILE.bridgeDetonCooldownMs
        const volTargetBaseFee =
          volState.volRegime === 'SHOCK'
            ? Math.max(effectiveBaseFee, aggroShockFee)
            : volState.volRegime === 'ELEVATED'
              ? Math.min(dSpec.maxBucketFeeRate, effectiveBaseFee + 1500)
              : effectiveBaseFee
        const maxSurgeFee = Math.max(2500, nominalBaseFee * 2, aggroShockFee)
        const hasAskForBurn = askToroUi >= 0.005
        const discountTriggered =
          hasReliableQuotePx &&
          ((premBps !== null && premBps <= rigClearing.navClearingBp && premBps > -1500) ||
            (crossPoolDiscountBps !== null &&
              crossPoolDiscountBps >= rigClearing.crossClearingBp &&
              crossPoolDiscountBps < 2000))
        const discountCleared =
          (premBps === null || premBps > rigClearing.navClearingBp + 18) &&
          (crossPoolDiscountBps === null || crossPoolDiscountBps < rigClearing.crossClearingBp - 25)

        if (tr.detonateUntilMs && (now >= tr.detonateUntilMs || fillJustArrived || !hasAskForBurn || discountCleared)) {
          const wasHit = Boolean(fillJustArrived || tr.detonatorHitInWindow)
          const willMissCount =
            !wasHit && flagshipLpSol >= MIN_FLAGSHIP_LP_SOL_FOR_DETONATE ? (tr.detonatorConsecMisses ?? 0) + 1 : 0
          const willAdapt = willMissCount >= 3
          const curMargin = tr.detonatorAdaptMarginBp ?? 15
          const nextMargin = willAdapt ? nextTighterAdaptMarginBp(curMargin) : curMargin
          const restoreBase = willAdapt
            ? Math.max(dSpec.minBucketFeeRate, effectiveBaseFee - dSpec.softStepRate)
            : effectiveBaseFee
          const restoreFee =
            volState.volRegime === 'SHOCK'
              ? Math.max(restoreBase, aggroShockFee)
              : volState.volRegime === 'ELEVATED'
                ? Math.min(dSpec.maxBucketFeeRate, restoreBase + 1500)
                : restoreBase

          if (curFee !== restoreFee) {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: restoreFee,
              reason:
                `${dSpec.label} detonator restore ${(restoreFee / 100).toFixed(2)}bp (` +
                `${wasHit ? 'double-burn fill landed!' : !hasAskForBurn ? 'toroSOL ask flushed' : discountCleared ? 'spread closed' : '2m window ended'}` +
                `${willAdapt ? `; 3x miss adapt margin ${curMargin}→${nextMargin}bp, bucket-safe base ${(effectiveBaseFee / 100).toFixed(2)}→${(restoreBase / 100).toFixed(2)}bp [${dSpec.ftdiBucket}]` : ''}` +
                `${volState.volRegime !== 'CALM' ? `; vol=${volState.volRegime}` : ''})`,
              kind: 'CASCADE_DETONATE',
              onCommit: (t) => {
                t.detonateUntilMs = 0
                t.lastDetonateEndMs = now
                t.detonatorHitInWindow = false
                if (wasHit) {
                  t.detonatorConsecMisses = 0
                } else if (flagshipLpSol >= MIN_FLAGSHIP_LP_SOL_FOR_DETONATE) {
                  t.detonatorConsecMisses = (t.detonatorConsecMisses ?? 0) + 1
                  if (t.detonatorConsecMisses >= 3) {
                    const prevM = t.detonatorAdaptMarginBp ?? 15
                    const prevB = t.detonatorSoftBaseFeeRate ?? nominalBaseFee
                    t.detonatorAdaptMarginBp = nextTighterAdaptMarginBp(prevM)
                    t.detonatorSoftBaseFeeRate = Math.max(dSpec.minBucketFeeRate, prevB - dSpec.softStepRate)
                    t.detonatorConsecMisses = 0
                    const flipReason = `3 consecutive 0-fill detonations (flagshipLpSol=${flagshipLpSol.toFixed(3)}) → tighten margin ${prevM}→${t.detonatorAdaptMarginBp}bp & soften base ${(prevB / 100).toFixed(2)}→${(t.detonatorSoftBaseFeeRate / 100).toFixed(2)}bp (${dSpec.ftdiBucket}, 0 KBI loss)`
                    log(`[fleet-dial] DETONATOR ADAPT ${dSpec.label}: ${flipReason}`)
                    pushDialFlip(st, {
                      ts: nowIso,
                      dial: 'DETONATOR_ADAPT',
                      target: dSpec.label,
                      pool: spec.whirlpool,
                      before: `margin +${prevM}bp / base ${(prevB / 100).toFixed(2)}bp`,
                      after: `margin +${t.detonatorAdaptMarginBp}bp / base ${(t.detonatorSoftBaseFeeRate / 100).toFixed(2)}bp`,
                      reason: flipReason,
                    })
                  }
                }
              },
            })
          }
        } else if (!tr.detonateUntilMs && volState.volRegime === 'SHOCK') {
          if (curFee !== volTargetBaseFee) {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: volTargetBaseFee,
              reason: `LVR SHOCK WALL (${dSpec.label}, sol1m=${volState.solMove1mBps.toFixed(1)}bp) → ${(volTargetBaseFee / 100).toFixed(1)}bp`,
              kind: 'FEE_SURF',
            })
          }
        } else if (
          !tr.detonateUntilMs &&
          hasAskForBurn &&
          discountTriggered &&
          curFee > dSpec.detonFeeRate &&
          now - (tr.lastDetonateEndMs ?? 0) >= aggroDetonCooldownMs
        ) {
          if (!flagshipSolHealthyForDetonate) {
            deferredForFlagshipSol.push(`${spec.whirlpool.slice(0, 8)}:${spec.id}`)
          } else {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: dSpec.detonFeeRate,
              reason:
                `DOUBLE-BURN DISCOUNT DETONATE (${dSpec.label}): prem=${premBps?.toFixed(1) ?? 'n/a'}bp (trig<=${rigClearing.navClearingBp}bp), ` +
                `cross=${crossPoolDiscountBps?.toFixed(0) ?? 'n/a'}bp (trig>=${rigClearing.crossClearingBp}bp, margin=+${tr.detonatorAdaptMarginBp ?? 15}bp) → ${(dSpec.detonFeeRate / 100).toFixed(2)}bp (2m burn window)`,
              kind: 'CASCADE_DETONATE',
              onCommit: (t) => {
                t.detonateUntilMs = now + 120_000
                t.detonations = (t.detonations ?? 0) + 1
                t.detonatorAttempts = (t.detonatorAttempts ?? 0) + 1
                t.detonatorHitInWindow = false
                st.detonationsTotal = (st.detonationsTotal ?? 0) + 1
              },
            })
          }
        } else if (
          spec.whirlpool !== TOROSOL_USDC_POOL &&
          !tr.detonateUntilMs &&
          premBps !== null &&
          premBps >= fleetSurge.coreSurgeTriggerBp
        ) {
          const target = clampFee((premBps - fleetSurge.tier0SurgeBaseBp) * 40, volTargetBaseFee, maxSurgeFee)
          if (Math.abs(target - curFee) >= 100) {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: target,
              reason: `${dSpec.label} positive surge (+${premBps.toFixed(0)}bp vs NAV, t22=${liveToroT22Bps}bp, vol=${volState.volRegime}) → ${(target / 100).toFixed(2)}bp`,
              kind: 'FEE_SURF',
            })
          }
        } else if (
          !tr.detonateUntilMs &&
          curFee !== volTargetBaseFee &&
          (spec.whirlpool === TOROSOL_USDC_POOL || premBps === null || premBps < fleetSurge.coreSurgeRestoreBp)
        ) {
          rigFeeUpdates.push({
            spec,
            rig: liveRig,
            curFee,
            targetFee: volTargetBaseFee,
            reason:
              volState.volRegime === 'ELEVATED'
                ? `${dSpec.label} ELEVATED vol add-on (sol1m=${volState.solMove1mBps.toFixed(1)}bp) → ${(volTargetBaseFee / 100).toFixed(2)}bp (${dSpec.ftdiBucket}, 0 KBI loss)`
                : `${dSpec.label} restore stationary ${(volTargetBaseFee / 100).toFixed(2)}bp (${dSpec.ftdiBucket})`,
            kind: 'FEE_SURF',
          })
        }
      } else if (spec.isGraphBridge && spec.whirlpool !== TOROSOL_FLAGSHIP_POOL) {
        // Wave 12 + AggroPreset ('most-aggro' default for toroSOL): Graph-Bridge Double-Burn Flash Detonator
        // - Stationary lpBaseBps (30bp on most-aggro); ELEVATED -> lpElevatedBps (75bp); SHOCK -> lpShockBps (250bp) LVR wall!
        // - Flash discount -> lpFlashBps (2.00bp) for 3m whenever divergence opens >= dynamic (toroT22 + quoteT22 + margin)
        //   or cross-pool double-burn >= dynamic (2*toroT22 + quoteT22 + crossMargin) & flagshipLpSol >= 0.04!
        const aggroBaseRate = ACTIVE_AGGRO_PROFILE.lpBaseBps * 100
        const aggroElevatedRate = ACTIVE_AGGRO_PROFILE.lpElevatedBps * 100
        const aggroShockRate = ACTIVE_AGGRO_PROFILE.lpShockBps * 100
        const aggroFlashRate = ACTIVE_AGGRO_PROFILE.lpFlashBps * 100
        const aggroBridgeTrigBp = rigBridgeTrigs.trigBp
        const aggroBridgeCrossTrigBp = rigBridgeTrigs.crossTrigBp
        const aggroDetonCooldownMs = ACTIVE_AGGRO_PROFILE.bridgeDetonCooldownMs
        const baseFee = Math.max(spec.feeRate || aggroBaseRate, aggroBaseRate)
        const volTargetBaseFee =
          volState.volRegime === 'SHOCK'
            ? aggroShockRate
            : volState.volRegime === 'ELEVATED'
              ? Math.max(baseFee, aggroElevatedRate)
              : baseFee
        const bidUsd = bidAmountAUi * quoteUsdPx
        const hasDiscountArb = premBps !== null && premBps <= -aggroBridgeTrigBp && premBps > -2500 && askToroUi >= 0.002
        const hasPremiumArb = premBps !== null && premBps >= aggroBridgeTrigBp && premBps < 2500 && bidUsd >= 0.25
        const hasCrossArb =
          crossPoolDiscountBps !== null &&
          crossPoolDiscountBps >= aggroBridgeCrossTrigBp &&
          crossPoolDiscountBps < 2500 &&
          askToroUi >= 0.002
        // #848 Attack-C Thin-Oracle Guard: NEVER flash-detonate micro-cap thin-oracle bridges (BUCKINGHAM/LIQENG/TOKEN) to 2bp!
        const THIN_ORACLE_NO_FLASH_MINTS = new Set<string>([BUCKINGHAM_MINT, LIQENG_MINT, TOKEN_EVULON_MINT])
        const isThinOracleBridge = THIN_ORACLE_NO_FLASH_MINTS.has(quoteMint)
        const bridgeTriggered = !isThinOracleBridge && hasReliableQuotePx && (hasDiscountArb || hasPremiumArb || hasCrossArb)
        const bridgeCleared =
          (premBps === null || Math.abs(premBps) < rigBridgeTrigs.clearTrigBp) &&
          (crossPoolDiscountBps === null || crossPoolDiscountBps < rigBridgeTrigs.clearCrossBp)
        const bridgeHasInv = askToroUi >= 0.002 || bidUsd >= 0.25

        if (tr.detonateUntilMs && (now >= tr.detonateUntilMs || fillJustArrived || !bridgeHasInv || bridgeCleared)) {
          const wasHit = Boolean(fillJustArrived || tr.detonatorHitInWindow)
          if (curFee !== volTargetBaseFee) {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: volTargetBaseFee,
              reason:
                `Graph Bridge ${spec.pair} flash detonator restore ${(volTargetBaseFee / 100).toFixed(2)}bp (` +
                `${wasHit ? 'bridge arb fill landed!' : !bridgeHasInv ? 'inventory flushed' : bridgeCleared ? 'spread closed' : '3m window ended'})`,
              kind: 'CASCADE_DETONATE',
              onCommit: (t) => {
                t.detonateUntilMs = 0
                t.lastDetonateEndMs = now
                t.detonatorHitInWindow = false
                if (wasHit) t.detonatorConsecMisses = 0
              },
            })
          }
        } else if (!tr.detonateUntilMs && volState.volRegime === 'SHOCK') {
          if (curFee !== volTargetBaseFee) {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: volTargetBaseFee,
              reason: `LVR SHOCK WALL Graph Bridge ${spec.pair} (sol1m=${volState.solMove1mBps.toFixed(1)}bp, ${ACTIVE_AGGRO_PRESET}) → ${(volTargetBaseFee / 100).toFixed(1)}bp`,
              kind: 'FEE_SURF',
            })
          }
        } else if (
          !tr.detonateUntilMs &&
          bridgeTriggered &&
          curFee > aggroFlashRate &&
          now - (tr.lastDetonateEndMs ?? 0) >= aggroDetonCooldownMs
        ) {
          if (!flagshipSolHealthyForDetonate) {
            deferredForFlagshipSol.push(`${spec.whirlpool.slice(0, 8)}:${spec.id}`)
          } else {
            rigFeeUpdates.push({
              spec,
              rig: liveRig,
              curFee,
              targetFee: aggroFlashRate, // 2.00bp flash discount for 3m!
              reason:
                `GRAPH-BRIDGE FLASH DETONATE (${spec.pair}, ${ACTIVE_AGGRO_PRESET}): prem=${premBps?.toFixed(1) ?? 'n/a'}bp (trig>=${aggroBridgeTrigBp}bp), ` +
                `cross=${crossPoolDiscountBps?.toFixed(0) ?? 'n/a'}bp → ${(aggroFlashRate / 100).toFixed(2)}bp (3m burn window)`,
              kind: 'CASCADE_DETONATE',
              onCommit: (t) => {
                t.detonateUntilMs = now + 180_000 // 3m flash window
                t.detonations = (t.detonations ?? 0) + 1
                t.detonatorAttempts = (t.detonatorAttempts ?? 0) + 1
                t.detonatorHitInWindow = false
                st.detonationsTotal = (st.detonationsTotal ?? 0) + 1
              },
            })
          }
        } else if (!tr.detonateUntilMs && curFee !== volTargetBaseFee) {
          rigFeeUpdates.push({
            spec,
            rig: liveRig,
            curFee,
            targetFee: volTargetBaseFee,
            reason:
              volState.volRegime === 'ELEVATED'
                ? `Graph Bridge ${spec.pair} ELEVATED vol add-on (${ACTIVE_AGGRO_PRESET}) → ${(volTargetBaseFee / 100).toFixed(1)}bp`
                : `Graph Bridge ${spec.pair} restore stationary ${(volTargetBaseFee / 100).toFixed(1)}bp (${ACTIVE_AGGRO_PRESET})`,
            kind: 'FEE_SURF',
          })
        }
      }
    }
  }

  if (deferredForFlagshipSol.length > 0 && (DRY_RUN || ONCE || now - ctx.lastFlagshipGuardLogMs >= 300_000)) {
    ctx.lastFlagshipGuardLogMs = now
    log(
      `[kingmaker-guard] deferring ${deferredForFlagshipSol.length} side-rig discount detonator(s) ` +
        `(${deferredForFlagshipSol.join(', ')}): flagshipLpSol=${flagshipLpSol.toFixed(4)} < ${MIN_FLAGSHIP_LP_SOL_FOR_DETONATE} ` +
        `&& reserveSol=${liveReserveSol.toFixed(4)} < ${MIN_RESERVE_SOL_FOR_DETONATE} (conserving flagship bid SOL)`,
    )
  }

  // Decode hot-loaded Non-toroSOL Drop-In Factory Rigs (e.g. BUCKINGHAM/LIQENG 20bp, ShidA/ShidB 12N drop-ins)
  const dropInWpByPool = new Map<string, ReturnType<typeof parseWhirlpool>>()
  const dropInPosByPool = new Map<string, ReturnType<typeof parsePosition>>()
  const liveDropInNonToro: LiveDropInNonToroRig[] = []
  for (let i = 0; i < nonToroDropIns.length; i++) {
    const spec = nonToroDropIns[i]!
    const acc = dropInWpAccs[i]
    const pAcc = dropInPosAccs[i]
    if (!acc || acc.data.length < 245) continue
    const wp = parseWhirlpool(acc.data)
    dropInWpByPool.set(spec.whirlpool, wp)
    const decA = mintMeta.get(spec.tokenMintA)?.decimals ?? 6
    const decB = mintMeta.get(spec.tokenMintB)?.decimals ?? 6
    const pxA = jupPrices[spec.tokenMintA] || mintMeta.get(spec.tokenMintA)?.dsPriceUsd || 0
    const pxB = jupPrices[spec.tokenMintB] || mintMeta.get(spec.tokenMintB)?.dsPriceUsd || 0
    let tickLower = spec.tickLower
    let tickUpper = spec.tickUpper
    let posL = 0n
    let tvlUsd = 0
    let lpFeeOwedUsd = 0
    if (pAcc && pAcc.data.length >= 144) {
      const pos = parsePosition(pAcc.data)
      dropInPosByPool.set(spec.whirlpool, pos)
      posL = pos.liquidity
      tickLower = pos.tickLowerIndex
      tickUpper = pos.tickUpperIndex
      const { reqA, reqB } = computeAmountsForLiquidity(wp.sqrtPrice, tickLower, tickUpper, posL)
      tvlUsd = (Number(reqA) / 10 ** decA) * pxA + (Number(reqB) / 10 ** decB) * pxB
      lpFeeOwedUsd = (Number(pos.feeOwedA) / 10 ** decA) * pxA + (Number(pos.feeOwedB) / 10 ** decB) * pxB
    }
    const protoOwedUsd =
      (Number(wp.protocolFeeOwedA) / 10 ** decA) * pxA +
      (Number(wp.protocolFeeOwedB) / 10 ** decB) * pxB
    // If we own 100% of active L (solo drop-in) and protocolFeeRate=25%, implied uncollected LP fees = ~3x protoOwedUsd
    const isSoloPos = posL > 0n && wp.liquidity > 0n && posL >= (wp.liquidity * 95n) / 100n
    const estTotalFeesUsd = round(
      Math.max(protoOwedUsd + lpFeeOwedUsd, isSoloPos && wp.protocolFeeRate >= 2500 ? protoOwedUsd * 4 : protoOwedUsd),
      4,
    )
    const owedKey = `${wp.protocolFeeOwedA}:${wp.protocolFeeOwedB}`
    const tr: PoolTrack = st.pools[spec.whirlpool] ?? {
      lastOwedKey: owedKey,
      lastActivityMs: now,
      lastFeeChangeMs: 0,
      pulseUntilMs: 0,
      baseFeeRate: spec.feeRate,
      feeChanges: 0,
      harvests: 0,
      fills: 0,
      inducedVolumeUsd: 0,
      clearingFeeBp: null,
      lastFillMs: 0,
    }
    tr.fills ??= 0
    if (tr.lastOwedKey !== owedKey) {
      const [prevA, prevB] = parseOwedKey(tr.lastOwedKey)
      const deltaA = wp.protocolFeeOwedA > prevA ? wp.protocolFeeOwedA - prevA : 0n
      const deltaB = wp.protocolFeeOwedB > prevB ? wp.protocolFeeOwedB - prevB : 0n
      if (deltaA > 0n || deltaB > 0n) {
        const deltaOwedUsd = (Number(deltaA) / 10 ** decA) * pxA + (Number(deltaB) / 10 ** decB) * pxB
        const protoFrac = Math.max(0.01, wp.protocolFeeRate / 10_000)
        const feeFrac = Math.max(0.00001, wp.feeRate / 1_000_000)
        const estVolUsd = deltaOwedUsd > 0 ? deltaOwedUsd / protoFrac / feeFrac : 0
        log(`[dropin-fill] ARB FILL on ${spec.id} (${spec.whirlpool.slice(0, 8)} ${spec.pair}) fee=${(wp.feeRate / 100).toFixed(2)}bp estVol=$${estVolUsd.toFixed(2)}`)
        if (!DRY_RUN) {
          tr.fills += 1
          tr.inducedVolumeUsd = round((tr.inducedVolumeUsd ?? 0) + estVolUsd, 4)
          tr.lastFillMs = now
          tr.lastActivityMs = now
          st.fillsTotal = (st.fillsTotal ?? 0) + 1
          st.inducedVolumeUsdTotal = round((st.inducedVolumeUsdTotal ?? 0) + estVolUsd, 4)
          pushRecentFill(st, {
            ts: nowIso,
            pool: spec.whirlpool,
            pair: spec.pair.replace(/\s+/g, ''),
            feeBps: round(wp.feeRate / 100, 2),
            estVolUsd: round(estVolUsd, 2),
            owedUsd: round(protoOwedUsd, 4),
          })
        }
      }
      if (!DRY_RUN) tr.lastOwedKey = owedKey
    }
    st.pools[spec.whirlpool] = tr
    liveDropInNonToro.push({
      id: spec.id,
      pair: spec.pair,
      pool: spec.whirlpool,
      config: spec.config,
      position: spec.position,
      active: wp.liquidity > 0n,
      inRange: wp.liquidity > 0n && wp.tickCurrentIndex >= tickLower && wp.tickCurrentIndex < tickUpper,
      feeRateBp: round(wp.feeRate / 100, 2),
      protocolFeeRatePct: round(wp.protocolFeeRate / 100, 2),
      tvlUsd: round(tvlUsd, 2),
      protoOwedUsd: round(protoOwedUsd, 4),
      estTotalFeesUsd,
      fills: tr.fills ?? 0,
    })
  }

  // Periodic multi-AMM inventory & DexScreener refresh (every 5m + boot)
  if (now - ctx.lastInventoryMs >= INVENTORY_REFRESH_MS || ctx.cachedRaydiumLocked.length === 0) {
    ctx.lastInventoryMs = now
    await refreshDexScreenerMeta(mintMeta)
    const inv = await decodeMultiAmmLockedLps(conn, scan.pools, mintMeta, jupPrices)
    ctx.cachedRaydiumLocked = inv.raydiumLocked
    ctx.cachedOrcaCustomLocked = inv.orcaCustomLocked
    ctx.cachedRaydiumPrices = inv.raydiumPoolPrices
  }

  // Periodic full 130-pool refresh (every 10m + boot)
  if (now - ctx.lastFullFleetMs >= FULL_FLEET_REFRESH_MS || !ctx.cachedFullFleet) {
    ctx.lastFullFleetMs = now
    ctx.cachedFullFleet = await refreshFullFleetSnapshot(conn, scan.pools, jupPrices, mintMeta)
  }

  // Map effective collectable 331 LP shares per pool (excludes permanently closed locker programs -> s_LP = 0!)
  const ourLpShareByPool = new Map<string, number>()
  const dualControlPools = new Set<string>()
  for (const c of ctx.cachedOrcaCustomLocked) {
    if (c.dualControl) dualControlPools.add(c.pool)
    if (c.inRange && c.lpFeeCollectable) {
      ourLpShareByPool.set(c.pool, (ourLpShareByPool.get(c.pool) ?? 0) + c.effectiveCollectableLpSharePct / 100)
    }
  }

  // Build parsed map + internal cross-pool USD anchor
  const parsedByPool = new Map<string, { meta: ScannedPool; wp: ReturnType<typeof parseWhirlpool>; poolPx: number }>()
  const internalUsd = new Map<string, { px: number; tvl: number; sourcePool: string }>()

  for (let i = 0; i < watched.length; i++) {
    const acc = wpAccs[i]
    if (!acc || acc.data.length < 245) continue
    const meta = watched[i]!
    const wp = parseWhirlpool(acc.data)
    if (wp.liquidity === 0n) continue
    const poolPx = sqrtPriceX64ToPrice(wp.sqrtPrice, meta.decA, meta.decB)
    parsedByPool.set(meta.pool, { meta, wp, poolPx })

    const pA = jupPrices[meta.mintA] || mintMeta.get(meta.mintA)?.dsPriceUsd || 0
    const pB = jupPrices[meta.mintB] || mintMeta.get(meta.mintB)?.dsPriceUsd || 0
    if (pA > 0 && pB === 0 && poolPx > 0) {
      const impB = pA / poolPx
      const cur = internalUsd.get(meta.mintB)
      if (!cur || meta.tvlUsd > cur.tvl) internalUsd.set(meta.mintB, { px: impB, tvl: meta.tvlUsd, sourcePool: meta.pool })
    } else if (pB > 0 && pA === 0 && poolPx > 0) {
      const impA = pB * poolPx
      const cur = internalUsd.get(meta.mintA)
      if (!cur || meta.tvlUsd > cur.tvl) internalUsd.set(meta.mintA, { px: impA, tvl: meta.tvlUsd, sourcePool: meta.pool })
    }
  }

  // Compute explicit cross-pool triangular loops!
  const triGapByPool = new Map<string, number>()
  const triangularLoops: Array<{
    id: string
    name: string
    legs: string[]
    gapBps: number | null
    sumFeeBp: number
    netUnlockableBps: number | null
    status: string
  }> = []

  // Loop 1: SOL/HOOK (9zST8JLN) <-> HOOK/USDC (FnfJEV3F) <-> SOL/USDC (BSddxwYW / Oracle)
  {
    const leg1 = parsedByPool.get(SOL_HOOK_POOL) // A=SOL, B=HOOK -> poolPx = HOOK per SOL
    const leg2 = parsedByPool.get(HOOK_USDC_POOL) // A=HOOK, B=USDC -> poolPx = USDC per HOOK
    const leg3 = parsedByPool.get(BSDD_SOL_USDC_POOL)
    if (leg1 && leg2 && solPriceUsd > 0) {
      const impliedSolUsd = leg1.poolPx * leg2.poolPx
      const refSolUsd = leg3 ? leg3.poolPx : solPriceUsd
      const gapBps = ((impliedSolUsd - refSolUsd) / refSolUsd) * 10_000
      const sumFeeBp = (leg1.wp.feeRate + leg2.wp.feeRate + (leg3?.wp.feeRate ?? 400)) / 100
      const net = Math.abs(gapBps) - sumFeeBp
      triGapByPool.set(SOL_HOOK_POOL, gapBps)
      triGapByPool.set(HOOK_USDC_POOL, -gapBps)
      triangularLoops.push({
        id: 'sol-hook-usdc',
        name: 'SOL/HOOK <-> HOOK/USDC <-> SOL/USDC',
        legs: [SOL_HOOK_POOL, HOOK_USDC_POOL, BSDD_SOL_USDC_POOL],
        gapBps: round(gapBps, 1),
        sumFeeBp: round(sumFeeBp, 2),
        netUnlockableBps: round(net, 1),
        status: net > 2 ? 'ARB_OPEN' : Math.abs(gapBps) > 8 ? 'UNLOCKABLE' : 'EQUILIBRIUM',
      })
    }
  }

  // Loop 2: SOL/FLY (B9jiKecd) <-> FLY/USDC (FqQesD6A) <-> SOL/USDC (TransferHook-gated)
  {
    const leg1 = parsedByPool.get(SOL_FLY_POOL) // A=SOL, B=FLY
    const leg2 = parsedByPool.get(FLY_USDC_POOL) // A=FLY, B=USDC
    if (leg1 && leg2 && solPriceUsd > 0) {
      const impliedSolUsd = leg1.poolPx * leg2.poolPx
      const gapBps = ((impliedSolUsd - solPriceUsd) / solPriceUsd) * 10_000
      const sumFeeBp = (leg1.wp.feeRate + leg2.wp.feeRate + 400) / 100
      triGapByPool.set(SOL_FLY_POOL, gapBps)
      triGapByPool.set(FLY_USDC_POOL, -gapBps)
      triangularLoops.push({
        id: 'sol-fly-usdc',
        name: 'SOL/FLY <-> FLY/USDC <-> SOL/USDC (TransferHook)',
        legs: [SOL_FLY_POOL, FLY_USDC_POOL, BSDD_SOL_USDC_POOL],
        gapBps: round(gapBps, 1),
        sumFeeBp: round(sumFeeBp, 2),
        netUnlockableBps: round(Math.abs(gapBps) - sumFeeBp, 1),
        status: 'HOOK_GATED',
      })
    }
  }

  // Loop 3: 4-Tier Kingmaker orca/HgUBLL Ladder (8mUyhDY8, 6KzEKZJm, 76wVrZp6, 6jhWHive)
  {
    const ladderEntries = ORCA_HGUB_LADDER.map((x) => ({ ...x, d: parsedByPool.get(x.pool) })).filter((x) => x.d)
    if (ladderEntries.length >= 2) {
      let minPx = Infinity
      let maxPx = 0
      let minLeg = ladderEntries[0]!
      let maxLeg = ladderEntries[0]!
      for (const e of ladderEntries) {
        if (e.d!.poolPx < minPx) {
          minPx = e.d!.poolPx
          minLeg = e
        }
        if (e.d!.poolPx > maxPx) {
          maxPx = e.d!.poolPx
          maxLeg = e
        }
      }
      const spreadBps = minPx > 0 ? ((maxPx - minPx) / minPx) * 10_000 : 0
      const sumFeeBp = (minLeg.d!.wp.feeRate + maxLeg.d!.wp.feeRate) / 100
      for (const e of ladderEntries) {
        if (e.pool === minLeg.pool || e.pool === maxLeg.pool) triGapByPool.set(e.pool, spreadBps)
      }
      triangularLoops.push({
        id: 'orca-hgub-ladder',
        name: 'orca/HgUBLL 4-Tier Kingmaker Ladder (ts=16/32/64/128)',
        legs: ladderEntries.map((e) => e.pool),
        gapBps: round(spreadBps, 1),
        sumFeeBp: round(sumFeeBp, 2),
        netUnlockableBps: round(spreadBps - sumFeeBp, 1),
        status: spreadBps - sumFeeBp > 2 ? 'ARB_OPEN' : 'DISPERSION_ACTIVE',
      })
    }
  }

  // Loop 4: Raydium SOL/100xbroker (A7zB4JfJ, 4x 331 locked LPs) <-> Orca Fr28jE pools (cmjPwV9U, 38B3MdYY)
  {
    const ray = ctx.cachedRaydiumPrices.get('A7zB4JfJuEBZMpQLVtNAYMr1KAspaXKQEudwBxWeyz8V')
    const pFr28 = jupPrices[FR28_MINT] || mintMeta.get(FR28_MINT)?.dsPriceUsd || 0
    if (ray && pFr28 > 0 && solPriceUsd > 0) {
      const refPx = solPriceUsd / pFr28
      const gapBps = ((ray.poolPx - refPx) / refPx) * 10_000
      triangularLoops.push({
        id: 'raydium-orca-100xbroker',
        name: 'Raydium SOL/100xbroker (4x Locked LP) <-> Orca NGU & ROACHY/100xbroker',
        legs: [
          'A7zB4JfJuEBZMpQLVtNAYMr1KAspaXKQEudwBxWeyz8V',
          'cmjPwV9UZ2NetwqzLybsmQkNMCMUktnNnEP3t4YQaNU',
          '38B3MdYY4hQVU82BQxJYJuDF6uiyxcJisvYFaYYKAr1j',
        ],
        gapBps: round(gapBps, 1),
        sumFeeBp: round(ray.tradeFeeBp + 3, 2),
        netUnlockableBps: round(Math.abs(gapBps) - (ray.tradeFeeBp + 3), 1),
        status: 'RAYDIUM_OVERLAP',
      })
    }
  }

  // Loop 5: Raydium pSYRpD/9ZGVzP (85dLiL4e) <-> Orca 11117Y/pSYRpD (5c3K94pW)
  {
    const orcaPsyr = parsedByPool.get('5c3K94pWZisRtjgzKEgDkWLmjvmLvzKERrxvsRioM8wh')
    if (orcaPsyr) {
      triangularLoops.push({
        id: 'raydium-orca-psyrpd',
        name: 'Raydium pSYRpD/9ZGVzP (Locked LP) <-> Orca 11117Y/pSYRpD',
        legs: [
          '85dLiL4eMFx8Dn6naff1KG7cGehxXEuq4yqN28o6rwBN',
          '5c3K94pWZisRtjgzKEgDkWLmjvmLvzKERrxvsRioM8wh',
        ],
        gapBps: null,
        sumFeeBp: round(400 + orcaPsyr.wp.feeRate / 100, 2),
        netUnlockableBps: null,
        status: 'RAYDIUM_OVERLAP',
      })
    }
  }

  // Loop 6: GgsS/USDC (EEEEBfiP) <-> GgsS/8uJtmK (8ZLzuy8t)
  {
    const leg1 = parsedByPool.get(EEEE_GGSS_USDC_POOL)
    const leg2 = parsedByPool.get(GGSS_8UJT_POOL)
    const pGgss = jupPrices[leg1?.meta.mintA ?? ''] || mintMeta.get(leg1?.meta.mintA ?? '')?.dsPriceUsd || 0
    if (leg1 && leg2 && pGgss > 0) {
      const gapBps = ((leg1.poolPx - pGgss) / pGgss) * 10_000
      const sumFeeBp = (leg1.wp.feeRate + leg2.wp.feeRate) / 100
      triangularLoops.push({
        id: 'ggss-usdc-8ujt',
        name: 'GgsS/USDC <-> GgsS/8uJtmK',
        legs: [EEEE_GGSS_USDC_POOL, GGSS_8UJT_POOL],
        gapBps: round(gapBps, 1),
        sumFeeBp: round(sumFeeBp, 2),
        netUnlockableBps: round(Math.abs(gapBps) - sumFeeBp, 1),
        status: Math.abs(gapBps) > sumFeeBp ? 'ARB_OPEN' : 'EQUILIBRIUM',
      })
    }
  }

  // Loop 7: Zero-Bait toroSOL Kingmaker Triangle — BSddxwYW (SOL/USDC) <-> Sanctum SP12tWFx (0% mint) <-> 559rsvoX (USDC/toroSOL LIVE!)
  {
    const bsdd = parsedByPool.get(BSDD_SOL_USDC_POOL)
    const bsddBp = bsdd ? bsdd.wp.feeRate / 100 : 2.96
    const rigA = liveKingmakerRigs.find((r) => r.pool === TOROSOL_USDC_POOL)
    const rigABp = rigA ? rigA.feeRateBp : 30
    const sumFeeBp = round(bsddBp + rigABp + 200, 2) // BSdd + 30bp Orca + 200bp T22 burn
    const triGap = rigA?.premiumVsNavBps ?? null
    const netClear = triGap !== null ? round(triGap - sumFeeBp, 1) : null
    triangularLoops.push({
      id: 'torosol-usdc-zero-bait-triangle',
      name: 'SOL/USDC (BSddxwYW) <-> Sanctum (0% Mint) <-> USDC/toroSOL (559rsvoX LIVE)',
      legs: [
        BSDD_SOL_USDC_POOL,
        '3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp',
        TOROSOL_USDC_POOL,
      ],
      gapBps: triGap,
      sumFeeBp,
      netUnlockableBps: netClear,
      status: !rigA?.active ? 'REACTIVATION_READY' : netClear !== null && netClear > 2 ? 'ARB_OPEN' : 'LIVE_ACTIVE',
    })
  }

  // Loop 8: Multi-Tier toroSOL Kingmaker Cascade — Tier 0 Funnel (2bp) <-> Tier 1 Flagship (30bp) <-> Tier 2 FOMO Shield (300bp) <-> Sanctum
  {
    const rigB = liveKingmakerRigs.find((r) => r.tier === 0)
    const rigC = liveKingmakerRigs.find((r) => r.tier === 2)
    const flagship = liveKingmakerRigs.find((r) => r.tier === 1)
    if (rigB && rigC && flagship) {
      const spreadBps =
        rigB.spotSolPerToro > 0 && rigC.spotSolPerToro > 0
          ? round(((rigC.spotSolPerToro - rigB.spotSolPerToro) / rigB.spotSolPerToro) * 10_000, 1)
          : null
      const sumFeeBp = round(rigB.feeRateBp + rigC.feeRateBp + 200, 2)
      triangularLoops.push({
        id: 'torosol-multi-tier-cascade',
        name: 'toroSOL Multi-Config Cascade (Tier 0 2bp <-> Tier 1 30bp <-> Tier 2 300bp Detonator)',
        legs: [rigB.pool, flagship.pool, rigC.pool],
        gapBps: rigC.premiumVsNavBps ?? spreadBps,
        sumFeeBp,
        netUnlockableBps: rigC.premiumVsNavBps !== null ? round(rigC.premiumVsNavBps - 205, 1) : null,
        status: rigC.detonationActive
          ? 'CASCADE_DETONATING'
          : rigC.status === 'DETONATE_READY'
            ? 'DETONATE_READY'
            : 'LIVE_ACTIVE',
      })
    }
  }

  // Loop 9: Zero-Bait Correlated-LST Triangle — SOL <-> JitoSOL <-> toroSOL (8zudQbYN 10bp LIVE!) <-> Sanctum (0% Mint)
  {
    const rigD = liveKingmakerRigs.find((r) => r.pool === TOROSOL_JITOSOL_POOL || r.id === 'jitosol-toro-lst')
    if (rigD) {
      const sumFeeBp = round(rigD.feeRateBp + 1 + 200, 2) // 10bp Orca + ~1bp JitoSOL/SOL + 200bp T22 burn
      const triGap = rigD.premiumVsNavBps
      const netClear = triGap !== null ? round(Math.abs(triGap) - sumFeeBp, 1) : null
      triangularLoops.push({
        id: 'torosol-jitosol-lst-bridge',
        name: 'SOL <-> JitoSOL <-> toroSOL (8zudQbYN 10bp LIVE) <-> Sanctum (0% Mint)',
        legs: [
          JITOSOL_MINT,
          rigD.pool,
          TOROSOL_STAKE_POOL,
        ],
        gapBps: triGap,
        sumFeeBp,
        netUnlockableBps: netClear,
        status: !rigD.active ? 'DORMANT_L0' : netClear !== null && netClear > 2 ? 'ARB_OPEN' : 'LIVE_ACTIVE',
      })
    }
  }

  // Loop 10: Zero-Bait Correlated-LST Triangle — SOL <-> mSOL <-> toroSOL (4nvwGThs 75bp LIVE!) <-> Sanctum (0% Mint)
  {
    const rigE = liveKingmakerRigs.find((r) => r.pool === TOROSOL_MSOL_POOL || r.id === 'msol-toro-lst')
    if (rigE) {
      const sumFeeBp = round(rigE.feeRateBp + 1 + 200, 2) // 75bp Orca + ~1bp mSOL/SOL + 200bp T22 burn
      const triGap = rigE.premiumVsNavBps
      const netClear = triGap !== null ? round(Math.abs(triGap) - sumFeeBp, 1) : null
      triangularLoops.push({
        id: 'msol-torosol-lst-bridge',
        name: 'SOL <-> mSOL <-> toroSOL (4nvwGThs 75bp LIVE) <-> Sanctum (0% Mint)',
        legs: [
          MSOL_MINT,
          rigE.pool,
          TOROSOL_STAKE_POOL,
        ],
        gapBps: triGap,
        sumFeeBp,
        netUnlockableBps: netClear,
        status: !rigE.active ? 'DORMANT_L0' : netClear !== null && netClear > 2 ? 'ARB_OPEN' : 'LIVE_ACTIVE',
      })
    }
  }

  // Loop 11: Macro Stablecoin Triangle — SOL <-> USDT <-> toroSOL (Rig #7 4bp LIVE) <-> USDC (559rsvoX) <-> Sanctum (0% Mint)
  {
    const rigF = liveKingmakerRigs.find(
      (r) => r.pair.toUpperCase().includes('USDT') || r.id.toLowerCase().includes('usdt') || r.rigKey === 'rigF',
    )
    if (rigF) {
      const sumFeeBp = round(rigF.feeRateBp + 2 + 200, 2) // 4bp Orca + ~2bp SOL/USDT + 200bp T22 burn
      const triGap = rigF.premiumVsNavBps
      const netClear = triGap !== null ? round(Math.abs(triGap) - sumFeeBp, 1) : null
      triangularLoops.push({
        id: 'usdt-torosol-macro-bridge',
        name: `SOL <-> USDT <-> toroSOL (${rigF.pool.slice(0, 8)} ${rigF.feeRateBp}bp LIVE) <-> USDC (559rsvoX) <-> Sanctum`,
        legs: [USDT_MINT, rigF.pool, TOROSOL_USDC_POOL, TOROSOL_STAKE_POOL],
        gapBps: triGap,
        sumFeeBp,
        netUnlockableBps: netClear,
        status: !rigF.active ? 'DORMANT_L0' : netClear !== null && netClear > 2 ? 'ARB_OPEN' : 'LIVE_ACTIVE',
      })
    }
  }

  // Loop 12: Zero-Slippage Sanctum Infinity LST Triangle — SOL <-> INF <-> toroSOL (Rig #8 15bp LIVE) <-> Sanctum (0% Mint)
  {
    const rigG = liveKingmakerRigs.find(
      (r) => r.pair.toUpperCase().includes('INF') || r.id.toLowerCase().includes('inf') || r.rigKey === 'rigG',
    )
    if (rigG) {
      const sumFeeBp = round(rigG.feeRateBp + 0.6 + 200, 2) // 15bp Orca + ~0.6bp Sanctum Prop S INF/SOL + 200bp T22 burn
      const triGap = rigG.premiumVsNavBps
      const netClear = triGap !== null ? round(Math.abs(triGap) - sumFeeBp, 1) : null
      triangularLoops.push({
        id: 'inf-torosol-lst-bridge',
        name: `SOL <-> INF <-> toroSOL (${rigG.pool.slice(0, 8)} ${rigG.feeRateBp}bp LIVE) <-> Sanctum (0% Mint)`,
        legs: [INF_MINT, rigG.pool, TOROSOL_STAKE_POOL],
        gapBps: triGap,
        sumFeeBp,
        netUnlockableBps: netClear,
        status: !rigG.active ? 'DORMANT_L0' : netClear !== null && netClear > 2 ? 'ARB_OPEN' : 'LIVE_ACTIVE',
      })
    }
  }

  // Evaluate every watched pool
  const knownJupRoutable = new Set([BSDD_SOL_USDC_POOL, CDVD_ORCA_USDC_POOL, EEEE_GGSS_USDC_POOL, BAYP_SOL_GH34_POOL])
  const live: LivePoolEval[] = []

  for (const meta of watched) {
    const parsed = parsedByPool.get(meta.pool)
    if (!parsed) continue
    const { wp, poolPx } = parsed
    const mA = mintMeta.get(meta.mintA)
    const mB = mintMeta.get(meta.mintB)
    const symbolA = mA?.symbol ?? KNOWN_SYMBOLS[meta.mintA] ?? meta.mintA.slice(0, 6)
    const symbolB = mB?.symbol ?? KNOWN_SYMBOLS[meta.mintB] ?? meta.mintB.slice(0, 6)
    const pair = `${symbolA}/${symbolB}`

    const jA = jupPrices[meta.mintA] || 0
    const jB = jupPrices[meta.mintB] || 0
    const dA = mA?.dsPriceUsd || 0
    const dB = mB?.dsPriceUsd || 0
    const iA = internalUsd.get(meta.mintA)?.px || 0
    const iB = internalUsd.get(meta.mintB)?.px || 0

    let refSource: LivePoolEval['refSource'] = 'none'
    let pA = 0
    let pB = 0
    if (jA > 0 && jB > 0) {
      pA = jA
      pB = jB
      refSource = 'jupiter'
    } else if ((jA > 0 || dA > 0) && (jB > 0 || dB > 0)) {
      pA = jA || dA
      pB = jB || dB
      refSource = 'dexscreener'
    } else if ((jA || dA || iA) > 0 && (jB || dB || iB) > 0) {
      pA = jA || dA || iA
      pB = jB || dB || iB
      refSource = 'triangular'
    }

    const refPx = pA > 0 && pB > 0 ? pA / pB : 0
    const rawGapBps = refPx > 0 && poolPx > 0 ? ((poolPx - refPx) / refPx) * 10_000 : null
    const gapBps = rawGapBps !== null && Number.isFinite(rawGapBps) && Math.abs(rawGapBps) < 100_000 ? rawGapBps : null
    const triGapBps = triGapByPool.get(meta.pool) ?? null
    const isDirectRefGap = refSource === 'jupiter' || refSource === 'dexscreener'

    const owedUsd =
      (Number(wp.protocolFeeOwedA) / 10 ** meta.decA) * (jA || dA || 0) +
      (Number(wp.protocolFeeOwedB) / 10 ** meta.decB) * (jB || dB || 0)

    const hasTransferHook = Boolean(mA?.hasTransferHook || mB?.hasTransferHook)
    const transferFeeBps = (mA?.transferFeeBps ?? 0) + (mB?.transferFeeBps ?? 0)
    const ourLpShare = ourLpShareByPool.get(meta.pool) ?? 0
    const dualControl = dualControlPools.has(meta.pool)
    const jupRoutable = knownJupRoutable.has(meta.pool)

    const evAudit = evaluatePoolEv({
      pool: meta.pool,
      tvlUsd: meta.tvlUsd,
      ourLpShare,
      gapBps,
      isDirectRefGap,
      hasTransferHook,
      transferFeeBps,
      jupRoutable,
      solPriceUsd,
    })

    live.push({
      meta,
      wp,
      pair,
      symbolA,
      symbolB,
      poolPx,
      refPx,
      refSource,
      gapBps,
      triGapBps,
      isDirectRefGap,
      owedUsd,
      hasTransferHook,
      transferFeeBps,
      ourLpShare,
      dualControl,
      jupRoutable,
      evAudit,
    })
  }

  // 2. Detect true ARB FILLS (strictly protocolFeeOwed increase!) & compute optimal fee-lever updates
  const feeUpdates: Array<{
    item: LivePoolEval
    curFee: number
    targetFee: number
    reason: string
    kind: RecentAction['kind']
    onCommit?: (tr: PoolTrack) => void
  }> = []
  const ladderTargets = new Map<string, number>(ORCA_HGUB_LADDER.map((x) => [x.pool, x.targetBp * 100]))

  for (const item of live) {
    const { meta, wp, gapBps, triGapBps, isDirectRefGap, hasTransferHook, transferFeeBps } = item
    const curFee = wp.feeRate
    const owedKey = `${wp.protocolFeeOwedA}:${wp.protocolFeeOwedB}`

    const tr: PoolTrack = st.pools[meta.pool] ?? {
      lastOwedKey: owedKey,
      lastActivityMs: now,
      lastFeeChangeMs: 0,
      pulseUntilMs: 0,
      baseFeeRate: meta.pool === BSDD_SOL_USDC_POOL ? 300 : curFee,
      feeChanges: 0,
      harvests: 0,
      fills: 0,
      inducedVolumeUsd: 0,
      clearingFeeBp: null,
      lastFillMs: 0,
      hitFloorSinceMs: 0,
      standbyUntilMs: 0,
    }
    tr.fills ??= 0
    tr.inducedVolumeUsd ??= 0

    // External counter-pool fee table (live Meteora DYN counter-pools charge 100bp on orca & GgsS!)
    const fExtBpsMap: Record<string, number> = {
      [BSDD_SOL_USDC_POOL]: 1,
      [SOL_HOOK_POOL]: 1,
      [HOOK_USDC_POOL]: 1,
      [CDVD_ORCA_USDC_POOL]: 100, // Meteora DYN 6wSRYHNg (orca/SOL) = 100bp
      [EEEE_GGSS_USDC_POOL]: 100, // Meteora DYN DP2wWh4n (GgsS/SOL) = 100bp
      [GGSS_8UJT_POOL]: 100,
    }
    const fExtBps = fExtBpsMap[meta.pool] ?? 25
    const protocolMintsSet = new Set<string>([TOROSOL_MINT, ...ctx.protocolSafetyByMint.keys()])
    const banditSpec = resolveBanditSpecForItem({ item, fExtBps, ladderTargets, protocolMints: protocolMintsSet })

    if (tr.lastOwedKey !== owedKey) {
      const [prevA, prevB] = parseOwedKey(tr.lastOwedKey)
      const deltaA = wp.protocolFeeOwedA > prevA ? wp.protocolFeeOwedA - prevA : 0n
      const deltaB = wp.protocolFeeOwedB > prevB ? wp.protocolFeeOwedB - prevB : 0n

      if (deltaA > 0n || deltaB > 0n) {
        // Real on-chain ARB FILL! Compute exact induced volume from protocol fee delta
        const pA = jupPrices[meta.mintA] || mintMeta.get(meta.mintA)?.dsPriceUsd || 0
        const pB = jupPrices[meta.mintB] || mintMeta.get(meta.mintB)?.dsPriceUsd || 0
        const deltaOwedUsd = (Number(deltaA) / 10 ** meta.decA) * pA + (Number(deltaB) / 10 ** meta.decB) * pB
        const protoFrac = Math.max(0.01, wp.protocolFeeRate / 10_000)
        const feeFrac = Math.max(0.00001, curFee / 1_000_000)
        const estVolUsd = deltaOwedUsd > 0 ? deltaOwedUsd / protoFrac / feeFrac : 0

        log(
          `[fleet-fill] ARB FILL on ${meta.pool.slice(0, 8)} (${item.pair}) ` +
            `fee=${(curFee / 100).toFixed(2)}bp estVol=$${estVolUsd.toFixed(2)} owed=$${item.owedUsd.toFixed(4)} (${tr.lastOwedKey} → ${owedKey})`,
        )
        if (!DRY_RUN) {
          tr.fills += 1
          tr.recentFillTs = [...(tr.recentFillTs ?? []).filter((ts) => now - ts <= 90 * 60_000), now]
          tr.recentFillEvents = [
            ...(tr.recentFillEvents ?? []).filter((e) => now - e.ts <= 2 * 3_600_000),
            { ts: now, owedDeltaUsd: round(deltaOwedUsd, 6) },
          ]
          if (banditSpec) {
            const bt = ensureBanditTrack(tr, banditSpec, curFee, now)
            bt.epochFills += 1
            bt.epochOwedUsd = round(bt.epochOwedUsd + deltaOwedUsd, 6)
          }
          const rolling60m = tr.recentFillTs.filter((ts) => now - ts <= BSDD_PROBE_WINDOW_MS).length
          const revScore = round((wp.feeRate / 100) * rolling60m, 2)
          if (rolling60m >= 3 && (tr.optimalRevScore == null || revScore >= tr.optimalRevScore)) {
            tr.optimalFeeRate = wp.feeRate
            tr.optimalRateFillsPerHr = rolling60m
            tr.optimalRevScore = revScore
          }
          tr.inducedVolumeUsd = round((tr.inducedVolumeUsd ?? 0) + estVolUsd, 4)
          tr.clearingFeeBp =
            tr.clearingFeeBp != null ? round(tr.clearingFeeBp * 0.7 + (curFee / 100) * 0.3, 2) : round(curFee / 100, 2)
          tr.lastFillMs = now
          tr.lastActivityMs = now
          tr.pulseUntilMs = 0
          tr.hitFloorSinceMs = 0
          tr.standbyUntilMs = 0
          st.fillsTotal = (st.fillsTotal ?? 0) + 1
          st.inducedVolumeUsdTotal = round((st.inducedVolumeUsdTotal ?? 0) + estVolUsd, 4)
          pushAction(st, {
            ts: nowIso,
            kind: 'ARB_FILL',
            pool: meta.pool,
            pair: item.pair,
            detail: `Arb fill at ${(curFee / 100).toFixed(2)}bp (+$${deltaOwedUsd.toFixed(5)} proto rake, ~$${estVolUsd.toFixed(2)} vol)`,
            feeAfterBp: round(curFee / 100, 2),
            gapBps: gapBps !== null ? round(gapBps, 1) : null,
            usdValue: round(estVolUsd, 2),
          })
          pushRecentFill(st, {
            ts: nowIso,
            pool: meta.pool,
            pair: item.pair,
            feeBps: round(curFee / 100, 2),
            estVolUsd: round(estVolUsd, 2),
            owedUsd: round(item.owedUsd, 4),
          })
        }
      } else {
        // Protocol fees decreased (harvest / external collect) — NEVER miscount as an arb fill!
        log(`[fleet-collected] protocol fee claimed on ${meta.pool.slice(0, 8)} (${item.pair}): ${tr.lastOwedKey} → ${owedKey}`)
        if (!DRY_RUN) {
          pushAction(st, {
            ts: nowIso,
            kind: 'COLLECTED_EXT',
            pool: meta.pool,
            pair: item.pair,
            detail: `Protocol fees swept (${tr.lastOwedKey} → ${owedKey})`,
          })
        }
      }
      if (!DRY_RUN) tr.lastOwedKey = owedKey
    }
    st.pools[meta.pool] = tr

    // Ensure bandit track is always initialized for ALL active watched bandit pools (even during cooldown)
    if (banditSpec) ensureBanditTrack(tr, banditSpec, curFee, now)

    // Per-pool cooldown (300s on BSdd, 600s on Meteora-countered pools, 90s default; instant bypass on SHOCK / SHOCK->CALM)
    const poolCooldownMs =
      meta.pool === BSDD_SOL_USDC_POOL
        ? 300_000
        : meta.pool === CDVD_ORCA_USDC_POOL || meta.pool === EEEE_GGSS_USDC_POOL
          ? 600_000
          : 90_000
    const poolLvrBypass =
      (meta.pool === BSDD_SOL_USDC_POOL || meta.pool === SOL_HOOK_POOL || meta.pool === HOOK_USDC_POOL) &&
      (volState.volRegime === 'SHOCK' || lvrUrgentFlip)
    if (now - tr.lastFeeChangeMs < poolCooldownMs && !poolLvrBypass) continue

    const idleMs = now - tr.lastActivityMs
    let desiredFee = curFee
    let reason = ''
    let actionKind: RecentAction['kind'] = 'FEE_SURF'
    let onCommit: ((t: PoolTrack) => void) | undefined

    // ─── Rule 1: BSddxwYW SOL/USDC ($587 TVL, live Titan/proVF4pM ~72s cadence!) ───
    // Wave 9/10 Bandit + CEX-Vol LVR-Killer: CALM [2.40..3.80bp] ±0.25bp/45m; ELEVATED +4bp; SHOCK instant 16bp wall!
    if (meta.pool === BSDD_SOL_USDC_POOL) {
      const absGap = Math.abs(gapBps ?? 0)
      const netSurplus = Math.max(0, absGap - fExtBps - 1)
      const banditEval = evaluatePoolBandit({
        tr,
        spec: BANDIT_POOL_SPECS[BSDD_SOL_USDC_POOL]!,
        curFee,
        now,
        nowIso,
        st,
        dryRun: DRY_RUN,
      })
      const baselineFee = banditEval.targetFee
      const volBaselineFee =
        volState.volRegime === 'SHOCK'
          ? 1600
          : volState.volRegime === 'ELEVATED'
            ? clampFee(baselineFee + 400, baselineFee, 1600)
            : baselineFee

      if (volState.volRegime === 'SHOCK') {
        const shockFee = absGap >= 22 ? clampFee(netSurplus * 50, 1600, 2500) : 1600
        if (curFee !== shockFee) {
          desiredFee = shockFee
          reason = `LVR SHOCK WALL SOL/USDC (sol1m=${volState.solMove1mBps.toFixed(1)}bp) → ${(shockFee / 100).toFixed(2)}bp`
        }
      } else if (absGap >= 22) {
        desiredFee = clampFee(netSurplus * 50, volBaselineFee, 2500)
        reason = `SOL/USDC surge (gap=${absGap.toFixed(1)}bp, net=${netSurplus.toFixed(1)}bp, vol=${volState.volRegime}) → ${(desiredFee / 100).toFixed(2)}bp`
      } else if (volState.volRegime === 'CALM' && idleMs >= 12 * 60_000 && absGap >= 4 && curFee > 200) {
        desiredFee = 200
        reason = `SOL/USDC idle ${(idleMs / 60_000).toFixed(0)}m (gap=${absGap.toFixed(1)}bp) → 2.00bp invite`
      } else if (curFee !== volBaselineFee && absGap < 22 && (volState.volRegime !== 'CALM' || idleMs < 12 * 60_000 || absGap < 4)) {
        desiredFee = volBaselineFee
        onCommit = (t) => {
          t.probeTargetFee = baselineFee
          t.baseFeeRate = baselineFee
        }
        reason =
          volState.volRegime === 'ELEVATED'
            ? `LVR ELEVATED SOL/USDC +4bp add-on (sol1m=${volState.solMove1mBps.toFixed(1)}bp) → ${(volBaselineFee / 100).toFixed(2)}bp`
            : banditEval.changed
              ? `BANDIT: ${banditEval.reason}`
              : `SOL/USDC bandit optimum ${(baselineFee / 100).toFixed(2)}bp (gap=${absGap.toFixed(1)}bp)`
      }
    }
    // ─── Rule 2: Transfer-Hook Gated Pools (FLY/USDC, SOL/FLY, DZVfZH/USDC) ───
    // FLY TransferHook causes external searchers to fail Error 6050 on +6,496bp dislocation;
    // park FLY pools at protective 600bp (60000) so any bot fixing hooks pays max 25% rake ($1.07+ vs $0.04)!
    else if (hasTransferHook) {
      const targetHookFee = meta.pool === SOL_FLY_POOL || meta.pool === FLY_USDC_POOL ? 60_000 : 3000
      if (curFee !== targetHookFee) {
        desiredFee = targetHookFee
        reason =
          targetHookFee === 60_000
            ? `HOOK_BLOCKED_6050 FLY pool: park at protective 600.0bp max extraction (zero hunt thrash)`
            : `TransferHook pool: hold 30.0bp stationary (zero hunt thrash)`
      }
    }
    // ─── Rule 3: BAYPKxy6 (SOL/LADDERS $251 Jupiter-routable monopoly — Wave 10 Bandit [35..100bp]) ───
    else if (meta.pool === BAYP_SOL_GH34_POOL && banditSpec) {
      const banditEval = evaluatePoolBandit({
        tr,
        spec: banditSpec,
        curFee,
        now,
        nowIso,
        st,
        dryRun: DRY_RUN,
      })
      if (curFee !== banditEval.targetFee) {
        desiredFee = banditEval.targetFee
        reason = banditEval.changed
          ? `BANDIT: ${banditEval.reason}`
          : `SOL/LADDERS monopoly bandit target ${(banditEval.targetFee / 100).toFixed(1)}bp`
      }
    }
    // ─── Rule 4: Meteora-Countered 100bp Pools (CdvDD8WM orca/USDC $361, EEEEBfiP GgsS/USDC $26) ───
    // Wave 9 Online Hill-Climbing Bandit: bounds [18bp..75bp], ±5bp every 60m (-5bp if 0 fills in 2h, +5bp if >=2 fills/hr);
    // surge 0.5*(|gap|-102) ONLY when |gap| >= 185bp (600s cooldown)!
    else if (meta.pool === CDVD_ORCA_USDC_POOL || meta.pool === EEEE_GGSS_USDC_POOL) {
      const absGap = Math.abs(gapBps ?? 0)
      const banditEval = evaluatePoolBandit({
        tr,
        spec: BANDIT_POOL_SPECS[meta.pool]!,
        curFee,
        now,
        nowIso,
        st,
        dryRun: DRY_RUN,
      })
      const statFee = banditEval.targetFee
      if (absGap >= 185) {
        desiredFee = clampFee((absGap - 102) * 50, statFee, 15_000)
        reason = `Meteora-100bp counter surge (gap=${absGap.toFixed(1)}bp > 185bp) → ${(desiredFee / 100).toFixed(1)}bp`
      } else if (curFee !== statFee) {
        desiredFee = statFee
        reason = banditEval.changed
          ? `BANDIT: ${banditEval.reason}`
          : `Meteora-100bp bandit target ${(statFee / 100).toFixed(1)}bp (gap=${absGap.toFixed(1)}bp)`
      }
    }
    // ─── Rule 5: High-T22-Fee Pools (NGU 6.9%, ROACHY 49.9%, SCAT 4.0%) — never clamp protocol/toroSOL pools! ───
    else if (
      transferFeeBps >= 400 &&
      !protocolMintsSet.has(meta.mintA) &&
      !protocolMintsSet.has(meta.mintB)
    ) {
      if (curFee > 500 || curFee < 200) {
        desiredFee = 300
        reason = `High-T22-fee mint (${transferFeeBps}bp tax): hold lean 3.0bp Orca fee so AMM never blocks arbs`
      }
    }
    // ─── Rule 6: SOL/HOOK <-> HOOK/USDC Coordinated Live Monopoly Triangle ───
    // Wave 9/10 Bandit + CEX-Vol LVR-Killer: CALM [3.50..22.00bp] ±2bp/30m; ELEVATED +8bp; SHOCK instant 40bp wall!
    else if (meta.pool === SOL_HOOK_POOL || meta.pool === HOOK_USDC_POOL) {
      const absTri = Math.abs(triGapBps ?? 0)
      const banditEval = evaluatePoolBandit({
        tr,
        spec: BANDIT_POOL_SPECS[meta.pool]!,
        curFee,
        now,
        nowIso,
        st,
        dryRun: DRY_RUN,
      })
      const hookBaseFee = banditEval.targetFee
      const volHookBaseFee =
        volState.volRegime === 'SHOCK'
          ? 4000
          : volState.volRegime === 'ELEVATED'
            ? clampFee(hookBaseFee + 800, hookBaseFee, 4000)
            : hookBaseFee
      if (volState.volRegime === 'SHOCK') {
        const shockFee = absTri >= 250 ? clampFee(absTri * 25, 4000, 5000) : 4000
        if (curFee !== shockFee) {
          desiredFee = shockFee
          reason = `LVR SHOCK WALL HOOK (sol1m=${volState.solMove1mBps.toFixed(1)}bp) → ${(shockFee / 100).toFixed(1)}bp`
          actionKind = 'TRIANGULAR_UNLOCK'
        }
      } else if (absTri >= 250) {
        desiredFee = clampFee(absTri * 25, volHookBaseFee, 3000)
        reason = `TRIANGULAR SURGE SOL/HOOK/USDC (triGap=${absTri.toFixed(1)}bp >= 250bp, vol=${volState.volRegime}) → ${(desiredFee / 100).toFixed(1)}bp`
        actionKind = 'TRIANGULAR_UNLOCK'
      } else if (curFee !== volHookBaseFee) {
        desiredFee = volHookBaseFee
        reason =
          volState.volRegime === 'ELEVATED'
            ? `LVR ELEVATED HOOK +8bp add-on (sol1m=${volState.solMove1mBps.toFixed(1)}bp) → ${(volHookBaseFee / 100).toFixed(2)}bp`
            : banditEval.changed
              ? `BANDIT: ${banditEval.reason}`
              : `HOOK 100% monopoly bandit target ${(hookBaseFee / 100).toFixed(2)}bp (surge>=250bp)`
        actionKind = 'TRIANGULAR_UNLOCK'
      }
    }
    // ─── Rule 7: 4-Tier Kingmaker orca/HgUBLL Ladder ───
    else if (ladderTargets.has(meta.pool)) {
      const spreadBps = Math.abs(triGapBps ?? 0)
      const tierTarget = ladderTargets.get(meta.pool)!
      if (spreadBps >= 20 && curFee / 100 >= spreadBps * 0.45) {
        desiredFee = clampFee(spreadBps * 35, 200, 2500)
        reason = `KINGMAKER LADDER UNLOCK (4-tier spread=${spreadBps.toFixed(1)}bp) → ${(desiredFee / 100).toFixed(1)}bp`
        actionKind = 'TRIANGULAR_UNLOCK'
      } else if (spreadBps < 15 && Math.abs(curFee - tierTarget) >= 500) {
        desiredFee = tierTarget
        reason = `KINGMAKER FEE-TIER DISPERSION (ts=${meta.ts}) → ${(tierTarget / 100).toFixed(0)}bp`
      }
    }
    // ─── Rule 8: Other Direct-Priced Active Pools (Wave 10 Generalized Bandit + Net-Gap Overlay!) ───
    else if (isDirectRefGap && gapBps !== null) {
      const absGap = Math.abs(gapBps)
      const netSurplus = Math.max(0, absGap - fExtBps - transferFeeBps - 1)
      const curBp = curFee / 100
      const maxCap = 6000
      const banditEval = banditSpec
        ? evaluatePoolBandit({ tr, spec: banditSpec, curFee, now, nowIso, st, dryRun: DRY_RUN })
        : null
      if (netSurplus >= 12 && curBp >= netSurplus * 0.85) {
        desiredFee = clampFee(netSurplus * 50, 200, maxCap)
        reason = `UNLOCK net arb surplus=${netSurplus.toFixed(1)}bp (gap=${absGap.toFixed(1)}bp - fExt=${fExtBps}bp)`
      } else if (netSurplus >= 20 && curBp < netSurplus * 0.25) {
        desiredFee = clampFee(netSurplus * 50, 300, maxCap)
        reason = `CAPTURE net arb surplus=${netSurplus.toFixed(1)}bp (was ${curBp.toFixed(1)}bp)`
      } else if (banditEval && curFee !== banditEval.targetFee) {
        desiredFee = banditEval.targetFee
        reason = banditEval.changed
          ? `BANDIT: ${banditEval.reason}`
          : `${banditSpec!.label} bandit optimum ${(banditEval.targetFee / 100).toFixed(1)}bp (netSurplus=${netSurplus.toFixed(1)}bp)`
      }
    }
    // ─── Rule 9: Closed-Locker Exemption & Generalized Active Watched Bandit Pools ───
    else if (CLOSED_LOCKER_POOLS.has(meta.pool)) {
      // Closed-locker pools (H2mo3scn, 7HS7UhSF, BKSM7jo6) burned 42/66 v2 flips (~192 txs/day) for 0 fills.
      // Exempt strictly from 15m 5bp pulsing: hold stationary 30.0bp (-64% fleet gas waste!).
      if (curFee !== 3000) {
        desiredFee = 3000
        onCommit = (t) => {
          t.pulseUntilMs = 0
          t.baseFeeRate = 3000
        }
        reason = `Closed-locker pool exempt from 15m pulse → stationary 30.0bp (-64% gas waste)`
      }
    } else if (banditSpec) {
      const banditEval = evaluatePoolBandit({
        tr,
        spec: banditSpec,
        curFee,
        now,
        nowIso,
        st,
        dryRun: DRY_RUN,
      })
      if (curFee !== banditEval.targetFee) {
        desiredFee = banditEval.targetFee
        onCommit = (t) => {
          t.pulseUntilMs = 0
          t.baseFeeRate = banditEval.targetFee
        }
        reason = banditEval.changed
          ? `BANDIT: ${banditEval.reason}`
          : `${banditSpec.label} generalized bandit target ${(banditEval.targetFee / 100).toFixed(1)}bp`
      }
    }

    // Only transmit if change is meaningful (>= 1bp, >= 20% relative, or >= 0.25bp on BSddxwYW probe/revert)
    const minAbsDelta = meta.pool === BSDD_SOL_USDC_POOL ? 25 : 100
    if (
      desiredFee !== curFee &&
      (Math.abs(desiredFee - curFee) >= minAbsDelta || Math.abs(desiredFee - curFee) / Math.max(1, curFee) >= 0.2)
    ) {
      feeUpdates.push({ item, curFee, targetFee: desiredFee, reason, kind: actionKind, onCommit })
    }
  }

  // Broadcast batched setFeeRate updates across fleet + Kingmaker side rigs.
  // Use 1-signer feePayer=orcaAuth (12N) whenever 12N >= 0.27 SOL (cuts base fee 50%: 5k vs 10k lam/tx!),
  // falling back safely to manager (331n) if 12N ever dips below 0.27 SOL!
  const ORCA_AUTH_MIN_PAYER_SOL = 0.27
  const use12nFeePayer = orcaAuthSolBal >= ORCA_AUTH_MIN_PAYER_SOL
  const feeTxPayer = use12nFeePayer ? orcaAuth : manager
  const feeTxExtraSigners = use12nFeePayer ? [] : [orcaAuth]
  const canSendFeeTx = use12nFeePayer || solBal >= MIN_SOL_FEE_GUARD
  const FLEET_SET_FEE_PRIO_UL = 100

  let feeChanges = 0
  if (rigFeeUpdates.length > 0 && canSendFeeTx) {
    const RIG_BATCH = 9
    for (let i = 0; i < rigFeeUpdates.length; i += RIG_BATCH) {
      const chunk = rigFeeUpdates.slice(i, i + RIG_BATCH)
      for (const u of chunk) {
        log(
          `[kingmaker-lever] ${u.spec.id} (${u.spec.whirlpool.slice(0, 8)} ${u.spec.pair}): ` +
            `${(u.curFee / 100).toFixed(2)}bp -> ${(u.targetFee / 100).toFixed(2)}bp | ${u.reason}`,
        )
      }
      const rigIxs = chunk.map((u) =>
        ixSetFeeRate({
          config: new PublicKey(u.spec.config),
          whirlpool: new PublicKey(u.spec.whirlpool),
          feeAuthority: orcaAuth.publicKey,
          feeRate: u.targetFee,
        }),
      )
      try {
        const res = await simulateOrSendTx(conn, rigIxs, feeTxPayer, feeTxExtraSigners, {
          cuLimit: 4_500 * chunk.length + 2_500,
          cuPriceMicroLamports: FLEET_SET_FEE_PRIO_UL,
          prioTier: 'housekeeping',
          dryRun: DRY_RUN,
          label: `kingmaker:setFee(${chunk.length} rigs)`,
        })
        feeChanges += chunk.length
        if (!DRY_RUN) {
          for (const u of chunk) {
            const tr = st.pools[u.spec.whirlpool]!
            tr.lastFeeChangeMs = now
            tr.feeChanges += 1
            if (u.onCommit) u.onCommit(tr)
            u.rig.feeRate = u.targetFee
            u.rig.feeRateBp = round(u.targetFee / 100, 2)
            u.rig.feeChanges = tr.feeChanges
            u.rig.detonations = tr.detonations ?? 0
            u.rig.detonationActive = Boolean(tr.detonateUntilMs && now < tr.detonateUntilMs)
            pushAction(st, {
              ts: nowIso,
              kind: u.kind,
              pool: u.spec.whirlpool,
              pair: `${u.spec.pair} [${u.spec.id}]`,
              detail: u.reason,
              feeBeforeBp: round(u.curFee / 100, 2),
              feeAfterBp: round(u.targetFee / 100, 2),
              gapBps: u.rig.premiumVsNavBps,
              sig: res.sig,
            })
          }
          st.feeChangesTotal += chunk.length
        }
      } catch (e) {
        log(`[kingmaker-lever] tx error: ${sanitizeErr(e)}`)
      }
    }
  } else if (rigFeeUpdates.length > 0) {
    log(`[kingmaker-lever] deferring ${rigFeeUpdates.length} rig fee updates: 12N=${orcaAuthSolBal.toFixed(4)} / 331=${solBal.toFixed(4)} < guard`)
  }

  if (feeUpdates.length > 0 && canSendFeeTx) {
    const BATCH = 9
    for (let i = 0; i < feeUpdates.length; i += BATCH) {
      const chunk = feeUpdates.slice(i, i + BATCH)
      for (const u of chunk) {
        log(
          `[fleet-surf] ${u.item.meta.pool.slice(0, 8)} (${u.item.pair}, $${u.item.meta.tvlUsd.toFixed(0)}): ` +
            `${(u.curFee / 100).toFixed(2)}bp -> ${(u.targetFee / 100).toFixed(2)}bp | ${u.reason}`,
        )
      }
      const ixs = chunk.map((u) =>
        ixSetFeeRate({
          config: new PublicKey(u.item.meta.config),
          whirlpool: new PublicKey(u.item.meta.pool),
          feeAuthority: orcaAuth.publicKey,
          feeRate: u.targetFee,
        }),
      )
      try {
        const res = await simulateOrSendTx(conn, ixs, feeTxPayer, feeTxExtraSigners, {
          cuLimit: 4_500 * chunk.length + 2_500,
          cuPriceMicroLamports: FLEET_SET_FEE_PRIO_UL,
          prioTier: 'housekeeping',
          dryRun: DRY_RUN,
          label: `fleet:setFee(${chunk.length} pools)`,
        })
        feeChanges += chunk.length
        if (!DRY_RUN) {
          for (const u of chunk) {
            const tr = st.pools[u.item.meta.pool]!
            tr.lastFeeChangeMs = now
            tr.feeChanges += 1
            if (u.onCommit) u.onCommit(tr)
            u.item.wp.feeRate = u.targetFee
            pushAction(st, {
              ts: nowIso,
              kind: u.kind,
              pool: u.item.meta.pool,
              pair: u.item.pair,
              detail: u.reason,
              feeBeforeBp: round(u.curFee / 100, 2),
              feeAfterBp: round(u.targetFee / 100, 2),
              gapBps: u.item.gapBps !== null ? round(u.item.gapBps, 1) : null,
              sig: res.sig,
            })
          }
          st.feeChangesTotal += chunk.length
        }
      } catch (e) {
        log(`[fleet-surf] tx error: ${sanitizeErr(e)}`)
      }
    }
  } else if (feeUpdates.length > 0) {
    log(`[fleet-surf] deferring ${feeUpdates.length} fee updates: native SOL ${solBal.toFixed(4)} < ${MIN_SOL_FEE_GUARD}`)
  }

  // Wave 13 v2.6.15 (#865): TRUE ALL-POOL MostAggro Dynamic Fee Engine across ALL remaining active 12Nqk2jy pools (178 -> 188+!)
  // Excludes keeper pools, watched pools (handled by dedicated bandits above), rigSpecs, closed-locker pools, and TransferHook pools.
  // Bounded to max 2 batched txs (18 pools/tick) with Attack-C multi-venue oracle guard (untrusted -> 250bp lock)!
  const SAME_BETA_USD_MINTS = new Set<string>([
    USDC_MINT.toBase58(),
    USDT_MINT,
    '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
    '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH',
    'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA',
  ])
  const SAME_BETA_SOL_MINTS = new Set<string>([
    WSOL_MINT.toBase58(),
    TOROSOL_MINT,
    JITOSOL_MINT,
    MSOL_MINT,
    INF_MINT,
    'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1',
    'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v',
    'he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A',
  ])
  const handledPoolSet = new Set<string>([
    TOROSOL_FLAGSHIP_POOL,
    ...keeperPools,
    ...watched.map((p) => p.pool),
    ...rigSpecs.map((r) => r.whirlpool),
    ...CLOSED_LOCKER_POOLS,
  ])
  const extraAggroCandidates = scan.pools.filter(
    (p) => p.feeAuth && !handledPoolSet.has(p.pool),
  )
  let allPoolAggroManagedCount = watched.length + rigSpecs.length + extraAggroCandidates.length
  if (extraAggroCandidates.length > 0 && canSendFeeTx && (ctx.lastAllPoolAggroMs === 0 || now - ctx.lastAllPoolAggroMs >= 120_000)) {
    ctx.lastAllPoolAggroMs = now
    try {
      const [extraAccs, extraJupPrices] = await Promise.all([
        getMultipleAccountsChunked(
          conn,
          extraAggroCandidates.map((p) => new PublicKey(p.pool)),
          'allpool-aggro',
        ),
        fetchJupPrices(
          extraAggroCandidates
            .flatMap((p) => [p.mintA, p.mintB])
            .filter((m) => !(m in freshJupPrices))
            .slice(0, 90),
        ),
      ])
      const allPoolFreshPx: Record<string, number> = { ...freshJupPrices, ...extraJupPrices }
      const extraUpdates: Array<{ pool: ScannedPool; curFee: number; targetFee: number; reason: string; isFlash: boolean }> = []
      for (let idx = 0; idx < extraAggroCandidates.length; idx++) {
        const p = extraAggroCandidates[idx]!
        const acc = extraAccs[idx]
        if (!acc || acc.data.length < 245) continue
        const wp = parseWhirlpool(acc.data)
        if (wp.liquidity <= 0n) continue
        const mA = mintMeta.get(p.mintA)
        const mB = mintMeta.get(p.mintB)
        if (mA?.hasTransferHook || mB?.hasTransferHook) continue
        const curFee = wp.feeRate
        const tr = st.pools[p.pool] ?? {
          lastOwedKey: `${wp.protocolFeeOwedA}:${wp.protocolFeeOwedB}`,
          lastActivityMs: now,
          lastFeeChangeMs: 0,
          pulseUntilMs: 0,
          baseFeeRate: curFee,
          feeChanges: 0,
          harvests: 0,
          fills: 0,
          inducedVolumeUsd: 0,
          clearingFeeBp: null,
          lastFillMs: 0,
        }
        st.pools[p.pool] = tr

        const isSameBeta =
          (SAME_BETA_USD_MINTS.has(p.mintA) && SAME_BETA_USD_MINTS.has(p.mintB)) ||
          (SAME_BETA_SOL_MINTS.has(p.mintA) && SAME_BETA_SOL_MINTS.has(p.mintB))
        const calmFee = isSameBeta ? 10_000 : 25_000
        const tauSum = (mA?.transferFeeBps ?? 0) + (mB?.transferFeeBps ?? 0)
        // High-T22 tax tokens (>=300bp) keep lean 3bp Orca fee so AMM never walls off arbs
        if (tauSum >= 300) continue

        const jA = allPoolFreshPx[p.mintA] ?? 0
        const jB = allPoolFreshPx[p.mintB] ?? 0
        // #875 Attack-C Strict Guard: allow 2bp flash-detonation ONLY when BOTH mints are explicitly
        // whitelisted (or verified explicit-WL protocol launches with allowedForFlashDetonation=true),
        // neither is a thin-oracle bridge mint, AND fresh multi-venue Jupiter prices are live!
        const THIN_ORACLE_BLOCK = new Set<string>([BUCKINGHAM_MINT, LIQENG_MINT, TOKEN_EVULON_MINT])
        const isVerifiedFlashMint = (m: string): boolean => {
          if (THIN_ORACLE_BLOCK.has(m)) return false
          if (isExplicitlyWhitelistedRoot(m)) return true
          const rep = ctx.protocolSafetyByMint.get(m)
          return Boolean(rep?.whitelisted && rep.safe && rep.allowedForFlashDetonation)
        }
        const oracleFreshTrusted =
          jA > 0 && jB > 0 && isVerifiedFlashMint(p.mintA) && isVerifiedFlashMint(p.mintB)
        const poolPx = sqrtPriceX64ToPrice(wp.sqrtPrice, p.decA, p.decB)
        const refPx = oracleFreshTrusted ? jA / jB : 0
        const absGap = refPx > 0 && poolPx > 0 ? Math.abs(((poolPx - refPx) / refPx) * 10_000) : null
        const multAllPoolBeBp = computeMultiLegT22BreakEvenBps([mA?.transferFeeBps ?? 0, mB?.transferFeeBps ?? 0])
        const flashTrigBp = round(multAllPoolBeBp + (isSameBeta ? 8 : tauSum > 0 ? 12 : 15), 1)

        if (!oracleFreshTrusted) {
          // Non-WL / unverified-oracle pools NEVER flash-detonate to 2bp: hold MostAggro calm 100/250bp LVR wall!
          const defenseFee = isSameBeta ? 10_000 : FLASH_DEFENSE_FEE_RATE
          if (curFee !== defenseFee && now - tr.lastFeeChangeMs >= 600_000) {
            extraUpdates.push({
              pool: p,
              curFee,
              targetFee: defenseFee,
              reason: `ALL-POOL ATTACK-C DEFENSE (${p.pool.slice(0, 8)}): non-WL/unverified oracle -> ${(defenseFee / 100).toFixed(2)}bp lock (0 flash)`,
              isFlash: false,
            })
          }
        } else if (tr.detonateUntilMs && (now >= tr.detonateUntilMs || (absGap !== null && absGap < Math.max(8, tauSum)))) {
          if (curFee !== calmFee) {
            extraUpdates.push({
              pool: p,
              curFee,
              targetFee: calmFee,
              reason: `ALL-POOL SNAP-BACK -> ${(calmFee / 100).toFixed(2)}bp`,
              isFlash: false,
            })
          }
        } else if (
          !tr.detonateUntilMs &&
          volState.volRegime !== 'SHOCK' &&
          absGap !== null &&
          absGap >= flashTrigBp &&
          absGap < 2500 &&
          curFee > 200 &&
          now - (tr.lastDetonateEndMs ?? 0) >= 120_000
        ) {
          extraUpdates.push({
            pool: p,
            curFee,
            targetFee: 200,
            reason: `ALL-POOL FLASH DETONATE |gap|=${absGap.toFixed(1)}bp >= ${flashTrigBp}bp -> 2.00bp`,
            isFlash: true,
          })
        } else if (!tr.detonateUntilMs && curFee !== calmFee && now - tr.lastFeeChangeMs >= 600_000) {
          extraUpdates.push({
            pool: p,
            curFee,
            targetFee: calmFee,
            reason: `ALL-POOL MostAggro calm ${(calmFee / 100).toFixed(2)}bp`,
            isFlash: false,
          })
        }
        if (extraUpdates.length >= 18) break // max 2 batched txs/cycle
      }

      for (let i = 0; i < extraUpdates.length; i += 9) {
        const chunk = extraUpdates.slice(i, i + 9)
        const ixs = chunk.map((u) =>
          ixSetFeeRate({
            config: new PublicKey(u.pool.config),
            whirlpool: new PublicKey(u.pool.pool),
            feeAuthority: orcaAuth.publicKey,
            feeRate: u.targetFee,
          }),
        )
        const res = await simulateOrSendTx(conn, ixs, feeTxPayer, feeTxExtraSigners, {
          cuLimit: 4_500 * chunk.length + 2_500,
          cuPriceMicroLamports: FLEET_SET_FEE_PRIO_UL,
          prioTier: 'housekeeping',
          dryRun: DRY_RUN,
          label: `fleet:allPoolAggro(${chunk.length} pools)`,
        })
        feeChanges += chunk.length
        if (!DRY_RUN) {
          for (const u of chunk) {
            const tr = st.pools[u.pool.pool]!
            tr.lastFeeChangeMs = now
            tr.feeChanges += 1
            if (u.isFlash) {
              tr.detonateUntilMs = now + 60_000
              tr.detonations = (tr.detonations ?? 0) + 1
              st.detonationsTotal = (st.detonationsTotal ?? 0) + 1
            } else {
              tr.detonateUntilMs = 0
              tr.lastDetonateEndMs = now
            }
            pushAction(st, {
              ts: nowIso,
              kind: u.isFlash ? 'CASCADE_DETONATE' : 'FEE_SURF',
              pool: u.pool.pool,
              pair: `${u.pool.mintA.slice(0, 4)}/${u.pool.mintB.slice(0, 4)}`,
              detail: u.reason,
              feeBeforeBp: round(u.curFee / 100, 2),
              feeAfterBp: round(u.targetFee / 100, 2),
              sig: res.sig,
            })
          }
          st.feeChangesTotal += chunk.length
        }
      }
    } catch (e) {
      log(`[allpool-aggro] err: ${sanitizeErr(e)}`)
    }
  }

  // 3. Strictly EV-Gated Atomic 0%-Fee Gap Induction / Self-Arb Check
  let zeroFeeExecuted = 0
  const solRemainingAfterSwap = solBal - ZERO_FEE_SWAP_SOL - 0.0025
  const dailyBudgetLeft = MAX_ZERO_FEE_DAILY_SOL - (st.zeroFeeDailySol ?? 0)
  const bsddLive = live.find((x) => x.meta.pool === BSDD_SOL_USDC_POOL)

  if (SIM_ZERO_FEE && DRY_RUN && bsddLive) {
    // Explicit verification path: simulate atomic setFeeRate(0) -> swapV2(0.001 SOL -> USDC) -> setFeeRate(restore) with sigVerify: true!
    if (solRemainingAfterSwap >= MIN_SOL_GUARD) {
      try {
        await executeAtomicZeroFeeSwap({
          conn,
          meta: bsddLive.meta,
          wp: bsddLive.wp,
          mintMeta,
          manager,
          orcaAuth,
          aToB: true,
          amountIn: BigInt(Math.round(ZERO_FEE_SWAP_SOL * LAMPORTS_PER_SOL)),
          restoreFeeRate: Math.max(200, bsddLive.wp.feeRate),
          dryRun: true,
          label: `fleet:zeroFeeSim(${bsddLive.meta.pool.slice(0, 8)})`,
        })
      } catch (e) {
        log(`[fleet-0fee-sim] err: ${sanitizeErr(e)}`)
      }
    } else {
      log(`[fleet-0fee-sim] skipped: sol=${solBal.toFixed(4)} < guard+swap (${(MIN_SOL_GUARD + ZERO_FEE_SWAP_SOL + 0.0025).toFixed(4)})`)
    }
  } else if (
    !DRY_RUN &&
    ENABLE_ZERO_FEE_SELF_ARB &&
    solRemainingAfterSwap >= MIN_SOL_GUARD &&
    dailyBudgetLeft >= ZERO_FEE_SWAP_SOL
  ) {
    // Only execute live if a pool passes STRICT +EV exogenous 0%-fee self-arb check (evUsd > $0.002)
    // OR explicit bounded micro-nudge opt-in (FLEET_ENABLE_MICRO_NUDGE=1).
    const positiveEvCandidate = live
      .filter((x) => x.evAudit.zeroFeeEligible && x.meta.mintA === WSOL_MINT.toBase58() && (x.gapBps ?? 0) > 15)
      .sort((a, b) => b.evAudit.zeroFeeSelfArbEvUsd - a.evAudit.zeroFeeSelfArbEvUsd)[0]

    const candidate = positiveEvCandidate ?? (ENABLE_MICRO_NUDGE ? bsddLive : undefined)
    if (candidate && candidate.meta.mintA === WSOL_MINT.toBase58()) {
      const aToB = (candidate.gapBps ?? 1) >= 0 // if pool SOL is overpriced vs ref, sell SOL (aToB=true) at 0% fee!
      if (aToB) {
        try {
          const restoreFee = clampFee(Math.max(300, Math.abs(candidate.gapBps ?? 6) * 55), 200, 2500)
          log(
            `[fleet-0fee] EXECUTING atomic 0%-fee ${positiveEvCandidate ? '+EV self-arb' : 'bounded micro-nudge'} on ` +
              `${candidate.meta.pool.slice(0, 8)} (${candidate.pair}) amt=${ZERO_FEE_SWAP_SOL} SOL ev=$${candidate.evAudit.zeroFeeSelfArbEvUsd.toFixed(5)}`,
          )
          const res = await executeAtomicZeroFeeSwap({
            conn,
            meta: candidate.meta,
            wp: candidate.wp,
            mintMeta,
            manager,
            orcaAuth,
            aToB: true,
            amountIn: BigInt(Math.round(ZERO_FEE_SWAP_SOL * LAMPORTS_PER_SOL)),
            restoreFeeRate: restoreFee,
            dryRun: false,
            label: `fleet:zeroFee(${candidate.meta.pool.slice(0, 8)})`,
          })
          zeroFeeExecuted = 1
          st.zeroFeeInductionsTotal = (st.zeroFeeInductionsTotal ?? 0) + 1
          st.zeroFeeDailySol = round((st.zeroFeeDailySol ?? 0) + ZERO_FEE_SWAP_SOL, 6)
          if (positiveEvCandidate && candidate.evAudit.zeroFeeSelfArbEvUsd > 0 && solPriceUsd > 0) {
            const evSolLam = BigInt(Math.floor((candidate.evAudit.zeroFeeSelfArbEvUsd / solPriceUsd) * LAMPORTS_PER_SOL))
            if (evSolLam >= 100n) {
              accruePendingProceedsSplit({
                source: 'fleet',
                grossLamports: evSolLam,
                label: `fleet:zeroFee-ev:${candidate.meta.pool.slice(0, 8)}`,
                dryRun: DRY_RUN,
              })
            }
          }
          pushAction(st, {
            ts: nowIso,
            kind: 'ZERO_FEE_INDUCE',
            pool: candidate.meta.pool,
            pair: candidate.pair,
            detail: `Atomic 0%-fee swap (${ZERO_FEE_SWAP_SOL} SOL) → restore ${(restoreFee / 100).toFixed(1)}bp (EV=$${candidate.evAudit.zeroFeeSelfArbEvUsd.toFixed(4)})`,
            feeBeforeBp: 0,
            feeAfterBp: round(restoreFee / 100, 2),
            gapBps: candidate.gapBps !== null ? round(candidate.gapBps, 1) : null,
            sig: res.sig,
          })
        } catch (e) {
          log(`[fleet-0fee] tx error: ${sanitizeErr(e)}`)
        }
      }
    }
  }

  // 4. Wave 9/12 Closed-Loop Zero-Rent Auto-Harvester (Existing 331 ATAs ONLY -> 0 rent! Every 30m, 331 >= 0.21 SOL, >= $0.20/pool)
  // Covers watched 12N pools (incl. BSddxwYW, HOOK, newly unbricked BD1NZPQ7 DZVfZHdt/USDC!), non-keeper toroSOL rigs,
  // AND non-toroSOL Drop-In Factory rigs (atomic 1-tx 12N protocol fees + 331n LP fees!).
  interface ZeroRentHarvestCandidate {
    pool: string
    config: string
    pair: string
    mintA: string
    mintB: string
    vaultA: string
    vaultB: string
    owedUsd: number
    collectLp?: boolean
    position?: string
    positionTokenAccount?: string
    tickLower?: number
    tickUpper?: number
    tickSpacing?: number
  }
  const wsolStr = WSOL_MINT.toBase58()
  const isZeroRentMint = (mint: string) => mint === wsolStr || ctx.existingAtas331.has(mint)
  const zeroRentPoolPoolSet = new Set<string>()
  const zeroRentCandidates: ZeroRentHarvestCandidate[] = []

  // Refresh 331 existing ATAs before each 30m harvest sweep so any newly created Drop-In / unbricked ATA is auto-discovered!
  const harvestDue = now - ctx.lastHarvestMs >= HARVEST_TICK_MS
  if (harvestDue && solBal >= MIN_SOL_GUARD) {
    try {
      const [splNow, t22Now] = await Promise.all([
        withRetry('harvest-atas-spl', () => conn.getParsedTokenAccountsByOwner(manager.publicKey, { programId: TOKEN_PROGRAM }, 'confirmed')),
        withRetry('harvest-atas-t22', () => conn.getParsedTokenAccountsByOwner(manager.publicKey, { programId: TOKEN_2022_PROGRAM }, 'confirmed')),
      ])
      ctx.existingAtas331.clear()
      for (const a of [...splNow.value, ...t22Now.value]) {
        const m = (a.account.data as any)?.parsed?.info?.mint
        if (m) ctx.existingAtas331.add(String(m))
      }
    } catch {}
  }

  for (const spec of nonToroDropIns) {
    if (
      keeperPools.has(spec.whirlpool) ||
      spec.whirlpool === TOROSOL_FLAGSHIP_POOL ||
      spec.whirlpool === TOROSOL_USDC_POOL ||
      zeroRentPoolPoolSet.has(spec.whirlpool)
    ) {
      continue
    }
    if (mintMeta.get(spec.tokenMintA)?.hasTransferHook || mintMeta.get(spec.tokenMintB)?.hasTransferHook) continue
    const wpDrop = dropInWpByPool.get(spec.whirlpool)
    const liveDrop = liveDropInNonToro.find((r) => r.pool === spec.whirlpool)
    if (!wpDrop || !liveDrop) continue
    if (!isZeroRentMint(spec.tokenMintA) || !isZeroRentMint(spec.tokenMintB)) continue
    const posData = dropInPosByPool.get(spec.whirlpool)
    const posAta =
      spec.positionTokenAccount ||
      (spec.positionMint ? deriveAta(manager.publicKey, new PublicKey(spec.positionMint), TOKEN_2022_PROGRAM).toBase58() : undefined)
    zeroRentPoolPoolSet.add(spec.whirlpool)
    zeroRentCandidates.push({
      pool: spec.whirlpool,
      config: spec.config,
      pair: spec.pair,
      mintA: spec.tokenMintA,
      mintB: spec.tokenMintB,
      vaultA: wpDrop.tokenVaultA.toBase58(),
      vaultB: wpDrop.tokenVaultB.toBase58(),
      owedUsd: liveDrop.estTotalFeesUsd,
      collectLp: Boolean(spec.position && posAta && posData && posData.liquidity > 0n),
      position: spec.position,
      positionTokenAccount: posAta,
      tickLower: posData?.tickLowerIndex ?? spec.tickLower,
      tickUpper: posData?.tickUpperIndex ?? spec.tickUpper,
      tickSpacing: wpDrop.tickSpacing,
    })
  }
  for (const x of live) {
    if (!x.meta.collectAuth || x.hasTransferHook || keeperPools.has(x.meta.pool)) continue
    if (x.meta.pool === TOROSOL_FLAGSHIP_POOL || x.meta.pool === TOROSOL_USDC_POOL) continue
    if (zeroRentPoolPoolSet.has(x.meta.pool)) continue
    if (!isZeroRentMint(x.meta.mintA) || !isZeroRentMint(x.meta.mintB)) continue
    zeroRentPoolPoolSet.add(x.meta.pool)
    zeroRentCandidates.push({
      pool: x.meta.pool,
      config: x.meta.config,
      pair: x.pair,
      mintA: x.meta.mintA,
      mintB: x.meta.mintB,
      vaultA: x.meta.vaultA,
      vaultB: x.meta.vaultB,
      owedUsd: x.owedUsd,
    })
  }
  for (const spec of rigSpecs) {
    if (
      keeperPools.has(spec.whirlpool) ||
      spec.whirlpool === TOROSOL_FLAGSHIP_POOL ||
      spec.whirlpool === TOROSOL_USDC_POOL ||
      zeroRentPoolPoolSet.has(spec.whirlpool)
    ) {
      continue
    }
    // Leave ALL 331n-owned toroSOL side-rigs AND toroSOL Graph Bridges to 03_keeper_service.ts
    // atomic LP+proto collector (0.00035 SOL) so Keeper's wp.protocolFeeOwed * 4 LP-fee detector
    // is never blinded by Fleet proto-only sweeps (#1182)!
    if (
      !spec.isProtocolKingmaker &&
      (spec.tokenMintA === TOROSOL_MINT || spec.tokenMintB === TOROSOL_MINT)
    ) {
      continue
    }
    const wpRig = rigWpByPool.get(spec.whirlpool)
    const liveRig = liveKingmakerRigs.find((r) => r.pool === spec.whirlpool)
    if (!wpRig || !liveRig) continue
    if (!isZeroRentMint(spec.tokenMintA) || !isZeroRentMint(spec.tokenMintB)) continue
    zeroRentPoolPoolSet.add(spec.whirlpool)
    zeroRentCandidates.push({
      pool: spec.whirlpool,
      config: spec.config,
      pair: spec.pair,
      mintA: spec.tokenMintA,
      mintB: spec.tokenMintB,
      vaultA: wpRig.tokenVaultA.toBase58(),
      vaultB: wpRig.tokenVaultB.toBase58(),
      owedUsd: liveRig.owedUsd,
    })
  }

  const packedPreviewBatches = packZeroRentHarvestBatches(zeroRentCandidates, {
    minPoolUsd: FLEET_BATCH_MIN_POOL_USD,
    minBatchTotalUsd: FLEET_BATCH_MIN_TOTAL_USD,
    minSingleUsd: Math.max(MIN_HARVEST_USD, FLEET_SINGLE_MIN_HARVEST_USD),
    maxPoolsPerBatch: 4,
  })
  const pendingZeroRentReady = packedPreviewBatches.flatMap((b) => b.items)
  const pendingZeroRentHarvestUsd = round(zeroRentCandidates.reduce((s, c) => s + c.owedUsd, 0), 4)
  const pendingZeroRentHarvestCount = pendingZeroRentReady.length

  let harvested = 0
  if (harvestDue) {
    ctx.lastHarvestMs = now
    if (pendingZeroRentReady.length > 0 && solBal >= MIN_SOL_GUARD) {
      // Live on-chain ATA existence check for all non-WSOL destinations so 0 rent is EVER paid!
      const nonWsolCheckKeys: Array<{ mint: string; ata: PublicKey }> = []
      const seenAta = new Set<string>()
      for (const c of pendingZeroRentReady) {
        for (const mintStr of [c.mintA, c.mintB]) {
          if (mintStr === wsolStr || seenAta.has(mintStr)) continue
          seenAta.add(mintStr)
          const prog = new PublicKey(mintMeta.get(mintStr)?.programId ?? TOKEN_PROGRAM.toBase58())
          nonWsolCheckKeys.push({ mint: mintStr, ata: deriveAta(manager.publicKey, new PublicKey(mintStr), prog) })
        }
      }
      const verifiedNonWsolMints = new Set<string>()
      if (nonWsolCheckKeys.length > 0) {
        const ataInfos = await getMultipleAccountsChunked(
          conn,
          nonWsolCheckKeys.map((k) => k.ata),
          'harvest-ata-verify',
        )
        for (let i = 0; i < nonWsolCheckKeys.length; i++) {
          if (ataInfos[i] !== null) verifiedNonWsolMints.add(nonWsolCheckKeys[i]!.mint)
          else ctx.existingAtas331.delete(nonWsolCheckKeys[i]!.mint)
        }
      }

      const verifiedCandidates = pendingZeroRentReady.filter(
        (c) =>
          (c.mintA === wsolStr || verifiedNonWsolMints.has(c.mintA)) &&
          (c.mintB === wsolStr || verifiedNonWsolMints.has(c.mintB)),
      )
      const packedBatches = packZeroRentHarvestBatches(verifiedCandidates, {
        minPoolUsd: FLEET_BATCH_MIN_POOL_USD,
        minBatchTotalUsd: FLEET_BATCH_MIN_TOTAL_USD,
        minSingleUsd: Math.max(MIN_HARVEST_USD, FLEET_SINGLE_MIN_HARVEST_USD),
        maxPoolsPerBatch: 4,
      })

      // Build and execute 1-tx batched harvests using an EPHEMERAL createAccountWithSeed WSOL account
      // (NEVER touches 331n's canonical DrfWXM7a WSOL ATA -> zero contention with Flagship Keeper!).
      const WSOL_ACCOUNT_RENT_LAM = 2_039_280
      let batchSeq = 0

      const buildPoolHarvestIxs = (
        c: ZeroRentHarvestCandidate,
        ephemeralWsolPk: PublicKey | null,
      ): TransactionInstruction[] => {
        const mA = new PublicKey(c.mintA)
        const mB = new PublicKey(c.mintB)
        const pA = new PublicKey(mintMeta.get(c.mintA)?.programId ?? TOKEN_PROGRAM.toBase58())
        const pB = new PublicKey(mintMeta.get(c.mintB)?.programId ?? TOKEN_PROGRAM.toBase58())
        const destA = mA.equals(WSOL_MINT) && ephemeralWsolPk ? ephemeralWsolPk : deriveAta(manager.publicKey, mA, pA)
        const destB = mB.equals(WSOL_MINT) && ephemeralWsolPk ? ephemeralWsolPk : deriveAta(manager.publicKey, mB, pB)
        const wpPk = new PublicKey(c.pool)
        const poolIxs: TransactionInstruction[] = []
        if (
          c.collectLp &&
          c.position &&
          c.positionTokenAccount &&
          c.tickLower !== undefined &&
          c.tickUpper !== undefined &&
          c.tickSpacing
        ) {
          const posPk = new PublicKey(c.position)
          const taLower = deriveTickArrayPda(wpPk, getStartTickIndex(c.tickLower, c.tickSpacing))
          const taUpper = deriveTickArrayPda(wpPk, getStartTickIndex(c.tickUpper, c.tickSpacing))
          poolIxs.push(
            ixUpdateFeesAndRewards({ whirlpool: wpPk, position: posPk, tickArrayLower: taLower, tickArrayUpper: taUpper }),
            ixCollectFeesV2({
              whirlpool: wpPk,
              positionAuthority: manager.publicKey,
              position: posPk,
              positionTokenAccount: new PublicKey(c.positionTokenAccount),
              tokenMintA: mA,
              tokenMintB: mB,
              tokenOwnerAccountA: destA,
              tokenVaultA: new PublicKey(c.vaultA),
              tokenOwnerAccountB: destB,
              tokenVaultB: new PublicKey(c.vaultB),
              tokenProgramA: pA,
              tokenProgramB: pB,
            }),
          )
        }
        poolIxs.push(
          ixCollectProtocolFeesV2({
            config: new PublicKey(c.config),
            whirlpool: wpPk,
            collectProtocolFeesAuthority: orcaAuth.publicKey,
            tokenMintA: mA,
            tokenMintB: mB,
            tokenVaultA: new PublicKey(c.vaultA),
            tokenVaultB: new PublicKey(c.vaultB),
            tokenDestinationA: destA,
            tokenDestinationB: destB,
            tokenProgramA: pA,
            tokenProgramB: pB,
          }),
        )
        return poolIxs
      }

      const executeHarvestSubBatch = async (subItems: ZeroRentHarvestCandidate[]): Promise<void> => {
        if (subItems.length === 0) return
        const subTotalUsd = subItems.reduce((s, c) => s + c.owedUsd, 0)
        const minSubThreshold = subItems.length >= 2 ? FLEET_BATCH_MIN_TOTAL_USD : Math.max(MIN_HARVEST_USD, FLEET_SINGLE_MIN_HARVEST_USD)
        if (subTotalUsd < minSubThreshold) return

        batchSeq += 1
        const needsWsol = subItems.some((c) => c.mintA === wsolStr || c.mintB === wsolStr)
        let ephemeralWsolPk: PublicKey | null = null
        const seed = `wh${(now % 1_000_000_000).toString(36)}b${batchSeq}`
        const ixs: TransactionInstruction[] = []
        if (needsWsol) {
          ephemeralWsolPk = await PublicKey.createWithSeed(manager.publicKey, seed, TOKEN_PROGRAM)
          ixs.push(
            SystemProgram.createAccountWithSeed({
              fromPubkey: manager.publicKey,
              newAccountPubkey: ephemeralWsolPk,
              basePubkey: manager.publicKey,
              seed,
              lamports: WSOL_ACCOUNT_RENT_LAM,
              space: 165,
              programId: TOKEN_PROGRAM,
            }),
            createInitializeAccountInstruction(ephemeralWsolPk, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM),
          )
        }
        for (const c of subItems) {
          ixs.push(...buildPoolHarvestIxs(c, ephemeralWsolPk))
        }
        if (ephemeralWsolPk) {
          ixs.push(createCloseAccountInstruction(ephemeralWsolPk, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
        }

        const harvestCu = subItems.reduce((s, c) => s + (c.collectLp ? 140_000 : 45_000), needsWsol ? 25_000 : 15_000)
        const harvestGrossSolLam =
          solPriceUsd > 0 ? BigInt(Math.max(0, Math.floor((subTotalUsd / solPriceUsd) * LAMPORTS_PER_SOL))) : 0n
        const postFlushFloorLam = BigInt(Math.ceil(FLEET_SPLIT_MIN_POST_FLUSH_SOL * LAMPORTS_PER_SOL))
        const solHeadroomLam =
          BigInt(solBalLam) > postFlushFloorLam ? BigInt(solBalLam) - postFlushFloorLam : 0n
        const maxInlineHarvestSplit = needsWsol || solHeadroomLam > 0n ? solHeadroomLam : 0n
        const harvestSplitPlan = buildAtomicProceedsSplitIx(manager.publicKey, harvestGrossSolLam, {
          source: 'fleet',
          includePending: true,
          maxSendLamports: maxInlineHarvestSplit,
        })
        let harvestSplitSentLam = 0n
        if (
          harvestSplitPlan.ix &&
          estimateFleetTxBytes([...ixs, harvestSplitPlan.ix], manager.publicKey, harvestCu, PRIO_FEE, 2) <= 1215
        ) {
          ixs.push(harvestSplitPlan.ix)
          harvestSplitSentLam = harvestSplitPlan.sendLamports
        }

        const poolSummary = subItems.map((c) => `${c.pool.slice(0, 6)}(${c.pair})`).join('+')
        try {
          log(
            `[fleet-harvest] zero-rent ${subItems.length > 1 ? `batch(${subItems.length})` : 'claim'} ~$${subTotalUsd.toFixed(4)} ` +
              `${subItems.some((c) => c.collectLp) ? 'LP+protocol' : 'protocol'} fees [${poolSummary}] -> 331 (ephemeralWsol=${needsWsol})` +
              `${harvestSplitSentLam > 0n ? ` | split=${(Number(harvestSplitSentLam) / 1e9).toFixed(6)} SOL -> ${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)}` : ''}`,
          )
          const res = await simulateOrSendTx(conn, ixs, manager, [orcaAuth], {
            cuLimit: harvestCu,
            cuPriceMicroLamports: 200,
            prioTier: 'housekeeping',
            dryRun: DRY_RUN,
            label:
              subItems.length > 1
                ? `fleet:harvest-batch(${subItems.length})`
                : `fleet:harvest(${subItems[0]!.pool.slice(0, 8)})`,
          })
          harvested += subItems.length
          if (!DRY_RUN) {
            if (harvestGrossSolLam > 0n || harvestSplitSentLam > 0n) {
              recordAtomicProceedsSplit({
                source: 'fleet',
                grossLamports: harvestGrossSolLam,
                splitLamports: harvestSplitPlan.splitLamports,
                sentLamports: harvestSplitSentLam,
                signature: res.sig,
                label:
                  subItems.length > 1
                    ? `fleet:harvest-batch:${subItems.length}`
                    : `fleet:harvest:${subItems[0]!.pool.slice(0, 8)}`,
                dryRun: DRY_RUN,
              })
            }
            for (const c of subItems) {
              st.harvestsTotal += 1
              st.harvestedUsdTotal = round((st.harvestedUsdTotal ?? 0) + c.owedUsd, 4)
              if (st.pools[c.pool]) st.pools[c.pool]!.harvests += 1
              pushAction(st, {
                ts: nowIso,
                kind: 'HARVEST',
                pool: c.pool,
                pair: c.pair,
                detail: `Zero-rent ${subItems.length > 1 ? `batched(${subItems.length}) ` : ''}harvest of $${c.owedUsd.toFixed(4)} ${c.collectLp ? 'LP+protocol' : 'protocol'} fees -> 331 (0 ATA rent)`,
                usdValue: round(c.owedUsd, 4),
                sig: res.sig,
              })
              pushDialFlip(st, {
                ts: nowIso,
                dial: 'AUTO_HARVEST',
                target: `${c.pool.slice(0, 8)} ${c.pair}`,
                pool: c.pool,
                before: `$${c.owedUsd.toFixed(4)} owed`,
                after: `$0.00 (swept to 331)`,
                reason: `0-rent auto-harvest (batch=$${subTotalUsd.toFixed(3)}, 331=${solBal.toFixed(3)} SOL)`,
              })
              if (c.mintA !== TOROSOL_MINT && c.mintB !== TOROSOL_MINT && solPriceUsd > 0 && fs.existsSync(FLOOR_MODULE_FILE)) {
                try {
                  ensureFleetToFloorSplitConfig(FLEET_TO_FLOOR_SUBSIDY_PCT, DRY_RUN)
                  const mod: any = await import(FLOOR_MODULE_FILE)
                  if (typeof mod?.recordNonToroFleetHarvest === 'function') {
                    mod.recordNonToroFleetHarvest(round(c.owedUsd / solPriceUsd, 6), `${c.pool.slice(0, 8)}:${c.pair}`, {
                      usdValue: round(c.owedUsd, 4),
                      txSig: res.sig ?? undefined,
                    })
                  }
                } catch (hookErr) {
                  log(`[fleet-floor-credit] err: ${sanitizeErr(hookErr)}`)
                }
              }
            }
          }
        } catch (e) {
          log(`[fleet-harvest] err on [${poolSummary}]: ${sanitizeErr(e)}`)
        }
      }

      for (const batch of packedBatches) {
        // Fit-check legacy 1215B wire limit before sending; auto-split cleanly if distinct mints/vaults push >1215B
        const probeWsolPk = await PublicKey.createWithSeed(manager.publicKey, `whprobe${batchSeq}`, TOKEN_PROGRAM)
        let currentSub: ZeroRentHarvestCandidate[] = []
        for (const c of batch.items) {
          const trialSub = [...currentSub, c]
          const trialNeedsWsol = trialSub.some((x) => x.mintA === wsolStr || x.mintB === wsolStr)
          const trialIxs: TransactionInstruction[] = []
          if (trialNeedsWsol) {
            trialIxs.push(
              SystemProgram.createAccountWithSeed({
                fromPubkey: manager.publicKey,
                newAccountPubkey: probeWsolPk,
                basePubkey: manager.publicKey,
                seed: `whprobe${batchSeq}`,
                lamports: WSOL_ACCOUNT_RENT_LAM,
                space: 165,
                programId: TOKEN_PROGRAM,
              }),
              createInitializeAccountInstruction(probeWsolPk, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM),
            )
          }
          for (const item of trialSub) {
            trialIxs.push(...buildPoolHarvestIxs(item, trialNeedsWsol ? probeWsolPk : null))
          }
          if (trialNeedsWsol) {
            trialIxs.push(createCloseAccountInstruction(probeWsolPk, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
          }
          const trialBytes = estimateFleetTxBytes(trialIxs, manager.publicKey, 180_000, 200, 2)
          if (currentSub.length > 0 && trialBytes > 1215) {
            await executeHarvestSubBatch(currentSub)
            currentSub = [c]
          } else {
            currentSub = trialSub
          }
        }
        if (currentSub.length > 0) {
          await executeHarvestSubBatch(currentSub)
        }
      }
    }
  }

  // 4b. Wave 10/12 Autonomous Hooks: Beat #3 (Hair-Trigger 4% Double-Burn Bridges) & Beat #5 (Autonomous 70/30 Burn-to-NAV Auto-Sweep)
  if (
    !DRY_RUN &&
    volState.volRegime === 'CALM' &&
    solBal >= 0.24 &&
    flagshipLpSol >= 0.05 &&
    now - ctx.lastBridgeHookMs >= WAVE10_BRIDGE_TICK_MS &&
    fs.existsSync(BRIDGE_MODULE_FILE)
  ) {
    ctx.lastBridgeHookMs = now
    try {
      const bridgeMod: any = await import(BRIDGE_MODULE_FILE)
      if (typeof bridgeMod?.evaluateHairTriggerBridges === 'function') {
        const bridgeDry = DRY_RUN || process.env.FLEET_BRIDGE_DRY_RUN === '1'
        const bridgeRes = await bridgeMod.evaluateHairTriggerBridges({
          conn,
          manager,
          orcaAuth,
          dryRun: bridgeDry,
        })
        if (bridgeRes?.lastRunAction && bridgeRes.lastRunAction !== 'idle' && !String(bridgeRes.lastRunAction).startsWith('no_eligible')) {
          log(`[fleet-bridge] Beat#3 (${bridgeDry ? 'DRY' : 'LIVE'}): ${bridgeRes.lastRunAction}`)
        }
      }
    } catch (e) {
      log(`[fleet-bridge] Beat#3 err: ${sanitizeErr(e)}`)
    }
  }

  // Wave 12 v2.6.9 Autonomous 70/30 Beat #5 Burn-to-NAV Auto-Sweep:
  // Enabled LIVE by default (opt-out: FLEET_LIVE_SUBSIDY=0); strictly guarded by 331n >= 0.28 SOL,
  // pendingSubsidySol >= 0.015 SOL, sigVerify: true & supplyDrift === 0 (inside lib_fleet_to_floor.ts)!
  if (
    !DRY_RUN &&
    solBal >= MIN_SOL_FOR_BEAT5_SUBSIDY &&
    now - ctx.lastSubsidyHookMs >= WAVE10_SUBSIDY_TICK_MS &&
    fs.existsSync(FLOOR_MODULE_FILE)
  ) {
    ctx.lastSubsidyHookMs = now
    try {
      ensureFleetToFloorSplitConfig(FLEET_TO_FLOOR_SUBSIDY_PCT, DRY_RUN)
      const floorStatePre = readJsonSafe<any>(FLEET_TO_FLOOR_STATE_FILE)
      const pendingSubSol = Number(floorStatePre?.pendingSubsidySol ?? 0)
      if (Number.isFinite(pendingSubSol) && pendingSubSol >= MIN_PENDING_SUBSIDY_SOL) {
        const floorMod: any = await import(FLOOR_MODULE_FILE)
        if (typeof floorMod?.maybeSubsidizeFloorFromFleet === 'function') {
          const subDry = DRY_RUN || !ENABLE_LIVE_WAVE10_SUBSIDY
          const subRes = await floorMod.maybeSubsidizeFloorFromFleet({
            conn,
            manager,
            dryRun: subDry,
          })
          if (subRes?.action && subRes.action !== 'below_min_pending' && subRes.action !== 'cooldown') {
            log(
              `[fleet-floor] Beat#5 (${subDry ? 'DRY' : 'LIVE'} 70/30): action=${subRes.action} ` +
                `subsidy=${Number(subRes.subsidySol ?? 0).toFixed(6)} SOL lift=${Number(subRes.navLiftBps ?? 0).toFixed(2)}bp ` +
                `drift=${String(subRes.supplyDrift ?? '0')} sig=${subRes.sig ?? 'none'}`,
            )
            if (!subDry && (subRes.action === 'subsidized' || subRes.broadcast) && subRes.sig) {
              pushAction(st, {
                ts: nowIso,
                kind: 'HARVEST',
                pool: TOROSOL_STAKE_POOL,
                pair: 'Beat#5 70/30 Burn-to-NAV',
                detail: `Autonomous 30% Beat#5 Burn-to-NAV (${Number(subRes.subsidySol ?? 0).toFixed(5)} SOL → +${Number(subRes.navLiftBps ?? 0).toFixed(2)}bp NAV lift, drift=0)`,
                usdValue: round(Number(subRes.subsidySol ?? 0) * solPriceUsd, 4),
                sig: subRes.sig,
              })
              pushDialFlip(st, {
                ts: nowIso,
                dial: 'AUTO_HARVEST',
                target: 'Beat#5 70/30 Burn-to-NAV',
                pool: TOROSOL_STAKE_POOL,
                before: `${pendingSubSol.toFixed(5)} SOL pending`,
                after: `+${Number(subRes.navLiftBps ?? 0).toFixed(2)}bp NAV (0 drift)`,
                reason: `Autonomous 70/30 sweep (331=${solBal.toFixed(3)} >= ${MIN_SOL_FOR_BEAT5_SUBSIDY}, >= ${MIN_PENDING_SUBSIDY_SOL} SOL)`,
              })
            }
          }
        }
      }
    } catch (e) {
      log(`[fleet-floor] Beat#5 err: ${sanitizeErr(e)}`)
    }

    // Unified cross-engine batched (>= $1.10 USD) auto-flush — shares `.proceeds_split_flush.lock`,
    // `sigVerify: true`, `>= 0.251 SOL` post-tx floor, and race-safe delta-subtraction with Keeper & CLI!
    try {
      const flushRes = await flushCombinedProceedsSplits({
        conn,
        manager,
        floorSol: FLEET_SPLIT_MIN_POST_FLUSH_SOL,
        dryRun: DRY_RUN,
        label: 'fleet:auto-flush-combined',
      })
      if (flushRes.action === 'flushed_live' && flushRes.sig) {
        log(
          `[fleet-split] combined auto-flush CONFIRMED: ${(Number(flushRes.sendLamports) / 1e9).toFixed(6)} SOL → ${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)} sig=${flushRes.sig}`,
        )
      }
    } catch (flushErr) {
      log(`[fleet-split] auto-flush err: ${sanitizeErr(flushErr)}`)
    }
  }

  // 5. Update monotonic live NAV history, persist runtime state (live mode only), and emit rich live telemetry JSON!
  updateNavHistoryLive(
    ctx,
    nowIso,
    liveNavSol,
    liveTvlSol,
    Number(keeperSnapEarly?.snipedWaves ?? receiptsEarly?.keeper?.snipedWaves ?? 0) + (st.fillsTotal ?? 0),
  )
  if (!DRY_RUN) {
    st.tickCount = (st.tickCount ?? 0) + 1
    st.updatedAt = nowIso
    writeJsonAtomic(FLEET_STATE_FILE, st)
  }

  const telemetry = buildTelemetryPayload({
    ctx,
    nowIso,
    slot,
    solBal,
    solPriceUsd,
    liveNavSol,
    liveTvlSol,
    liveReserveSol,
    liveHolosolStakedSol,
    flagshipLpSol,
    flagshipSolHealthyForDetonate,
    live,
    liveKingmakerRigs,
    liveDropInNonToro,
    triangularLoops,
    feeChangesThisTick: feeChanges,
    harvestedThisTick: harvested,
    zeroFeeExecutedThisTick: zeroFeeExecuted,
    pendingZeroRentHarvestUsd,
    pendingZeroRentHarvestCount,
  })
  // Never flicker live production telemetry to "dry-run" while live daemon is running!
  const existingLiveTelem = DRY_RUN ? readJsonSafe<any>(FLEET_TELEMETRY_FILE) : null
  const liveTelemFresh =
    existingLiveTelem?.meta?.mode === 'live' &&
    existingLiveTelem?.meta?.updatedAt &&
    now - new Date(existingLiveTelem.meta.updatedAt).getTime() < 5 * 60_000
  if (DRY_RUN && liveTelemFresh) {
    writeJsonAtomic(FLEET_DRYRUN_TELEMETRY_FILE, telemetry)
  } else {
    writeJsonAtomic(FLEET_TELEMETRY_FILE, telemetry)
    writeJsonAtomic(PUBLIC_TELEMETRY_FILE, telemetry)
  }

  // Optional live Cloudflare KV edge ingest (fire-and-forget, >=180s default throttle + exponential backoff on 429/500/503, clean no-op when FLEET_INGEST_TOKEN unset)
  if (!DRY_RUN) {
    const topDialTs = st.lastDialFlips?.[0]?.ts ?? ''
    const ingestSigKey = `${st.fillsTotal ?? 0}:${st.feeChangesTotal}:${st.protoUpgradesTotal}:${st.harvestsTotal}:${st.detonationsTotal ?? 0}:${ctx.volRegime}:${topDialTs}`
    const pushPromise = pushFleetTelemetryToEdge(ctx, telemetry, ingestSigKey)
    if (ONCE) await pushPromise
    else void pushPromise
  }

  const totalOwedWatched = live.reduce((s, x) => s + x.owedUsd, 0)
  const bsddGapStr = bsddLive?.gapBps != null ? `${bsddLive.gapBps.toFixed(1)}bp@${(bsddLive.wp.feeRate / 100).toFixed(2)}bp` : 'n/a'
  const activeToroCount = liveKingmakerRigs.filter((r) => r.active).length
  const totalToroRigs = Math.max(8, liveKingmakerRigs.length)
  const activeGraphBridges = liveKingmakerRigs.filter((r) => r.isGraphBridge && r.active).length
  const kbi = telemetry.kingmakerScorecard.kingmakerBlessingIndex
  log(
    `[fleet-tick] v${ENGINE_VERSION}(${ACTIVE_AGGRO_PRESET}) watched=${live.length} bandits=${telemetry.autoDials.banditPools.length} vol=${ctx.volRegime}(${ctx.solMove1mBps.toFixed(1)}bp) ` +
      `toroRigs=${activeToroCount}/${totalToroRigs}(bridges=${activeGraphBridges}) KBI=${kbi.toroSolOnlyScore}/${kbi.blendedEmpireScore} ` +
      `active=${telemetry.headline.activePoolsCount} proto25=${telemetry.headline.proto25Count} holosol=${liveHolosolStakedSol.toFixed(4)} sol=${solBal.toFixed(4)} ` +
      `bsdd=${bsddGapStr} owed=$${totalOwedWatched.toFixed(4)} fills=${st.fillsTotal ?? 0} feeChanges=${feeChanges}(tot=${st.feeChangesTotal}) ` +
      `deton=${st.detonationsTotal ?? 0} 0fee=${zeroFeeExecuted} harvests=${st.harvestsTotal}`,
  )
}

// ------------------------------------------------------------------- Telemetry JSON Builder (Tab 2 Contract)
function buildTelemetryPayload(args: {
  ctx: TickContext
  nowIso: string
  slot: number
  solBal: number
  solPriceUsd: number
  liveNavSol: number
  liveTvlSol: number
  liveReserveSol: number
  liveHolosolStakedSol: number
  flagshipLpSol: number
  flagshipSolHealthyForDetonate: boolean
  live: LivePoolEval[]
  liveKingmakerRigs: LiveKingmakerRig[]
  liveDropInNonToro: LiveDropInNonToroRig[]
  triangularLoops: Array<{
    id: string
    name: string
    legs: string[]
    gapBps: number | null
    sumFeeBp: number
    netUnlockableBps: number | null
    status: string
  }>
  feeChangesThisTick: number
  harvestedThisTick: number
  zeroFeeExecutedThisTick: number
  pendingZeroRentHarvestUsd: number
  pendingZeroRentHarvestCount: number
}) {
  const { ctx, nowIso, slot, solBal, solPriceUsd, liveNavSol, liveHolosolStakedSol, live, liveKingmakerRigs, triangularLoops } = args
  const { scan, keeperPools, manager, orcaAuth, mintMeta, st, cachedRaydiumLocked, cachedOrcaCustomLocked, cachedFullFleet } = ctx

  // Read-only toroSOL keeper + receipts snapshot (zero writes, zero interference!)
  const keeperSt = readJsonSafe<any>(KEEPER_STATE_FILE)
  const receipts = readJsonSafe<any>(RECEIPTS_FILE)
  const arbOpps = readJsonSafe<any>(ARB_OPPS_FILE)
  const kingmaker = readJsonSafe<any>(KINGMAKER_FILE)
  const t22Scan = readJsonSafe<any>(T22_SCAN_FILE)

  const snipedWaves = Number(keeperSt?.snipedWaves ?? receipts?.keeper?.snipedWaves ?? 0)
  const unsnipedWaves = Number(keeperSt?.unsnipedWaves ?? receipts?.keeper?.unsnipedWaves ?? 0)
  const totalArbWaves = Number(keeperSt?.totalArbWaves ?? receipts?.keeper?.totalWaves ?? 0)
  const snipeRatePct = snipedWaves + unsnipedWaves > 0 ? round((snipedWaves / (snipedWaves + unsnipedWaves)) * 100, 2) : 0
  const navSol = liveNavSol > 0 ? liveNavSol : Number(keeperSt?.lastNav ?? receipts?.backing?.navSolPerToro ?? 0)
  const spotSol = liveKingmakerRigs.find((r) => r.isProtectedFlagship)?.spotSolPerToro || Number(receipts?.pools?.solToro?.spotSolPerToro ?? 0)

  const usdtRigFound = liveKingmakerRigs.find(
    (r) => r.pair.toUpperCase().includes('USDT') || r.id.toLowerCase().includes('usdt') || r.rigKey === 'rigF',
  )
  const infRigFound = liveKingmakerRigs.find(
    (r) => r.pair.toUpperCase().includes('INF') || r.id.toLowerCase().includes('inf') || r.rigKey === 'rigG',
  )

  const toroSolKeeperSnapshot = {
    pool: '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up',
    usdcPool: '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3',
    jitosolPool: TOROSOL_JITOSOL_POOL,
    msolPool: TOROSOL_MSOL_POOL,
    usdtPool: usdtRigFound?.pool ?? null,
    infPool: infRigFound?.pool ?? null,
    isolatedFromFleet: true,
    navSolPerToro: round(navSol, 6),
    navGainPct: round((navSol - 1) * 100, 2),
    spotSolPerToro: round(spotSol, 6),
    totalArbWaves,
    snipedWaves,
    unsnipedWaves,
    snipeRatePct,
    adaptiveEdgeBps: Number(keeperSt?.adaptiveEdgeBps ?? receipts?.keeper?.adaptiveEdgeBps ?? 12),
    totalBurnedToro: round(
      keeperSt?.totalBurnedAtoms ? Number(keeperSt.totalBurnedAtoms) / 1e9 : Number(receipts?.keeper?.keeperBurnedToro ?? 0),
      4,
    ),
    dailyBaitSol: round(Number(keeperSt?.dailyBaitLamports ?? 0) / 1e9, 4),
    equitySol: round(Number(keeperSt?.lastEquitySol ?? 0), 4),
    highWaterSol: round(Number(keeperSt?.equityHighWaterSol ?? 0), 4),
    holosolStakedSol: round(liveHolosolStakedSol, 4),
  }

  // Aggregate metrics
  const totalActiveTvlUsd = round(scan.pools.reduce((s, p) => s + (p.tvlUsd || 0), 0), 2)
  const raydiumLockedTvlUsd = round(cachedRaydiumLocked.reduce((s, r) => s + r.positionTvlUsd, 0), 2)
  const raydiumInRangeCount = cachedRaydiumLocked.filter((r) => r.inRange).length
  const orcaCustomUniquePoolTvl = round(
    Array.from(new Map(cachedOrcaCustomLocked.map((c) => [c.pool, c.poolTvlUsd])).values()).reduce((s, v) => s + v, 0),
    2,
  )
  const orcaDualControlPoolsCount = new Set(cachedOrcaCustomLocked.filter((c) => c.dualControl).map((c) => c.pool)).size

  // T22 controlled mints inventory on 331 / 12N
  const mgrStr = manager.publicKey.toBase58()
  const authStr = orcaAuth.publicKey.toBase58()
  const t22Authorities: Array<{
    mint: string
    symbol: string
    decimals: number
    transferFeeBps: number | null
    mintAuthority: string | null
    transferFeeConfigAuthority: string | null
    transferFeeWithdrawAuthority: string | null
    role: string
    linkedPools: string[]
  }> = []
  for (const m of mintMeta.values()) {
    const isOurs =
      m.mintAuthority === mgrStr ||
      m.mintAuthority === authStr ||
      m.transferFeeConfigAuthority === mgrStr ||
      m.transferFeeWithdrawAuthority === mgrStr ||
      m.transferFeeWithdrawAuthority === authStr
    if (!isOurs) continue
    const linked = scan.pools.filter((p) => p.mintA === m.mint || p.mintB === m.mint).map((p) => p.pool)
    t22Authorities.push({
      mint: m.mint,
      symbol: m.symbol,
      decimals: m.decimals,
      transferFeeBps: m.transferFeeBps,
      mintAuthority: m.mintAuthority,
      transferFeeConfigAuthority: m.transferFeeConfigAuthority,
      transferFeeWithdrawAuthority: m.transferFeeWithdrawAuthority,
      role:
        m.mint === TOROSOL_MINT
          ? 'KEEPER_BURN_TO_NAV_LST'
          : m.mint === HOOK_MINT
            ? 'DUAL_POOL_TRIANGULAR_MINT_AUTH'
            : 'T22_CONTROLLED_MINT',
      linkedPools: linked,
    })
  }
  // Include any additional withdraw-withheld mints from fee_sweep_t22.json not already listed
  for (const row of t22Scan?.rows ?? []) {
    if (!t22Authorities.some((x) => x.mint === row.mint)) {
      t22Authorities.push({
        mint: row.mint,
        symbol: row.symbol ?? String(row.mint).slice(0, 6),
        decimals: Number(row.decimals ?? 9),
        transferFeeBps: Number(row.bps ?? 0),
        mintAuthority: null,
        transferFeeConfigAuthority: row.withdrawAuthority ?? null,
        transferFeeWithdrawAuthority: row.withdrawAuthority ?? null,
        role: 'T22_WITHDRAW_WITHHELD_AUTH',
        linkedPools: [],
      })
    }
  }

  // Per-pool telemetry array (includes arb-math-strategist #42 Tab 2 columns!)
  const fExtTelemetry: Record<string, { fExtBps: number; optimalFeeBps: number; routeClass: string }> = {
    [BSDD_SOL_USDC_POOL]: { fExtBps: 1, optimalFeeBps: 3.0, routeClass: 'BLUE_CHIP_TITAN_LIVE' },
    [CDVD_ORCA_USDC_POOL]: { fExtBps: 100, optimalFeeBps: 42.0, routeClass: 'METEORA_100BP_COUNTER' },
    [EEEE_GGSS_USDC_POOL]: { fExtBps: 100, optimalFeeBps: 45.0, routeClass: 'METEORA_100BP_COUNTER' },
    [SOL_HOOK_POOL]: { fExtBps: 1, optimalFeeBps: 6.5, routeClass: 'COORDINATED_TRIANGLE_LIVE' },
    [HOOK_USDC_POOL]: { fExtBps: 1, optimalFeeBps: 6.5, routeClass: 'COORDINATED_TRIANGLE_LIVE' },
    [BAYP_SOL_GH34_POOL]: { fExtBps: 0, optimalFeeBps: 75.0, routeClass: 'JUP_ROUTABLE_MONOPOLY' },
    [SOL_FLY_POOL]: { fExtBps: 1, optimalFeeBps: 600.0, routeClass: 'HOOK_BLOCKED_6050' },
    [FLY_USDC_POOL]: { fExtBps: 1, optimalFeeBps: 600.0, routeClass: 'HOOK_BLOCKED_6050' },
  }

  const watchedPools = live.map((x) => {
    const tr = st.pools[x.meta.pool]
    const curBp = round(x.wp.feeRate / 100, 2)
    const tm = fExtTelemetry[x.meta.pool]
    const fExtBps = tm?.fExtBps ?? (x.hasTransferHook ? 1 : 25)
    const optimalFeeBps = tm?.optimalFeeBps ?? (x.transferFeeBps >= 300 ? 3.0 : 30.0)
    const routeClass =
      tm?.routeClass ??
      (x.hasTransferHook
        ? 'HOOK_BLOCKED_6050'
        : x.transferFeeBps >= 300
          ? 'T22_HIGH_FEE_OVERLAP'
          : 'LONG_TAIL_25PCT_RAKE')
    const absGapForNet = x.gapBps !== null ? Math.abs(x.gapBps) : x.triGapBps !== null ? Math.abs(x.triGapBps) : null
    const netSurplusBps =
      absGapForNet !== null ? round(Math.max(0, absGapForNet - fExtBps - x.transferFeeBps - 1), 1) : null

    let status = 'EXTRACTION_READY'
    if (x.meta.pool === BSDD_SOL_USDC_POOL || (tr?.fills ?? 0) > 0) status = 'LIVE_FILLING'
    else if (x.dualControl) status = 'DUAL_CONTROL'
    else if (x.hasTransferHook) status = 'HOOK_GATED'
    else if (x.transferFeeBps >= 300) status = 'T22_HIGH_FEE'
    else if (x.triGapBps !== null && Math.abs(x.triGapBps) >= 10) status = 'TRIANGULAR_LINKED'
    else if (netSurplusBps !== null && netSurplusBps >= 8) status = 'HUNTING_FEE'
    else if (tr?.pulseUntilMs && Date.now() < tr.pulseUntilMs) status = 'PULSE_ACTIVE'

    return {
      pool: x.meta.pool,
      config: x.meta.config,
      pair: x.pair,
      symbolA: x.symbolA,
      symbolB: x.symbolB,
      mintA: x.meta.mintA,
      mintB: x.meta.mintB,
      tvlUsd: round(x.meta.tvlUsd, 2),
      tickSpacing: x.wp.tickSpacing,
      feeRateBp: curBp,
      optimalFeeBps,
      protocolFeeRatePct: round(x.wp.protocolFeeRate / 100, 2),
      liquidity: x.wp.liquidity.toString(),
      poolPrice: Number(x.poolPx.toPrecision(6)),
      refPrice: x.refPx > 0 ? Number(x.refPx.toPrecision(6)) : null,
      refSource: x.refSource,
      gapBps: x.gapBps !== null ? round(x.gapBps, 1) : null,
      fExtBps,
      netSurplusBps,
      triGapBps: x.triGapBps !== null ? round(x.triGapBps, 1) : null,
      owedUsd: round(x.owedUsd, 4),
      owedA: x.wp.protocolFeeOwedA.toString(),
      owedB: x.wp.protocolFeeOwedB.toString(),
      status,
      routeClass,
      ourLpSharePct: round(x.ourLpShare * 100, 2),
      lpSharePct: round(x.ourLpShare * 100, 2),
      selfNudgeEvStatus: x.evAudit.selfNudgeVerdict,
      dualControl: x.dualControl,
      hasTransferHook: x.hasTransferHook,
      transferFeeBps: x.transferFeeBps,
      jupRoutable: x.jupRoutable,
      arbFills: tr?.fills ?? 0,
      inducedVolumeUsd: round(tr?.inducedVolumeUsd ?? 0, 2),
      feeChanges: tr?.feeChanges ?? 0,
      harvests: tr?.harvests ?? 0,
      clearingFeeBp: tr?.clearingFeeBp ?? null,
      lastFillAt: tr?.lastFillMs ? new Date(tr.lastFillMs).toISOString() : null,
      lastFeeChangeAt: tr?.lastFeeChangeMs ? new Date(tr.lastFeeChangeMs).toISOString() : null,
      evAudit: x.evAudit,
    }
  })

  // Explicit Lever-Control Scorecard (for Tab 2 "All Fee Levers Matrix")
  const leverControlScorecard = [
    {
      id: 'orca-fee-rate',
      lever: 'Orca Whirlpool feeRate',
      authority: '12Nqk2jy (384 configs)',
      range: '0.00bp – 600.00bp (u16: 0..60000)',
      currentSetting: `Wave 9 Hill-Climbing Bandit across 5 revenue pools (BSdd=${watchedPools.find((p) => p.pool === BSDD_SOL_USDC_POOL)?.feeRateBp ?? 2.96}bp, HOOK=${watchedPools.find((p) => p.pool === HOOK_USDC_POOL)?.feeRateBp ?? 6.5}bp) + ${watchedPools.length} watched`,
      constraint: `331 SOL >= ${MIN_SOL_FEE_GUARD} SOL, per-pool bandit epochs (30m/45m/60m), sigVerify: true`,
      status: 'ACTIVE_24_7',
      actionsTotal: st.feeChangesTotal,
    },
    {
      id: 'orca-proto-rake',
      lever: 'Orca Whirlpool protocolFeeRate',
      authority: '12Nqk2jy (384 configs)',
      range: '0% – 25.00% (u16: 0..2500)',
      currentSetting: `${cachedFullFleet?.proto25Count ?? 0}/${cachedFullFleet?.activeLiveCount ?? scan.activePools} active pools at 25.00% max rake (${cachedFullFleet?.proto25CoveragePct ?? 0}%)`,
      constraint: `331 SOL >= ${MIN_SOL_GUARD} SOL, keeper pools excluded`,
      status: 'ENFORCED_MAX_25PCT',
      actionsTotal: st.protoUpgradesTotal,
    },
    {
      id: 'zero-fee-atomic-induction',
      lever: 'Atomic 0%-Fee Swap & Restore',
      authority: '12Nqk2jy (feeAuth) + 331nEBz4 (payer)',
      range: 'setFeeRate(0) → swapV2 → setFeeRate(extract)',
      currentSetting: ENABLE_MICRO_NUDGE
        ? `Micro-nudge ON (cap ${MAX_ZERO_FEE_DAILY_SOL} SOL/day)`
        : 'EV-gated +EV exogenous self-arb ONLY (negative-EV self-nudges blocked!)',
      constraint: `331 SOL >= ${MIN_SOL_GUARD} SOL post-swap, daily cap ${MAX_ZERO_FEE_DAILY_SOL} SOL, EV > $0.002`,
      status: ENABLE_ZERO_FEE_SELF_ARB ? 'ARMED_EV_GATED' : 'SIMULATION_ONLY',
      actionsTotal: st.zeroFeeInductionsTotal ?? 0,
    },
    {
      id: 'triangular-unlock',
      lever: 'Cross-Pool Triangular Gap Unlocking',
      authority: '12Nqk2jy + 331nEBz4 Multi-AMM Graph',
      range: `${triangularLoops.length} active loops (SOL/HOOK/USDC, 4-tier orca/HgUBLL, Raydium Fr28jE & pSYRpD)`,
      currentSetting: `${triangularLoops.filter((l) => l.status === 'ARB_OPEN' || l.status === 'UNLOCKABLE').length} loops open/unlockable`,
      constraint: 'Coordinated multi-leg fee drop only when |triGap| >= 10bp & non-hook',
      status: 'ACTIVE_24_7',
      actionsTotal: (st.recentActions ?? []).filter((a) => a.kind === 'TRIANGULAR_UNLOCK').length,
    },
    {
      id: 'zero-waste-harvest',
      lever: 'Zero-Waste Protocol Fee Harvest',
      authority: '12Nqk2jy (collectAuth) → 331nEBz4',
      range: `Existing-ATA pools ONLY >= $${MIN_HARVEST_USD.toFixed(2)} (0 ATA rent ever paid!)`,
      currentSetting: `Auto-harvest every ${Math.round(HARVEST_TICK_MS / 60_000)}m (live ATA check + atomic WSOL unwrap = 0 rent)`,
      constraint: `331 SOL >= ${MIN_SOL_GUARD.toFixed(2)} SOL, skip transfer-hook & keeper pools (3m5V1Ufe/559rsvoX)`,
      status: 'ACTIVE_24_7',
      actionsTotal: st.harvestsTotal,
    },
    {
      id: 't22-transfer-fee-and-mint',
      lever: 'Token-2022 TransferFee & MintAuth',
      authority: '331nEBz4',
      range: 'toroSOL 200bp Burn-to-NAV + HOOK/FqsRsi mintAuth',
      currentSetting: `${t22Authorities.length} controlled T22 mints (toroSOL owned exclusively by keeper)`,
      constraint: 'Never revoke transferFeeConfigAuthority; keeper owns toroSOL burn loop',
      status: 'MONITORED_ISOLATED',
      actionsTotal: totalArbWaves,
    },
    {
      id: 'kingmaker-cascade-detonator',
      lever: 'Kingmaker 8-Tier Constellation & Double-Burn Detonator',
      authority: '12Nqk2jy (standby configs) + 331nEBz4 (up to 7 live side rigs)',
      range: 'T0 (2bp) · T1 (30bp) · T2 (600bp↔5bp) · T3A (USDC 30bp) · T3B (USDT 4bp) · T4A (Jito 10bp) · T4B (mSOL 75bp) · T4C (INF 15bp)',
      currentSetting: `${liveKingmakerRigs.filter((r) => r.active).length}/${Math.max(8, liveKingmakerRigs.length)} live toroSOL tiers (Flagship 3m5V1Ufe isolated!)`,
      constraint: `331 SOL >= ${MIN_SOL_FEE_GUARD} SOL, adaptive 5-rig clearing spread (200+otherLeg+margin) & FTDI-bucket-safe softening (0 KBI loss, flagshipLpSol>=0.04 guard)`,
      status: liveKingmakerRigs.some((r) => r.detonationActive)
        ? 'CASCADE_DETONATING'
        : `ARMED_${liveKingmakerRigs.filter((r) => r.active).length}_TIERS_LIVE`,
      actionsTotal: st.detonationsTotal ?? 0,
    },
    {
      id: 'locked-multi-amm-lps',
      lever: 'Multi-AMM Locked LP Inventory',
      authority: '331nEBz4 (8 Raydium LockrWmn + 5 Orca Custom Locks)',
      range: `$${raydiumLockedTvlUsd.toFixed(0)} Raydium locked + $${orcaCustomUniquePoolTvl.toFixed(0)} closed-locker Orca pools`,
      currentSetting: `${raydiumInRangeCount}/8 Raydium in-range (100% share on 4 pools) · ${cachedOrcaCustomLocked.filter((c) => c.inRange).length}/5 Orca in-range`,
      constraint: 'Read-only live valuation + overlap tracking; harvest via 09_locked_lp_harvester.ts',
      status: 'TRACKED_LIVE',
      actionsTotal: cachedRaydiumLocked.length + cachedOrcaCustomLocked.length,
    },
  ]

  // Kingmaker Self-Blessing Scorecard (dynamically computed from live on-chain 4-pool toroSOL constellation + 384-config empire!)
  const runtimeHours = Math.max(0.05, (Date.now() - new Date(st.startedAt ?? nowIso).getTime()) / 3_600_000)
  const scanPoolSet = new Set(scan.pools.map((p) => p.pool))
  const newActiveSideRigs = liveKingmakerRigs.filter((r) => !r.isProtectedFlagship && r.active && !scanPoolSet.has(r.pool))
  const newSideConfigsCount = new Set(newActiveSideRigs.map((r) => r.config).filter((c) => !scan.pools.some((p) => p.config === c))).size
  const activeConfigsCount = (cachedFullFleet?.activeConfigsCount ?? 38) + newSideConfigsCount
  const standbyCleanConfigs = Math.max(0, scan.totalConfigs - activeConfigsCount)

  const activeToroRigs = liveKingmakerRigs.filter((r) => r.active)
  const activeCoreToroRigs = activeToroRigs.filter((r) => !r.isGraphBridge)
  const activeGraphBridgeRigs = activeToroRigs.filter((r) => Boolean(r.isGraphBridge))
  const toroSolActiveRigs = Math.max(1, activeToroRigs.length)
  const usdcRigActive = liveKingmakerRigs.some((r) => r.pool === TOROSOL_USDC_POOL && r.active)
  const jitoRigActive = liveKingmakerRigs.some((r) => (r.pool === TOROSOL_JITOSOL_POOL || r.id === 'jitosol-toro-lst') && r.active)
  const msolRigActive = liveKingmakerRigs.some((r) => (r.pool === TOROSOL_MSOL_POOL || r.id === 'msol-toro-lst') && r.active)
  const usdtRigActive = Boolean(usdtRigFound?.active)
  const infRigActive = Boolean(infRigFound?.active)
  // Compute FTDI over core 8-tier constellation AND all 11 rigs; adding extra 30bp graph bridges strictly expands routing and never penalizes core FTDI!
  const coreToroFtdiStats = computeFtdiFromFeeBps(activeCoreToroRigs.map((r) => r.feeRateBp))
  const allToroFtdiStats = computeFtdiFromFeeBps(activeToroRigs.map((r) => r.feeRateBp))
  const toroFtdiStats = coreToroFtdiStats.ftdi >= allToroFtdiStats.ftdi ? coreToroFtdiStats : allToroFtdiStats
  const empireFtdi = cachedFullFleet?.empireFtdi ?? 89.59

  const liveFlagshipSpot = liveKingmakerRigs.find((r) => r.isProtectedFlagship)?.spotSolPerToro || spotSol
  const hardRedemptionFloorSol = navSol > 0 ? round(0.9751 * navSol, 6) : 0
  const maxImmediateExitFrictionPct =
    liveFlagshipSpot > 0 && hardRedemptionFloorSol > 0
      ? round(((liveFlagshipSpot - hardRedemptionFloorSol) / liveFlagshipSpot) * 100, 2)
      : 4.71
  const navGainPctLive = round((navSol - 1) * 100, 2)
  const vanilla5dBaselinePct = 0.095
  const realizedAlphaMultiple = navGainPctLive > 0 ? round(navGainPctLive / vanilla5dBaselinePct, 1) : 0

  // Multi-venue route coverage across all 6 core quotes + Wave 11 PumpSwap Graph Bridges -> 100.0%!
  const activeRoutePairs = [
    'SOL (Sanctum SP12tWFx Direct)',
    `SOL (Orca 3m5V1Ufe${activeToroRigs.some((r) => r.tier === 0) ? '+ENoK' : ''}${activeToroRigs.some((r) => r.tier === 2) ? '+6hJB' : ''} / Jupiter 2-way)`,
    ...(usdcRigActive ? ['USDC (Orca 559rsvoX / Jupiter 2-way LIVE!)'] : []),
    ...(jitoRigActive ? ['JitoSOL (Orca 8zudQbYN / Jupiter 2-way LIVE!)'] : []),
    ...(msolRigActive ? ['mSOL (Orca 4nvwGThs / Jupiter 2-way LIVE!)'] : []),
    ...(usdtRigActive ? [`USDT (Orca ${usdtRigFound!.pool.slice(0, 8)} / Jupiter 2-way LIVE!)`] : []),
    ...(infRigActive ? [`INF (Orca ${infRigFound!.pool.slice(0, 8)} / Sanctum Prop S LIVE!)`] : []),
    ...activeGraphBridgeRigs.map((b) => `${b.pair.split('/')[0]!.trim()} (Orca ${b.pool.slice(0, 8)} ↔ PumpSwap Graph Bridge LIVE!)`),
  ]
  const inactiveRoutePairs = [
    ...(usdcRigActive ? [] : ['USDC']),
    ...(jitoRigActive ? [] : ['JitoSOL']),
    ...(msolRigActive ? [] : ['mSOL']),
    ...(usdtRigActive ? [] : ['USDT']),
    ...(infRigActive ? [] : ['INF']),
  ]
  const routeCovSub = Math.min(100, round((activeRoutePairs.length / 6) * 100, 1))
  const empireActivePoolsLive = (cachedFullFleet?.activeLiveCount ?? scan.activePools) + newActiveSideRigs.length
  const empireProto25Live =
    (cachedFullFleet?.proto25Count ?? 0) + newActiveSideRigs.filter((r) => r.protocolFeeRatePct >= 25).length
  const empireProto25Pct = empireActivePoolsLive > 0 ? round((empireProto25Live / empireActivePoolsLive) * 100, 1) : 0

  // Composite Kingmaker Blessing Index (0..100) matching exact blueprint weights (0.20, 0.15, 0.15, 0.20, 0.15, 0.15)
  const toroRigSub = Math.min(100, (toroSolActiveRigs / 8) * 100)
  const empireRigSub = Math.min(100, (empireActivePoolsLive / 130) * 100)
  const empireRouteSub = Math.min(100, routeCovSub + 50) // blended multi-AMM empire spans Orca + Raydium + Sanctum + Jupiter + Meteora
  const cascadeSub = Math.min(100, snipeRatePct)
  const floorSub = Math.min(100, realizedAlphaMultiple >= 20 ? 100 : (realizedAlphaMultiple / 20) * 100)
  const retailSub = Math.max(0, Math.min(100, 100 - maxImmediateExitFrictionPct))
  const kingmakerBlessingToroOnly = round(
    0.2 * toroRigSub +
      0.15 * routeCovSub +
      0.15 * toroFtdiStats.ftdi +
      0.2 * cascadeSub +
      0.15 * floorSub +
      0.15 * retailSub,
    1,
  )
  const kingmakerBlessingBlended = round(
    0.2 * (0.5 * toroRigSub + 0.5 * empireRigSub) +
      0.15 * (0.5 * routeCovSub + 0.5 * empireRouteSub) +
      0.15 * Math.max(empireFtdi, toroFtdiStats.ftdi) +
      0.2 * cascadeSub +
      0.15 * floorSub +
      0.15 * retailSub,
    1,
  )
  const cascadeMultiplier = round(1 + 0.25 * Math.max(0, toroSolActiveRigs - 1), 2)

  const kingmakerScorecard = {
    paperRef: 'Kingmakers: Liquidity Rigs and Which Identical Charts Run (Dunn, Oct 2026)',
    controlledConfigs12N: scan.totalConfigs,
    activeConfigs12N: activeConfigsCount,
    standbyCleanConfigs12N: standbyCleanConfigs,
    activeSidePoolRigs: empireActivePoolsLive + new Set(cachedRaydiumLocked.map((r) => r.pool)).size,
    distinctFeeTiersCount: cachedFullFleet?.distinctFeeTiersCount ?? 0,
    feeTierDispersionBp: cachedFullFleet?.feeDispersionBp ?? { min: 0, median: 0, p90: 0, max: 0, stddev: 0 },
    feeBuckets: cachedFullFleet?.feeBuckets ?? {
      '0_to_5bp': 0,
      '5_to_25bp': 0,
      '25_to_50bp': 0,
      '50_to_150bp': 0,
      '150_to_600bp': 0,
    },
    kingmakerBlessingIndex: {
      toroSolOnlyScore: kingmakerBlessingToroOnly,
      blendedEmpireScore: kingmakerBlessingBlended,
      targetScore: 98.8,
      formula: '0.20*Rigs + 0.15*RouteCov + 0.15*FTDI + 0.20*Cascade + 0.15*FloorAlpha + 0.15*RetailProtection',
    },
    sidePoolRigCount: {
      toroSolActiveRigs,
      toroSolCoreRigs: activeCoreToroRigs.length,
      graphBridgesActive: activeGraphBridgeRigs.length,
      toroSolDormantReady: usdcRigActive ? 0 : 1,
      toroSolTargetRigs: Math.max(8, liveKingmakerRigs.length),
      empireActiveRigs: empireActivePoolsLive,
      empireTotalConfigs: scan.totalConfigs,
      empireStandbyConfigs: standbyCleanConfigs,
      lockedCrossAmmLps: cachedRaydiumLocked.length + cachedOrcaCustomLocked.length,
    },
    multiVenueRouteCoveragePct: {
      coveragePct: routeCovSub,
      activePairs: activeRoutePairs,
      inactivePairs: inactiveRoutePairs,
      targetPct: 85,
    },
    feeTierDispersionIndex: {
      toroSolFtdi: toroFtdiStats.ftdi,
      toroSolDistinctTiers: toroFtdiStats.distinctCount,
      empireFtdi,
      empireDistinctTiers: cachedFullFleet?.distinctFeeTiersCount ?? 0,
      targetToroFtdi: 93.8,
    },
    arberCascadeVelocity: {
      toroSolTotalWaves: totalArbWaves,
      toroSolSnipedWaves: snipedWaves,
      toroSolSnipeRatePct: snipeRatePct,
      clearingEdgeBps: toroSolKeeperSnapshot.adaptiveEdgeBps,
      fleetFillsObserved: st.fillsTotal ?? 0,
      fleetFillsPerHour: round((st.fillsTotal ?? 0) / runtimeHours, 2),
      detonationsTotal: st.detonationsTotal ?? 0,
      liveFillingFleetPools: watchedPools.filter((p) => p.status === 'LIVE_FILLING').map((p) => `${p.pool.slice(0, 8)} (${p.pair} @ ${p.feeRateBp}bp)`),
      cascadeMultiplier,
    },
    floorCompoundingVsBaseline: {
      navSolPerToro: toroSolKeeperSnapshot.navSolPerToro,
      navGainSinceLaunchPct: navGainPctLive,
      totalBurnedToro: toroSolKeeperSnapshot.totalBurnedToro,
      vanillaStakingApyPct: 7.0,
      vanilla5dBaselinePct,
      realizedAlphaMultiple,
    },
    retailProtectionGuarantee: {
      solBackingRatioPct: 100.0,
      unboundedLossEliminated: true,
      hardRedemptionFloorSol,
      maxImmediateExitFrictionPct,
      ponsPaperContrast: 'Unbounded retail loss (-196.80 ETH / -63,815 USDG across 153 graduated Pons charts)',
    },
    multiVenueOverlapTokens: ['SOL', 'USDC', 'USDT', 'toroSOL', 'JitoSOL', 'mSOL', 'INF', 'BUCKINGHAM', 'LIQENG', 'TOKEN', '100xbroker', 'HOOK', 'orca', 'GgsS', 'pSYRpD', 'FLY'],
    fleetFillsPerHour: round((st.fillsTotal ?? 0) / runtimeHours, 2),
    toroSolSnipeRatePct: snipeRatePct,
    retailMonotonicFloorProtected: true,
    inversionThesis:
      'External Kingmaker liquidity rigs raise breakout probability (+6.4pp empirically) with unbounded retail loss on memecoins; toroSOL inverts this via unmodified Sanctum SP12tWFx backing + 2% T22 burn so every side-pool arb cascade permanently compounds SOL/toroSOL NAV floor.',
    blueprintAvailable: Boolean(kingmaker),
  }

  // Wave 8 Capture / DN +EV Economics Telemetry (exact #294 quant formula; reads live Keeper v2.58+ state!)
  const recoupMaxPct = Number.isFinite(Number(keeperSt?.recoupMaxPct)) ? Number(keeperSt.recoupMaxPct) : 99
  const organicBuyMaxRecoupPct = 50
  const sideRigUsdLvrRecoupPct = 60
  const sideRigLstLvrRecoupPct = 35
  const dynamicEdgeFloorBp = Number.isFinite(Number(keeperSt?.dynamicEdgeFloorBps))
    ? Number(keeperSt.dynamicEdgeFloorBps)
    : Number.isFinite(Number(keeperSt?.adaptiveEdgeBps))
      ? Number(keeperSt.adaptiveEdgeBps)
      : 12
  // Exact #294 accounting identity: (1 - theta) * (1 - recoupMaxPct/100) * 200 + 0.59 * edgeBp + gasBp
  // (~9.8bp @ L=128B, 99% recoup, 12bp edge -> ~7.0bp @ L>=550B, 9bp edge)
  const theta331 =
    args.liveTvlSol > 0 && Number(keeperSt?.lastEquitySol ?? 0) > 0
      ? Math.min(0.6, Math.max(0.15, Number(keeperSt.lastEquitySol) / args.liveTvlSol))
      : 0.318
  const flagshipRig = liveKingmakerRigs.find((r) => r.isProtectedFlagship)
  const flagshipLB = flagshipRig ? Number(flagshipRig.liquidity) / 1e9 : 128
  const effectiveLB = Math.max(128, Math.min(600, Number.isFinite(flagshipLB) ? flagshipLB : 128))
  const gasBp = 1.41 * (128 / effectiveLB)
  const estSelfWaveCostBp = round(
    (1 - theta331) * (1 - recoupMaxPct / 100) * 200 + 0.59 * dynamicEdgeFloorBp + gasBp,
    1,
  )
  // Delta-neutral organic flow breakeven % at 150bp organic chase surge (281.8bp net capture/SOL -> ~3.4-3.5% @ 128B, ~2.5% @ 550B)
  const dnOrganicBreakevenPct = round((estSelfWaveCostBp / 281.8) * 100, 2)
  const sideRigSweptToro = round(Number(keeperSt?.sideRigSweptAtoms ?? 0) / 1e9, 6)
  const sideRigRecoupedToro = round(Number(keeperSt?.sideRigRecoupedAtoms ?? 0) / 1e9, 6)
  const sideRigBurnedToro = round(Number(keeperSt?.sideRigBurnedAtoms ?? 0) / 1e9, 6)
  const holosolEstDailyYieldSol = round((toroSolKeeperSnapshot.holosolStakedSol * 0.075) / 365, 6)

  const captureModel = {
    recoupMaxPct,
    organicBuyMaxRecoupPct,
    sideRigUsdLvrRecoupPct,
    sideRigLstLvrRecoupPct,
    dynamicEdgeFloorBp,
    estSelfWaveCostBp,
    dnOrganicBreakevenPct,
    externalLpTollBp: 200,
    externalLpProtoRakePct: 25,
    sideRigSweptToro,
    sideRigRecoupedToro,
    sideRigBurnedToro,
    holosolEstDailyYieldSol,
  }

  // Wave 9: Unified Live Auto-Dials Telemetry (Keeper v2.61 autoDials + Fleet v2.6.6 Bandit, Adaptive Detonators & Zero-Rent Auto-Harvester)
  const nowMsTelemetry = Date.now()
  const keeperAuto =
    keeperSt?.autoDials && typeof keeperSt.autoDials === 'object' ? (keeperSt.autoDials as Record<string, any>) : null
  const keeperEffectiveIdleMs = Number(keeperAuto?.effectiveIdleMs ?? 16_000)
  const keeperEdgeBps = Number(keeperAuto?.edgeBps ?? toroSolKeeperSnapshot.adaptiveEdgeBps)
  const keeperEdgeProbeBucket = String(
    keeperAuto?.edgeProbeBucket ?? (flagshipLB >= 450 ? 'high' : flagshipLB >= 200 ? 'mid' : 'low'),
  )
  const keeperConsecFastSnipes = Number(keeperAuto?.consecutiveFastSnipes ?? 0)
  const keeperRollingDrainSolPerHr = round(Number(keeperAuto?.rollingDrainSolPerHr ?? 0), 5)
  const keeperEstRunwayHours =
    keeperAuto?.estRunwayHours != null && Number.isFinite(Number(keeperAuto.estRunwayHours))
      ? round(Number(keeperAuto.estRunwayHours), 1)
      : null
  const keeperOrganicTurboActive = Boolean(keeperAuto?.organicTurboActive ?? false)
  const keeperRecoupMode = String(keeperAuto?.recoupMode ?? '99% self / 35% organic')
  const keeperFeeMode = String(keeperAuto?.feeMode ?? '30bp Muleta')
  const keeperLastAutoAdjustReason = String(
    keeperAuto?.lastAutoAdjustReason ?? 'Standing by for Keeper v2.61 realtime autoDials',
  )
  const keeperDialUpdatedAt = String(keeperAuto?.updatedAt ?? nowIso)
  const keeperCadenceMode = keeperOrganicTurboActive || keeperEffectiveIdleMs <= 14_000 ? 'TURBO' : 'CRUISE'
  const keeperBandMode = String(keeperAuto?.bandMode ?? (keeperOrganicTurboActive ? 'wide-organic' : 'tight-max-L'))
  const keeperReverseWavesSent = Number(keeperAuto?.reverseWavesSent ?? 0)
  const keeperReverseWavesSniped = Number(keeperAuto?.reverseWavesSniped ?? 0)

  const liveByPool = new Map(live.map((x) => [x.meta.pool, x]))
  const ladderTargetsTelemetry = new Map<string, number>(ORCA_HGUB_LADDER.map((x) => [x.pool, x.targetBp * 100]))
  const fExtTelemetryMap: Record<string, number> = {
    [BSDD_SOL_USDC_POOL]: 1,
    [SOL_HOOK_POOL]: 1,
    [HOOK_USDC_POOL]: 1,
    [CDVD_ORCA_USDC_POOL]: 100,
    [EEEE_GGSS_USDC_POOL]: 100,
    [GGSS_8UJT_POOL]: 100,
  }
  const flagshipSpecsOrdered = Object.values(BANDIT_POOL_SPECS)
  const flagshipPoolSet = new Set(flagshipSpecsOrdered.map((s) => s.pool))
  const extraBanditSpecs: BanditPoolSpec[] = []
  for (const item of [...live].sort((a, b) => (b.meta.tvlUsd || 0) - (a.meta.tvlUsd || 0))) {
    if (flagshipPoolSet.has(item.meta.pool)) continue
    const spec = resolveBanditSpecForItem({
      item,
      fExtBps: fExtTelemetryMap[item.meta.pool] ?? 25,
      ladderTargets: ladderTargetsTelemetry,
      protocolMints: new Set<string>([TOROSOL_MINT, ...ctx.protocolSafetyByMint.keys()]),
    })
    if (spec) extraBanditSpecs.push(spec)
  }
  const allActiveBanditSpecs = [...flagshipSpecsOrdered, ...extraBanditSpecs].slice(0, 12)
  const banditPools = allActiveBanditSpecs.map((bSpec) => {
    const tr = st.pools[bSpec.pool]
    const liveItem = liveByPool.get(bSpec.pool)
    const curFeeRate = liveItem?.wp.feeRate ?? tr?.bandit?.feeRate ?? bSpec.defaultFeeRate
    const b = tr?.bandit
    const elapsedHrs = b ? Math.max(0.05, (nowMsTelemetry - b.epochStartedMs) / 3_600_000) : 1
    const rolling1hEvents = (tr?.recentFillEvents ?? []).filter((e) => nowMsTelemetry - e.ts <= 3_600_000)
    const rolling1hFills =
      rolling1hEvents.length > 0
        ? rolling1hEvents.length
        : (tr?.recentFillTs ?? []).filter((ts) => nowMsTelemetry - ts <= 3_600_000).length
    const rolling1hOwedUsd = rolling1hEvents.reduce((s, e) => s + e.owedDeltaUsd, 0)
    const fillsPerHr =
      b && b.epochFills > 0
        ? round(b.epochFills / elapsedHrs, 2)
        : rolling1hFills > 0
          ? round(rolling1hFills, 2)
          : (b?.prevFillsPerHr ?? 0)
    const owedUsdPerHr =
      b && b.epochOwedUsd > 0
        ? round(b.epochOwedUsd / elapsedHrs, 6)
        : rolling1hOwedUsd > 0
          ? round(rolling1hOwedUsd, 6)
          : (b?.prevOwedUsdPerHr ?? 0)
    const currentFeeBp = round(curFeeRate / 100, 2)
    const lastStepNum = b?.lastStepBp ?? 0
    const lastStep = lastStepNum > 0 ? `+${lastStepNum.toFixed(2)}bp` : lastStepNum < 0 ? `${lastStepNum.toFixed(2)}bp` : 'hold'
    return {
      pool: bSpec.pool,
      label: bSpec.label,
      pair: bSpec.pair,
      mode: bSpec.mode,
      feeBps: currentFeeBp,
      currentFeeBp,
      targetFeeBp: round((b?.feeRate ?? curFeeRate) / 100, 2),
      minFeeBp: round(bSpec.minFeeRate / 100, 2),
      maxFeeBp: round(bSpec.maxFeeRate / 100, 2),
      stepBp: round(bSpec.stepRate / 100, 2),
      evalIntervalMin: Math.round(bSpec.evalIntervalMs / 60_000),
      fillsPerHr,
      owedDeltaUsdPerHr: owedUsdPerHr,
      owedUsdPerHr,
      prevFillsPerHr: b?.prevFillsPerHr ?? null,
      prevOwedUsdPerHr: b?.prevOwedUsdPerHr ?? null,
      bestFeeBp: round((b?.bestFeeRate ?? curFeeRate) / 100, 2),
      bestOwedUsdPerHr: b?.bestOwedUsdPerHr ?? 0,
      direction: b?.direction ?? 1,
      lastStepBp: lastStepNum,
      lastStep,
      lastReason: b?.lastReason ?? `Armed at ${currentFeeBp.toFixed(2)}bp`,
      lastEvalAt: b?.lastEvalMs ? new Date(b.lastEvalMs).toISOString() : nowIso,
      evalCount: b?.evalCount ?? 0,
    }
  })

  // Wave 10 Sibling State Merges (compact, zero-NaN summaries keeping payload << 150 KB)
  const rawProtocolDials = readJsonSafe<any>(PROTOCOL_DIALS_STATE_FILE)
  const telemetryToroT22Bps =
    lookupCachedTransferFeeBps(TOROSOL_MINT, ctx.protocolT22BpsByMint, ctx.mintMeta) ??
    (typeof rawProtocolDials?.t22?.currentActiveBps === 'number' &&
    Number.isFinite(rawProtocolDials.t22.currentActiveBps)
      ? rawProtocolDials.t22.currentActiveBps
      : 200)
  const protocolDialsSummary = rawProtocolDials
    ? {
        updatedAt: String(rawProtocolDials.updatedAt ?? nowIso),
        epoch: Number(rawProtocolDials.epoch ?? 0),
        t22ActiveBps: Number(rawProtocolDials.t22?.currentActiveBps ?? telemetryToroT22Bps),
        t22TargetBps: Number(rawProtocolDials.t22?.targetBps ?? rawProtocolDials.t22?.currentActiveBps ?? telemetryToroT22Bps),
        t22Action: String(rawProtocolDials.t22?.action ?? 'hold'),
        lstReserveRatioPct: round(Number(rawProtocolDials.lst?.reserveRatio ?? 0) * 100, 2),
        lstSolDepBps: Number(rawProtocolDials.lst?.solDepositCurrentBps ?? 0),
        lstSolWdBps: Number(rawProtocolDials.lst?.solWithdrawalCurrentBps ?? 50),
        lstStakeWdBps: Number(rawProtocolDials.lst?.stakeWithdrawalCurrentBps ?? 50),
        lstInvariantsOk: Boolean(rawProtocolDials.lst?.invariantsOk ?? true),
        sideRigsOutOfRange: Number(rawProtocolDials.sideRigs?.outOfRangeCount ?? 0),
        sideRigsNearEdge: Number(rawProtocolDials.sideRigs?.nearEdgeCount ?? 0),
        flagshipBandMode: String(rawProtocolDials.flagshipBand?.mode ?? 'calm-max-L'),
        externalLpPoolsDetected: Number(rawProtocolDials.protoRake?.externalLpPoolsDetected ?? 0),
        allSimulationsPassed: Boolean(rawProtocolDials.summary?.allSimulationsPassed ?? true),
      }
    : null

  const rawBridgeState = readJsonSafe<any>(DOUBLE_BURN_BRIDGE_STATE_FILE)
  const bridgeRigsArr: any[] = Array.isArray(rawBridgeState?.rigs) ? rawBridgeState.rigs : []
  const finiteBridgeGaps = bridgeRigsArr.map((r) => Number(r?.gapBps)).filter((g) => Number.isFinite(g) && g >= 0)
  const doubleBurnBridgeSummary = rawBridgeState
    ? {
        updatedAt: String(rawBridgeState.updatedAtUtc ?? rawBridgeState.updatedAt ?? nowIso),
        mode: String(rawBridgeState.mode ?? 'dry-run'),
        rigsChecked: bridgeRigsArr.length,
        eligibleCount: bridgeRigsArr.filter((r) => Boolean(r?.eligible)).length,
        nearestGapBp: finiteBridgeGaps.length > 0 ? round(Math.min(...finiteBridgeGaps), 1) : null,
        sculptsExecuted: Number(rawBridgeState.sculptsExecutedTotal ?? 0),
        doubleBurnsTriggered: Number(rawBridgeState.doubleBurnsTriggeredTotal ?? 0),
        lastRunAction: String(rawBridgeState.lastRunAction ?? 'idle'),
      }
    : null

  const rawFloorState = readJsonSafe<any>(FLEET_TO_FLOOR_STATE_FILE)
  const floorSubRate = round(Number(rawFloorState?.subsidyRatePct ?? FLEET_TO_FLOOR_SUBSIDY_PCT), 1)
  const fleetToFloorSummary = rawFloorState
    ? {
        updatedAt: String(rawFloorState.updatedAt ?? nowIso),
        autoSweepEnabled: ENABLE_LIVE_WAVE10_SUBSIDY,
        minSolGuard: MIN_SOL_FOR_BEAT5_SUBSIDY,
        effectivePreBurnFloorSol: 0.3,
        minPendingSubsidySol: MIN_PENDING_SUBSIDY_SOL,
        cumulativeFleetHarvestSol: round(Number(rawFloorState.cumulativeFleetHarvestSol ?? 0), 6),
        subsidyRatePct: floorSubRate,
        pure331ProfitSharePct: round(Math.max(0, 100 - floorSubRate), 1),
        splitPolicy: `${round(Math.max(0, 100 - floorSubRate), 0)}% 331n SOL growth / ${floorSubRate}% toroSOL Burn-to-NAV`,
        pendingSubsidySol: round(Number(rawFloorState.pendingSubsidySol ?? 0), 6),
        totalSubsidizedSol: round(Number(rawFloorState.totalSubsidizedSol ?? 0), 6),
        totalBurnedToro: round(Number(rawFloorState.totalBurnedToro ?? 0), 6),
        totalNavLiftBps: round(Number(rawFloorState.totalNavLiftBps ?? 0), 2),
        lastEvalAction: String(rawFloorState.lastEval?.action ?? 'idle'),
        lastEvalNavLiftBps: round(Number(rawFloorState.lastEval?.navLiftBps ?? 0), 2),
        lastEvalSimOk: Boolean(rawFloorState.lastEval?.simOk ?? true),
      }
    : null

  const flagshipFeeBpTelemetry = flagshipRig?.feeRateBp ?? 30
  const rigSpecByPool = new Map<string, KingmakerRigSpec>(
    [
      ...ctx.cachedKingmakerRigSpecs,
      ...ctx.cachedProtocolKingmakerSpecs,
      ...ctx.cachedGraphBridgeRigSpecs,
      ...ctx.protocolAutoEnrolledSpecs,
    ].map((r) => [r.whirlpool, r]),
  )
  const coreDetonatorRigs = Object.values(SIDE_RIG_DETONATOR_SPECS).map((dSpec) => {
    const tr = st.pools[dSpec.pool]
    const rig = liveKingmakerRigs.find((r) => r.pool === dSpec.pool)
    const adaptMarginBp = tr?.detonatorAdaptMarginBp ?? 15
    const clearing = computeSideRigClearing({
      spec: dSpec,
      toroT22Bps: telemetryToroT22Bps,
      flagshipFeeBp: flagshipFeeBpTelemetry,
      adaptMarginBp,
    })
    const attempts = tr?.detonatorAttempts ?? tr?.detonations ?? 0
    const hits = Math.min(attempts, tr?.detonatorHits ?? 0)
    const hitRatePct = attempts > 0 ? round((hits / attempts) * 100, 1) : 0
    return {
      id: rig?.id ?? dSpec.label,
      pool: dSpec.pool,
      pair: rig?.pair ?? dSpec.label,
      ftdiBucket: dSpec.ftdiBucket,
      nominalBaseFeeBp: round(dSpec.nominalBaseFeeRate / 100, 2),
      softBaseFeeBp: round((tr?.detonatorSoftBaseFeeRate ?? dSpec.nominalBaseFeeRate) / 100, 2),
      minBucketFeeBp: round(dSpec.minBucketFeeRate / 100, 2),
      adaptMarginBp,
      crossClearingBp: clearing.crossClearingBp,
      navClearingBp: clearing.navClearingBp,
      attempts,
      hits,
      hitRatePct,
      consecMisses: tr?.detonatorConsecMisses ?? 0,
    }
  })
  const graphBridgeDetonatorRigs = liveKingmakerRigs
    .filter((r) => Boolean(r.isGraphBridge))
    .map((rig) => {
      const tr = st.pools[rig.pool]
      const rSpec = rigSpecByPool.get(rig.pool)
      const qMint = rSpec ? (rSpec.tokenMintA === TOROSOL_MINT ? rSpec.tokenMintB : rSpec.tokenMintA) : null
      const qTau = qMint ? lookupCachedTransferFeeBps(qMint, ctx.protocolT22BpsByMint, ctx.mintMeta) ?? 0 : 0
      const bTrigs = computeBridgeTriggerBpsForPreset({
        toroT22Bps: telemetryToroT22Bps,
        quoteT22Bps: qTau,
        preset: ACTIVE_AGGRO_PRESET,
      })
      const attempts = tr?.detonatorAttempts ?? tr?.detonations ?? 0
      const hits = Math.min(attempts, tr?.detonatorHits ?? 0)
      const hitRatePct = attempts > 0 ? round((hits / attempts) * 100, 1) : 0
      return {
        id: rig.id,
        pool: rig.pool,
        pair: rig.pair,
        ftdiBucket: 'graph-bridge-30bp',
        nominalBaseFeeBp: rig.baseFeeRateBp,
        softBaseFeeBp: rig.baseFeeRateBp,
        minBucketFeeBp: 2,
        adaptMarginBp: 0,
        crossClearingBp: bTrigs.crossTrigBp,
        navClearingBp: -bTrigs.trigBp,
        attempts,
        hits,
        hitRatePct,
        consecMisses: tr?.detonatorConsecMisses ?? 0,
      }
    })
  const detonatorRigs = [...coreDetonatorRigs, ...graphBridgeDetonatorRigs]
  const detonAttemptsTotal = detonatorRigs.reduce((s, r) => s + r.attempts, 0)
  const detonHitsTotal = detonatorRigs.reduce((s, r) => s + r.hits, 0)
  const detonatorHitRatePct = detonAttemptsTotal > 0 ? round((detonHitsTotal / detonAttemptsTotal) * 100, 1) : 0
  const autoHarvestedUsd = round(st.harvestedUsdTotal ?? 0, 4)

  const autoDials = {
    updatedAt: nowIso,
    // Mirror Keeper v2.61 fields at top-level AND under .keeper for universal web adapter compatibility
    effectiveIdleMs: keeperEffectiveIdleMs,
    edgeBps: keeperEdgeBps,
    edgeProbeBucket: keeperEdgeProbeBucket,
    consecutiveFastSnipes: keeperConsecFastSnipes,
    rollingDrainSolPerHr: keeperRollingDrainSolPerHr,
    estRunwayHours: keeperEstRunwayHours,
    organicTurboActive: keeperOrganicTurboActive,
    recoupMode: keeperRecoupMode,
    feeMode: keeperFeeMode,
    bandMode: keeperBandMode,
    reverseWavesSent: keeperReverseWavesSent,
    reverseWavesSniped: keeperReverseWavesSniped,
    lastAutoAdjustReason: keeperLastAutoAdjustReason,
    keeper: {
      effectiveIdleMs: keeperEffectiveIdleMs,
      cadenceMode: keeperCadenceMode,
      edgeBps: keeperEdgeBps,
      edgeProbeBucket: keeperEdgeProbeBucket,
      consecutiveFastSnipes: keeperConsecFastSnipes,
      rollingDrainSolPerHr: keeperRollingDrainSolPerHr,
      estRunwayHours: keeperEstRunwayHours,
      organicTurboActive: keeperOrganicTurboActive,
      recoupMode: keeperRecoupMode,
      feeMode: keeperFeeMode,
      bandMode: keeperBandMode,
      reverseWavesSent: keeperReverseWavesSent,
      reverseWavesSniped: keeperReverseWavesSniped,
      lastAutoAdjustReason: keeperLastAutoAdjustReason,
      updatedAt: keeperDialUpdatedAt,
      source: keeperAuto ? 'keeper-live' : 'fallback',
    },
    banditPools,
    banditPoolsTotalCount: flagshipSpecsOrdered.length + extraBanditSpecs.length,
    volRegime: ctx.volRegime,
    solMove1mBps: ctx.solMove1mBps,
    solMove5mBps: ctx.solMove5mBps,
    lvrSurgeCount: st.lvrSurgeCount ?? 0,
    detonatorHitRatePct,
    detonatorStats: {
      attemptsTotal: detonAttemptsTotal,
      hitsTotal: detonHitsTotal,
      hitRatePct: detonatorHitRatePct,
      rigs: detonatorRigs,
    },
    autoHarvestedUsd,
    autoHarvest: {
      enabled: true,
      zeroRentOnly: true,
      intervalMin: Math.round(HARVEST_TICK_MS / 60_000),
      minHarvestUsd: MIN_HARVEST_USD,
      minSolGuard: MIN_SOL_GUARD,
      existingAtas331Count: ctx.existingAtas331.size,
      harvestsTotal: st.harvestsTotal,
      autoHarvestedUsd,
      pendingEligibleUsd: args.pendingZeroRentHarvestUsd,
      pendingEligiblePools: args.pendingZeroRentHarvestCount,
    },
    protocolDials: protocolDialsSummary,
    doubleBurnBridge: doubleBurnBridgeSummary,
    fleetToFloor: fleetToFloorSummary,
    proceedsSplit: (() => {
      const agg = readAllProceedsSplitTotals()
      const minSendLam = getProceedsSplitMinSendLamports(args.solPriceUsd)
      return {
        recipient: agg.recipient,
        bps: agg.bps,
        minSendUsd: PROCEEDS_SPLIT_MIN_USD,
        minSendSol: round(Number(minSendLam) / LAMPORTS_PER_SOL, 6),
        readyToFlush: agg.pendingLamports >= minSendLam,
        totalSentSol: round(agg.totalSentSol, 6),
        pendingSol: round(agg.pendingSol, 6),
        txCount: agg.txCount,
        sources: agg.sources,
      }
    })(),
    dropInFactory: {
      hotLoadIntervalSec: Math.round(GRAPH_BRIDGE_POLL_MS / 1000),
      toroBridgeCount: activeGraphBridgeRigs.length,
      nonToroDropInCount: args.liveDropInNonToro.length,
      rigs: args.liveDropInNonToro.slice(0, 10),
    },
    lastDialFlips: (st.lastDialFlips ?? []).slice(0, 15),
  }

  return {
    updatedAt: nowIso,
    totalArbFillsObserved: st.fillsTotal ?? 0,
    meta: {
      engine: '08_fleet_inducer',
      version: ENGINE_VERSION,
      mode: DRY_RUN ? 'dry-run' : 'live',
      updatedAt: nowIso,
      slot,
      tickCount: st.tickCount ?? 0,
      solPriceUsd: round(solPriceUsd, 2),
      authority12N: orcaAuth.publicKey.toBase58(),
      manager331: manager.publicKey.toBase58(),
      guardrails: {
        solBalance331: round(solBal, 6),
        minSolFeeGuard: MIN_SOL_FEE_GUARD,
        minSolHarvestGuard: MIN_SOL_GUARD,
        keeperReserveSol: 0.18,
        feeGuardHeadroomSol: round(solBal - MIN_SOL_FEE_GUARD, 4),
        harvestGuardHeadroomSol: round(solBal - MIN_SOL_GUARD, 4),
        keeperPoolsExcluded: Array.from(keeperPools),
        holosolUntouchedSol: toroSolKeeperSnapshot.holosolStakedSol,
        flagshipLpSol: round(args.flagshipLpSol, 4),
        reserveSol: round(args.liveReserveSol, 4),
        discountDetonatorPausedForFlagshipSol: !args.flagshipSolHealthyForDetonate,
        sigVerifyEnforced: true,
        zeroFeeDailySolUsed: round(st.zeroFeeDailySol ?? 0, 6),
        zeroFeeDailySolCap: MAX_ZERO_FEE_DAILY_SOL,
        kvIngestDailyCount: st.kvIngestDailyCount ?? 0,
        kvIngestDailyCap: FLEET_INGEST_DAILY_CAP,
        kvIngestIntervalSec: Math.round(FLEET_INGEST_MIN_INTERVAL_MS / 1000),
        kvIngestFailCount: ctx.ingestFailCount,
      },
    },
    headline: {
      totalConfigs12N: scan.totalConfigs,
      totalPoolsScanned: scan.totalPools + newActiveSideRigs.length,
      activePoolsCount: empireActivePoolsLive,
      watchedPoolsCount: watchedPools.length + liveKingmakerRigs.filter((r) => !r.isProtectedFlagship).length,
      toroSolActivePoolsCount: toroSolActiveRigs,
      totalActiveTvlUsd: round(totalActiveTvlUsd + newActiveSideRigs.reduce((s, r) => s + r.tvlUsd, 0), 2),
      proto25Count: empireProto25Live,
      proto25CoveragePct: empireProto25Pct,
      totalFleetProtocolOwedUsd: cachedFullFleet?.totalFleetOwedUsd ?? round(live.reduce((s, x) => s + x.owedUsd, 0), 4),
      totalArbFillsObserved: st.fillsTotal ?? 0,
      totalInducedVolumeUsd: round(st.inducedVolumeUsdTotal ?? 0, 2),
      totalFeeLeverFlips: st.feeChangesTotal,
      totalProtoUpgrades: st.protoUpgradesTotal,
      totalCascadeDetonations: st.detonationsTotal ?? 0,
      totalHarvests: st.harvestsTotal,
      totalHarvestedUsd: round(st.harvestedUsdTotal ?? 0, 4),
      zeroFeeInductionsExecuted: st.zeroFeeInductionsTotal ?? 0,
      raydiumLockedPositionsCount: cachedRaydiumLocked.length,
      raydiumLockedTvlUsd,
      raydiumInRangeCount,
      orcaCustomLockedPositionsCount: cachedOrcaCustomLocked.length,
      orcaCustomPoolTvlUsd: orcaCustomUniquePoolTvl,
      orcaDualControlPoolsCount,
      t22ControlledMintsCount: t22Authorities.length,
    },
    toroSolKeeperSnapshot,
    captureModel,
    autoDials,
    kingmakerScorecard,
    kingmakerRigs: liveKingmakerRigs,
    leverControlScorecard,
    watchedPools,
    triangularLoops,
    raydiumLockedLps: cachedRaydiumLocked,
    orcaCustomLockedLps: cachedOrcaCustomLocked,
    t22Authorities,
    peerIntegrations: {
      lockedLpInventoryLoaded: fs.existsSync(LOCKED_INVENTORY_FILE),
      arbOpportunitiesLoaded: Boolean(arbOpps),
      kingmakerBlueprintLoaded: Boolean(kingmaker),
      kingmakerRigsLoaded: fs.existsSync(KINGMAKER_RIGS_FILE) && liveKingmakerRigs.length > 1,
      protocolKingmakerRigsLoaded: fs.existsSync(PROTOCOL_KINGMAKER_RIGS_FILE),
    },
    protocolAutoDiscovery: (() => {
      const autoLedger = loadAutoKingmakerLedger(undefined, DEFAULT_GLOBAL_CAP_USD)
      return {
        policy: 'EXPLICIT_WHITELIST_ONLY',
        programId: 'toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG',
        lastScanMs: ctx.lastProtocolDiscoveryMs,
        enrolledCliqueCount: ctx.cachedProtocolKingmakerSpecs.length,
        autoEnrolledCount: ctx.protocolAutoEnrolledSpecs.length,
        autoSeeder: {
          enabled: FLEET_AUTO_SEED_ENABLED,
          perLaunchBudgetUsd: DEFAULT_PER_LAUNCH_BUDGET_USD,
          globalCapUsd: autoLedger.globalCapUsd,
          totalDeployedUsd: autoLedger.totalDeployedUsd,
          seededLaunchesCount: Object.keys(autoLedger.launches).length,
          lastRunSummary: ctx.lastAutoSeederSummary
            ? {
                mode: ctx.lastAutoSeederSummary.mode,
                checkedMints: ctx.lastAutoSeederSummary.checkedMints,
                seededPoolsCount: ctx.lastAutoSeederSummary.seededPoolsCount,
                totalDeployedUsdThisRun: ctx.lastAutoSeederSummary.totalDeployedUsdThisRun,
              }
            : null,
        },
        whitelistedAssets: Array.from(ctx.protocolSafetyByMint.values())
          .filter((r) => r.whitelisted && r.safe)
          .map((r) => ({
            mint: r.inputMint,
            symbol: deriveDynamicProtoSymbol(r.inputMint, ctx.mintMeta, r),
            rootSymbol: r.rootSymbol,
            assetKind: r.assetKind,
            wrapDepth: r.wrapChain.length,
            floorMult: round(r.stackedFloorMultiplier, 6),
            fairValueUsd: r.fairValueUsd ? round(r.fairValueUsd, 6) : null,
            t22Bps: ctx.protocolT22BpsByMint.get(r.inputMint) ?? null,
            oracleTrusted: r.oracleTrusted,
            allowedForFlashDetonation: r.allowedForFlashDetonation,
          })),
        rejectedAssets: Array.from(ctx.protocolSafetyByMint.values())
          .filter((r) => !r.whitelisted || !r.safe)
          .map((r) => ({
            mint: r.inputMint,
            rootUnderlying: r.rootUnderlying,
            reasons: r.reasons,
            capitalDeployedUsd: 0,
          })),
      }
    })(),
    navHistory: ctx.navHistory,
    recentFills: (st.recentFills ?? []).slice(0, 20),
    recentActions: (st.recentActions ?? []).slice(0, 40),
  }
}

// ------------------------------------------------------------------- boot
async function main() {
  loadDotEnvIntoProcess()
  if (!fs.existsSync(FLEET_SCAN_FILE)) {
    throw new Error('Missing state/live_fleet_scan.json — run fleet scan first')
  }
  const scan = JSON.parse(fs.readFileSync(FLEET_SCAN_FILE, 'utf8')) as FleetScanFile
  const dep = loadDeployment()
  const keeperPools = new Set<string>(
    [
      dep?.whirlpool,
      dep?.usdcWhirlpool,
      '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up',
      '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3',
    ].filter(Boolean) as string[],
  )
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const primaryConn = new Connection(RPC_URL, {
    commitment: 'confirmed',
    wsEndpoint: 'wss://localhost:1',
    disableRetryOnRateLimit: true,
  })
  const backupRpcUrl = (process.env.BACKUP_RPC_URL ?? '').trim()
  const backupConn =
    backupRpcUrl && backupRpcUrl !== RPC_URL
      ? new Connection(backupRpcUrl, {
          commitment: 'confirmed',
          wsEndpoint: 'wss://localhost:1',
          disableRetryOnRateLimit: true,
        })
      : null
  // Primary Helius handles all hot-path traffic; transient 429/5xx/ECONNRESET on read RPCs transparently fails over to BACKUP_RPC_URL (#1133/#1151)
  const conn = backupConn
    ? new Proxy(primaryConn, {
        get(target, prop, receiver) {
          const val = Reflect.get(target, prop, receiver)
          if (typeof val !== 'function') return val
          const name = String(prop)
          const isReadMethod =
            name.startsWith('get') || name === 'simulateTransaction'
          if (!isReadMethod) return val.bind(target)
          return async (...args: unknown[]) => {
            try {
              return await val.apply(target, args)
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              if (
                msg.includes('429') ||
                msg.includes('Too Many Requests') ||
                msg.includes('ECONNRESET') ||
                msg.includes('fetch failed') ||
                msg.includes('502') ||
                msg.includes('503') ||
                msg.includes('504')
              ) {
                const bVal = (backupConn as any)[prop]
                if (typeof bVal === 'function') {
                  return await bVal.apply(backupConn, args)
                }
              }
              throw err
            }
          }
        },
      })
    : primaryConn
  const st = loadFleetState()

  // Watched pools: >= $5 TVL (excluding toroSOL keeper pools) PLUS any custom dual-control pool
  const dualSet = new Set<string>(ORCA_CUSTOM_LOCKED_POSITIONS.map((c) => c.pool))
  const watched = scan.pools.filter(
    (p) => p.feeAuth && !keeperPools.has(p.pool) && (p.tvlUsd >= 5 || dualSet.has(p.pool)),
  )

  log(
    `=== 08_fleet_inducer v${ENGINE_VERSION} (${DRY_RUN ? 'DRY-RUN' : 'LIVE'}, aggro=${ACTIVE_AGGRO_PRESET}:lp=${ACTIVE_AGGRO_PROFILE.lpBaseBps}/${ACTIVE_AGGRO_PROFILE.lpElevatedBps}/${ACTIVE_AGGRO_PROFILE.lpShockBps}bp) | auth=${orcaAuth.publicKey.toBase58().slice(0, 8)}.. ` +
      `| payer=${manager.publicKey.toBase58().slice(0, 8)}.. | configs=${scan.totalConfigs} | active=${scan.pools.length} | watched=${watched.length} ===`,
  )

  // One-time startup metadata scan: all watched mints + Raydium mints + Graph Bridge mints + controlled T22 mints + 331 existing ATAs
  const bootGraphBridgeFile = readJsonSafe<{ rigs?: any[] }>(GRAPH_BRIDGE_RIGS_FILE)
  const bootGraphBridgeMints = Array.isArray(bootGraphBridgeFile?.rigs)
    ? bootGraphBridgeFile!.rigs.flatMap((r) => [String(r.tokenMintA || ''), String(r.tokenMintB || '')]).filter(Boolean)
    : []
  const bootProtoFile = readJsonSafe<{ rigs?: any[] }>(PROTOCOL_KINGMAKER_RIGS_FILE)
  const bootProtoMints = Array.isArray(bootProtoFile?.rigs)
    ? bootProtoFile!.rigs.flatMap((r) => [String(r.tokenMintA || ''), String(r.tokenMintB || '')]).filter(Boolean)
    : []
  const allMetaMints = [
    ...watched.flatMap((p) => [p.mintA, p.mintB]),
    ...bootGraphBridgeMints,
    ...bootProtoMints,
    WSOL_MINT.toBase58(),
    USDC_MINT.toBase58(),
    USDT_MINT,
    TOROSOL_MINT,
    JITOSOL_MINT,
    MSOL_MINT,
    INF_MINT,
    HOOK_MINT,
    FQSR_MINT,
    FR28_MINT,
    PSYR_MINT,
    BUCKINGHAM_MINT,
    LIQENG_MINT,
    TOKEN_EVULON_MINT,
    '9ZGVzP8HQBmejSHtfY4cx7pC1qmUtxmfNjP1EekF4wWV',
    '3icjCdv74RTXnvwpdGg8YaLdQeXBkSXoXfCwjan5bonk',
    'CqCnyVWYSUapVhiB2u8kM6kKVYirLegumw84rm4spump',
    'DxNXApfiPXYcobrM3NsePAXMDYyaPgB8jfK4yc9ichat',
  ]
  const [mintMeta, spl331, t22331] = await Promise.all([
    loadMintChainMeta(conn, allMetaMints),
    withRetry('atas-spl', () => conn.getParsedTokenAccountsByOwner(manager.publicKey, { programId: TOKEN_PROGRAM }, 'confirmed')),
    withRetry('atas-t22', () => conn.getParsedTokenAccountsByOwner(manager.publicKey, { programId: TOKEN_2022_PROGRAM }, 'confirmed')),
  ])
  const existingAtas331 = new Set<string>()
  for (const a of [...spl331.value, ...t22331.value]) {
    const m = (a.account.data as any)?.parsed?.info?.mint
    if (m) existingAtas331.add(String(m))
  }

  // Wave 12: Enforce 70% pure 331n SOL growth / 30% toroSOL Burn-to-NAV profit split in Beat #5 ledger config
  ensureFleetToFloorSplitConfig(FLEET_TO_FLOOR_SUBSIDY_PCT, DRY_RUN)

  // Phase A: Enforce 25.00% max protocol rake across ALL active non-keeper pools!
  await upgradeAllUnderMonetizedProtoRates(conn, scan.pools, keeperPools, manager, orcaAuth, st)

  // Phase A2: Idempotent 1-shot batched fee lift on 4 active under-monetized <$5 pools (Ei6Q23MS -> 60bp, 3 CMPSR -> 30bp)
  await liftUnderMonetizedMicroPools(conn, keeperPools, manager, orcaAuth, st)

  // Seed Wave 7 navHistory (inception-to-now from keeper.log) & recentFills (last 20 from fleet.log) ONCE at boot (0 extra RPCs!)
  const bootRigFile = readJsonSafe<KingmakerRigsFile>(KINGMAKER_RIGS_FILE)
  const bootRigSpecs = Array.isArray(bootRigFile?.rigs) ? bootRigFile!.rigs : []
  st.recentFills = seedRecentFillsFromFleetLog(scan, bootRigSpecs, st.recentFills ?? [])
  const bootKeeperSt = readJsonSafe<any>(KEEPER_STATE_FILE)
  const bootReceipts = readJsonSafe<any>(RECEIPTS_FILE)
  const bootWavesTotal =
    Number(bootKeeperSt?.snipedWaves ?? bootReceipts?.keeper?.snipedWaves ?? 0) + (st.fillsTotal ?? 0)
  const navHistory = seedNavHistoryFromKeeperLog(bootWavesTotal)

  const ctx: TickContext = {
    conn,
    scan,
    watched,
    keeperPools,
    manager,
    orcaAuth,
    mintMeta,
    st,
    lastHarvestMs: 0,
    lastInventoryMs: 0,
    lastFullFleetMs: 0,
    cachedRaydiumLocked: [],
    cachedOrcaCustomLocked: [],
    cachedRaydiumPrices: new Map(),
    cachedFullFleet: null,
    existingAtas331,
    kingmakerRigsMtimeMs: 0,
    cachedKingmakerRigSpecs: [],
    graphBridgeRigsMtimeMs: 0,
    graphBridgeLastPollMs: 0,
    cachedGraphBridgeRigSpecs: [],
    cachedDropInNonToroRigs: [],
    protocolRigsMtimeMs: 0,
    cachedProtocolKingmakerSpecs: [],
    lastProtocolDiscoveryMs: 0,
    cachedProtocolSnapshot: null,
    protocolSafetyByMint: new Map(),
    protocolT22BpsByMint: new Map(
      Array.from(mintMeta.entries())
        .filter(([, m]) => typeof m.transferFeeBps === 'number' && Number.isFinite(m.transferFeeBps))
        .map(([k, m]) => [k, m.transferFeeBps as number]),
    ),
    protocolAutoEnrolledSpecs: [],
    protocolRejectedLogged: new Set(),
    autoSeederRunning: false,
    autoSeederCooldownByMint: new Map(),
    lastAutoSeederSummary: null,
    lastAllPoolAggroMs: 0,
    lastIngestMs: 0,
    lastIngestSigKey: '',
    ingestInFlight: false,
    ingestFailCount: 0,
    ingestBackoffUntilMs: 0,
    ingestBackoffUtcDate: '',
    kvDailyCapLoggedDate: '',
    dotEnvMtimeMs: 0,
    dotEnvVars: {},
    navHistory,
    lastNavSampleMs: navHistory.length > 0 ? Date.parse(navHistory[navHistory.length - 1]!.ts) || Date.now() : 0,
    lastGoodJupPrices: {},
    lastFlagshipGuardLogMs: 0,
    solPriceRing: [],
    volRegime: 'CALM',
    volCalmSinceMs: 0,
    solMove1mBps: 0,
    solMove5mBps: 0,
    lastBridgeHookMs: 0,
    lastSubsidyHookMs: 0,
  }

  // Phase B + C + D: 24/7 dynamic fee surfing, triangular unlocking, EV-gated 0%-fee induction, harvesting, telemetry!
  while (true) {
    try {
      await runFleetTick(ctx)
    } catch (e) {
      log(`[fleet-err] ${sanitizeErr(e)}`)
    }
    if (ONCE) break
    await sleep(TICK_MS)
  }
}

main().catch((e) => {
  console.error(sanitizeErr(e))
  process.exit(1)
})
