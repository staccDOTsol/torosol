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
const BURN_TICK_MS = Number(process.env.BURN_TICK_MS ?? '120000')
const COLLECT_TICK_MS = Number(process.env.COLLECT_TICK_MS ?? '300000')
const MULETA_ENABLED = process.env.MULETA_ENABLED !== '0'
const MULETA_IDLE_MS = Number(process.env.MULETA_IDLE_MS ?? '12000') // 12s arber-inducer cadence (4x max 3s snipe latency; paceMult still protects 24h cap!)
const MULETA_MIN_EDGE_BPS_OVERRIDE = process.env.MULETA_MIN_EDGE_BPS ? Number(process.env.MULETA_MIN_EDGE_BPS) : null
const MULETA_MIN_EDGE_BPS = MULETA_MIN_EDGE_BPS_OVERRIDE ?? 9 // Dynamic L-aware floor: L>=550B->9bp, L>=320B->10bp, L<320B->12bp
const MULETA_MAX_EDGE_BPS = Number(process.env.MULETA_MAX_EDGE_BPS ?? '45')
const MULETA_UNSNIPED_MS = Number(process.env.MULETA_UNSNIPED_MS ?? '45000') // Tight 45s unsniped backoff (+2bp bump + 30m bucket floor lock!)
const EDGE_BUCKET_LOCK_MS = Number(process.env.EDGE_BUCKET_LOCK_MS ?? '1800000') // 30m floor lock per L-bucket after an unsniped wave
const RECOUP_MAX_PCT = BigInt(process.env.RECOUP_MAX_PCT ?? '99') // Wave 8: recoup <=99% on self-waves (still burn >=1% & >=10k atoms every 16s!)
const ORGANIC_BUY_MAX_RECOUP_PCT = BigInt(process.env.ORGANIC_BUY_MAX_RECOUP_PCT ?? '50') // Pure organic buys: <=50% recoup when debt>0, 0%/100% burn when debt=0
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
const MAX_DAILY_BAIT_SOL = Number(process.env.MAX_DAILY_BAIT_SOL ?? '1000000') // Uncapped by default ("nocaps"); still honors env override & logs dailyBait telemetry
const MAX_EQUITY_DRAWDOWN_SOL = Number(process.env.MAX_EQUITY_DRAWDOWN_SOL ?? '1000000') // Uncapped by default ("nocaps"); still honors env override & logs eq/highWater telemetry
const MIN_SOL_RESERVE = Number(process.env.MIN_SOL_RESERVE ?? '0.18')
const SOL_DEPLOY_FLOOR = Math.max(MIN_SOL_RESERVE, Number(process.env.SOL_DEPLOY_FLOOR ?? '0.185')) // Keeps 331 >= 0.185 SOL (protects Keeper 0.180 & Fleet 0.183 fee guard!)
const RESERVE_CUSHION_SOL = Number(process.env.RESERVE_CUSHION_SOL ?? '0.005') // Liquid cushion kept in ReserveStake (>2x above 0.00228 rent floor)
const AUTO_DELEGATE_TRIGGER_SOL = Number(process.env.AUTO_DELEGATE_TRIGGER_SOL ?? '2.40') // Auto-delegate 1.0 SOL -> Holosol at >= 2.40 SOL (leaving >= 1.40 SOL liquid for 1.1T-1.6T L!)
const AUTO_DELEGATE_AMOUNT_SOL = Number(process.env.AUTO_DELEGATE_AMOUNT_SOL ?? '1.0')
const REDEEM_CEILING_SOL = Number(process.env.REDEEM_CEILING_SOL ?? '2.50') // Allow LP->SOL->BOOST smoothly across 0.005..2.50 SOL while auto-delegating at >= 2.40 SOL
const BAND_LOW_MULT = Number(process.env.BAND_LOW_MULT ?? '1.02335') // ~3-10 tick cushion below arbLine (+15-20% higher L while keeping >=0.16 SOL Jupiter bid depth!)
const BAND_HIGH_MULT = Number(process.env.BAND_HIGH_MULT ?? '1.030')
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

// Orca dynamic fee surfing ladder (hundredths of a bp: 3000=0.30%, 10000=1.00%, 20000=2.00%, 30000=3.00%)
// Keep 0.30% constant during normal + Muleta (eliminates stale bot fee-cache misses), and surge 100-300bp when
// external organic buyers chase above arbLine WITHOUT a pending Muleta wave (pure +EV external chase profit!).
const FEE_ARBER_INVITE = 3000 // 0.30% constant for Muleta waves (zero fee-flip cache staleness!)
const FEE_NORMAL = 3000 // 0.30% normal floor
const FEE_SURGE_CHASE = 10000 // 1.00% when external organic buy chases >= +2.55% above NAV (no pending Muleta wave)
const FEE_SURGE_MID = 20000 // 2.00% when external organic chase >= +3.40% above NAV
const FEE_SURGE_HIGH = 30000 // 3.00% when organic FOMO >= +6.00% above NAV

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

interface KeeperState {
  lastExternalMoveMs: number
  lastSqrtPrice: string
  lastNav: number
  lastBurnMs: number
  lastCollectMs: number
  lastMuletaMs: number
  lastRebalanceMs: number
  lastRepositionMs: number
  // Adaptive Muleta edge tuning
  adaptiveEdgeBps: number
  dynamicEdgeFloorBps: number
  recoupMaxPct: number
  edgeBucketFloorLocks: Record<string, { floorBps: number; untilMs: number }>
  pendingWaveCheck: boolean
  pendingWaveSentMs: number
  pendingWaveTargetSpot: number
  pendingWavePreEquitySol: number
  pendingWavePings: number
  snipedWaves: number
  unsnipedWaves: number
  // Equity, budget & Wave 8 side-rig LVR capture tracking
  outstandingBaitLamports: string
  dailyBaitDate: string
  dailyBaitLamports: string
  totalBurnedAtoms: string
  sideRigSweptAtoms: string
  sideRigRecoupedAtoms: string
  sideRigBurnedAtoms: string
  totalArbWaves: number
  lastEquitySol: number
  equityHighWaterSol: number
}

function loadKeeperState(): KeeperState {
  const today = new Date().toISOString().slice(0, 10)
  const base: KeeperState = {
    lastExternalMoveMs: Date.now(),
    lastSqrtPrice: '0',
    lastNav: 1.0,
    lastBurnMs: 0,
    lastCollectMs: 0,
    lastMuletaMs: 0,
    lastRebalanceMs: 0,
    lastRepositionMs: 0,
    adaptiveEdgeBps: Number(process.env.MULETA_EDGE_BPS ?? '12'),
    dynamicEdgeFloorBps: 12,
    recoupMaxPct: Number(RECOUP_MAX_PCT),
    edgeBucketFloorLocks: {},
    pendingWaveCheck: false,
    pendingWaveSentMs: 0,
    pendingWaveTargetSpot: 0,
    pendingWavePreEquitySol: 0,
    pendingWavePings: 0,
    snipedWaves: 0,
    unsnipedWaves: 0,
    outstandingBaitLamports: '0',
    dailyBaitDate: today,
    dailyBaitLamports: '0',
    totalBurnedAtoms: '0',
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
  let lastGasRefillMs = 0
  let lastAutoDelegateMs = 0
  let lastDustRecoverMs = 0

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
    const maxDist = Math.max(MAX_INIT_TICK_ARRAY_DIST, 2 * 88 * ts)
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

  log(`=== 03_keeper_service v2.60 — WAVE 8.2 EPOCH-SAFE MATADOR + SELF-RECOVERY (${DRY_RUN ? 'DRY-RUN' : 'LIVE'}) ===`)
  log(`pool=${whirlpoolPk.toBase58()} | pos=${positionPk.toBase58()} | mint=${mint.toBase58()}`)
  log(
    `band=[${BAND_LOW_MULT}x,${BAND_HIGH_MULT}x] | idle=${MULETA_IDLE_MS / 1000}s | fastTick=${FAST_TICK_MS / 1000}s | ` +
      `adaptiveEdge=${ks.adaptiveEdgeBps}bps (dynFloor 9/10/12..${MULETA_MAX_EDGE_BPS}, unsniped=${MULETA_UNSNIPED_MS / 1000}s) | ` +
      `fee=${FEE_NORMAL / 100}bps (chase=${FEE_SURGE_CHASE / 100}/${FEE_SURGE_MID / 100}/${FEE_SURGE_HIGH / 100}) | ` +
      `recoup<=${RECOUP_MAX_PCT}% (orgBuy<=${ORGANIC_BUY_MAX_RECOUP_PCT}%, sideRig=${SIDE_RIG_USD_RECOUP_PCT}/${SIDE_RIG_LST_RECOUP_PCT}%) | autoDel>=${AUTO_DELEGATE_TRIGGER_SOL}SOL`,
  )

  function getLBucket(liquidity: bigint): 'high' | 'mid' | 'low' {
    if (liquidity >= 550_000_000_000n) return 'high'
    if (liquidity >= 320_000_000_000n) return 'mid'
    return 'low'
  }

  function dynamicMinEdgeBps(liquidity: bigint, now = Date.now()): number {
    const base =
      MULETA_MIN_EDGE_BPS_OVERRIDE !== null
        ? MULETA_MIN_EDGE_BPS_OVERRIDE
        : liquidity >= 550_000_000_000n
          ? 9
          : liquidity >= 320_000_000_000n
            ? 10
            : 12
    const bucket = getLBucket(liquidity)
    const lock = ks.edgeBucketFloorLocks?.[bucket]
    if (lock && lock.untilMs > now) {
      return Math.max(base, lock.floorBps)
    }
    return base
  }

  function computeEffectiveIdleMs(now: number): number {
    const dailySpent = BigInt(ks.dailyBaitLamports)
    const maxDaily = BigInt(Math.floor(MAX_DAILY_BAIT_SOL * LAMPORTS_PER_SOL))
    const nowDate = new Date(now)
    const utcSec = nowDate.getUTCHours() * 3600 + nowDate.getUTCMinutes() * 60 + nowDate.getUTCSeconds()
    const dayFrac = Math.max(0.05, utcSec / 86_400)
    const budgetFrac = maxDaily > 0n ? Number(dailySpent) / Number(maxDaily) : 0
    const paceMult = budgetFrac > 0.5 && budgetFrac > dayFrac ? Math.min(5.0, budgetFrac / dayFrac) : 1.0
    return Math.round(MULETA_IDLE_MS * paceMult)
  }

  function computeDesiredFee(spot: number, nav: number): number {
    const premiumPct = (spot / nav - 1) * 100
    if (ks.pendingWaveCheck && Date.now() - ks.pendingWaveSentMs < MULETA_UNSNIPED_MS) {
      return FEE_ARBER_INVITE
    }
    if (premiumPct >= 6.0) return FEE_SURGE_HIGH
    if (premiumPct >= 3.4) return FEE_SURGE_MID
    if (premiumPct >= 2.55) return FEE_SURGE_CHASE
    return FEE_NORMAL
  }

  let limitsEpoch = -1
  let currentStakeRent = 0
  let minimumIncreaseCost = 0n
  let reserveFloor = 0n
  const RESERVE_CUSHION_LAM = BigInt(Math.floor(RESERVE_CUSHION_SOL * LAMPORTS_PER_SOL))
  const REDEEM_CEILING_LAM = BigInt(Math.floor(REDEEM_CEILING_SOL * LAMPORTS_PER_SOL))

  function maxRedeemableTokens(
    reserveLamports: bigint,
    poolState: Awaited<ReturnType<typeof fetchStakePoolState>>,
  ): bigint {
    const available = reserveLamports > reserveFloor ? reserveLamports - reserveFloor : 0n
    // Operate smoothly across 0.025..1.95 SOL for continuous 2T+ L recycling, while auto-delegating
    // every surplus 1.00 SOL onto Holosol at >= 1.85 SOL (leaving >= 0.85 SOL liquid!).
    if (poolState.totalLamports <= 0n || available <= RESERVE_CUSHION_LAM || available >= REDEEM_CEILING_LAM) return 0n
    const redeemableLam = available - RESERVE_CUSHION_LAM
    return (redeemableLam * poolState.poolTokenSupply) / poolState.totalLamports
  }

  async function maybeAutoDelegateHolosol(
    poolState: Awaited<ReturnType<typeof fetchStakePoolState>>,
    validators: ReturnType<typeof parseValidatorListData>,
    reserveLamports: bigint,
  ): Promise<boolean> {
    if (ks.pendingWaveCheck && Date.now() - ks.pendingWaveSentMs < MULETA_UNSNIPED_MS) return false
    if (Date.now() - lastAutoDelegateMs < 120_000) return false
    if (!poolState.staker.equals(manager.publicKey) || validators.length === 0) return false
    const delegateLam = BigInt(Math.floor(AUTO_DELEGATE_AMOUNT_SOL * LAMPORTS_PER_SOL))
    const minRequiredLam = minimumIncreaseCost > 0n ? minimumIncreaseCost : 1_003_000_000n
    const available = reserveLamports > reserveFloor ? reserveLamports - reserveFloor : 0n
    if (available < delegateLam + BigInt(currentStakeRent)) return false
    if (delegateLam < minRequiredLam - BigInt(currentStakeRent)) return false
    const normalTriggerLam = BigInt(Math.floor(AUTO_DELEGATE_TRIGGER_SOL * LAMPORTS_PER_SOL))
    // Delegate +1.00 SOL -> Holosol once ReserveStake >= 1.85 SOL (leaving >= 0.85 SOL liquid for deep 2T+ L!)
    if (available < normalTriggerLam) return false

    const v = validators[0]
    const useAdditional = v.transientStakeLamports > 0n
    const transientSeed = useAdditional ? v.transientSeedSuffix : v.transientSeedSuffix + 1n
    log(
      `[auto-delegate] ReserveStake ${(Number(reserveLamports) / 1e9).toFixed(4)} SOL (avail=${(Number(available) / 1e9).toFixed(4)}) ` +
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
      sideRigVaultKinds?: Map<string, 'usd_sol' | 'lst'>
    },
  ): Promise<boolean> {
    const withheldInMint = snap ? snap.withheldInMint : (await fetchMintTransferFeeBps(conn, mint)).withheldInMint
    const mintWithheldEff = withheldInMint >= 100_000n ? withheldInMint : 0n
    const directList = (snap?.directWithheld ?? []).filter((d) => d.withheld >= 100_000n)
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
      const gpaCandidates = await findWithheldAccounts(conn, mint, 100_000n)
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

    // Take top 12 largest accounts for single-tx ~49k-CU atomic path (scales cleanly to 1,000+ holders!)
    const candidates = allCandidates.slice(0, 12)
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
      if (withheldInMint >= 100_000n) {
        atomicIxs.push(ixWithdrawWithheldFromMint({ mint, destination: toroAta, authority: manager.publicKey }))
      }

      const outstanding = BigInt(ks.outstandingBaitLamports)
      const maxByReserve = maxRedeemableTokens(reserveLamports, poolState)

      // Part A: Wave 8 Side-Rig LVR-First Recoup (60% USD/SOL, 35% low-IL LST -> 331 SOL/toroSOL; 40-65% BURNED to NAV!)
      let sideRigRecoupDesired = 0n
      let sideRigRecoupViaSol = 0n
      let sideRigBurnTokens = 0n
      if (sideRigSwept > 0n) {
        sideRigRecoupDesired =
          (sideUsdWithheld * SIDE_RIG_USD_RECOUP_PCT) / 100n + (sideLstWithheld * SIDE_RIG_LST_RECOUP_PCT) / 100n
        sideRigRecoupViaSol = sideRigRecoupDesired < maxByReserve ? sideRigRecoupDesired : maxByReserve
        sideRigBurnTokens = sideRigSwept > sideRigRecoupDesired ? sideRigSwept - sideRigRecoupDesired : 0n
      }

      // Part B: Core/Flagship Recoup (99% self-wave w/ >=10k-atom guaranteed monotonic burn; <=50% on pure organic buys when debt>0, 0%/100% burn when debt=0!)
      const coreSwept = sweptTotal > sideRigSwept ? sweptTotal - sideRigSwept : 0n
      const remAfterSide = maxByReserve > sideRigRecoupViaSol ? maxByReserve - sideRigRecoupViaSol : 0n
      let coreRecoupTokens = 0n
      let coreRecoupedSol = 0n
      let coreBurnTokens = coreSwept
      const coreRecoupPct = snap?.isPureOrganicBuy ? ORGANIC_BUY_MAX_RECOUP_PCT : RECOUP_MAX_PCT
      if (coreSwept > 100_000n && outstanding > 0n && poolState.totalLamports > 0n && coreRecoupPct > 0n) {
        const toroNeeded = (outstanding * poolState.poolTokenSupply) / poolState.totalLamports
        const minWaveBurn = coreSwept >= 20_000n ? 10_000n : 0n
        const rawMaxRecoup = (coreSwept * coreRecoupPct) / 100n
        const maxRecoup = coreSwept - rawMaxRecoup < minWaveBurn ? coreSwept - minWaveBurn : rawMaxRecoup
        const capped = toroNeeded < maxRecoup ? toroNeeded : maxRecoup
        const toRedeem = capped < remAfterSide ? capped : remAfterSide
        if (toRedeem > 100_000n) {
          coreRecoupTokens = toRedeem
          coreRecoupedSol = (toRedeem * poolState.totalLamports) / poolState.poolTokenSupply
          coreBurnTokens = coreSwept - toRedeem
        }
      }

      // Part C: Zero-extra-tx merge — fold excess idle wallet toroSOL redeem (>=0.02 toroSOL) right into this same ixWithdrawSol
      // (eliminates standalone rebalance:withdraw-idle-toro tx + L-starvation dips; yields to auto-delegate when ReserveStake >= trigger!).
      let idleRedeemTokens = 0n
      const autoDelTriggerLam = BigInt(Math.floor(AUTO_DELEGATE_TRIGGER_SOL * LAMPORTS_PER_SOL))
      const reserveAvailLam = reserveLamports > reserveFloor ? reserveLamports - reserveFloor : 0n
      const usedByRecoup = sideRigRecoupViaSol + coreRecoupTokens
      const remByReserve = maxByReserve > usedByRecoup ? maxByReserve - usedByRecoup : 0n
      if (
        !ks.pendingWaveCheck &&
        reserveAvailLam < autoDelTriggerLam &&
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
      const totalWithdrawTokens = sideRigRecoupViaSol + coreRecoupTokens + idleRedeemTokens
      const makePoolUpdateIxs = (): TransactionInstruction[] => [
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
      const totalBurnCandidate = sideRigBurnTokens + coreBurnTokens
      if (totalBurnCandidate >= 10_000n) {
        burnedAtoms = totalBurnCandidate
        atomicIxs.push(
          ixBurnChecked2022({ account: toroAta, mint, authority: manager.publicKey, amount: burnedAtoms }),
        )
      }
      if ((!preCrankBeforeWithdraw && (totalWithdrawTokens > 0n || force || needsEpochCrank)) || burnedAtoms > 0n) {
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
        const sideRigTag =
          sideRigSwept > 0n
            ? `+sideRig=${(Number(sideRigRecoupDesired) / 1e9).toFixed(5)}/${(Number(sideRigSwept) / 1e9).toFixed(5)}toro`
            : ''
        log(
          `[burn-loop] ATOMIC 1-TX: ${candidates.length} accts swept=${(Number(sweptTotal) / 1e9).toFixed(5)} | ` +
            `recoup=${(Number(coreRecoupedSol) / 1e9).toFixed(5)}SOL${sideRigTag}${idleRedeemTokens > 0n ? `+idle=${(Number(idleRedeemTokens) / 1e9).toFixed(4)}toro` : ''} | ` +
            `burn=${(Number(burnedAtoms) / 1e9).toFixed(5)} toroSOL` +
            `${snap?.isPureOrganicBuy ? ' [organic-buy]' : ''}` +
            `${shouldSnapFee ? ` | fee→${targetFee / 100}bps` : ''}`,
        )
        await simulateOrSendTx(conn, atomicIxs, manager, extraSigners, {
          cuLimit: 150_000,
          cuPriceMicroLamports: PRIO_FEE,
          dryRun: DRY_RUN,
          label: shouldSnapFee ? 'burn:atomic-sweep-recoup-burn-crank+fee' : 'burn:atomic-sweep-recoup-burn-crank',
        })
        if (!DRY_RUN) {
          if (coreRecoupedSol > 0n) {
            ks.outstandingBaitLamports = (outstanding > coreRecoupedSol ? outstanding - coreRecoupedSol : 0n).toString()
            const curDaily = BigInt(ks.dailyBaitLamports)
            ks.dailyBaitLamports = (curDaily > coreRecoupedSol ? curDaily - coreRecoupedSol : 0n).toString()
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
    for (let i = 0; i < candidates.length; i += 20) {
      const chunk = candidates.slice(i, i + 20)
      await simulateOrSendTx(
        conn,
        [ixWithdrawWithheldFromAccounts({ mint, destination: toroAta, authority: manager.publicKey, sources: chunk.map((c) => c.pubkey) })],
        manager,
        [],
        { cuLimit: 250_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: 'burn:sweep-chunk' },
      )
    }
    if (withheldInMint >= MIN_CLAIM_ATOMS) {
      await simulateOrSendTx(
        conn,
        [ixWithdrawWithheldFromMint({ mint, destination: toroAta, authority: manager.publicKey })],
        manager,
        [],
        { cuLimit: 100_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: 'burn:sweep-mint' },
      )
    }
    if (!DRY_RUN && sweptTotal > 100_000n) {
      await simulateOrSendTx(
        conn,
        [
          ixBurnChecked2022({ account: toroAta, mint, authority: manager.publicKey, amount: sweptTotal }),
          ixUpdateValidatorListBalance({ stakePool, validatorList: poolState.validatorList, reserveStake: poolState.reserveStake, validatorPairs: valPairs }),
          ixUpdateStakePoolBalance({ stakePool, validatorList: poolState.validatorList, reserveStake: poolState.reserveStake, managerFeeAccount: poolState.managerFeeAccount, poolMint: mint }),
          ixCleanupRemovedValidatorEntries({ stakePool, validatorList: poolState.validatorList }),
        ],
        manager,
        [],
        { cuLimit: 140_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: 'burn:chunk-burn-crank' },
      )
      ks.totalBurnedAtoms = (BigInt(ks.totalBurnedAtoms) + sweptTotal).toString()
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
    await simulateOrSendTx(conn, ixs, manager, signers, {
      cuLimit: redeemExcess > 0n ? 250_000 : 220_000,
      cuPriceMicroLamports: PRIO_FEE,
      dryRun: DRY_RUN,
      label: `collect:lp+proto(est=${(Number(estTotalOwed) / 1e9).toFixed(5)}${redeemExcess > 0n ? `+redeem=${(Number(redeemExcess) / 1e9).toFixed(3)}` : ''})`,
    })
    ks.lastCollectMs = Date.now()
    saveKeeperState(ks)
  }

  // ----------------------------------------------------------------- Collect USDC/toroSOL LP + 25% Protocol Rake
  async function maybeCollectUsdcFees(
    usdcWp: ReturnType<typeof parseWhirlpool>,
    usdcPos: ReturnType<typeof parsePosition>,
    solUsd: number,
    nav: number,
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
    await simulateOrSendTx(conn, ixs, manager, signers, {
      cuLimit: 220_000,
      cuPriceMicroLamports: PRIO_FEE,
      dryRun: DRY_RUN,
      label: `collect:usdc-pool(est=${estSolEq.toFixed(5)}SOL)`,
    })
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
  async function maybeSurfFee(wp: ReturnType<typeof parseWhirlpool>, nav: number) {
    const spot = spotSolPerToro(wp.sqrtPrice, solIsA)
    const premiumPct = (spot / nav - 1) * 100
    const desiredFee = computeDesiredFee(spot, nav)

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
    const isDustL = pos.liquidity < MIN_WAVE_LIQUIDITY
    const isBlownBand = bandWidth > MAX_POSITION_WIDTH_TICKS
    if (!isDustL && !isBlownBand) return false
    if (ks.pendingWaveCheck && Date.now() - ks.pendingWaveSentMs < MULETA_UNSNIPED_MS) return false
    if (Date.now() - lastDustRecoverMs < 20_000) return false

    const deployFloorLam = BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL))
    const solBal = snap.nativeNow
    const freeSol = solBal > deployFloorLam ? solBal - deployFloorLam : 0n
    const existing = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const exSol = solIsA ? existing.reqA : existing.reqB
    const exToro = solIsA ? existing.reqB : existing.reqA
    const totalSolAvail = ((exSol + snap.wsolWallet.spendable + freeSol) * 985n) / 1000n
    if (totalSolAvail < MIN_WAVE_SOL_BID) {
      log(
        `[recover] skip — L=${(Number(pos.liquidity) / 1e9).toFixed(2)}B width=${bandWidth} ticks, ` +
          `totalSolAvail=${(Number(totalSolAvail) / 1e9).toFixed(4)} < ${(Number(MIN_WAVE_SOL_BID) / 1e9).toFixed(4)} SOL ` +
          `(native=${(Number(solBal) / 1e9).toFixed(4)}, floor=${SOL_DEPLOY_FLOOR})`,
      )
      return false
    }

    // Tight in-range recovery band strictly inside already-initialized tick arrays near spot (0 rent!)
    let effLower: number
    let effUpper: number
    if (solIsA) {
      effUpper = alignTickCeil(priceToTickIndex(1.0 / (nav * BAND_LOW_MULT), 9, 9), tickSpacing)
      const minUpper = alignTickCeil(wp.tickCurrentIndex + tickSpacing, tickSpacing)
      if (effUpper < minUpper) effUpper = minUpper
      effLower = alignTickFloor(wp.tickCurrentIndex - tickSpacing * 40, tickSpacing)
    } else {
      effLower = alignTickFloor(priceToTickIndex(nav * BAND_LOW_MULT, 9, 9), tickSpacing)
      const maxLower = alignTickFloor(wp.tickCurrentIndex - tickSpacing, tickSpacing)
      if (effLower > maxLower) effLower = maxLower
      effUpper = alignTickCeil(wp.tickCurrentIndex + tickSpacing * 40, tickSpacing)
    }

    const maxWalletToro = snap.toroWallet.spendable > 20_000_000n ? snap.toroWallet.spendable - 20_000_000n : 0n
    const availToro = exToro + (maxWalletToro * BigInt(10_000 - t22Bps - 50)) / 10_000n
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
          `(band=[${effLower},${effUpper}], availSol=${(Number(totalSolAvail) / 1e9).toFixed(4)})`,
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
    const pLow = solIsA ? 1.0 / (nav * BAND_HIGH_MULT) : nav * BAND_LOW_MULT
    const pHigh = solIsA ? 1.0 / (nav * BAND_LOW_MULT) : nav * BAND_HIGH_MULT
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

    log(`[reposition] spot=${spot.toFixed(5)} nav=${nav.toFixed(5)} [${pos.tickLowerIndex},${pos.tickUpperIndex}] → [${effLower},${effUpper}]`)

    const existing = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const solBal = snap.nativeNow
    const resLam = BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL))
    const freeSol = solBal > resLam ? solBal - resLam : 0n
    const wsolState = snap.wsolWallet
    const toroState = snap.toroWallet

    const availA = existing.reqA + (solIsA ? wsolState.spendable + freeSol : (toroState.spendable * 975n) / 1000n)
    const availB = existing.reqB + (solIsA ? (toroState.spendable * 975n) / 1000n : wsolState.spendable + freeSol)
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
          `[rebalance] GAS-TANK REFILL FROM LP (0% loss!): nativeSOL=${(Number(nativeNow) / 1e9).toFixed(4)} < ${MIN_SOL_RESERVE} → ` +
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
          // Guard sqrtB > wp.sqrtPrice so massive whale-sell out-of-range cleanly skips boost & lets reposition re-anchor!
          const solForBoost = newAmts.reqA + totalIdleSol + (redeemedSol * 985n) / 1000n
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
          const netRedeemedSol = (redeemedSol * 995n) / 1000n
          const canBoost =
            sqrtB > wp.sqrtPrice &&
            boostTickLow > newTickLow &&
            boost.liquidity > (newL * 105n) / 100n &&
            wrapMore > 0n &&
            wrapMore <= freeNative + netRedeemedSol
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

    // ONLY mint fresh toroSOL via SP12tWFx when organic buyers ACTUALLY drained our LP ask (lpToro < 1.10)
    // AND we have large idle SOL (> 1.80 SOL) — ZERO ping-pong!
    if (orcaRebalReady && totalIdleSol > 1_800_000_000n && lpToro + toroWallet.spendable < 1_100_000_000n) {
      // Mint ONLY enough SOL to restore ~1.8 toroSOL total ask, leaving the rest as SOL bid!
      const needToroSol = BigInt(Math.floor((1.8 - Number(lpToro + toroWallet.spendable) / 1e9) * poolState.navSolPerToken * 1e9))
      const mintSol = needToroSol < totalIdleSol / 2n ? needToroSol : totalIdleSol / 2n
      if (mintSol >= 300_000_000n) {
        log(
          `[rebalance] organic buys drained ask (lpToro=${(Number(lpToro) / 1e9).toFixed(2)}) — ` +
            `minting ${(Number(mintSol) / 1e9).toFixed(3)} SOL via net-0% SP12tWFx + topping up CLMM!`,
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

        // Immediately top up CLMM in-place
        if (!DRY_RUN) {
          const [wp2Acc, pos2Acc] = await conn.getMultipleAccountsInfo([whirlpoolPk, positionPk], 'confirmed')
          if (wp2Acc && pos2Acc) {
            const wp2 = parseWhirlpool(wp2Acc.data)
            const pos2 = parsePosition(pos2Acc.data)
            const nat2 = BigInt(await conn.getBalance(manager.publicKey, 'confirmed'))
            const addSol = nat2 > resLam + 50_000_000n ? nat2 - resLam - 50_000_000n : 0n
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
    const effectiveIdleMs = computeEffectiveIdleMs(now)

    // Check if previous wave went unsniped for > 45s → +2bp widen + 30m L-bucket floor lock + quick retry!
    // Never widen edge or lock bucket when position L < MIN_WAVE_LIQUIDITY (dust/broken band).
    if (ks.pendingWaveCheck && now - ks.pendingWaveSentMs >= MULETA_UNSNIPED_MS) {
      if (pos.liquidity < MIN_WAVE_LIQUIDITY) {
        log(
          `[self-tune] ignoring unsniped wave while L=${(Number(pos.liquidity) / 1e9).toFixed(2)}B < ${(Number(MIN_WAVE_LIQUIDITY) / 1e9).toFixed(0)}B (no edge widen/lock)`,
        )
      } else if (spot >= ks.pendingWaveTargetSpot * 0.9996) {
        ks.unsnipedWaves += 1
        const bucket = getLBucket(pos.liquidity)
        const curEffEdge = Math.max(ks.adaptiveEdgeBps, dynamicMinEdgeBps(pos.liquidity, now))
        const nextEdge = Math.min(MULETA_MAX_EDGE_BPS, curEffEdge + 2)
        ks.edgeBucketFloorLocks = {
          ...(ks.edgeBucketFloorLocks ?? {}),
          [bucket]: { floorBps: nextEdge, untilMs: now + EDGE_BUCKET_LOCK_MS },
        }
        log(
          `[self-tune] wave unsniped after ${Math.round(MULETA_UNSNIPED_MS / 1000)}s → widening edge ${curEffEdge} → ${nextEdge}bps ` +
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
    const edgeBps = Math.max(ks.adaptiveEdgeBps, dynFloor)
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
    if (parkL <= 0n) return false

    // Precompute deterministic post-walk anchor ticks at sqrtPriceLimit (0ms empty-book gap — ALL IN 1 ATOMIC TX!)
    let anchorLow: number
    let anchorHigh: number
    const deployFloorLam = BigInt(Math.floor(SOL_DEPLOY_FLOOR * LAMPORTS_PER_SOL))
    const freeSol = solBal > deployFloorLam ? solBal - deployFloorLam : 0n
    const wsolBal = snap.wsolWallet.spendable
    const exSol = solIsA ? existing.reqA : existing.reqB
    const totalSolAvail = ((exSol + wsolBal + freeSol) * 995n) / 1000n
    if (totalSolAvail < MIN_WAVE_SOL_BID) {
      log(
        `[muleta] skip — totalSolAvail ${(Number(totalSolAvail) / 1e9).toFixed(4)} < ${(Number(MIN_WAVE_SOL_BID) / 1e9).toFixed(4)} SOL ` +
          `(lpSOL=${(Number(exSol) / 1e9).toFixed(4)}, native=${(Number(solBal) / 1e9).toFixed(4)}, floor=${SOL_DEPLOY_FLOOR})`,
      )
      return false
    }

    if (solIsA) {
      anchorHigh = alignTickCeil(priceToTickIndex(1.0 / (nav * BAND_LOW_MULT), 9, 9), tickSpacing)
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
      // Tight-ask cap: 4..11 ticks above walk (becomes 16..23 ticks after 12bp bot snipe!) so post-boost ask
      // NEVER bottlenecks L down by -35% or strands >1 SOL idle in wallet!
      const askCapTick = alignTickFloor(exactTargetTick - 4, tickSpacing)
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
      const topSpot = Math.max(nav * BAND_HIGH_MULT, targetSpot * 1.008)
      anchorLow = alignTickFloor(priceToTickIndex(nav * BAND_LOW_MULT, 9, 9), tickSpacing)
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
      log(
        `[muleta] skip — ancL=${(Number(ancL) / 1e9).toFixed(2)}B < ${(Number(MIN_WAVE_LIQUIDITY) / 1e9).toFixed(0)}B ` +
          `(band=[${anchorLow},${anchorHigh}], availSol=${(Number(totalSolAvail) / 1e9).toFixed(4)})`,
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
    const trigTick = sqrtPriceLimit < tickIndexToSqrtPriceX64(exactTargetTick) ? exactTargetTick - 1 : exactTargetTick
    const trigTa0Start = getStartTickIndex(trigTick, tickSpacing, 0)
    const trigTa1Start = getStartTickIndex(trigTick, tickSpacing, -1)
    const trigTa2Start = getStartTickIndex(trigTick, tickSpacing, -2)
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
        ...(solIsA ? [trigTa0Start, trigTa1Start, trigTa2Start] : []),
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
    const needsFeeReset = wp.feeRate !== FEE_ARBER_INVITE
    await simulateOrSendTx(
      conn,
      [
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
        ...(needWrap > 0n
          ? [
              SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: needWrap }),
              createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
            ]
          : []),
        ...(needsFeeReset
          ? [ixSetFeeRate({ config: orcaConfig, whirlpool: whirlpoolPk, feeAuthority: orcaAuth.publicKey, feeRate: FEE_ARBER_INVITE })]
          : []),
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
          newTickArrayLower: deriveTickArrayPda(whirlpoolPk, pkLowSt),
          newTickArrayUpper: deriveTickArrayPda(whirlpoolPk, pkHighSt),
          newTickLowerIndex: parkLow,
          newTickUpperIndex: parkHigh,
          newLiquidityAmount: parkL,
          existingRangeTokenMinA: 0n,
          existingRangeTokenMinB: 0n,
          newRangeTokenMaxA: maxWithFee(parkReqA, !solIsA),
          newRangeTokenMaxB: maxWithFee(parkReqB, solIsA),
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
          tickArray0: deriveTickArrayPda(whirlpoolPk, ta0Start),
          tickArray1: deriveTickArrayPda(whirlpoolPk, ta1Start),
          tickArray2: deriveTickArrayPda(whirlpoolPk, ta2Start),
          oracle: deriveOraclePda(whirlpoolPk),
          amount: 10_000_000n,
          otherAmountThreshold: 0n,
          sqrtPriceLimit,
          amountSpecifiedIsInput: true,
          aToB,
        }),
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
        }),
        ...(solIsA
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
          : []),
        // Recover 100% of our own T22 withholding (vault-delta rounding + 0.00005 SOL trigger) → 0.00000 SOL T22 self-burn!
        ixWithdrawWithheldFromAccounts({
          mint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [toroAta],
        }),
        createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
      ],
      manager,
      needsFeeReset ? [orcaAuth] : [],
      { cuLimit: 280_000, cuPriceMicroLamports: PRIO_FEE, dryRun: DRY_RUN, label: `muleta:1tx-walk+anchor[${anchorLow},${anchorHigh}]` },
    )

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

  // Optional Kingmaker side-pool LP equity tracker (0 extra RPCs — batched into main getMultipleAccountsInfo!)
  let kingmakerRigsMtimeMs = -1
  let kingmakerRigRefs: { label: string; whirlpool: PublicKey; position: PublicKey }[] = []
  function refreshKingmakerRigRefs(): { label: string; whirlpool: PublicKey; position: PublicKey }[] {
    try {
      if (!fs.existsSync(KINGMAKER_RIGS_FILE)) {
        if (kingmakerRigRefs.length > 0) kingmakerRigRefs = []
        kingmakerRigsMtimeMs = -1
        return kingmakerRigRefs
      }
      const stat = fs.statSync(KINGMAKER_RIGS_FILE)
      if (stat.mtimeMs === kingmakerRigsMtimeMs) return kingmakerRigRefs
      const parsed = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as Record<string, unknown>
      const rawEntries: unknown[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.rigs)
          ? parsed.rigs
          : parsed.rigs && typeof parsed.rigs === 'object'
            ? Object.values(parsed.rigs as Record<string, unknown>)
            : Object.values(parsed)
      const excludedPositions = new Set<string>([
        positionPk.toBase58(),
        ...(usdcPositionPk ? [usdcPositionPk.toBase58()] : []),
      ])
      const next: { label: string; whirlpool: PublicKey; position: PublicKey }[] = []
      const seenPos = new Set<string>()
      for (const item of rawEntries) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const wpStr = (rec.whirlpool ?? rec.pool ?? rec.poolAddress) as string | undefined
        const posStr = (rec.position ?? rec.positionAddress ?? rec.positionPda) as string | undefined
        if (typeof wpStr !== 'string' || typeof posStr !== 'string') continue
        if (excludedPositions.has(posStr) || seenPos.has(posStr)) continue
        try {
          next.push({
            label: String(rec.id ?? rec.name ?? rec.label ?? wpStr.slice(0, 8)),
            whirlpool: new PublicKey(wpStr),
            position: new PublicKey(posStr),
          })
          seenPos.add(posStr)
          if (next.length >= 12) break
        } catch {
          /* skip invalid pubkey */
        }
      }
      kingmakerRigsMtimeMs = stat.mtimeMs
      kingmakerRigRefs = next
      if (next.length > 0) {
        log(`[kingmaker-equity] tracking ${next.length} side-pool LP positions in 331 equity (${next.map((r) => r.label).join(', ')})`)
      }
    } catch {
      /* ignore transient/partial write */
    }
    return kingmakerRigRefs
  }

  // Wave 8: On-chain Kingmaker side-rig toroSOL vault resolver (reads tokenVaultA/B directly from on-chain whirlpools → 0 hardcode bugs, 0 extra per-tick RPCs!)
  const rigVaultCache = new Map<string, { toroVault: PublicKey; kind: 'usd_sol' | 'lst'; label: string }>()
  async function ensureSideRigVaultsResolved(
    rigs: { label: string; whirlpool: PublicKey; position: PublicKey }[],
  ): Promise<{ toroVault: PublicKey; kind: 'usd_sol' | 'lst'; label: string }[]> {
    const missing = rigs.filter((r) => !rigVaultCache.has(r.whirlpool.toBase58()))
    if (missing.length > 0) {
      const wpAccs = await conn.getMultipleAccountsInfo(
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
          if (!isMintA && !isMintB) continue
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
        `[side-rig-vaults] resolved ${resolved.length}/${rigs.length} on-chain toroSOL vaults ` +
          `(${usdCount} usd/sol @ ${SIDE_RIG_USD_RECOUP_PCT}% LVR recoup, ${lstCount} lst @ ${SIDE_RIG_LST_RECOUP_PCT}% LVR recoup): ` +
          resolved.map((v) => `${v.label}:${v.toroVault.toBase58().slice(0, 6)}(${v.kind})`).join(', '),
      )
    }
    return rigs
      .map((r) => rigVaultCache.get(r.whirlpool.toBase58()))
      .filter((v): v is { toroVault: PublicKey; kind: 'usd_sol' | 'lst'; label: string } => Boolean(v))
  }

  function tokenAtomsToSol(tokenMint: PublicKey, atoms: bigint, navSolPerToken: number, solUsdPrice: number): number {
    if (atoms <= 0n) return 0
    if (tokenMint.equals(WSOL_MINT)) return Number(atoms) / 1e9
    if (tokenMint.equals(mint)) return (Number(atoms) / 1e9) * navSolPerToken
    if (tokenMint.equals(USDC_MINT)) return solUsdPrice > 0 ? Number(atoms) / 1e6 / solUsdPrice : 0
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
      const [accs, { epoch: curEpoch }] = await Promise.all([
        conn.getMultipleAccountsInfo(batchKeys, 'confirmed'),
        conn.getEpochInfo('confirmed'),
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
              tokenAtomsToSol(rWp.tokenMintA, rAmts.reqA + rPos.feeOwedA, poolState.navSolPerToken, solUsd) +
              tokenAtomsToSol(rWp.tokenMintB, rAmts.reqB + rPos.feeOwedB, poolState.navSolPerToken, solUsd)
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
      // Auto-rebase highWater on owner wallet outflows (e.g. Kingmaker rig init/seeding or Titan swaps with ZERO pool trade)
      // so manual wallet usage / multi-tx rig deploys NEVER stall Muleta, while real trade/exploit drawdowns still trip the guard!
      if (!priceMoved && !usdcPriceMoved && !ks.pendingWaveCheck && prevEquitySol > 0 && prevEquitySol - equitySol > 0.025) {
        const drop = prevEquitySol - equitySol
        const oldHw = ks.equityHighWaterSol
        ks.equityHighWaterSol = Math.max(equitySol, oldHw - drop)
        log(
          `[guard] owner wallet outflow (-${drop.toFixed(4)} SOL, zero pool move) — rebasing highWater ${oldHw.toFixed(4)} → ${ks.equityHighWaterSol.toFixed(4)} SOL`,
        )
      }
      if (equitySol > ks.equityHighWaterSol) ks.equityHighWaterSol = equitySol

      const curDynEdgeFloor = dynamicMinEdgeBps(pos.liquidity)
      ks.dynamicEdgeFloorBps = curDynEdgeFloor
      ks.recoupMaxPct = Number(RECOUP_MAX_PCT)

      let handledWaveSnipe = false
      if (priceMoved) {
        const prevSpot = spotSolPerToro(BigInt(ks.lastSqrtPrice), solIsA)
        const moveBps = prevSpot > 0 ? Math.abs(spot / prevSpot - 1) * 10_000 : 0

        // Self-tune adaptiveEdgeBps (L-aware damped controller!) & log ACTUAL realised wave cost when pending wave gets sniped!
        if (ks.pendingWaveCheck && spot < ks.pendingWaveTargetSpot * 0.9996) {
          handledWaveSnipe = true
          const fillSec = (Date.now() - ks.pendingWaveSentMs) / 1000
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
                `(will recoup <=${RECOUP_MAX_PCT}% of sweep, burn >=${100n - RECOUP_MAX_PCT}%!)`,
            )
          }
          if (fillSec <= 15 && ks.adaptiveEdgeBps > curDynEdgeFloor) {
            const nextEdge = Math.max(curDynEdgeFloor, ks.adaptiveEdgeBps - 1)
            log(`[self-tune] wave sniped in ${fillSec.toFixed(0)}s! Tightening edge ${ks.adaptiveEdgeBps} → ${nextEdge}bps (floor=${curDynEdgeFloor}bp)`)
            ks.adaptiveEdgeBps = nextEdge
          } else {
            log(`[self-tune] wave sniped in ${fillSec.toFixed(0)}s (holding edge=${Math.max(ks.adaptiveEdgeBps, curDynEdgeFloor)}bps, floor=${curDynEdgeFloor}bp)`)
          }
        } else if (spot < prevSpot && prevEquitySol > equitySol + 0.0005) {
          // External SELL into our above-NAV bid wall: log pre-sweep equity drop into outstandingBaitLamports
          // (NOT dailyBaitLamports!) so burn-loop recoups <=RECOUP_MAX_PCT of the seller's 2% T22 tax back to 331
          // while still burning to lift NAV!
          const sellDropSol = prevEquitySol - equitySol
          if (sellDropSol < 0.25) {
            const dropLam = BigInt(Math.floor(sellDropSol * LAMPORTS_PER_SOL))
            ks.outstandingBaitLamports = (BigInt(ks.outstandingBaitLamports) + dropLam).toString()
            log(
              `[guard] external sell bid-wall protection: logged ${sellDropSol.toFixed(5)} SOL pre-sweep drop ` +
                `(recouping <=${RECOUP_MAX_PCT}% of seller T22 tax, burning >=${100n - RECOUP_MAX_PCT}%!)`,
            )
          }
        }

        if (handledWaveSnipe) {
          log(`[watch] WAVE SNIPED! spot=${spot.toFixed(6)} (${moveBps.toFixed(1)}bps) nav=${poolState.navSolPerToken.toFixed(6)}`)
          ks.lastExternalMoveMs = Date.now()
        } else if (spot < prevSpot && moveBps >= 3.0) {
          // V-shaped rebound: after ANY >=3bp external sell drops spot below arbLine, walk back UP quickly
          const reboundWaitMs = Math.min(20_000, MULETA_IDLE_MS)
          const reboundAnchor = Date.now() - MULETA_IDLE_MS + reboundWaitMs
          log(`[watch] EXTERNAL SELL! spot=${spot.toFixed(6)} (-${moveBps.toFixed(1)}bps) nav=${poolState.navSolPerToken.toFixed(6)} → V-rebound in <=${Math.round(reboundWaitMs / 1000)}s`)
          ks.lastExternalMoveMs = Math.min(ks.lastExternalMoveMs, reboundAnchor)
          ks.lastMuletaMs = Math.min(ks.lastMuletaMs, reboundAnchor)
        } else if (moveBps >= DUST_MOVE_FILTER_BPS) {
          log(`[watch] EXTERNAL TRADE! spot=${spot.toFixed(6)} (${moveBps.toFixed(1)}bps) nav=${poolState.navSolPerToken.toFixed(6)}`)
          ks.lastExternalMoveMs = Date.now()
        } else {
          log(`[watch] dust trade (${moveBps.toFixed(1)}bps) — sweeping burn, not stalling walk`)
        }
      }
      ks.lastSqrtPrice = sqrtStr
      saveKeeperState(ks)

      const thresholds = computeArbThresholds({
        nav: poolState.navSolPerToken,
        t22Bps,
        orcaFeeHundredthsBp: wp.feeRate,
        solDepFee: poolState.solDepositFee,
        solWdFee: poolState.solWithdrawalFee,
      })

      const effEdgeLog = Math.max(ks.adaptiveEdgeBps, curDynEdgeFloor)
      log(
        `[tick] spot=${spot.toFixed(5)} nav=${poolState.navSolPerToken.toFixed(5)} (${((spot / poolState.navSolPerToken - 1) * 100).toFixed(2)}%) ` +
          `tvl=${(Number(poolState.totalLamports) / 1e9).toFixed(2)} L=${(Number(pos.liquidity) / 1e9).toFixed(0)}B ` +
          `eq=${equitySol.toFixed(3)}SOL edge=${effEdgeLog}bp(fl=${curDynEdgeFloor}) fee=${(wp.feeRate / 10_000).toFixed(2)}% ` +
          `ticks=[${pos.tickLowerIndex}..${wp.tickCurrentIndex}..${pos.tickUpperIndex}] arb=[${thresholds.burnArbBreakEven.toFixed(4)},${thresholds.mintArbBreakEven.toFixed(4)}]`,
      )

      // 0. Instant epoch-rollover crank (curEpoch + validator list + reserve + ALL 8 vault withholdings fetched in 1 batch!)
      const desiredFee = computeDesiredFee(spot, poolState.navSolPerToken)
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
          log(`[side-rig-vault] ${rv.label} (${rv.kind}) withheld=${(Number(w) / 1e9).toFixed(5)} toroSOL → instant LVR-first sweep!`)
        }
      }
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
        sideRigVaultKinds,
      }
      const walletSnap = { nativeNow: nativeLamports, wsolWallet: wsolSnap, toroWallet: toroSnap, reserveLamports }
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
      await maybeSurfFee(wp, poolState.navSolPerToken)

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
      if (await maybeWaveMuleta(wp, pos, poolState.navSolPerToken, t22Bps, poolState, equitySol, walletSnap)) {
        await sleep(2500)
        continue
      }

      // 6. Collect LP + 25% protocol rake + auto-redeem excess idle toroSOL every COLLECT_TICK_MS (outside snipe window!)
      if (!ks.pendingWaveCheck && Date.now() - ks.lastCollectMs >= COLLECT_TICK_MS) {
        await runCollectFees(wp, pos, poolState, toroSnap.spendable, reserveLamports)
        if (usdcWp && usdcPos) {
          await maybeCollectUsdcFees(usdcWp, usdcPos, solUsd, poolState.navSolPerToken)
        }
      }

      // 6b. Config-wide protocol-fee sweep across all our WhirlpoolsConfigs (opt-in, detached, outside snipe window)
      if (!ks.pendingWaveCheck) maybeSpawnFeeSweep()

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
    let sleepMs = ks.pendingWaveCheck ? 3_000 : FAST_TICK_MS
    if (!ks.pendingWaveCheck && MULETA_ENABLED) {
      const nowLoop = Date.now()
      const effIdle = computeEffectiveIdleMs(nowLoop)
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
