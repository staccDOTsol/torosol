#!/usr/bin/env bun
/**
 * 30_dropin_factory.ts — Self-Funding Drop-In Pool & 72h Rent-Recycling Factory
 *
 * Implements the autonomous 3-stage drop-in Orca Whirlpool lifecycle across Stacc's
 * 12Nqk2jy empire (shared config sLWvboLY, 25% protocol fee rake, reusing live FeeTier ts=64):
 *
 *   1. `--plan [--from-playbook state/creative_dropin_arb_playbook.json] [--candidates <mint,...>]`
 *      Scores candidate drop-in pairs (`Shid/toroSOL`, `Shid/USDC`, `ShidA/ShidB`):
 *        - Live on-chain detection of dormant `12N` pools (`$0.00` sunk rent reactivation!)
 *          vs brand-new `12N` Whirlpool (`~0.0112 SOL` sunk rent reusing `FeeTier ts=64`)
 *        - Live Mint & Token-2022 TLV inspection (`0` closed TransferHooks, `0` freezeAuthority,
 *          `0` NonTransferable, T22 transfer fee check)
 *        - Live Jupiter 2-way HTTP `200` route verification
 *        - Live DexScreener 24h filter (`>= $500/24h` vol OR `>= 30 txs/24h`)
 *        - Self-funding ring-fence (`DropInBudget = 20%` of realized net empire profits)
 *          and hard operator floor (`331n >= 0.30 SOL`, NEVER touches Holosol!)
 *
 *   2. `--deploy --mint <MINT> --quote <toroSOL|USDC|MINTB> [--seed-sol 0.05]`
 *      Builds the minimal-rent deployment (`initializePoolV2` if new + `initializeDynamicTickArray`
 *      + tight `TVL/W` `openPositionWithTokenExtensions` + `increaseLiquidityV2` using `12N`
 *      config `sLWvboLY`, `25%` proto rake), simulates every tx with `sigVerify: true`, and
 *      on LIVE execution hot-appends the rig to `state/graph_bridge_rigs.json` (plus
 *      `state/dropin_factory_ledger.json`) so `Keeper v2.64` + `Fleet v2.68` pick it up
 *      automatically with `0` daemon restarts!
 *
 *   3. `--prune [--max-age-hours 72] [--min-yield-sol 0.0015]`
 *      Evaluates every factory-managed open position older than `max-age-hours`:
 *        - Computes `realizedYieldSol` (live LP fees + 25% protocol fees + attributed T22 burn)
 *        - If below `min-yield-sol`, builds the atomic rent-reclaim sequence:
 *            TX A: `updateFeesAndRewards + collectFeesV2 + collectProtocolFeesV2
 *                   + decreaseLiquidityV2(100%) + closePositionWithTokenExtensions`
 *                   (+ T22 withheld recovery / WSOL unwrap) -> reclaims `~+0.00495 SOL` rent!
 *            TX B: Jupiter `/swap-instructions` counter-token -> SOL (`wrapAndUnwrapSol: true`)
 *                   + `closeAccount(counterATA)` in one atomic v0 tx -> reclaims `~+0.0015 SOL` rent!
 *        - Simulates EVERY tx with `sigVerify: true`, and on LIVE execution removes the pruned
 *          rig from `state/graph_bridge_rigs.json` (0 daemon restarts) and updates the ledger.
 *
 * Hard Fail-Closed Guardrails:
 *   - Default is strictly `DRY_RUN=1` (read-only simulation, zero broadcasts, zero state mutation).
 *   - Live broadcast requires BOTH `DRY_RUN=0` AND `--execute` (and NO `--dry-run` / `--plan`).
 *   - Signs ONLY with `331n` (`feePayer`) and `12Nqk2jy` (Orca config authority); NEVER reads
 *     vault files or logs secrets.
 *   - NEVER touches Holosol stake-pool SOL, Flagship `3m5V1Ufe`/`88MWfACM`, or any of the 8 core
 *     Kingmaker rigs in `state/kingmaker_rigs.json`.
 *   - Enforces `331n >= 0.30 SOL` pre- and post-tx and `DropInBudget = 20%` of realized net profits.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/30_dropin_factory.ts --plan --from-playbook state/creative_dropin_arb_playbook.json
 *   DRY_RUN=1 bun run src/30_dropin_factory.ts --deploy --mint <MINT> --quote toroSOL --seed-sol 0.05
 *   DRY_RUN=1 bun run src/30_dropin_factory.ts --prune --max-age-hours 72 --min-yield-sol 0.0015
 *   DRY_RUN=0 bun run src/30_dropin_factory.ts --deploy --mint <MINT> --quote toroSOL --seed-sol 0.04 --execute
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Signer,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
} from '@solana/spl-token'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
  ORCA_WHIRLPOOL_PROGRAM,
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
  ixDepositSol,
  ixWithdrawWithheldFromAccounts,
} from './sanctum'
import {
  accruePendingProceedsSplit,
  buildAtomicProceedsSplitIx,
  PROCEEDS_SPLIT_BPS,
  PROCEEDS_SPLIT_RECIPIENT,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  recordAtomicProceedsSplit,
} from './lib_proceeds_split'
import {
  confirmByPolling,
  createConnection,
  getTokenBalanceAndWithheld,
  log,
  parseTokenBalanceAndWithheld,
  sleep,
} from './tx'
import {
  alignTickCeil,
  alignTickFloor,
  computeAmountsForLiquidity,
  computeLiquidityForAmounts,
  deriveAta,
  deriveFeeTierPda,
  deriveOraclePda,
  derivePositionPda,
  deriveTickArrayPda,
  deriveWhirlpoolPda,
  DISC,
  getStartTickIndex,
  ixCollectFeesV2,
  ixCollectProtocolFeesV2,
  ixDecreaseLiquidityV2,
  ixIncreaseLiquidityV2,
  ixInitializeDynamicTickArray,
  ixInitializeFeeTier,
  ixInitializePoolV2,
  ixOpenPositionWithTokenExtensions,
  ixRepositionLiquidityV2,
  ixSetFeeRate,
  ixSetProtocolFeeRate,
  ixSwapV2,
  ixUpdateFeesAndRewards,
  orderMints,
  ParsedWhirlpool,
  parsePosition,
  parseWhirlpool,
  priceToSqrtPriceX64,
  priceToTickIndex,
  sqrtPriceX64ToPrice,
} from './whirlpool'

// ------------------------------------------------------------------- constants & files
export const GRAPH_BRIDGE_RIGS_FILE = path.join(STATE_DIR, 'graph_bridge_rigs.json')
export const FACTORY_LEDGER_FILE = path.join(STATE_DIR, 'dropin_factory_ledger.json')
export const DEFAULT_PLAYBOOK_FILE = path.join(STATE_DIR, 'creative_dropin_arb_playbook.json')
export const DEFAULT_EMPIRE_SCAN_FILE = path.join(STATE_DIR, 'empire_3000key_lp_scan.json')
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const LIVE_FLEET_SCAN_FILE = path.join(STATE_DIR, 'live_fleet_scan.json')
const FLEET_TO_FLOOR_STATE_FILE = path.join(STATE_DIR, 'fleet_to_floor_state.json')
const EMPIRE_HARVESTER_STATE_FILE = path.join(STATE_DIR, 'empire_fee_harvester_v1_state.json')

const DEFAULT_BRIDGE_CONFIG = new PublicKey('sLWvboLYSsJi2uEKfwT6GcCdb5aGJZEv4qKfZgE9eW9')
const PROTECTED_FLAGSHIP_POOL = new PublicKey('3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up')
const PROTECTED_FLAGSHIP_POS = new PublicKey('88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB')

const USDT_MINT = new PublicKey('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB')
const JITOSOL_MINT = new PublicKey('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn')
const MSOL_MINT = new PublicKey('mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So')
const INF_MINT = new PublicKey('5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm')

const HARD_MIN_POST_TX_SOL = 0.30 // Strict #438 floor: NEVER dip 331n < 0.30 SOL!
const DROPIN_BUDGET_PCT = 0.20 // Self-funding ring-fence: 20% of realized net profits
const DEFAULT_SEED_SOL = 0.05
const DEFAULT_TICK_SPACING = 64 // Reuses live FeeTier AwQyu1Si on sLWvboLY (0 FeeTier rent)
const DEFAULT_FEE_BPS = 30 // 30bp (feeRate = 3000)
const DEFAULT_PROTO_FEE_RATE = 2500 // 25% protocol fee rake to 12Nqk2jy
const DEFAULT_MAX_AGE_HOURS = 72
const DEFAULT_MIN_YIELD_SOL = 0.0015
const MIN_VOL_24H_USD = 500
const MIN_TX_24H = 30
const TORO_KEEP_CUSHION_ATOMS = 15_000_000n // Preserve >= 0.015 toroSOL for Keeper v2.64
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.DROPIN_PRIO_FEE ?? '10000')
const JITO_TIP_AND_FEE_USD = 0.005 // Pi_0 in TVL/W overshoot law

// Persistent 331n ATAs that MUST NEVER be closed during --prune (used continuously by Keeper/Fleet)
const PERSISTENT_KEEP_MINTS = new Set<string>([
  WSOL_MINT.toBase58(),
  USDC_MINT.toBase58(),
  USDT_MINT.toBase58(),
  JITOSOL_MINT.toBase58(),
  MSOL_MINT.toBase58(),
  INF_MINT.toBase58(),
])

// ------------------------------------------------------------------- types
export type FactoryMode = 'plan' | 'deploy' | 'prune' | 'deepen'

export interface DeepenTarget {
  pool: string
  addSol: number
  label?: string
}

export interface CliConfig {
  mode: FactoryMode
  execute: boolean
  explicitExecute: boolean
  explicitDryRun: boolean
  envDryRun: string | undefined
  fromPlaybook: string | null
  candidates: string[]
  quotes: string[]
  mint: string | null
  quote: string | null
  seedSol: number
  bandPct: number | null
  feeBps: number
  tickSpacing: number
  maxAgeHours: number
  minYieldSol: number
  maxCandidates: number
  includeGraphBridges: boolean
  targetPool: string | null
  allowStaleEntryFilter: boolean
  // --deepen options
  deepenTargets: DeepenTarget[]
  deepenWave1: boolean
  deepenRecenter: boolean
  recenterBandPct: number
  minPostSol: number
  budgetPct: number
}

export interface MintSafetyReport {
  mint: string
  exists: boolean
  tokenProgram: PublicKey
  isToken2022: boolean
  decimals: number
  hasFreezeAuthority: boolean
  transferFeeBps: number
  hasTransferHook: boolean
  transferHookAuthority: string | null
  transferHookProgramId: string | null
  hasClosedTransferHook: boolean
  isNonTransferable: boolean
  hasPermanentDelegate: boolean
  safe: boolean
  rejectReasons: string[]
}

export interface DexMetrics {
  symbol: string
  priceUsd: number
  vol24hUsd: number
  tx24h: number
  liqUsd: number
  pairsCount: number
  topDex: string
}

export interface Existing12nPoolMatch {
  pool: string
  config: string
  tickSpacing: number
  feeRate: number
  protocolFeeRate: number
  liquidity: string
  currentTick: number
  sqrtPrice: string
  priceBPerA: number
  isDormant: boolean
  priceDriftPct: number | null
  reactivationEligible: boolean
  reason: string
}

export interface DropInBudgetSnapshot {
  realizedFleetHarvestSol: number
  realizedHarvesterStablesSolEq: number
  factoryRealizedYieldSol: number
  totalRealizedNetProfitSol: number
  dropInBudgetPct: number
  grossDropInBudgetSol: number
  activeFactoryAllocatedSol: number
  remainingDropInBudgetSol: number
  live331Sol: number
  hardFloorSol: number
  solHeadroomAboveFloorSol: number
  effectiveAvailableBudgetSol: number
}

export interface PlannedCandidateScore {
  rank: number
  pair: string
  pairClass: 'Shid/toroSOL' | 'Shid/USDC' | 'ShidA/ShidB' | 'Other'
  mintBase: string
  mintQuote: string
  mintA: string
  mintB: string
  symbolBase: string
  symbolQuote: string
  deploymentMode: 'REACTIVATE_DORMANT_12N' | 'NEW_12N_WHIRLPOOL' | 'ALREADY_ACTIVE_12N'
  existing12nPool: string | null
  targetConfig: string
  targetWhirlpool: string
  tickSpacing: number
  feeBps: number
  bandPct: number
  bandWidthW: number
  seedSol: number
  sunkRentSol: number
  recoverableRentSol: number
  totalSolOutflowEst: number
  vol24hUsd: number
  tx24h: number
  liqUsd: number
  jup2WayOk: boolean
  jupRoundTripLossPct: number | null
  closedHooksCount: number
  mintSafetyOk: boolean
  volumeOrTxGateOk: boolean
  budgetGateOk: boolean
  floorGateOk: boolean
  eligible: boolean
  rejectReasons: string[]
  tvlOverWUsd: number
  epsMinBps: number
  estDailyYieldSol: number
  estDailyToroBurnSol: number
  paybackDays: number | null
  score: number
  sourceTag: string
}

export interface GraphBridgeRigRecord {
  id: string
  symbol: string
  pair: string
  status: 'live'
  config: string
  whirlpool: string
  feeTier: string
  tickSpacing: number
  feeRate: number
  feeBps: number
  protocolFeeRate: number
  tokenMintA: string
  tokenMintB: string
  tokenSymbolA: string
  tokenSymbolB: string
  tokenProgramA: string
  tokenProgramB: string
  tokenVaultA: string
  tokenVaultB: string
  position: string
  positionMint: string
  positionTokenAccount: string
  tickLower: number
  tickUpper: number
  currentTick: number
  liquidity: string
  poolLiquidity: string
  depositedA: string
  depositedB: string
  depositedUiA: number
  depositedUiB: number
  swapSolSpent: number
  estRentSol: number
  ownedBacking: string
  dexScreener24h: { liqUsd: number; vol24hUsd: number; tx24h: number; pairs: number }
  txSigs: string[]
  jupiterVerification?: Record<string, unknown>
  deployedAtUtc: string
}

export interface FactoryLedgerEntry {
  id: string
  pair: string
  pairClass: string
  origin: 'dropin-factory' | 'graph-bridge-adopted'
  status: 'live' | 'pruned'
  deploymentMode: 'REACTIVATE_DORMANT_12N' | 'NEW_12N_WHIRLPOOL'
  config: string
  whirlpool: string
  feeTier: string
  tickSpacing: number
  feeRate: number
  protocolFeeRate: number
  tokenMintA: string
  tokenMintB: string
  tokenSymbolA: string
  tokenSymbolB: string
  tokenProgramA: string
  tokenProgramB: string
  tokenVaultA: string
  tokenVaultB: string
  position: string
  positionMint: string
  positionTokenAccount: string
  tickLower: number
  tickUpper: number
  seedSol: number
  sunkRentSol: number
  recoverableRentSol: number
  deployedAtUtc: string
  deployTxSigs: string[]
  prunedAtUtc?: string
  pruneTxSigs?: string[]
  realizedYieldSolAtPrune?: number
  reclaimedRentSol?: number
  recycledSol?: number
  claimedYieldSol?: number
}

export interface FactoryLedgerFile {
  schemaVersion: string
  updatedAtUtc: string
  network: 'mainnet-beta'
  operator: string
  orcaAuthority: string
  defaultConfig: string
  guardrails: {
    dropInBudgetPct: number
    hardMinPostTxSol: number
    holosolUntouched: boolean
    flagshipUntouched: boolean
    defaultMaxAgeHours: number
    defaultMinYieldSol: number
  }
  totals: {
    deployedCount: number
    liveCount: number
    prunedCount: number
    cumulativeSunkRentSol: number
    cumulativeReclaimedRentSol: number
    cumulativeRealizedYieldSol: number
  }
  entries: FactoryLedgerEntry[]
}

// ------------------------------------------------------------------- local Orca closePositionWithTokenExtensions ix
export function ixClosePositionWithTokenExtensions(args: {
  positionAuthority: PublicKey
  receiver: PublicKey
  position: PublicKey
  positionMint: PublicKey
  positionTokenAccount: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ORCA_WHIRLPOOL_PROGRAM,
    keys: [
      { pubkey: args.positionAuthority, isSigner: true, isWritable: false },
      { pubkey: args.receiver, isSigner: false, isWritable: true },
      { pubkey: args.position, isSigner: false, isWritable: true },
      { pubkey: args.positionMint, isSigner: false, isWritable: true },
      { pubkey: args.positionTokenAccount, isSigner: false, isWritable: true },
      { pubkey: TOKEN_2022_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(DISC.closePositionWithTokenExtensions),
  })
}

// ------------------------------------------------------------------- CLI & JSON helpers
export function parseCliArgs(argv: string[] = process.argv.slice(2)): CliConfig {
  const hasFlag = (f: string) => argv.includes(f)
  const getFlagVal = (name: string): string | null => {
    const eqPrefix = `${name}=`
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]
      if (a.startsWith(eqPrefix)) return a.slice(eqPrefix.length)
      if (a === name && i + 1 < argv.length && !argv[i + 1].startsWith('--')) return argv[i + 1]
    }
    return null
  }
  const numVal = (name: string, fallback: number): number => {
    const raw = getFlagVal(name)
    if (raw === null) return fallback
    const v = Number(raw)
    if (!Number.isFinite(v) || v < 0) throw new Error(`Invalid numeric value for ${name}: ${raw}`)
    return v
  }

  let mode: FactoryMode = 'plan'
  if (hasFlag('--deploy')) mode = 'deploy'
  else if (hasFlag('--prune')) mode = 'prune'
  else if (hasFlag('--deepen')) mode = 'deepen'
  else if (hasFlag('--plan')) mode = 'plan'

  const explicitExecute = hasFlag('--execute')
  const explicitDryRun = hasFlag('--dry-run')
  const envDryRun = process.env.DRY_RUN
  // Strict fail-closed gate: BOTH DRY_RUN=0 AND --execute required for live broadcast!
  // Default (unset DRY_RUN, DRY_RUN=1, --dry-run, or --plan) ALWAYS forces DRY-RUN.
  const execute = mode !== 'plan' && explicitExecute && envDryRun === '0' && !explicitDryRun

  const fromPlaybookRaw = getFlagVal('--from-playbook')
  const candidatesRaw = getFlagVal('--candidates')
  const quotesRaw = getFlagVal('--quotes')
  const bandPctRaw = getFlagVal('--band-pct')

  const deepenTargets: DeepenTarget[] = []
  const singlePool = getFlagVal('--pool')
  const addSolRaw = getFlagVal('--add-sol')
  if (singlePool && addSolRaw !== null) {
    const v = Number(addSolRaw)
    if (!Number.isFinite(v) || v <= 0) throw new Error(`Invalid --add-sol: ${addSolRaw}`)
    deepenTargets.push({ pool: singlePool.trim(), addSol: v })
  }
  const batchRaw = getFlagVal('--batch')
  if (batchRaw) {
    for (const part of batchRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
      const [pk, solStr] = part.split(':')
      const v = Number(solStr)
      if (!pk || !Number.isFinite(v) || v <= 0) throw new Error(`Invalid --batch item (expected <pool>:<sol>): ${part}`)
      deepenTargets.push({ pool: pk.trim(), addSol: v })
    }
  }
  const deepenWave1 = hasFlag('--wave1')
  const deepenRecenter = hasFlag('--recenter')
  const recenterBandPct = numVal('--recenter-band-pct', 0.28)
  const floorAlias = getFlagVal('--floor-sol')
  const minPostSol = Math.max(
    HARD_MIN_POST_TX_SOL,
    floorAlias !== null ? numVal('--floor-sol', HARD_MIN_POST_TX_SOL) : numVal('--min-post-sol', HARD_MIN_POST_TX_SOL),
  )
  const budgetPctRaw = numVal('--budget-pct', DROPIN_BUDGET_PCT)
  const budgetPct = budgetPctRaw > 1 ? budgetPctRaw / 100 : budgetPctRaw

  return {
    mode,
    execute,
    explicitExecute,
    explicitDryRun,
    envDryRun,
    fromPlaybook: fromPlaybookRaw,
    candidates: candidatesRaw
      ? candidatesRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
    quotes: quotesRaw
      ? quotesRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : ['toroSOL', 'USDC'],
    mint: getFlagVal('--mint'),
    quote: getFlagVal('--quote'),
    seedSol: numVal('--seed-sol', DEFAULT_SEED_SOL),
    bandPct: bandPctRaw !== null ? numVal('--band-pct', 0.12) : null,
    feeBps: numVal('--fee-bps', DEFAULT_FEE_BPS),
    tickSpacing: numVal('--tick-spacing', DEFAULT_TICK_SPACING),
    maxAgeHours: numVal('--max-age-hours', DEFAULT_MAX_AGE_HOURS),
    minYieldSol: numVal('--min-yield-sol', DEFAULT_MIN_YIELD_SOL),
    maxCandidates: numVal('--max-candidates', 15),
    includeGraphBridges: hasFlag('--include-graph-bridges'),
    targetPool: getFlagVal('--target-pool'),
    allowStaleEntryFilter: hasFlag('--skip-entry-vol-filter'),
    deepenTargets,
    deepenWave1,
    deepenRecenter,
    recenterBandPct,
    minPostSol,
    budgetPct,
  }
}

function tryParsePubkey(s: unknown): PublicKey | null {
  if (typeof s !== 'string') return null
  const trimmed = s.trim()
  if (trimmed.length < 32 || trimmed.length > 44 || trimmed.includes('...')) return null
  try {
    return new PublicKey(trimmed)
  } catch {
    return null
  }
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T
  } catch {
    return null
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n')
  fs.renameSync(tmp, filePath)
}

function resolveQuoteMint(quoteArg: string, toroMint: PublicKey): { mint: PublicKey; symbol: string } {
  const q = quoteArg.trim()
  const ql = q.toLowerCase()
  if (ql === 'torosol' || ql === 'toro') return { mint: toroMint, symbol: 'toroSOL' }
  if (ql === 'usdc') return { mint: USDC_MINT, symbol: 'USDC' }
  if (ql === 'usdt') return { mint: USDT_MINT, symbol: 'USDT' }
  if (ql === 'sol' || ql === 'wsol') return { mint: WSOL_MINT, symbol: 'SOL' }
  if (ql === 'jitosol') return { mint: JITOSOL_MINT, symbol: 'JitoSOL' }
  if (ql === 'msol') return { mint: MSOL_MINT, symbol: 'mSOL' }
  if (ql === 'inf') return { mint: INF_MINT, symbol: 'INF' }
  const pk = tryParsePubkey(q)
  if (!pk) throw new Error(`Invalid --quote "${quoteArg}" (use toroSOL|USDC|USDT|SOL or valid mint pubkey)`)
  if (pk.equals(toroMint)) return { mint: toroMint, symbol: 'toroSOL' }
  if (pk.equals(USDC_MINT)) return { mint: USDC_MINT, symbol: 'USDC' }
  if (pk.equals(USDT_MINT)) return { mint: USDT_MINT, symbol: 'USDT' }
  if (pk.equals(WSOL_MINT)) return { mint: WSOL_MINT, symbol: 'SOL' }
  return { mint: pk, symbol: pk.toBase58().slice(0, 6) }
}

function classifyPair(mintBase: PublicKey, mintQuote: PublicKey, toroMint: PublicKey): PlannedCandidateScore['pairClass'] {
  if (mintBase.equals(toroMint) || mintQuote.equals(toroMint)) return 'Shid/toroSOL'
  if (mintBase.equals(USDC_MINT) || mintQuote.equals(USDC_MINT)) return 'Shid/USDC'
  if (!mintBase.equals(WSOL_MINT) && !mintQuote.equals(WSOL_MINT)) return 'ShidA/ShidB'
  return 'Other'
}

function defaultBandPctForClass(pairClass: PlannedCandidateScore['pairClass']): number {
  switch (pairClass) {
    case 'Shid/toroSOL':
      return 0.12 // W = 24% (±12% tight TVL/W band)
    case 'Shid/USDC':
      return 0.10 // W = 20% (±10% tight TVL/W band)
    case 'ShidA/ShidB':
      return 0.14 // W = 28% (±14% cross-shid band)
    default:
      return 0.12
  }
}

function grossUpT22(net: bigint, t22Bps: number, slippageBps = 200): bigint {
  if (net <= 0n) return 0n
  const afterFee = t22Bps > 0 ? (net * 10_000n + BigInt(10_000 - t22Bps) - 1n) / BigInt(10_000 - t22Bps) : net
  return (afterFee * BigInt(10_000 + slippageBps)) / 10_000n + 10n
}

function loadProtectedPoolsAndPositions(): { pools: Set<string>; positions: Set<string> } {
  const pools = new Set<string>([PROTECTED_FLAGSHIP_POOL.toBase58()])
  const positions = new Set<string>([PROTECTED_FLAGSHIP_POS.toBase58()])
  const dep = loadDeployment()
  if (dep?.whirlpool) pools.add(dep.whirlpool)
  if (dep?.position) positions.add(dep.position)
  if (dep?.usdcWhirlpool) pools.add(dep.usdcWhirlpool)
  if (dep?.usdcPosition) positions.add(dep.usdcPosition)

  const kr = readJsonSafe<{ rigs?: Record<string, unknown>[] }>(KINGMAKER_RIGS_FILE)
  for (const r of kr?.rigs ?? []) {
    const wp = (r.whirlpool ?? r.pool ?? r.poolAddress) as string | undefined
    const pos = (r.position ?? r.positionAddress ?? r.positionPda) as string | undefined
    if (wp) pools.add(wp)
    if (pos) positions.add(pos)
  }
  return { pools, positions }
}

// ------------------------------------------------------------------- RPC, Jupiter & DexScreener helpers
async function heliusGpaV2(
  programId: string,
  opts: Record<string, unknown>,
): Promise<{ pubkey: string; account?: { data?: [string, string] | string; lamports?: number } }[]> {
  let lastErr: unknown
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getProgramAccountsV2', params: [programId, opts] }),
      })
      const rawText = await res.text()
      if (res.status === 429 || /^Too Many Requests/i.test(rawText.trim())) {
        await sleep(500 * (attempt + 1))
        continue
      }
      if (!res.ok) {
        throw new Error(`getProgramAccountsV2 HTTP ${res.status}: ${rawText.slice(0, 120)}`)
      }
      const json = JSON.parse(rawText) as {
        result?: { accounts?: { pubkey: string; account?: { data?: [string, string] | string; lamports?: number } }[] }
        error?: unknown
      }
      if (json.error) {
        const errStr = JSON.stringify(json.error)
        if (/429|Too Many Requests|rate limit/i.test(errStr)) {
          await sleep(500 * (attempt + 1))
          continue
        }
        throw new Error(`getProgramAccountsV2 error: ${errStr}`)
      }
      return json.result?.accounts ?? []
    } catch (err) {
      lastErr = err
      if (attempt < 5) await sleep(500 * (attempt + 1))
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`getProgramAccountsV2 failed: ${String(lastErr)}`)
}

async function fetchSolUsdPrice(conn: Connection): Promise<number> {
  try {
    const acc = await conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed')
    if (acc && acc.data.length >= 245) {
      const wp = parseWhirlpool(Buffer.from(acc.data))
      const px = sqrtPriceX64ToPrice(wp.sqrtPrice, 9, 6)
      if (Number.isFinite(px) && px > 5 && px < 5000) return px
    }
  } catch {
    /* fallback */
  }
  return 71.0
}

function jupHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' }
  if (JUPITER_API_KEY) h['x-api-key'] = JUPITER_API_KEY
  return h
}

async function fetchJupWithRetry(url: string, init: RequestInit): Promise<Response> {
  let lastRes: Response | null = null
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, init)
    if (res.status !== 429 && res.status < 500) return res
    lastRes = res
    await sleep(1100 * (attempt + 1))
  }
  return lastRes!
}

interface JupQuoteResponse {
  inAmount: string
  outAmount: string
  routePlan?: { swapInfo?: { label?: string; ammKey?: string }; percent?: number }[]
  [k: string]: unknown
}

async function fetchJupiterQuote(
  inputMint: string,
  outputMint: string,
  amountAtoms: string,
  slippageBps = 250,
  onlyDirectRoutes = false,
): Promise<JupQuoteResponse> {
  const url =
    `${JUPITER_URL}/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}` +
    `&amount=${amountAtoms}&slippageBps=${slippageBps}` +
    (onlyDirectRoutes ? '&onlyDirectRoutes=true' : '')
  const res = await fetchJupWithRetry(url, { headers: jupHeaders() })
  const txt = await res.text()
  if (!res.ok) throw new Error(`Jupiter quote failed (${res.status}): ${txt.slice(0, 200)}`)
  return JSON.parse(txt) as JupQuoteResponse
}

async function probeJupiter2Way(
  mintA: string,
  mintB: string,
  probeInAtomsA: string,
): Promise<{ ok: boolean; buyStatus: number; sellStatus: number; roundTripLossPct: number | null; error?: string }> {
  try {
    const q1 = await fetchJupWithRetry(
      `${JUPITER_URL}/swap/v1/quote?inputMint=${mintA}&outputMint=${mintB}&amount=${probeInAtomsA}&slippageBps=500`,
      { headers: jupHeaders() },
    )
    const t1 = await q1.text()
    if (!q1.ok) return { ok: false, buyStatus: q1.status, sellStatus: 0, roundTripLossPct: null, error: t1.slice(0, 120) }
    const j1 = JSON.parse(t1) as JupQuoteResponse
    if (!j1.outAmount || BigInt(j1.outAmount) <= 0n) {
      return { ok: false, buyStatus: q1.status, sellStatus: 0, roundTripLossPct: null, error: 'zero_out_leg1' }
    }
    await sleep(250)
    const q2 = await fetchJupWithRetry(
      `${JUPITER_URL}/swap/v1/quote?inputMint=${mintB}&outputMint=${mintA}&amount=${j1.outAmount}&slippageBps=500`,
      { headers: jupHeaders() },
    )
    const t2 = await q2.text()
    if (!q2.ok) return { ok: false, buyStatus: q1.status, sellStatus: q2.status, roundTripLossPct: null, error: t2.slice(0, 120) }
    const j2 = JSON.parse(t2) as JupQuoteResponse
    if (!j2.outAmount || BigInt(j2.outAmount) <= 0n) {
      return { ok: false, buyStatus: q1.status, sellStatus: q2.status, roundTripLossPct: null, error: 'zero_out_leg2' }
    }
    const inN = Number(probeInAtomsA)
    const outN = Number(j2.outAmount)
    const rtLossPct = inN > 0 ? Math.max(0, (1 - outN / inN) * 100) : null
    return {
      ok: true,
      buyStatus: q1.status,
      sellStatus: q2.status,
      roundTripLossPct: rtLossPct !== null ? Number(rtLossPct.toFixed(2)) : null,
    }
  } catch (e) {
    return { ok: false, buyStatus: 0, sellStatus: 0, roundTripLossPct: null, error: (e as Error).message }
  }
}

async function fetchDexScreenerBatch(mints: string[]): Promise<Map<string, DexMetrics>> {
  const out = new Map<string, DexMetrics>()
  const unique = [...new Set(mints.filter((m) => tryParsePubkey(m) !== null))]
  // Query 1 mint per call (concurrency 4) because DexScreener's multi-token endpoint caps
  // the global pairs array at ~30 pairs and silently truncates tokens batched behind high-pair blue-chips!
  const fetchOne = async (mint: string) => {
    try {
      const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${mint}`)
      if (!res.ok) return
      const json = (await res.json()) as {
        pairs?: {
          chainId?: string
          dexId?: string
          baseToken?: { address?: string; symbol?: string }
          priceUsd?: string
          volume?: { h24?: number }
          txns?: { h24?: { buys?: number; sells?: number } }
          liquidity?: { usd?: number }
        }[]
      }
      const solPairs = (json.pairs ?? []).filter(
        (p) => p.chainId === 'solana' && p.baseToken?.address === mint,
      )
      if (solPairs.length === 0) return
      const sorted = [...solPairs].sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))
      const top = sorted[0]
      let vol24hUsd = 0
      let tx24h = 0
      let liqUsd = 0
      for (const p of sorted) {
        vol24hUsd += Number(p.volume?.h24 ?? 0)
        tx24h += Number(p.txns?.h24?.buys ?? 0) + Number(p.txns?.h24?.sells ?? 0)
        liqUsd += Number(p.liquidity?.usd ?? 0)
      }
      out.set(mint, {
        symbol: top?.baseToken?.symbol ?? mint.slice(0, 6),
        priceUsd: Number(top?.priceUsd ?? 0),
        vol24hUsd: Number(vol24hUsd.toFixed(2)),
        tx24h,
        liqUsd: Number(liqUsd.toFixed(2)),
        pairsCount: sorted.length,
        topDex: top?.dexId ?? 'unknown',
      })
    } catch {
      /* tolerate DexScreener transient network error */
    }
  }

  const CONCURRENCY = 4
  for (let i = 0; i < unique.length; i += CONCURRENCY) {
    await Promise.all(unique.slice(i, i + CONCURRENCY).map(fetchOne))
    if (i + CONCURRENCY < unique.length) await sleep(180)
  }
  return out
}

// ------------------------------------------------------------------- Mint & T22 TLV safety audit
export async function inspectMintOnChain(
  conn: Connection,
  mintPk: PublicKey,
  maxAllowedT22Bps: number,
): Promise<MintSafetyReport> {
  const mintStr = mintPk.toBase58()
  const info = await conn.getAccountInfo(mintPk, 'confirmed')
  if (!info || info.data.length < 82) {
    return {
      mint: mintStr,
      exists: false,
      tokenProgram: TOKEN_PROGRAM,
      isToken2022: false,
      decimals: 0,
      hasFreezeAuthority: false,
      transferFeeBps: 0,
      hasTransferHook: false,
      transferHookAuthority: null,
      transferHookProgramId: null,
      hasClosedTransferHook: false,
      isNonTransferable: false,
      hasPermanentDelegate: false,
      safe: false,
      rejectReasons: ['MINT_NOT_FOUND'],
    }
  }

  const isToken2022 = info.owner.equals(TOKEN_2022_PROGRAM)
  const tokenProgram = isToken2022 ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM
  const data = Buffer.from(info.data)
  const decimals = data[44]
  const hasFreezeAuthority = data.readUInt32LE(46) !== 0

  let transferFeeBps = 0
  let hasTransferHook = false
  let transferHookAuthority: string | null = null
  let transferHookProgramId: string | null = null
  let hasClosedTransferHook = false
  let isNonTransferable = false
  let hasPermanentDelegate = false

  if (isToken2022 && data.length > 165 && data[165] === 1) {
    let off = 166
    while (off + 4 <= data.length) {
      const extType = data.readUInt16LE(off)
      const extLen = data.readUInt16LE(off + 2)
      const valStart = off + 4
      if (extType === 0 || valStart + extLen > data.length) break

      if (extType === 1 && extLen >= 108) {
        // TransferFeeConfig: older_transfer_fee (epoch@64, max@72, bps@80), newer_transfer_fee (epoch@82, max@90, bps@98)
        const olderBps = data.readUInt16LE(valStart + 80)
        const newerBps = data.readUInt16LE(valStart + 98)
        transferFeeBps = Math.max(olderBps, newerBps)
      } else if (extType === 7) {
        isNonTransferable = true
      } else if (extType === 14 && extLen >= 64) {
        const authPk = new PublicKey(data.subarray(valStart, valStart + 32))
        const progPk = new PublicKey(data.subarray(valStart + 32, valStart + 64))
        transferHookAuthority = authPk.equals(PublicKey.default) ? null : authPk.toBase58()
        if (!progPk.equals(PublicKey.default)) {
          hasTransferHook = true
          transferHookProgramId = progPk.toBase58()
          const progAcc = await conn.getAccountInfo(progPk, 'confirmed')
          if (!progAcc || !progAcc.executable) {
            hasClosedTransferHook = true
          }
        }
      } else if (extType === 15) {
        hasPermanentDelegate = true
      }
      off = valStart + extLen
    }
  }

  // Refine T22 fee using live epoch if TransferFeeConfig present
  if (isToken2022 && transferFeeBps > 0) {
    try {
      const liveFee = await fetchMintTransferFeeBps(conn, mintPk)
      transferFeeBps = liveFee.bps
    } catch {
      /* keep conservative max */
    }
  }

  // Institutional fiat stablecoins (Circle USDC, Tether USDT) and blue-chip SPL wrappers/LPs (Coinbase cbBTC, Jupiter JLP)
  // have freezeAuthority by design — allow them explicitly as high-volume bridge legs!
  const ALLOWED_FREEZE_AUTH_MINTS = new Set<string>([
    USDC_MINT.toBase58(),
    USDT_MINT.toBase58(),
    'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij', // cbBTC (Coinbase Wrapped BTC, SPL)
    '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4', // JLP (Jupiter Perps LP, SPL)
  ])

  const rejectReasons: string[] = []
  if (hasFreezeAuthority && !ALLOWED_FREEZE_AUTH_MINTS.has(mintStr)) rejectReasons.push('ACTIVE_FREEZE_AUTHORITY')
  if (hasClosedTransferHook) rejectReasons.push(`CLOSED_TRANSFER_HOOK(${transferHookProgramId?.slice(0, 8)})`)
  if (hasTransferHook && !hasClosedTransferHook) rejectReasons.push(`ACTIVE_TRANSFER_HOOK(${transferHookProgramId?.slice(0, 8)})`)
  if (isNonTransferable) rejectReasons.push('NON_TRANSFERABLE')
  if (hasPermanentDelegate) rejectReasons.push('PERMANENT_DELEGATE')
  if (transferFeeBps > maxAllowedT22Bps) rejectReasons.push(`HIGH_T22_FEE(${transferFeeBps}bp>${maxAllowedT22Bps}bp)`)

  return {
    mint: mintStr,
    exists: true,
    tokenProgram,
    isToken2022,
    decimals,
    hasFreezeAuthority,
    transferFeeBps,
    hasTransferHook,
    transferHookAuthority,
    transferHookProgramId,
    hasClosedTransferHook,
    isNonTransferable,
    hasPermanentDelegate,
    safe: rejectReasons.length === 0,
    rejectReasons,
  }
}

// ------------------------------------------------------------------- 12N dormant pool detector
let cached12nConfigs: Set<string> | null = null

async function loadOwned12nConfigs(orcaAuth: PublicKey): Promise<Set<string>> {
  if (cached12nConfigs) return cached12nConfigs
  const set = new Set<string>([DEFAULT_BRIDGE_CONFIG.toBase58()])
  const fleetScan = readJsonSafe<{ pools?: { config?: string }[] }>(LIVE_FLEET_SCAN_FILE)
  for (const p of fleetScan?.pools ?? []) if (p.config) set.add(p.config)
  const kr = readJsonSafe<{ rigs?: { config?: string }[] }>(KINGMAKER_RIGS_FILE)
  for (const r of kr?.rigs ?? []) if (r.config) set.add(r.config)
  const gb = readJsonSafe<{ bridgeConfig?: string; rigs?: { config?: string }[] }>(GRAPH_BRIDGE_RIGS_FILE)
  if (gb?.bridgeConfig) set.add(gb.bridgeConfig)
  for (const r of gb?.rigs ?? []) if (r.config) set.add(r.config)

  try {
    const gpa = await heliusGpaV2(ORCA_WHIRLPOOL_PROGRAM.toBase58(), {
      encoding: 'base64',
      dataSlice: { offset: 0, length: 0 },
      limit: 1000,
      filters: [{ dataSize: 108 }, { memcmp: { offset: 8, bytes: orcaAuth.toBase58() } }],
    })
    for (const row of gpa) set.add(row.pubkey)
  } catch {
    /* fallback to cached sets */
  }
  cached12nConfigs = set
  return set
}

async function detectExisting12nPoolsForPair(
  orcaAuth: PublicKey,
  mintA: PublicKey,
  mintB: PublicKey,
  decA: number,
  decB: number,
  spotPriceBPerA: number | null,
): Promise<Existing12nPoolMatch[]> {
  const ownedCfgs = await loadOwned12nConfigs(orcaAuth)
  const rawPools = await heliusGpaV2(ORCA_WHIRLPOOL_PROGRAM.toBase58(), {
    encoding: 'base64',
    limit: 100,
    filters: [
      { dataSize: 653 },
      { memcmp: { offset: 101, bytes: mintA.toBase58() } },
      { memcmp: { offset: 181, bytes: mintB.toBase58() } },
    ],
  })

  const matches: Existing12nPoolMatch[] = []
  for (const item of rawPools) {
    const rawData = item.account?.data
    const b64 = Array.isArray(rawData) ? rawData[0] : typeof rawData === 'string' ? rawData : null
    if (!b64) continue
    const wp = parseWhirlpool(Buffer.from(b64, 'base64'))
    const cfgStr = wp.whirlpoolsConfig.toBase58()
    if (!ownedCfgs.has(cfgStr)) continue

    const poolPx = sqrtPriceX64ToPrice(wp.sqrtPrice, decA, decB)
    const isDormant = wp.liquidity < 1000n
    const priceDriftPct =
      spotPriceBPerA && spotPriceBPerA > 0 && Number.isFinite(poolPx)
        ? Number(((Math.abs(poolPx - spotPriceBPerA) / spotPriceBPerA) * 100).toFixed(2))
        : null

    let reactivationEligible = false
    let reason = 'active_liquidity'
    if (isDormant) {
      if (wp.tickSpacing > 256) {
        reason = `dormant_wide_tick_spacing(ts=${wp.tickSpacing})`
      } else if (priceDriftPct !== null && priceDriftPct > 15) {
        reason = `dormant_stale_sqrt_price(drift=${priceDriftPct}%)`
      } else {
        reactivationEligible = true
        reason = `dormant_12n_zero_rent_reactivation(ts=${wp.tickSpacing},drift=${priceDriftPct ?? '?'}%)`
      }
    }

    matches.push({
      pool: item.pubkey,
      config: cfgStr,
      tickSpacing: wp.tickSpacing,
      feeRate: wp.feeRate,
      protocolFeeRate: wp.protocolFeeRate,
      liquidity: wp.liquidity.toString(),
      currentTick: wp.tickCurrentIndex,
      sqrtPrice: wp.sqrtPrice.toString(),
      priceBPerA: poolPx,
      isDormant,
      priceDriftPct,
      reactivationEligible,
      reason,
    })
  }
  return matches
}

// ------------------------------------------------------------------- Self-funding DropInBudget & ledger
export function loadFactoryLedger(operator: PublicKey, orcaAuth: PublicKey): FactoryLedgerFile {
  const existing = readJsonSafe<FactoryLedgerFile>(FACTORY_LEDGER_FILE)
  if (existing && Array.isArray(existing.entries)) return existing
  return {
    schemaVersion: '1.0.0',
    updatedAtUtc: new Date().toISOString(),
    network: 'mainnet-beta',
    operator: operator.toBase58(),
    orcaAuthority: orcaAuth.toBase58(),
    defaultConfig: DEFAULT_BRIDGE_CONFIG.toBase58(),
    guardrails: {
      dropInBudgetPct: DROPIN_BUDGET_PCT,
      hardMinPostTxSol: HARD_MIN_POST_TX_SOL,
      holosolUntouched: true,
      flagshipUntouched: true,
      defaultMaxAgeHours: DEFAULT_MAX_AGE_HOURS,
      defaultMinYieldSol: DEFAULT_MIN_YIELD_SOL,
    },
    totals: {
      deployedCount: 0,
      liveCount: 0,
      prunedCount: 0,
      cumulativeSunkRentSol: 0,
      cumulativeReclaimedRentSol: 0,
      cumulativeRealizedYieldSol: 0,
    },
    entries: [],
  }
}

function recomputeLedgerTotals(ledger: FactoryLedgerFile): void {
  ledger.totals = {
    deployedCount: ledger.entries.length,
    liveCount: ledger.entries.filter((e) => e.status === 'live').length,
    prunedCount: ledger.entries.filter((e) => e.status === 'pruned').length,
    cumulativeSunkRentSol: Number(ledger.entries.reduce((a, e) => a + (e.sunkRentSol || 0), 0).toFixed(6)),
    cumulativeReclaimedRentSol: Number(ledger.entries.reduce((a, e) => a + (e.reclaimedRentSol || 0), 0).toFixed(6)),
    cumulativeRealizedYieldSol: Number(
      ledger.entries.reduce((a, e) => a + (e.realizedYieldSolAtPrune ?? e.claimedYieldSol ?? 0), 0).toFixed(6),
    ),
  }
  ledger.updatedAtUtc = new Date().toISOString()
}

export async function computeDropInBudget(
  conn: Connection,
  operator: PublicKey,
  orcaAuth: PublicKey,
  solUsd: number,
): Promise<DropInBudgetSnapshot> {
  const live331Sol = (await conn.getBalance(operator, 'confirmed')) / LAMPORTS_PER_SOL
  const f2f = readJsonSafe<{ cumulativeFleetHarvestSol?: number }>(FLEET_TO_FLOOR_STATE_FILE)
  const realizedFleetHarvestSol = Number(f2f?.cumulativeFleetHarvestSol ?? 0)

  // Include live harvested USDC/USDT from Wave 12 harvester if confirmed live
  const harv = readJsonSafe<{
    dryRun?: boolean
    totals?: { projectedOrRealized331UsdcDelta?: number; projectedOrRealized331UsdtDelta?: number }
  }>(EMPIRE_HARVESTER_STATE_FILE)
  const harvStablesUsd =
    harv?.dryRun === false
      ? Number(harv.totals?.projectedOrRealized331UsdcDelta ?? 0) +
        Number(harv.totals?.projectedOrRealized331UsdtDelta ?? 0)
      : 0
  const realizedHarvesterStablesSolEq = solUsd > 0 ? harvStablesUsd / solUsd : 0

  const ledger = loadFactoryLedger(operator, orcaAuth)
  const factoryRealizedYieldSol = ledger.entries.reduce(
    (acc, e) => acc + (e.realizedYieldSolAtPrune ?? e.claimedYieldSol ?? 0),
    0,
  )
  const activeFactoryAllocatedSol = ledger.entries
    .filter((e) => e.status === 'live')
    .reduce((acc, e) => acc + e.seedSol + e.sunkRentSol, 0)

  const totalRealizedNetProfitSol = realizedFleetHarvestSol + realizedHarvesterStablesSolEq + factoryRealizedYieldSol
  const grossDropInBudgetSol = totalRealizedNetProfitSol * DROPIN_BUDGET_PCT
  const remainingDropInBudgetSol = Math.max(0, grossDropInBudgetSol - activeFactoryAllocatedSol)
  const solHeadroomAboveFloorSol = Math.max(0, live331Sol - HARD_MIN_POST_TX_SOL)
  const effectiveAvailableBudgetSol = Math.min(remainingDropInBudgetSol, solHeadroomAboveFloorSol)

  return {
    realizedFleetHarvestSol: Number(realizedFleetHarvestSol.toFixed(6)),
    realizedHarvesterStablesSolEq: Number(realizedHarvesterStablesSolEq.toFixed(6)),
    factoryRealizedYieldSol: Number(factoryRealizedYieldSol.toFixed(6)),
    totalRealizedNetProfitSol: Number(totalRealizedNetProfitSol.toFixed(6)),
    dropInBudgetPct: DROPIN_BUDGET_PCT,
    grossDropInBudgetSol: Number(grossDropInBudgetSol.toFixed(6)),
    activeFactoryAllocatedSol: Number(activeFactoryAllocatedSol.toFixed(6)),
    remainingDropInBudgetSol: Number(remainingDropInBudgetSol.toFixed(6)),
    live331Sol: Number(live331Sol.toFixed(6)),
    hardFloorSol: HARD_MIN_POST_TX_SOL,
    solHeadroomAboveFloorSol: Number(solHeadroomAboveFloorSol.toFixed(6)),
    effectiveAvailableBudgetSol: Number(effectiveAvailableBudgetSol.toFixed(6)),
  }
}

// ------------------------------------------------------------------- Tx building & sigVerify=true simulation helpers
function estimateLegacyTxBytes(ixs: TransactionInstruction[], payer: PublicKey, extraSignerCount: number): number {
  const tx = new Transaction()
  tx.feePayer = payer
  tx.recentBlockhash = '11111111111111111111111111111111'
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 280_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
    ...ixs,
  )
  return 1 + 64 * (1 + extraSignerCount) + tx.serializeMessage().length
}

async function simulateOrSendLegacyStrict(
  conn: Connection,
  ixs: TransactionInstruction[],
  feePayer: Keypair,
  extraSigners: Signer[],
  opts: {
    cuLimit?: number
    cuPriceMicroLamports?: number
    dryRun: boolean
    label: string
    inspectAccounts?: PublicKey[]
  },
): Promise<{
  sig: string | null
  unitsConsumed: number
  txBytes: number
  logs: string[]
  postAccounts: (Buffer | null)[]
  postLamports: (number | null)[]
}> {
  const tx = new Transaction()
  if (opts.cuLimit) tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: opts.cuLimit }))
  if (opts.cuPriceMicroLamports && opts.cuPriceMicroLamports > 0) {
    tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: opts.cuPriceMicroLamports }))
  }
  for (const ix of ixs) tx.add(ix)

  tx.feePayer = feePayer.publicKey
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  tx.recentBlockhash = blockhash

  const allSigners: Signer[] = [feePayer]
  const seen = new Set([feePayer.publicKey.toBase58()])
  for (const s of extraSigners) {
    if (!seen.has(s.publicKey.toBase58())) {
      seen.add(s.publicKey.toBase58())
      allSigners.push(s)
    }
  }
  tx.sign(...allSigners)
  const rawTx = tx.serialize()
  const vtx = VersionedTransaction.deserialize(rawTx)

  const sim = await conn.simulateTransaction(vtx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    accounts:
      opts.inspectAccounts && opts.inspectAccounts.length > 0
        ? {
            encoding: 'base64',
            addresses: opts.inspectAccounts.map((a) => a.toBase58()),
          }
        : undefined,
  })

  if (sim.value.err) {
    log(`SIM FAILED [${opts.label}] bytes=${rawTx.length}: ${JSON.stringify(sim.value.err)}`)
    for (const l of (sim.value.logs ?? []).slice(-18)) log(`  | ${l}`)
    throw new Error(`Simulation failed for ${opts.label}: ${JSON.stringify(sim.value.err)}`)
  }

  const postAccounts: (Buffer | null)[] = []
  const postLamports: (number | null)[] = []
  for (const acc of sim.value.accounts ?? []) {
    if (!acc) {
      postAccounts.push(null)
      postLamports.push(null)
    } else {
      const b64 = Array.isArray(acc.data) ? acc.data[0] : typeof acc.data === 'string' ? acc.data : ''
      postAccounts.push(b64 ? Buffer.from(b64, 'base64') : Buffer.alloc(0))
      postLamports.push(typeof acc.lamports === 'number' ? acc.lamports : null)
    }
  }

  const cu = sim.value.unitsConsumed ?? 0
  log(`SIM OK [${opts.label}] bytes=${rawTx.length} cu=${cu} sigVerify=true (${opts.dryRun ? 'DRY-RUN' : 'BROADCASTING'})`)
  if (opts.dryRun) {
    return { sig: null, unitsConsumed: cu, txBytes: rawTx.length, logs: sim.value.logs ?? [], postAccounts, postLamports }
  }

  const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true })
  log(`SENT [${opts.label}] ${sig}`)
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawTx)
  if (conf.err) throw new Error(`TX FAILED [${opts.label}] ${sig}: ${JSON.stringify(conf.err)}`)
  log(`CONFIRMED [${opts.label}] ${sig}`)
  return { sig, unitsConsumed: cu, txBytes: rawTx.length, logs: sim.value.logs ?? [], postAccounts, postLamports }
}

async function simulateOrSendJupiterSwap(
  conn: Connection,
  quoteResponse: JupQuoteResponse,
  payer: Keypair,
  dryRun: boolean,
  label: string,
): Promise<{ sig: string | null; unitsConsumed: number; txBytes: number }> {
  const swapRes = await fetchJupWithRetry(`${JUPITER_URL}/swap/v1/swap`, {
    method: 'POST',
    headers: jupHeaders(),
    body: JSON.stringify({
      quoteResponse,
      userPublicKey: payer.publicKey.toBase58(),
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: 10_000,
    }),
  })
  const swapTxt = await swapRes.text()
  if (!swapRes.ok) throw new Error(`Jupiter /swap failed (${swapRes.status}): ${swapTxt.slice(0, 220)}`)
  const swapJson = JSON.parse(swapTxt) as { swapTransaction: string; lastValidBlockHeight: number }
  const vtx = VersionedTransaction.deserialize(Buffer.from(swapJson.swapTransaction, 'base64'))
  vtx.sign([payer])
  const rawTx = Buffer.from(vtx.serialize())

  const sim = await conn.simulateTransaction(vtx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
  })
  if (sim.value.err) {
    log(`SIM FAILED [${label}] bytes=${rawTx.length}: ${JSON.stringify(sim.value.err)}`)
    for (const l of (sim.value.logs ?? []).slice(-14)) log(`  | ${l}`)
    throw new Error(`Simulation failed for ${label}: ${JSON.stringify(sim.value.err)}`)
  }
  const cu = sim.value.unitsConsumed ?? 0
  log(`SIM OK [${label}] bytes=${rawTx.length} cu=${cu} sigVerify=true (${dryRun ? 'DRY-RUN' : 'BROADCASTING'})`)
  if (dryRun) return { sig: null, unitsConsumed: cu, txBytes: rawTx.length }

  const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true })
  log(`SENT [${label}] ${sig}`)
  const conf = await confirmByPolling(conn, sig, swapJson.lastValidBlockHeight, 90_000, rawTx)
  if (conf.err) throw new Error(`TX FAILED [${label}] ${sig}: ${JSON.stringify(conf.err)}`)
  log(`CONFIRMED [${label}] ${sig}`)
  return { sig, unitsConsumed: cu, txBytes: rawTx.length }
}

interface JupIxJson {
  programId: string
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]
  data: string
}

function decodeJupIx(ix: JupIxJson): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.accounts.map((a) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: a.isSigner,
      isWritable: a.isWritable,
    })),
    data: Buffer.from(ix.data, 'base64'),
  })
}

/**
 * Atomic Jupiter Swap (counter-token -> SOL, wrapAndUnwrapSol=true) + CloseAccount(counterATA)
 * compiled as a single VersionedTransaction (v0 + ALTs), simulated with sigVerify=true!
 */
async function simulateOrSendJupiterSwapAndCloseAta(
  conn: Connection,
  quoteResponse: JupQuoteResponse,
  payer: Keypair,
  counterAta: PublicKey | null,
  counterTokenProgram: PublicKey | null,
  dryRun: boolean,
  label: string,
  proceedsSplitIx: TransactionInstruction | null = null,
): Promise<{
  sig: string | null
  unitsConsumed: number
  txBytes: number
  ataClosedAtomic: boolean
  splitIncludedAtomic: boolean
  post331Lamports: number | null
  postSplitRecipientLamports: number | null
}> {
  const ixRes = await fetchJupWithRetry(`${JUPITER_URL}/swap/v1/swap-instructions`, {
    method: 'POST',
    headers: jupHeaders(),
    body: JSON.stringify({
      quoteResponse,
      userPublicKey: payer.publicKey.toBase58(),
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: 10_000,
    }),
  })
  const ixTxt = await ixRes.text()
  if (!ixRes.ok) throw new Error(`Jupiter /swap-instructions failed (${ixRes.status}): ${ixTxt.slice(0, 220)}`)
  const j = JSON.parse(ixTxt) as {
    computeBudgetInstructions?: JupIxJson[]
    setupInstructions?: JupIxJson[]
    swapInstruction: JupIxJson
    cleanupInstruction?: JupIxJson | null
    addressLookupTableAddresses?: string[]
  }

  const baseIxs: TransactionInstruction[] = []
  for (const ci of j.computeBudgetInstructions ?? []) baseIxs.push(decodeJupIx(ci))
  for (const si of j.setupInstructions ?? []) baseIxs.push(decodeJupIx(si))
  baseIxs.push(decodeJupIx(j.swapInstruction))
  if (j.cleanupInstruction) baseIxs.push(decodeJupIx(j.cleanupInstruction))

  let ataClosedAtomic = false
  if (counterAta && counterTokenProgram) {
    baseIxs.push(
      createCloseAccountInstruction(
        counterAta,
        payer.publicKey,
        payer.publicKey,
        [],
        counterTokenProgram,
      ),
    )
    ataClosedAtomic = true
  }

  const altAddrs = j.addressLookupTableAddresses ?? []
  const alts: AddressLookupTableAccount[] = []
  if (altAddrs.length > 0) {
    const altInfos = await conn.getMultipleAccountsInfo(
      altAddrs.map((a) => new PublicKey(a)),
      'confirmed',
    )
    for (let i = 0; i < altAddrs.length; i++) {
      const info = altInfos[i]
      if (!info) continue
      alts.push(
        new AddressLookupTableAccount({
          key: new PublicKey(altAddrs[i]),
          state: AddressLookupTableAccount.deserialize(info.data),
        }),
      )
    }
  }

  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  const compileWith = (ixList: TransactionInstruction[]) => {
    const msg = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: blockhash,
      instructions: ixList,
    }).compileToV0Message(alts)
    const tx = new VersionedTransaction(msg)
    tx.sign([payer])
    return { tx, raw: Buffer.from(tx.serialize()) }
  }

  let splitIncludedAtomic = false
  let chosen = compileWith(baseIxs)
  if (proceedsSplitIx) {
    const withSplit = compileWith([...baseIxs, proceedsSplitIx])
    if (withSplit.raw.length <= 1215) {
      chosen = withSplit
      splitIncludedAtomic = true
    }
  }
  const vtx = chosen.tx
  const rawTx = chosen.raw
  if (rawTx.length > 1232) {
    throw new Error(`Atomic swap+close v0 tx exceeds 1232 B (${rawTx.length} B) on ${label}`)
  }

  const sim = await conn.simulateTransaction(vtx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    accounts: {
      encoding: 'base64',
      addresses: [payer.publicKey.toBase58(), PROCEEDS_SPLIT_RECIPIENT_STR],
    },
  })
  if (sim.value.err) {
    log(`SIM FAILED [${label}] bytes=${rawTx.length}: ${JSON.stringify(sim.value.err)}`)
    for (const l of (sim.value.logs ?? []).slice(-16)) log(`  | ${l}`)
    throw new Error(`Simulation failed for ${label}: ${JSON.stringify(sim.value.err)}`)
  }
  const cu = sim.value.unitsConsumed ?? 0
  const post331Lamports = typeof sim.value.accounts?.[0]?.lamports === 'number' ? sim.value.accounts[0].lamports : null
  const postSplitRecipientLamports =
    typeof sim.value.accounts?.[1]?.lamports === 'number' ? sim.value.accounts[1].lamports : null
  log(
    `SIM OK [${label}] bytes=${rawTx.length} cu=${cu} ataClosedAtomic=${ataClosedAtomic} splitAtomic=${splitIncludedAtomic} sigVerify=true (${dryRun ? 'DRY-RUN' : 'BROADCASTING'})`,
  )
  if (dryRun) {
    return {
      sig: null,
      unitsConsumed: cu,
      txBytes: rawTx.length,
      ataClosedAtomic,
      splitIncludedAtomic,
      post331Lamports,
      postSplitRecipientLamports,
    }
  }

  const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true })
  log(`SENT [${label}] ${sig}`)
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawTx)
  if (conf.err) throw new Error(`TX FAILED [${label}] ${sig}: ${JSON.stringify(conf.err)}`)
  log(`CONFIRMED [${label}] ${sig}`)
  return {
    sig,
    unitsConsumed: cu,
    txBytes: rawTx.length,
    ataClosedAtomic,
    splitIncludedAtomic,
    post331Lamports,
    postSplitRecipientLamports,
  }
}

async function assertPostTxSolFloor(conn: Connection, operator: PublicKey, label: string): Promise<number> {
  const sol = (await conn.getBalance(operator, 'confirmed')) / LAMPORTS_PER_SOL
  log(`[post-tx sol] ${label}: 331n=${sol.toFixed(5)} SOL (hard floor=${HARD_MIN_POST_TX_SOL.toFixed(2)} SOL)`)
  if (sol < HARD_MIN_POST_TX_SOL) {
    throw new Error(`HARD GUARDRAIL BREACH [${label}]: 331n SOL=${sol.toFixed(5)} < ${HARD_MIN_POST_TX_SOL} SOL!`)
  }
  return sol
}

// ------------------------------------------------------------------- Candidate loading (--plan)
interface RawPairSpec {
  mintBase: PublicKey
  mintQuote: PublicKey
  symbolHintBase?: string
  symbolHintQuote?: string
  feeBpsHint?: number
  seedSolHint?: number
  sourceTag: string
}

function loadRawCandidatesForPlan(cli: CliConfig, toroMint: PublicKey): RawPairSpec[] {
  const pairs: RawPairSpec[] = []
  const seenKey = new Set<string>()
  const addPair = (spec: RawPairSpec) => {
    if (spec.mintBase.equals(spec.mintQuote)) return
    const [a, b] = orderMints(spec.mintBase, spec.mintQuote)
    const k = `${a.toBase58()}:${b.toBase58()}`
    if (seenKey.has(k)) return
    seenKey.add(k)
    pairs.push(spec)
  }

  // 1. Explicit --candidates <mint1,mint2,...> (supports <mint> or <mintA:mintB>)
  if (cli.candidates.length > 0) {
    for (const raw of cli.candidates) {
      if (raw.includes(':')) {
        const [lhs, rhs] = raw.split(':')
        const m1 = tryParsePubkey(lhs)
        const q2 = resolveQuoteMint(rhs, toroMint)
        if (m1) addPair({ mintBase: m1, mintQuote: q2.mint, symbolHintQuote: q2.symbol, sourceTag: 'cli-pair' })
      } else {
        const m1 = tryParsePubkey(raw)
        if (!m1) continue
        for (const qStr of cli.quotes) {
          const q = resolveQuoteMint(qStr, toroMint)
          addPair({ mintBase: m1, mintQuote: q.mint, symbolHintQuote: q.symbol, sourceTag: 'cli-candidate' })
        }
      }
    }
  }

  // 2. --from-playbook <file> (parses state/creative_dropin_arb_playbook.json or generic list)
  const playbookPath =
    cli.fromPlaybook ?? (cli.candidates.length === 0 && fs.existsSync(DEFAULT_PLAYBOOK_FILE) ? DEFAULT_PLAYBOOK_FILE : null)
  if (playbookPath) {
    const absPath = path.isAbsolute(playbookPath) ? playbookPath : path.resolve(process.cwd(), playbookPath)
    const pb = readJsonSafe<Record<string, unknown>>(absPath)
    if (pb) {
      const p3 = (pb.playbook3_dropInPoolBlueprint ?? {}) as Record<string, unknown>
      const arrays: { arr: unknown[]; tag: string }[] = [
        { arr: Array.isArray(p3.factoryReadyCandidates) ? p3.factoryReadyCandidates : [], tag: 'playbook-factoryReady' },
        { arr: Array.isArray(p3.fullRankedBlueprint) ? p3.fullRankedBlueprint : [], tag: 'playbook-ranked' },
        { arr: Array.isArray(pb.candidates) ? pb.candidates : [], tag: 'playbook-candidates' },
        { arr: Array.isArray(pb.pairs) ? pb.pairs : [], tag: 'playbook-pairs' },
        ...(Array.isArray(pb) ? [{ arr: pb as unknown[], tag: 'playbook-array' }] : []),
      ]
      for (const { arr, tag } of arrays) {
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue
          const r = item as Record<string, unknown>
          const mA = tryParsePubkey(r.mintA ?? r.mint ?? r.baseMint ?? r.tokenMint)
          if (!mA) continue
          const rawB = r.mintB ?? r.quoteMint
          let mB: PublicKey | null = null
          if (rawB !== undefined && rawB !== null && String(rawB).trim() !== '') {
            mB = tryParsePubkey(rawB)
            // Skip rows with truncated/invalid mintB (e.g. "DZVfZHdtS2...") instead of silently defaulting to toroSOL!
            if (!mB) continue
          } else {
            if (r.poolType === 'ShidA/ShidB') continue
            mB = toroMint
          }
          const pairLabel = String(r.pair ?? r.pairProposed ?? '')
          const parts = pairLabel.split('/').map((s) => s.trim().split(' ')[0])
          const knownSym = (pk: PublicKey) =>
            pk.equals(toroMint) ? 'toroSOL' : pk.equals(USDC_MINT) ? 'USDC' : pk.equals(USDT_MINT) ? 'USDT' : undefined
          addPair({
            mintBase: mA,
            mintQuote: mB,
            symbolHintBase: knownSym(mA) ?? (parts[0] || undefined),
            symbolHintQuote: knownSym(mB) ?? (parts[1] || undefined),
            feeBpsHint: typeof r.feeBps === 'number' ? r.feeBps : typeof r.recommendedDropInFeeBps === 'number' ? r.recommendedDropInFeeBps : undefined,
            seedSolHint: typeof r.seedSol === 'number' && r.seedSol > 0 ? r.seedSol : undefined,
            sourceTag: tag,
          })
        }
      }
    } else if (cli.fromPlaybook) {
      log(`[warn] Playbook not found or unreadable: ${absPath} — falling back to empire scan`)
    }
  }

  // 3. Fallback / supplement from state/empire_3000key_lp_scan.json
  if (pairs.length === 0) {
    const scan = readJsonSafe<{
      launchlabAndDbcAndPump?: {
        pumpFunAndPumpSwap?: {
          liveGraduatedDirectCreatorPools?: { baseMint?: string; baseSymbol?: string }[]
          liveGraduatedSharedPools?: { mint?: string; symbol?: string }[]
        }
      }
    }>(DEFAULT_EMPIRE_SCAN_FILE)
    const ps = scan?.launchlabAndDbcAndPump?.pumpFunAndPumpSwap
    const empireMints: { pk: PublicKey; sym?: string }[] = []
    for (const p of ps?.liveGraduatedDirectCreatorPools ?? []) {
      const pk = tryParsePubkey(p.baseMint)
      if (pk) empireMints.push({ pk, sym: p.baseSymbol })
    }
    for (const p of ps?.liveGraduatedSharedPools ?? []) {
      const pk = tryParsePubkey(p.mint)
      if (pk) empireMints.push({ pk, sym: p.symbol })
    }
    for (const em of empireMints.slice(0, 8)) {
      addPair({ mintBase: em.pk, mintQuote: toroMint, symbolHintBase: em.sym, symbolHintQuote: 'toroSOL', sourceTag: 'empire-scan' })
      addPair({ mintBase: em.pk, mintQuote: USDC_MINT, symbolHintBase: em.sym, symbolHintQuote: 'USDC', sourceTag: 'empire-scan' })
    }
    if (empireMints.length >= 2) {
      addPair({
        mintBase: empireMints[0].pk,
        mintQuote: empireMints[1].pk,
        symbolHintBase: empireMints[0].sym,
        symbolHintQuote: empireMints[1].sym,
        sourceTag: 'empire-scan-cross',
      })
    }
  }

  return pairs.slice(0, cli.maxCandidates)
}

// ------------------------------------------------------------------- MODE 1: --plan
async function runPlanMode(
  conn: Connection,
  cli: CliConfig,
  manager: Keypair,
  orcaAuth: Keypair,
  toroMint: PublicKey,
  navSol: number,
  solUsd: number,
): Promise<void> {
  log('=== 30_dropin_factory --plan (READ-ONLY SCORER & BUDGET AUDIT) ===')
  const budget = await computeDropInBudget(conn, manager.publicKey, orcaAuth.publicKey, solUsd)
  const rawPairs = loadRawCandidatesForPlan(cli, toroMint)
  if (rawPairs.length === 0) {
    throw new Error('No candidate pairs found. Pass --from-playbook or --candidates <mint,...>')
  }

  const [rentWhirlpool, rentVaultT22, rentDynTa, rentPos, rentPosMint, rentAta] = await Promise.all([
    conn.getMinimumBalanceForRentExemption(653),
    conn.getMinimumBalanceForRentExemption(165),
    conn.getMinimumBalanceForRentExemption(148),
    conn.getMinimumBalanceForRentExemption(216),
    conn.getMinimumBalanceForRentExemption(340),
    conn.getMinimumBalanceForRentExemption(165),
  ])
  const newPoolSunkRentSol = (rentWhirlpool + 2 * rentVaultT22 + 3 * rentDynTa) / LAMPORTS_PER_SOL
  const recoverableRentSol = (rentPos + rentPosMint + 2 * rentAta) / LAMPORTS_PER_SOL

  log(
    `Budget: realizedNet=${budget.totalRealizedNetProfitSol.toFixed(5)} SOL | 20% DropInBudget=${budget.grossDropInBudgetSol.toFixed(5)} SOL ` +
      `(active=${budget.activeFactoryAllocatedSol.toFixed(5)}, rem=${budget.remainingDropInBudgetSol.toFixed(5)}) | ` +
      `331n=${budget.live331Sol.toFixed(5)} SOL (floor=${budget.hardFloorSol.toFixed(2)}, headroom=${budget.solHeadroomAboveFloorSol.toFixed(5)}) | ` +
      `effectiveAvail=${budget.effectiveAvailableBudgetSol.toFixed(5)} SOL`,
  )
  log(`Rent (live mainnet RPC): newPoolSunk=${newPoolSunkRentSol.toFixed(5)} SOL ($${(newPoolSunkRentSol * solUsd).toFixed(2)}), dormantReactivate=0.00000 SOL ($0.00), recoverable=${recoverableRentSol.toFixed(5)} SOL`)

  const allMints = rawPairs.flatMap((p) => [p.mintBase.toBase58(), p.mintQuote.toBase58()])
  const dexMap = await fetchDexScreenerBatch(allMints)
  const mintSafetyCache = new Map<string, MintSafetyReport>()

  const getMintSafety = async (pk: PublicKey): Promise<MintSafetyReport> => {
    const k = pk.toBase58()
    const hit = mintSafetyCache.get(k)
    if (hit) return hit
    const maxBps = pk.equals(toroMint) ? 250 : 0
    const rep = await inspectMintOnChain(conn, pk, maxBps)
    mintSafetyCache.set(k, rep)
    return rep
  }

  // Already-tracked live pairs in graph_bridge_rigs.json & kingmaker_rigs.json
  const activePairKeys = new Set<string>()
  const gb = readJsonSafe<{ rigs?: { tokenMintA?: string; tokenMintB?: string; status?: string }[] }>(GRAPH_BRIDGE_RIGS_FILE)
  for (const r of gb?.rigs ?? []) {
    if (r.status === 'live' && r.tokenMintA && r.tokenMintB) {
      const m1 = tryParsePubkey(r.tokenMintA)
      const m2 = tryParsePubkey(r.tokenMintB)
      if (m1 && m2) {
        const [a, b] = orderMints(m1, m2)
        activePairKeys.add(`${a.toBase58()}:${b.toBase58()}`)
      }
    }
  }
  const kr = readJsonSafe<{ rigs?: { tokenMintA?: string; tokenMintB?: string; status?: string }[] }>(KINGMAKER_RIGS_FILE)
  for (const r of kr?.rigs ?? []) {
    if (r.tokenMintA && r.tokenMintB) {
      const m1 = tryParsePubkey(r.tokenMintA)
      const m2 = tryParsePubkey(r.tokenMintB)
      if (m1 && m2) {
        const [a, b] = orderMints(m1, m2)
        activePairKeys.add(`${a.toBase58()}:${b.toBase58()}`)
      }
    }
  }

  const scored: PlannedCandidateScore[] = []
  for (const rp of rawPairs) {
    const [sBase, sQuote] = await Promise.all([getMintSafety(rp.mintBase), getMintSafety(rp.mintQuote)])
    const [mintA, mintB] = orderMints(rp.mintBase, rp.mintQuote)
    const sA = mintA.equals(rp.mintBase) ? sBase : sQuote
    const sB = mintB.equals(rp.mintBase) ? sBase : sQuote
    const pairClass = classifyPair(rp.mintBase, rp.mintQuote, toroMint)

    const dexBase = dexMap.get(rp.mintBase.toBase58())
    const dexQuote = dexMap.get(rp.mintQuote.toBase58())
    const symBase = rp.symbolHintBase ?? (rp.mintBase.equals(toroMint) ? 'toroSOL' : dexBase?.symbol ?? rp.mintBase.toBase58().slice(0, 6))
    const symQuote =
      rp.symbolHintQuote ??
      (rp.mintQuote.equals(toroMint)
        ? 'toroSOL'
        : rp.mintQuote.equals(USDC_MINT)
          ? 'USDC'
          : rp.mintQuote.equals(USDT_MINT)
            ? 'USDT'
            : dexQuote?.symbol ?? rp.mintQuote.toBase58().slice(0, 6))

    const pxBaseUsd = rp.mintBase.equals(toroMint)
      ? navSol * solUsd
      : rp.mintBase.equals(USDC_MINT) || rp.mintBase.equals(USDT_MINT)
        ? 1.0
        : dexBase?.priceUsd ?? 0
    const pxQuoteUsd = rp.mintQuote.equals(toroMint)
      ? navSol * solUsd
      : rp.mintQuote.equals(USDC_MINT) || rp.mintQuote.equals(USDT_MINT)
        ? 1.0
        : dexQuote?.priceUsd ?? 0
    const pxAUsd = mintA.equals(rp.mintBase) ? pxBaseUsd : pxQuoteUsd
    const pxBUsd = mintB.equals(rp.mintBase) ? pxBaseUsd : pxQuoteUsd
    const spotPriceBPerA = pxAUsd > 0 && pxBUsd > 0 ? pxAUsd / pxBUsd : null

    // Live on-chain 12N pool detection
    const existingMatches = await detectExisting12nPoolsForPair(
      orcaAuth.publicKey,
      mintA,
      mintB,
      sA.decimals,
      sB.decimals,
      spotPriceBPerA,
    )
    const dormantHit = existingMatches.find((m) => m.reactivationEligible)
    const activeHit = existingMatches.find((m) => !m.isDormant)
    const pairKey = `${mintA.toBase58()}:${mintB.toBase58()}`
    const alreadyActive = activePairKeys.has(pairKey) || Boolean(activeHit)

    const deploymentMode: PlannedCandidateScore['deploymentMode'] = alreadyActive
      ? 'ALREADY_ACTIVE_12N'
      : dormantHit
        ? 'REACTIVATE_DORMANT_12N'
        : 'NEW_12N_WHIRLPOOL'

    const targetConfig = dormantHit
      ? dormantHit.config
      : activeHit
        ? activeHit.config
        : DEFAULT_BRIDGE_CONFIG.toBase58()
    const tickSpacing = dormantHit ? dormantHit.tickSpacing : cli.tickSpacing
    const targetWhirlpool = dormantHit
      ? dormantHit.pool
      : activeHit
        ? activeHit.pool
        : deriveWhirlpoolPda(DEFAULT_BRIDGE_CONFIG, mintA, mintB, tickSpacing).toBase58()

    // Volume & tx activity: for ShidA/ShidB combine both spokes' external activity; else base spoke
    const vol24hUsd =
      pairClass === 'ShidA/ShidB'
        ? Math.min(dexBase?.vol24hUsd ?? 0, dexQuote?.vol24hUsd ?? 0) + 0.5 * Math.abs((dexBase?.vol24hUsd ?? 0) - (dexQuote?.vol24hUsd ?? 0))
        : dexBase?.vol24hUsd ?? 0
    const tx24h =
      pairClass === 'ShidA/ShidB' ? (dexBase?.tx24h ?? 0) + (dexQuote?.tx24h ?? 0) : dexBase?.tx24h ?? 0
    const liqUsd =
      pairClass === 'ShidA/ShidB'
        ? Math.min(dexBase?.liqUsd ?? 0, dexQuote?.liqUsd ?? 0)
        : dexBase?.liqUsd ?? 0

    // Jupiter 2-way probe (0.01 SOL <-> baseMint, and if ShidA/ShidB also probe quoteMint!)
    const jupBase = await probeJupiter2Way(WSOL_MINT.toBase58(), rp.mintBase.toBase58(), '10000000')
    await sleep(250)
    let jupQuoteOk = true
    if (pairClass === 'ShidA/ShidB') {
      const jq = await probeJupiter2Way(WSOL_MINT.toBase58(), rp.mintQuote.toBase58(), '10000000')
      jupQuoteOk = jq.ok
      await sleep(250)
    }
    const jup2WayOk = jupBase.ok && jupQuoteOk

    const closedHooksCount = (sBase.hasClosedTransferHook ? 1 : 0) + (sQuote.hasClosedTransferHook ? 1 : 0)
    const mintSafetyOk = sBase.safe && sQuote.safe
    const volumeOrTxGateOk = vol24hUsd >= MIN_VOL_24H_USD || tx24h >= MIN_TX_24H

    const feeBps = rp.feeBpsHint ?? cli.feeBps
    const bandPct = cli.bandPct ?? defaultBandPctForClass(pairClass)
    const bandWidthW = Number((2 * bandPct).toFixed(4))
    const seedSol = cli.seedSol !== DEFAULT_SEED_SOL ? cli.seedSol : rp.seedSolHint ?? cli.seedSol
    const sunkRentSol = deploymentMode === 'REACTIVATE_DORMANT_12N' ? 0 : newPoolSunkRentSol
    const totalSolOutflowEst = seedSol + sunkRentSol + recoverableRentSol + 0.0008

    const budgetGateOk = totalSolOutflowEst <= budget.remainingDropInBudgetSol
    const floorGateOk = budget.live331Sol - totalSolOutflowEst >= HARD_MIN_POST_TX_SOL

    // TVL/W Jito-Overshoot Law & Yield Projection
    const seedUsd = seedSol * solUsd
    const tvlOverWUsd = bandWidthW > 0 ? seedUsd / bandWidthW : 0
    const epsMinBps = tvlOverWUsd > 0 ? 10_000 * Math.sqrt((2 * JITO_TIP_AND_FEE_USD) / tvlOverWUsd) : 9999
    // Conservative daily turnover flips driven by external volume & tx cadence
    const volTurnover = Math.min(2.0, Math.log10(Math.max(10, vol24hUsd)) * 0.18 + Math.min(0.6, tx24h / 2000))
    const dailyVolThroughPoolSol = seedSol * volTurnover
    const dailyLpAndProtoSol = dailyVolThroughPoolSol * (feeBps / 10_000) // 100% solo LP + 25% proto = 100% captured!
    const estDailyToroBurnSol = pairClass === 'Shid/toroSOL' ? dailyVolThroughPoolSol * 0.02 * 0.4 : 0
    const estDailyYieldSol = dailyLpAndProtoSol + estDailyToroBurnSol
    const paybackDays =
      sunkRentSol === 0 ? 0 : estDailyYieldSol > 0 ? Number((sunkRentSol / estDailyYieldSol).toFixed(1)) : null

    const rejectReasons: string[] = []
    if (alreadyActive) rejectReasons.push('ALREADY_ACTIVE_12N_POOL')
    if (!mintSafetyOk) rejectReasons.push(...sBase.rejectReasons.map((x) => `base:${x}`), ...sQuote.rejectReasons.map((x) => `quote:${x}`))
    if (!jup2WayOk) rejectReasons.push(`JUP_2WAY_FAIL(${jupBase.buyStatus}/${jupBase.sellStatus})`)
    if (!volumeOrTxGateOk) rejectReasons.push(`LOW_ACTIVITY(vol=$${vol24hUsd.toFixed(0)}<500,tx=${tx24h}<30)`)

    const eligible = rejectReasons.length === 0
    const reactivateBonus = deploymentMode === 'REACTIVATE_DORMANT_12N' ? 20 : 0
    const toroBonus = pairClass === 'Shid/toroSOL' ? 12 : pairClass === 'ShidA/ShidB' ? 8 : 5
    const velScore = Math.min(45, Math.log10(Math.max(1, vol24hUsd + 1)) * 6.5 + Math.min(18, Math.log10(Math.max(1, tx24h + 1)) * 4.5))
    const depthScore = Math.min(20, Math.max(0, 20 - epsMinBps / 15))
    const rawScore = eligible ? Math.min(100, Math.round(velScore + depthScore + toroBonus + reactivateBonus)) : 0

    scored.push({
      rank: 0,
      pair: `${symBase}/${symQuote}`,
      pairClass,
      mintBase: rp.mintBase.toBase58(),
      mintQuote: rp.mintQuote.toBase58(),
      mintA: mintA.toBase58(),
      mintB: mintB.toBase58(),
      symbolBase: symBase,
      symbolQuote: symQuote,
      deploymentMode,
      existing12nPool: dormantHit?.pool ?? activeHit?.pool ?? null,
      targetConfig,
      targetWhirlpool,
      tickSpacing,
      feeBps,
      bandPct,
      bandWidthW,
      seedSol: Number(seedSol.toFixed(4)),
      sunkRentSol: Number(sunkRentSol.toFixed(5)),
      recoverableRentSol: Number(recoverableRentSol.toFixed(5)),
      totalSolOutflowEst: Number(totalSolOutflowEst.toFixed(5)),
      vol24hUsd: Number(vol24hUsd.toFixed(2)),
      tx24h,
      liqUsd: Number(liqUsd.toFixed(2)),
      jup2WayOk,
      jupRoundTripLossPct: jupBase.roundTripLossPct,
      closedHooksCount,
      mintSafetyOk,
      volumeOrTxGateOk,
      budgetGateOk,
      floorGateOk,
      eligible,
      rejectReasons,
      tvlOverWUsd: Number(tvlOverWUsd.toFixed(2)),
      epsMinBps: Number(epsMinBps.toFixed(1)),
      estDailyYieldSol: Number(estDailyYieldSol.toFixed(6)),
      estDailyToroBurnSol: Number(estDailyToroBurnSol.toFixed(6)),
      paybackDays,
      score: rawScore,
      sourceTag: rp.sourceTag,
    })
  }

  scored.sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score || b.vol24hUsd - a.vol24hUsd)
  scored.forEach((s, idx) => {
    s.rank = idx + 1
  })

  log('\n=== RANKED DROP-IN CANDIDATES ===')
  for (const c of scored) {
    const status = c.eligible ? `ELIGIBLE(score=${c.score})` : `REJECT(${c.rejectReasons.join(';')})`
    const budgetTag = c.budgetGateOk && c.floorGateOk ? 'BUDGET+FLOOR_OK' : `CAP(budget=${c.budgetGateOk},floor=${c.floorGateOk})`
    log(
      `  #${String(c.rank).padStart(2)} ${c.pair.padEnd(20)} [${c.pairClass.padEnd(12)}] ${c.deploymentMode.padEnd(23)} ` +
        `vol=$${Math.round(c.vol24hUsd).toLocaleString().padStart(10)} tx=${String(c.tx24h).padStart(6)} ` +
        `sunk=${c.sunkRentSol.toFixed(4)}SOL TVL/W=$${c.tvlOverWUsd.toFixed(1)} eps=${c.epsMinBps}bp ` +
        `pb=${c.paybackDays ?? 'inf'}d | ${status} | ${budgetTag}`,
    )
  }

  console.log(
    JSON.stringify(
      {
        mode: 'plan',
        dryRun: true,
        solUsd: Number(solUsd.toFixed(4)),
        navSol: Number(navSol.toFixed(6)),
        budget,
        eligibleCount: scored.filter((s) => s.eligible).length,
        dormantZeroRentCount: scored.filter((s) => s.deploymentMode === 'REACTIVATE_DORMANT_12N').length,
        candidates: scored,
      },
      null,
      2,
    ),
  )
}

// ------------------------------------------------------------------- MODE 2: --deploy
async function runDeployMode(
  conn: Connection,
  cli: CliConfig,
  manager: Keypair,
  orcaAuth: Keypair,
  toroMint: PublicKey,
  stakePoolPk: PublicKey,
  sp: Awaited<ReturnType<typeof fetchStakePoolState>>,
  navSol: number,
  t22ToroBps: number,
  solUsd: number,
): Promise<void> {
  if (!cli.mint || !cli.quote) {
    throw new Error('--deploy requires --mint <MINT> and --quote <toroSOL|USDC|MINTB>')
  }
  const baseMint = tryParsePubkey(cli.mint)
  if (!baseMint) throw new Error(`Invalid --mint pubkey: ${cli.mint}`)
  const quoteResolved = resolveQuoteMint(cli.quote, toroMint)
  const quoteMint = quoteResolved.mint
  if (baseMint.equals(quoteMint)) throw new Error('Base mint and quote mint cannot be identical')

  const modeLabel = cli.execute ? 'LIVE MAINNET EXECUTE' : 'DRY-RUN SIMULATION'
  log(`=== 30_dropin_factory --deploy (${modeLabel}) | base=${baseMint.toBase58()} quote=${quoteResolved.symbol} seed=${cli.seedSol} SOL ===`)
  if (cli.explicitExecute && !cli.execute) {
    log('[guardrail] Fail-closed: BOTH DRY_RUN=0 AND --execute (without --dry-run) required for live -> FORCING DRY-RUN')
  }

  const protectedSet = loadProtectedPoolsAndPositions()
  const [mintA, mintB] = orderMints(baseMint, quoteMint)
  const pairClass = classifyPair(baseMint, quoteMint, toroMint)

  // 1. Live on-chain Mint & T22 safety inspection
  const [safeA, safeB, dexMap, budget] = await Promise.all([
    inspectMintOnChain(conn, mintA, mintA.equals(toroMint) ? 250 : 0),
    inspectMintOnChain(conn, mintB, mintB.equals(toroMint) ? 250 : 0),
    fetchDexScreenerBatch([mintA.toBase58(), mintB.toBase58()]),
    computeDropInBudget(conn, manager.publicKey, orcaAuth.publicKey, solUsd),
  ])
  if (!safeA.safe) throw new Error(`SAFETY REJECT mintA (${mintA.toBase58()}): ${safeA.rejectReasons.join(', ')}`)
  if (!safeB.safe) throw new Error(`SAFETY REJECT mintB (${mintB.toBase58()}): ${safeB.rejectReasons.join(', ')}`)

  const symA = mintA.equals(toroMint)
    ? 'toroSOL'
    : mintA.equals(USDC_MINT)
      ? 'USDC'
      : mintA.equals(USDT_MINT)
        ? 'USDT'
        : dexMap.get(mintA.toBase58())?.symbol ?? mintA.toBase58().slice(0, 6)
  const symB = mintB.equals(toroMint)
    ? 'toroSOL'
    : mintB.equals(USDC_MINT)
      ? 'USDC'
      : mintB.equals(USDT_MINT)
        ? 'USDT'
        : dexMap.get(mintB.toBase58())?.symbol ?? mintB.toBase58().slice(0, 6)

  // 2. Entry filter check (DexScreener 24h + Jupiter 2-way 200)
  const dexBase = dexMap.get(baseMint.toBase58())
  const dexQuote = dexMap.get(quoteMint.toBase58())
  const vol24hUsd = dexBase?.vol24hUsd ?? 0
  const tx24h = pairClass === 'ShidA/ShidB' ? (dexBase?.tx24h ?? 0) + (dexQuote?.tx24h ?? 0) : dexBase?.tx24h ?? 0
  if (!cli.allowStaleEntryFilter && vol24hUsd < MIN_VOL_24H_USD && tx24h < MIN_TX_24H) {
    throw new Error(`ENTRY FILTER REJECT ${symA}/${symB}: vol24h=$${vol24hUsd} (<$500) AND tx24h=${tx24h} (<30)`)
  }
  const jupBaseProbe = await probeJupiter2Way(WSOL_MINT.toBase58(), baseMint.toBase58(), '10000000')
  if (!jupBaseProbe.ok) {
    throw new Error(`JUPITER 2-WAY REJECT ${baseMint.toBase58()}: status=${jupBaseProbe.buyStatus}/${jupBaseProbe.sellStatus} (${jupBaseProbe.error})`)
  }
  if (!quoteMint.equals(toroMint) && !quoteMint.equals(WSOL_MINT)) {
    const jupQuoteProbe = await probeJupiter2Way(WSOL_MINT.toBase58(), quoteMint.toBase58(), '10000000')
    if (!jupQuoteProbe.ok) {
      throw new Error(`JUPITER 2-WAY REJECT ${quoteMint.toBase58()}: status=${jupQuoteProbe.buyStatus}/${jupQuoteProbe.sellStatus}`)
    }
  }

  // 3. Price discovery via live Jupiter quotes (halfSeedSol per side)
  const halfSeedSol = cli.seedSol / 2
  const halfSeedLamports = BigInt(Math.max(5_000_000, Math.round(halfSeedSol * LAMPORTS_PER_SOL)))

  const priceSideInSol = async (
    mint: PublicKey,
    decimals: number,
  ): Promise<{ solPerUi: number; estOutAtomsForHalfSeed: bigint; quote: JupQuoteResponse | null }> => {
    if (mint.equals(WSOL_MINT)) {
      return { solPerUi: 1.0, estOutAtomsForHalfSeed: halfSeedLamports, quote: null }
    }
    if (mint.equals(toroMint)) {
      const estAtoms = BigInt(Math.floor((halfSeedSol / navSol) * 1e9))
      return { solPerUi: navSol, estOutAtomsForHalfSeed: estAtoms, quote: null }
    }
    const q = await fetchJupiterQuote(WSOL_MINT.toBase58(), mint.toBase58(), halfSeedLamports.toString(), 250)
    const outAtoms = BigInt(q.outAmount)
    const ui = Number(outAtoms) / 10 ** decimals
    if (ui <= 0) throw new Error(`Zero Jupiter quote output for ${mint.toBase58()}`)
    return { solPerUi: halfSeedSol / ui, estOutAtomsForHalfSeed: outAtoms, quote: q }
  }

  const [sideA, sideB] = await Promise.all([priceSideInSol(mintA, safeA.decimals), priceSideInSol(mintB, safeB.decimals)])
  const spotPriceBPerA = sideA.solPerUi / sideB.solPerUi // tokenB per 1 tokenA

  // 4. Detect dormant 12N pool ($0.00 sunk rent!) vs new sLWvboLY Whirlpool
  const existing12n = await detectExisting12nPoolsForPair(
    orcaAuth.publicKey,
    mintA,
    mintB,
    safeA.decimals,
    safeB.decimals,
    spotPriceBPerA,
  )
  const dormantHit = existing12n.find((m) => m.reactivationEligible)
  const activeHit = existing12n.find((m) => !m.isDormant)
  if (activeHit && cli.execute) {
    throw new Error(`ACTIVE 12N POOL ALREADY EXISTS for ${symA}/${symB}: ${activeHit.pool} (L=${activeHit.liquidity})`)
  }

  const targetConfig = dormantHit ? new PublicKey(dormantHit.config) : DEFAULT_BRIDGE_CONFIG
  const tickSpacing = dormantHit ? dormantHit.tickSpacing : cli.tickSpacing
  const whirlpoolPda = dormantHit
    ? new PublicKey(dormantHit.pool)
    : deriveWhirlpoolPda(targetConfig, mintA, mintB, tickSpacing)
  const feeTierPda = deriveFeeTierPda(targetConfig, tickSpacing)

  if (protectedSet.pools.has(whirlpoolPda.toBase58())) {
    throw new Error(`HARD GUARDRAIL: derived pool ${whirlpoolPda.toBase58()} is a protected Flagship/Kingmaker pool!`)
  }

  const ataA = deriveAta(manager.publicKey, mintA, safeA.tokenProgram)
  const ataB = deriveAta(manager.publicKey, mintB, safeB.tokenProgram)
  const [poolAcc, ftAcc, balA, balB] = await Promise.all([
    conn.getAccountInfo(whirlpoolPda, 'confirmed'),
    conn.getAccountInfo(feeTierPda, 'confirmed'),
    getTokenBalanceAndWithheld(conn, ataA),
    getTokenBalanceAndWithheld(conn, ataB),
  ])

  const isReactivation = Boolean(poolAcc)
  const existingWp = poolAcc ? parseWhirlpool(Buffer.from(poolAcc.data)) : null
  const initSqrtPrice = existingWp ? existingWp.sqrtPrice : priceToSqrtPriceX64(spotPriceBPerA, safeA.decimals, safeB.decimals)
  const initPrice = existingWp ? sqrtPriceX64ToPrice(existingWp.sqrtPrice, safeA.decimals, safeB.decimals) : spotPriceBPerA
  const initTick = existingWp ? existingWp.tickCurrentIndex : priceToTickIndex(initPrice, safeA.decimals, safeB.decimals)

  const bandPct = cli.bandPct ?? defaultBandPctForClass(pairClass)
  const tickLower = alignTickFloor(priceToTickIndex(initPrice * (1 - bandPct), safeA.decimals, safeB.decimals), tickSpacing)
  const tickUpper = alignTickCeil(priceToTickIndex(initPrice * (1 + bandPct), safeA.decimals, safeB.decimals), tickSpacing)
  if (!(tickLower < initTick && initTick < tickUpper)) {
    throw new Error(`Invalid tick band [${tickLower}, ${initTick}, ${tickUpper}] for ${symA}/${symB}`)
  }
  const taStartLo = getStartTickIndex(tickLower, tickSpacing)
  const taStartHi = getStartTickIndex(tickUpper, tickSpacing)
  const uniqueTaStarts = taStartLo === taStartHi ? [taStartLo] : [taStartLo, taStartHi]

  // Check if we need to acquire tokens for side A / side B
  const planMaxA = (sideA.estOutAtomsForHalfSeed * 96n) / 100n
  const planMaxB = (sideB.estOutAtomsForHalfSeed * 96n) / 100n
  const planLiq = computeLiquidityForAmounts(initSqrtPrice, tickLower, tickUpper, planMaxA, planMaxB)
  if (planLiq.liquidity <= 0n) throw new Error(`Computed planLiq <= 0 for ${symA}/${symB}`)

  const reqGrossA = grossUpT22(planLiq.reqA, safeA.transferFeeBps, 200) + (mintA.equals(toroMint) ? TORO_KEEP_CUSHION_ATOMS : 0n)
  const reqGrossB = grossUpT22(planLiq.reqB, safeB.transferFeeBps, 200) + (mintB.equals(toroMint) ? TORO_KEEP_CUSHION_ATOMS : 0n)
  const shortfallA = reqGrossA > balA.spendable ? reqGrossA - balA.spendable : 0n
  const shortfallB = reqGrossB > balB.spendable ? reqGrossB - balB.spendable : 0n

  const solNeededForA = shortfallA > 0n ? (Number(shortfallA) / 10 ** safeA.decimals) * sideA.solPerUi * 1.02 : 0
  const solNeededForB = shortfallB > 0n ? (Number(shortfallB) / 10 ** safeB.decimals) * sideB.solPerUi * 1.02 : 0

  const [rentFeeTier, rentWhirlpool, rentVault, rentDynTa, rentPos, rentPosMint, rentAta] = await Promise.all([
    conn.getMinimumBalanceForRentExemption(44),
    conn.getMinimumBalanceForRentExemption(653),
    conn.getMinimumBalanceForRentExemption(170),
    conn.getMinimumBalanceForRentExemption(320),
    conn.getMinimumBalanceForRentExemption(216),
    conn.getMinimumBalanceForRentExemption(400),
    conn.getMinimumBalanceForRentExemption(170),
  ])
  const sunkRentLam =
    (!ftAcc ? rentFeeTier : 0) + (isReactivation ? 0 : rentWhirlpool + 2 * rentVault + uniqueTaStarts.length * rentDynTa)
  const recoverableRentLam = rentPos + rentPosMint + rentAta + (!balA.exists ? rentAta : 0) + (!balB.exists ? rentAta : 0)
  const sunkRentSol = sunkRentLam / LAMPORTS_PER_SOL
  const recoverableRentSol = recoverableRentLam / LAMPORTS_PER_SOL
  const estTotalSolOutflow = solNeededForA + solNeededForB + sunkRentSol + recoverableRentSol + 0.0008

  const effectiveGrossBudget = budget.totalRealizedNetProfitSol * cli.budgetPct
  const effectiveRemBudget = Math.max(0, effectiveGrossBudget - budget.activeFactoryAllocatedSol)
  const budgetOk = estTotalSolOutflow <= effectiveRemBudget
  const floorOk = budget.live331Sol - estTotalSolOutflow >= cli.minPostSol

  log(
    `[DEPLOY PLAN ${symA}/${symB}] mode=${isReactivation ? 'REACTIVATE_DORMANT_12N ($0 sunk!)' : 'NEW_12N_WHIRLPOOL'} ` +
      `pool=${whirlpoolPda.toBase58()} cfg=${targetConfig.toBase58().slice(0, 8)} ts=${tickSpacing} fee=${cli.feeBps}bp proto=25%\n` +
      `  Band ±${(bandPct * 100).toFixed(0)}% (W=${(200 * bandPct).toFixed(0)}%): ticks=[${tickLower},${initTick},${tickUpper}] L=${planLiq.liquidity}\n` +
      `  Acquire SOL: sideA(${symA})=${solNeededForA.toFixed(5)} + sideB(${symB})=${solNeededForB.toFixed(5)} | ` +
      `sunkRent=${sunkRentSol.toFixed(5)} | recovRent=${recoverableRentSol.toFixed(5)} | totalOutflow=${estTotalSolOutflow.toFixed(5)} SOL\n` +
      `  Gates: floorOk=${floorOk} (331n=${budget.live331Sol.toFixed(5)} -> estPost=${(budget.live331Sol - estTotalSolOutflow).toFixed(5)} >= ${cli.minPostSol.toFixed(2)}) | ` +
      `budgetOk=${budgetOk} (remBudget=${effectiveRemBudget.toFixed(5)} SOL @ ${(cli.budgetPct * 100).toFixed(0)}%)`,
  )

  if (cli.execute) {
    if (!floorOk) {
      throw new Error(
        `HARD FLOOR BLOCK: estPostSol=${(budget.live331Sol - estTotalSolOutflow).toFixed(5)} < ${cli.minPostSol.toFixed(2)} SOL!`,
      )
    }
    if (!budgetOk) {
      throw new Error(
        `DROPIN BUDGET RING-FENCE BLOCK: outflow=${estTotalSolOutflow.toFixed(5)} > remaining ${(cli.budgetPct * 100).toFixed(0)}% budget=${effectiveRemBudget.toFixed(5)} SOL (lower --seed-sol or pass --budget-pct)!`,
      )
    }
  }

  const txSigs: string[] = []
  const simProofs: Record<string, unknown>[] = []

  // TX 0 / TX 1: Acquire Side A & Side B shortfalls (Sanctum 0% DepositSol for toroSOL; Jupiter for others)
  const acquireSide = async (
    labelSide: string,
    mint: PublicKey,
    ata: PublicKey,
    shortfall: bigint,
    solNeeded: number,
  ) => {
    if (shortfall <= 0n || solNeeded < 0.001) return
    const lam = BigInt(Math.ceil(solNeeded * LAMPORTS_PER_SOL))
    if (mint.equals(toroMint)) {
      const r = await simulateOrSendLegacyStrict(
        conn,
        [
          ixDepositSol({
            stakePool: stakePoolPk,
            reserveStake: sp.reserveStake,
            funder: manager.publicKey,
            destinationTokenAccount: ata,
            managerFeeAccount: sp.managerFeeAccount,
            referrerTokenAccount: ata,
            poolMint: toroMint,
            lamports: lam,
          }),
        ],
        manager,
        [],
        { cuLimit: 100_000, cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS, dryRun: !cli.execute, label: `${symA}/${symB}:mint-${labelSide}` },
      )
      if (r.sig) {
        txSigs.push(r.sig)
        await assertPostTxSolFloor(conn, manager.publicKey, `post-mint-${labelSide}`)
      }
      simProofs.push({ step: `mint-${labelSide}`, sigVerify: true, ok: true, bytes: r.txBytes, cu: r.unitsConsumed, sig: r.sig })
    } else if (!mint.equals(WSOL_MINT)) {
      const q = await fetchJupiterQuote(WSOL_MINT.toBase58(), mint.toBase58(), lam.toString(), 250)
      const r = await simulateOrSendJupiterSwap(conn, q, manager, !cli.execute, `${symA}/${symB}:jup-sol->${labelSide}`)
      if (r.sig) {
        txSigs.push(r.sig)
        await assertPostTxSolFloor(conn, manager.publicKey, `post-swap-${labelSide}`)
      }
      simProofs.push({ step: `swap-${labelSide}`, sigVerify: true, ok: true, bytes: r.txBytes, cu: r.unitsConsumed, sig: r.sig })
    }
  }

  await acquireSide(symA, mintA, ataA, shortfallA, solNeededForA)
  await acquireSide(symB, mintB, ataB, shortfallB, solNeededForB)

  // TX 2: [initFeeTier] + [initPoolV2] + setFeeRate + setProtocolFeeRate(2500) + initDynamicTickArrays
  const vaultAKp = Keypair.generate()
  const vaultBKp = Keypair.generate()
  const feeRateHundredths = Math.round(cli.feeBps * 100)
  const tx2Ixs: TransactionInstruction[] = []
  const tx2ExtraSigners: Signer[] = []

  if (!ftAcc) {
    tx2Ixs.push(
      ixInitializeFeeTier({
        config: targetConfig,
        funder: manager.publicKey,
        feeAuthority: orcaAuth.publicKey,
        tickSpacing,
        defaultFeeRate: feeRateHundredths,
      }),
    )
    tx2ExtraSigners.push(orcaAuth)
  }
  if (!isReactivation) {
    tx2Ixs.push(
      ixInitializePoolV2({
        config: targetConfig,
        tokenMintA: mintA,
        tokenMintB: mintB,
        tokenProgramA: safeA.tokenProgram,
        tokenProgramB: safeB.tokenProgram,
        funder: manager.publicKey,
        tokenVaultA: vaultAKp.publicKey,
        tokenVaultB: vaultBKp.publicKey,
        tickSpacing,
        initialSqrtPrice: initSqrtPrice,
      }),
      ixSetFeeRate({
        config: targetConfig,
        whirlpool: whirlpoolPda,
        feeAuthority: orcaAuth.publicKey,
        feeRate: feeRateHundredths,
      }),
      ixSetProtocolFeeRate({
        config: targetConfig,
        whirlpool: whirlpoolPda,
        feeAuthority: orcaAuth.publicKey,
        protocolFeeRate: DEFAULT_PROTO_FEE_RATE,
      }),
    )
    tx2ExtraSigners.push(orcaAuth, vaultAKp, vaultBKp)
  } else {
    if (existingWp && existingWp.feeRate !== feeRateHundredths) {
      tx2Ixs.push(
        ixSetFeeRate({
          config: targetConfig,
          whirlpool: whirlpoolPda,
          feeAuthority: orcaAuth.publicKey,
          feeRate: feeRateHundredths,
        }),
      )
      tx2ExtraSigners.push(orcaAuth)
    }
    if (existingWp && existingWp.protocolFeeRate !== DEFAULT_PROTO_FEE_RATE) {
      tx2Ixs.push(
        ixSetProtocolFeeRate({
          config: targetConfig,
          whirlpool: whirlpoolPda,
          feeAuthority: orcaAuth.publicKey,
          protocolFeeRate: DEFAULT_PROTO_FEE_RATE,
        }),
      )
      tx2ExtraSigners.push(orcaAuth)
    }
  }
  for (const st of uniqueTaStarts) {
    tx2Ixs.push(
      ixInitializeDynamicTickArray({
        whirlpool: whirlpoolPda,
        funder: manager.publicKey,
        startTickIndex: st,
        idempotent: true,
      }),
    )
  }

  const tx2BytesEst = estimateLegacyTxBytes(tx2Ixs, manager.publicKey, new Set(tx2ExtraSigners.map((s) => s.publicKey.toBase58())).size)
  if (tx2BytesEst > 1232) throw new Error(`TX 2 init/reactivate too large: ${tx2BytesEst} B`)

  const res2 = await simulateOrSendLegacyStrict(conn, tx2Ixs, manager, tx2ExtraSigners, {
    cuLimit: 240_000,
    cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
    dryRun: !cli.execute,
    label: `${symA}/${symB}:${isReactivation ? 'tx2-reactivate-12n' : 'tx2-init-pool-12n'}`,
  })
  if (res2.sig) {
    txSigs.push(res2.sig)
    await assertPostTxSolFloor(conn, manager.publicKey, 'post-tx2-init-pool')
  }
  simProofs.push({
    step: isReactivation ? 'tx2-reactivate-pool' : 'tx2-init-pool',
    sigVerify: true,
    ok: true,
    bytes: res2.txBytes,
    cu: res2.unitsConsumed,
    sig: res2.sig,
  })

  // TX 3: openPositionWithTokenExtensions + increaseLiquidityV2 [+ toroSOL withheld recovery]
  const posMintKp = Keypair.generate()
  const posPda = derivePositionPda(posMintKp.publicKey)
  const posTokenAta = deriveAta(manager.publicKey, posMintKp.publicKey, TOKEN_2022_PROGRAM)

  const buildTx3Ixs = (wpVaultA: PublicKey, wpVaultB: PublicKey, liq: bigint, maxA: bigint, maxB: bigint) => {
    const ixs: TransactionInstruction[] = [
      ixOpenPositionWithTokenExtensions({
        funder: manager.publicKey,
        owner: manager.publicKey,
        positionMint: posMintKp.publicKey,
        whirlpool: whirlpoolPda,
        tickLowerIndex: tickLower,
        tickUpperIndex: tickUpper,
        withTokenMetadata: true,
      }),
      ixIncreaseLiquidityV2({
        whirlpool: whirlpoolPda,
        tokenProgramA: safeA.tokenProgram,
        tokenProgramB: safeB.tokenProgram,
        positionAuthority: manager.publicKey,
        position: posPda,
        positionTokenAccount: posTokenAta,
        tokenMintA: mintA,
        tokenMintB: mintB,
        tokenOwnerAccountA: ataA,
        tokenOwnerAccountB: ataB,
        tokenVaultA: wpVaultA,
        tokenVaultB: wpVaultB,
        tickArrayLower: deriveTickArrayPda(whirlpoolPda, taStartLo),
        tickArrayUpper: deriveTickArrayPda(whirlpoolPda, taStartHi),
        liquidityAmount: liq,
        tokenMaxA: maxA,
        tokenMaxB: maxB,
      }),
    ]
    if (mintA.equals(toroMint) || mintB.equals(toroMint)) {
      const toroAta = mintA.equals(toroMint) ? ataA : ataB
      const toroVault = mintA.equals(toroMint) ? wpVaultA : wpVaultB
      ixs.push(
        ixWithdrawWithheldFromAccounts({
          mint: toroMint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [toroAta, toroVault],
        }),
      )
    }
    return ixs
  }

  if (!cli.execute) {
    const dryTx3Ixs = buildTx3Ixs(
      existingWp?.tokenVaultA ?? vaultAKp.publicKey,
      existingWp?.tokenVaultB ?? vaultBKp.publicKey,
      planLiq.liquidity,
      grossUpT22(planLiq.reqA, safeA.transferFeeBps, 200),
      grossUpT22(planLiq.reqB, safeB.transferFeeBps, 200),
    )
    const tx3Bytes = estimateLegacyTxBytes(dryTx3Ixs, manager.publicKey, 1)
    if (tx3Bytes > 1232) throw new Error(`TX 3 open+seed exceeds 1232 B (${tx3Bytes} B)`)
    // If reactivating an existing pool AND 331n already holds enough A+B, simulate TX 3 live with sigVerify=true too!
    let tx3SimCu: number | null = null
    if (isReactivation && existingWp && balA.spendable >= reqGrossA && balB.spendable >= reqGrossB) {
      const r3 = await simulateOrSendLegacyStrict(conn, dryTx3Ixs, manager, [posMintKp], {
        cuLimit: 240_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: true,
        label: `${symA}/${symB}:tx3-open+seed-reactivate`,
      })
      tx3SimCu = r3.unitsConsumed
    } else {
      log(
        `  [tx3 dry-run wire check] ${symA}/${symB}: bytes=${tx3Bytes} (<= 1232; full sigVerify=true runs immediately after tx2 in LIVE --execute)`,
      )
    }
    simProofs.push({
      step: 'tx3-open-and-seed',
      sigVerify: tx3SimCu !== null,
      wireBytesOk: tx3Bytes <= 1232,
      bytes: tx3Bytes,
      cu: tx3SimCu,
      sig: null,
    })

    console.log(
      JSON.stringify(
        {
          mode: 'deploy',
          dryRun: true,
          pair: `${symA}/${symB}`,
          pairClass,
          deploymentMode: isReactivation ? 'REACTIVATE_DORMANT_12N' : 'NEW_12N_WHIRLPOOL',
          config: targetConfig.toBase58(),
          whirlpool: whirlpoolPda.toBase58(),
          feeTier: feeTierPda.toBase58(),
          tickSpacing,
          feeBps: cli.feeBps,
          protocolFeeRate: DEFAULT_PROTO_FEE_RATE,
          ticks: [tickLower, initTick, tickUpper],
          bandPct,
          plannedLiquidity: planLiq.liquidity.toString(),
          sunkRentSol: Number(sunkRentSol.toFixed(5)),
          recoverableRentSol: Number(recoverableRentSol.toFixed(5)),
          estTotalSolOutflow: Number(estTotalSolOutflow.toFixed(5)),
          gates: { floorOk, budgetOk, jup2WayOk: true, mintSafetyOk: true },
          budget,
          simProofs,
          stateMutated: false,
        },
        null,
        2,
      ),
    )
    return
  }

  // LIVE TX 3: re-fetch pool & post-swap balances so liquidity fits exact confirmed atoms!
  const [liveWpInfo, postBalA, postBalB] = await Promise.all([
    conn.getAccountInfo(whirlpoolPda, 'confirmed'),
    getTokenBalanceAndWithheld(conn, ataA),
    getTokenBalanceAndWithheld(conn, ataB),
  ])
  if (!liveWpInfo) throw new Error(`Freshly initialized whirlpool ${whirlpoolPda.toBase58()} not found!`)
  const liveWp = parseWhirlpool(Buffer.from(liveWpInfo.data))

  const availA = mintA.equals(toroMint)
    ? ((postBalA.spendable > TORO_KEEP_CUSHION_ATOMS ? postBalA.spendable - TORO_KEEP_CUSHION_ATOMS : postBalA.spendable) *
        BigInt(10_000 - t22ToroBps - 50)) /
      10_000n
    : (postBalA.spendable * 98n) / 100n
  const availB = mintB.equals(toroMint)
    ? ((postBalB.spendable > TORO_KEEP_CUSHION_ATOMS ? postBalB.spendable - TORO_KEEP_CUSHION_ATOMS : postBalB.spendable) *
        BigInt(10_000 - t22ToroBps - 50)) /
      10_000n
    : (postBalB.spendable * 98n) / 100n

  const liveLiq = computeLiquidityForAmounts(liveWp.sqrtPrice, tickLower, tickUpper, availA, availB)
  if (liveLiq.liquidity <= 0n) throw new Error(`Computed liveLiq <= 0 for ${symA}/${symB}`)

  const tx3Ixs = buildTx3Ixs(
    liveWp.tokenVaultA,
    liveWp.tokenVaultB,
    liveLiq.liquidity,
    mintA.equals(toroMint) ? grossUpT22(liveLiq.reqA, t22ToroBps, 200) : postBalA.spendable,
    mintB.equals(toroMint) ? grossUpT22(liveLiq.reqB, t22ToroBps, 200) : postBalB.spendable,
  )

  const res3 = await simulateOrSendLegacyStrict(conn, tx3Ixs, manager, [posMintKp], {
    cuLimit: 240_000,
    cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
    dryRun: false,
    label: `${symA}/${symB}:tx3-open+seed`,
  })
  if (res3.sig) txSigs.push(res3.sig)
  await assertPostTxSolFloor(conn, manager.publicKey, 'post-tx3-open+seed')

  // Verify live on-chain L > 0 & inRange
  const [verWpInfo, verPosInfo] = await Promise.all([
    conn.getAccountInfo(whirlpoolPda, 'confirmed'),
    conn.getAccountInfo(posPda, 'confirmed'),
  ])
  const verWp = parseWhirlpool(Buffer.from(verWpInfo!.data))
  const verPos = parsePosition(Buffer.from(verPosInfo!.data))
  const verAmts = computeAmountsForLiquidity(verWp.sqrtPrice, verPos.tickLowerIndex, verPos.tickUpperIndex, verPos.liquidity)
  const inRange = verPos.tickLowerIndex <= verWp.tickCurrentIndex && verWp.tickCurrentIndex < verPos.tickUpperIndex
  if (!inRange || verPos.liquidity <= 0n || verWp.liquidity <= 0n) {
    throw new Error(`Post-deploy verification failed on ${symA}/${symB}!`)
  }

  const nowIso = new Date().toISOString()
  const rigId = `dropin-${symA.toLowerCase().replace(/[^a-z0-9]/g, '')}-${symB.toLowerCase().replace(/[^a-z0-9]/g, '')}-${whirlpoolPda.toBase58().slice(0, 6).toLowerCase()}`

  // Hot-append to state/graph_bridge_rigs.json (0 daemon restarts — Keeper v2.64 + Fleet v2.68 reload on mtimeMs!)
  const gbState = readJsonSafe<Record<string, unknown> & { rigs?: GraphBridgeRigRecord[] }>(GRAPH_BRIDGE_RIGS_FILE) ?? {
    schemaVersion: '1.0.0',
    updatedAtUtc: nowIso,
    network: 'mainnet-beta',
    operator: manager.publicKey.toBase58(),
    orcaAuthority: orcaAuth.publicKey.toBase58(),
    toroMint: toroMint.toBase58(),
    bridgeConfig: DEFAULT_BRIDGE_CONFIG.toBase58(),
    guardrails: {
      minPostTxSol: HARD_MIN_POST_TX_SOL,
      holosolUntouched: true,
      flagshipUntouched: true,
      vaultKeysUntouched: true,
    },
    rigs: [],
  }
  const newRig: GraphBridgeRigRecord = {
    id: rigId,
    symbol: symA,
    pair: `${symA} / ${symB}`,
    status: 'live',
    config: targetConfig.toBase58(),
    whirlpool: whirlpoolPda.toBase58(),
    feeTier: feeTierPda.toBase58(),
    tickSpacing,
    feeRate: verWp.feeRate,
    feeBps: verWp.feeRate / 100,
    protocolFeeRate: verWp.protocolFeeRate,
    tokenMintA: mintA.toBase58(),
    tokenMintB: mintB.toBase58(),
    tokenSymbolA: symA,
    tokenSymbolB: symB,
    tokenProgramA: safeA.tokenProgram.toBase58(),
    tokenProgramB: safeB.tokenProgram.toBase58(),
    tokenVaultA: verWp.tokenVaultA.toBase58(),
    tokenVaultB: verWp.tokenVaultB.toBase58(),
    position: posPda.toBase58(),
    positionMint: posMintKp.publicKey.toBase58(),
    positionTokenAccount: posTokenAta.toBase58(),
    tickLower: verPos.tickLowerIndex,
    tickUpper: verPos.tickUpperIndex,
    currentTick: verWp.tickCurrentIndex,
    liquidity: verPos.liquidity.toString(),
    poolLiquidity: verWp.liquidity.toString(),
    depositedA: verAmts.reqA.toString(),
    depositedB: verAmts.reqB.toString(),
    depositedUiA: Number((Number(verAmts.reqA) / 10 ** safeA.decimals).toFixed(6)),
    depositedUiB: Number((Number(verAmts.reqB) / 10 ** safeB.decimals).toFixed(9)),
    swapSolSpent: Number((solNeededForA + solNeededForB).toFixed(5)),
    estRentSol: Number((sunkRentSol + recoverableRentSol).toFixed(5)),
    ownedBacking: `Drop-In Factory (${pairClass}, ${isReactivation ? 'dormant-reactivate' : 'new-12N'})`,
    dexScreener24h: {
      liqUsd: dexBase?.liqUsd ?? 0,
      vol24hUsd,
      tx24h,
      pairs: dexBase?.pairsCount ?? 0,
    },
    txSigs,
    deployedAtUtc: nowIso,
  }
  gbState.rigs = [...(gbState.rigs ?? []).filter((r) => r.whirlpool !== newRig.whirlpool), newRig]
  gbState.updatedAtUtc = nowIso
  writeJsonAtomic(GRAPH_BRIDGE_RIGS_FILE, gbState)

  // Persist to state/dropin_factory_ledger.json
  const ledger = loadFactoryLedger(manager.publicKey, orcaAuth.publicKey)
  ledger.entries.push({
    id: rigId,
    pair: `${symA}/${symB}`,
    pairClass,
    origin: 'dropin-factory',
    status: 'live',
    deploymentMode: isReactivation ? 'REACTIVATE_DORMANT_12N' : 'NEW_12N_WHIRLPOOL',
    config: targetConfig.toBase58(),
    whirlpool: whirlpoolPda.toBase58(),
    feeTier: feeTierPda.toBase58(),
    tickSpacing,
    feeRate: verWp.feeRate,
    protocolFeeRate: verWp.protocolFeeRate,
    tokenMintA: mintA.toBase58(),
    tokenMintB: mintB.toBase58(),
    tokenSymbolA: symA,
    tokenSymbolB: symB,
    tokenProgramA: safeA.tokenProgram.toBase58(),
    tokenProgramB: safeB.tokenProgram.toBase58(),
    tokenVaultA: verWp.tokenVaultA.toBase58(),
    tokenVaultB: verWp.tokenVaultB.toBase58(),
    position: posPda.toBase58(),
    positionMint: posMintKp.publicKey.toBase58(),
    positionTokenAccount: posTokenAta.toBase58(),
    tickLower: verPos.tickLowerIndex,
    tickUpper: verPos.tickUpperIndex,
    seedSol: Number((solNeededForA + solNeededForB).toFixed(5)),
    sunkRentSol: Number(sunkRentSol.toFixed(5)),
    recoverableRentSol: Number(recoverableRentSol.toFixed(5)),
    deployedAtUtc: nowIso,
    deployTxSigs: txSigs,
  })
  recomputeLedgerTotals(ledger)
  writeJsonAtomic(FACTORY_LEDGER_FILE, ledger)

  log(`[LIVE DEPLOY COMPLETE] ${rigId} hot-wired into graph_bridge_rigs.json + dropin_factory_ledger.json (0 daemon restarts!)`)
  console.log(JSON.stringify({ mode: 'deploy', dryRun: false, rig: newRig, txSigs }, null, 2))
}

// ------------------------------------------------------------------- MODE 3: --prune
async function runPruneMode(
  conn: Connection,
  cli: CliConfig,
  manager: Keypair,
  orcaAuth: Keypair,
  toroMint: PublicKey,
  navSol: number,
  solUsd: number,
): Promise<void> {
  const modeLabel = cli.execute ? 'LIVE MAINNET EXECUTE' : 'DRY-RUN SIMULATION'
  log(
    `=== 30_dropin_factory --prune (${modeLabel}) | maxAgeHours=${cli.maxAgeHours}h minYieldSol=${cli.minYieldSol} SOL ===`,
  )
  if (cli.explicitExecute && !cli.execute) {
    log('[guardrail] Fail-closed: BOTH DRY_RUN=0 AND --execute (without --dry-run) required for live -> FORCING DRY-RUN')
  }

  const protectedSet = loadProtectedPoolsAndPositions()
  const ledger = loadFactoryLedger(manager.publicKey, orcaAuth.publicKey)
  const owned12nConfigs = await loadOwned12nConfigs(orcaAuth.publicKey)

  // Assemble candidate open positions to evaluate
  const evalList: FactoryLedgerEntry[] = ledger.entries.filter((e) => e.status === 'live')

  const gb = readJsonSafe<{ rigs?: GraphBridgeRigRecord[] }>(GRAPH_BRIDGE_RIGS_FILE)
  if (cli.includeGraphBridges || cli.targetPool) {
    for (const r of gb?.rigs ?? []) {
      if (evalList.some((e) => e.whirlpool === r.whirlpool)) continue
      if (cli.targetPool && r.whirlpool !== cli.targetPool) continue
      evalList.push({
        id: r.id,
        pair: r.pair,
        pairClass: classifyPair(new PublicKey(r.tokenMintA), new PublicKey(r.tokenMintB), toroMint),
        origin: 'graph-bridge-adopted',
        status: 'live',
        deploymentMode: 'NEW_12N_WHIRLPOOL',
        config: r.config,
        whirlpool: r.whirlpool,
        feeTier: r.feeTier,
        tickSpacing: r.tickSpacing,
        feeRate: r.feeRate,
        protocolFeeRate: r.protocolFeeRate,
        tokenMintA: r.tokenMintA,
        tokenMintB: r.tokenMintB,
        tokenSymbolA: r.tokenSymbolA,
        tokenSymbolB: r.tokenSymbolB,
        tokenProgramA: r.tokenProgramA,
        tokenProgramB: r.tokenProgramB,
        tokenVaultA: r.tokenVaultA,
        tokenVaultB: r.tokenVaultB,
        position: r.position,
        positionMint: r.positionMint,
        positionTokenAccount: r.positionTokenAccount,
        tickLower: r.tickLower,
        tickUpper: r.tickUpper,
        seedSol: r.swapSolSpent * 2,
        sunkRentSol: 0.0112,
        recoverableRentSol: 0.00644,
        deployedAtUtc: r.deployedAtUtc,
        deployTxSigs: r.txSigs,
      })
    }
  }

  const filteredList = cli.targetPool ? evalList.filter((e) => e.whirlpool === cli.targetPool) : evalList
  if (filteredList.length === 0) {
    log('No open factory-managed positions to evaluate (pass --include-graph-bridges in DRY_RUN=1 to test against live bridge rigs).')
    console.log(JSON.stringify({ mode: 'prune', dryRun: !cli.execute, evaluatedCount: 0, prunedCount: 0, results: [] }, null, 2))
    return
  }

  const dexMap = await fetchDexScreenerBatch(filteredList.flatMap((e) => [e.tokenMintA, e.tokenMintB]))
  const results: Record<string, unknown>[] = []
  let prunedCount = 0

  for (const entry of filteredList) {
    if (protectedSet.pools.has(entry.whirlpool) || protectedSet.positions.has(entry.position)) {
      log(`[HARD BLOCK] Refusing to prune protected Flagship/Kingmaker pool ${entry.whirlpool}!`)
      continue
    }

    const wpPk = new PublicKey(entry.whirlpool)
    const posPk = new PublicKey(entry.position)
    const posMintPk = new PublicKey(entry.positionMint)
    const posAtaPk = new PublicKey(entry.positionTokenAccount)
    const cfgPk = new PublicKey(entry.config)
    const mintA = new PublicKey(entry.tokenMintA)
    const mintB = new PublicKey(entry.tokenMintB)
    const progA = new PublicKey(entry.tokenProgramA)
    const progB = new PublicKey(entry.tokenProgramB)
    const ataA = deriveAta(manager.publicKey, mintA, progA)
    const ataB = deriveAta(manager.publicKey, mintB, progB)

    const [wpAcc, posAcc, mintAAcc, mintBAcc, ataAAcc, ataBAcc] = await Promise.all([
      conn.getAccountInfo(wpPk, 'confirmed'),
      conn.getAccountInfo(posPk, 'confirmed'),
      conn.getAccountInfo(mintA, 'confirmed'),
      conn.getAccountInfo(mintB, 'confirmed'),
      conn.getAccountInfo(ataA, 'confirmed'),
      conn.getAccountInfo(ataB, 'confirmed'),
    ])

    if (!wpAcc || !posAcc) {
      log(`[skip] ${entry.id}: position or whirlpool already closed on-chain`)
      results.push({ id: entry.id, action: 'already_closed' })
      continue
    }

    const wp = parseWhirlpool(Buffer.from(wpAcc.data))
    const pos = parsePosition(Buffer.from(posAcc.data))
    const decA = mintAAcc ? mintAAcc.data[44] : 6
    const decB = mintBAcc ? mintBAcc.data[44] : 9
    const ageHours = (Date.now() - Date.parse(entry.deployedAtUtc)) / 3_600_000

    // Price per token in SOL for exact yield valuation
    const tokenSolPrice = (mint: PublicKey): number => {
      if (mint.equals(WSOL_MINT)) return 1.0
      if (mint.equals(toroMint)) return navSol
      if (mint.equals(USDC_MINT) || mint.equals(USDT_MINT)) return 1.0 / solUsd
      const usd = dexMap.get(mint.toBase58())?.priceUsd ?? 0
      return solUsd > 0 ? usd / solUsd : 0
    }
    const solPxA = tokenSolPrice(mintA)
    const solPxB = tokenSolPrice(mintB)

    // Compute realizedYieldSol (LP owed + 25% protocol owed + attributed toroSOL T22 vault withheld + ledger claimed)
    const [vaultABal, vaultBBal] = await Promise.all([
      getTokenBalanceAndWithheld(conn, wp.tokenVaultA),
      getTokenBalanceAndWithheld(conn, wp.tokenVaultB),
    ])
    const lpYieldSol = (Number(pos.feeOwedA) / 10 ** decA) * solPxA + (Number(pos.feeOwedB) / 10 ** decB) * solPxB
    const protoYieldSol =
      (Number(wp.protocolFeeOwedA) / 10 ** decA) * solPxA + (Number(wp.protocolFeeOwedB) / 10 ** decB) * solPxB
    const toroWithheldSol =
      mintA.equals(toroMint)
        ? (Number(vaultABal.withheld) / 1e9) * navSol
        : mintB.equals(toroMint)
          ? (Number(vaultBBal.withheld) / 1e9) * navSol
          : 0
    const realizedYieldSol = (entry.claimedYieldSol ?? 0) + lpYieldSol + protoYieldSol + toroWithheldSol

    const isMature = ageHours >= cli.maxAgeHours
    const isUnderperforming = realizedYieldSol < cli.minYieldSol

    log(
      `\n[PRUNE EVAL ${entry.id}] pair=${entry.pair} pool=${entry.whirlpool.slice(0, 8)} age=${ageHours.toFixed(2)}h ` +
        `(min=${cli.maxAgeHours}h) | yield=${realizedYieldSol.toFixed(6)} SOL (lp=${lpYieldSol.toFixed(6)} proto=${protoYieldSol.toFixed(6)} t22=${toroWithheldSol.toFixed(6)}, min=${cli.minYieldSol})`,
    )

    if (!isMature) {
      log(`  -> KEEP (immature: ${ageHours.toFixed(2)}h < ${cli.maxAgeHours}h)`)
      results.push({ id: entry.id, action: 'keep_immature', ageHours: Number(ageHours.toFixed(2)), realizedYieldSol: Number(realizedYieldSol.toFixed(6)) })
      continue
    }
    if (!isUnderperforming) {
      log(`  -> KEEP (winner: ${realizedYieldSol.toFixed(6)} >= ${cli.minYieldSol} SOL)`)
      results.push({ id: entry.id, action: 'keep_winner', ageHours: Number(ageHours.toFixed(2)), realizedYieldSol: Number(realizedYieldSol.toFixed(6)) })
      continue
    }

    // Build Atomic TX A: updateFeesAndRewards + collectFeesV2 + collectProtocolFeesV2 + decreaseLiquidityV2(100%) + closePositionWithTokenExtensions
    const taLower = deriveTickArrayPda(wpPk, getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing))
    const taUpper = deriveTickArrayPda(wpPk, getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing))
    const canCollectProto = owned12nConfigs.has(cfgPk.toBase58())

    const txAIxs: TransactionInstruction[] = []
    if (!ataAAcc) {
      txAIxs.push(createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ataA, manager.publicKey, mintA, progA))
    }
    if (!ataBAcc) {
      txAIxs.push(createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ataB, manager.publicKey, mintB, progB))
    }
    if (pos.liquidity > 0n) {
      txAIxs.push(
        ixUpdateFeesAndRewards({
          whirlpool: wpPk,
          position: posPk,
          tickArrayLower: taLower,
          tickArrayUpper: taUpper,
        }),
      )
    }
    txAIxs.push(
      ixCollectFeesV2({
        whirlpool: wpPk,
        positionAuthority: manager.publicKey,
        position: posPk,
        positionTokenAccount: posAtaPk,
        tokenMintA: mintA,
        tokenMintB: mintB,
        tokenOwnerAccountA: ataA,
        tokenVaultA: wp.tokenVaultA,
        tokenOwnerAccountB: ataB,
        tokenVaultB: wp.tokenVaultB,
        tokenProgramA: progA,
        tokenProgramB: progB,
      }),
    )
    if (canCollectProto) {
      txAIxs.push(
        ixCollectProtocolFeesV2({
          config: cfgPk,
          whirlpool: wpPk,
          collectProtocolFeesAuthority: orcaAuth.publicKey,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          tokenDestinationA: ataA,
          tokenDestinationB: ataB,
          tokenProgramA: progA,
          tokenProgramB: progB,
        }),
      )
    }
    if (pos.liquidity > 0n) {
      txAIxs.push(
        ixDecreaseLiquidityV2({
          whirlpool: wpPk,
          tokenProgramA: progA,
          tokenProgramB: progB,
          positionAuthority: manager.publicKey,
          position: posPk,
          positionTokenAccount: posAtaPk,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenOwnerAccountA: ataA,
          tokenOwnerAccountB: ataB,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          tickArrayLower: taLower,
          tickArrayUpper: taUpper,
          liquidityAmount: pos.liquidity,
          tokenMinA: 0n,
          tokenMinB: 0n,
        }),
      )
    }
    txAIxs.push(
      ixClosePositionWithTokenExtensions({
        positionAuthority: manager.publicKey,
        receiver: manager.publicKey,
        position: posPk,
        positionMint: posMintPk,
        positionTokenAccount: posAtaPk,
      }),
    )
    if (mintA.equals(toroMint) || mintB.equals(toroMint)) {
      const toroAta = mintA.equals(toroMint) ? ataA : ataB
      const toroVault = mintA.equals(toroMint) ? wp.tokenVaultA : wp.tokenVaultB
      txAIxs.push(
        ixWithdrawWithheldFromAccounts({
          mint: toroMint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [toroAta, toroVault],
        }),
      )
    }
    if (mintA.equals(WSOL_MINT) || mintB.equals(WSOL_MINT)) {
      const wsolAta = mintA.equals(WSOL_MINT) ? ataA : ataB
      txAIxs.push(createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
    }

    const txAExtraSigners: Signer[] = canCollectProto ? [orcaAuth] : []
    const preBalA = parseTokenBalanceAndWithheld(ataAAcc ? Buffer.from(ataAAcc.data) : null)
    const preBalB = parseTokenBalanceAndWithheld(ataBAcc ? Buffer.from(ataBAcc.data) : null)

    // Measure exact lamports held in the 3 accounts closed by closePositionWithTokenExtensions (immune to concurrent Keeper slot moves!)
    const [posMintInfo, posAtaInfo] = await Promise.all([
      conn.getAccountInfo(posMintPk, 'confirmed'),
      conn.getAccountInfo(posAtaPk, 'confirmed'),
    ])
    const exactClosedPositionRentSol =
      (posAcc.lamports + (posMintInfo?.lamports ?? 0) + (posAtaInfo?.lamports ?? 0)) / LAMPORTS_PER_SOL

    // Ongoing 1% atomic SOL proceeds split -> Fy61NWqRs2NgMH1vPu6tY518PbBKh6JbN9ydav1QPFay (#523/#524)
    // Tax ONLY freshly realized TX A proceeds (LP fees + collected protocol fees + T22 vault withheld + closed position rent; never re-tax prior claimedYieldSol)
    const txAFreshProceedsSol =
      lpYieldSol + (canCollectProto ? protoYieldSol : 0) + toroWithheldSol + exactClosedPositionRentSol
    const grossProceedsLamA = BigInt(Math.round(txAFreshProceedsSol * LAMPORTS_PER_SOL))
    const splitPlanA = buildAtomicProceedsSplitIx(manager.publicKey, grossProceedsLamA, {
      source: 'dropin',
      includePending: true,
      maxSendLamports: BigInt(Math.floor(exactClosedPositionRentSol * 0.5 * LAMPORTS_PER_SOL)) + 5_000_000n,
    })
    let splitAInline = false
    if (
      splitPlanA.ix &&
      estimateLegacyTxBytes([...txAIxs, splitPlanA.ix], manager.publicKey, txAExtraSigners.length) <= 1215
    ) {
      txAIxs.push(splitPlanA.ix)
      splitAInline = true
    }

    // Tightly bracket simulateTransaction with preBefore & preAfter balance snapshots (eliminates Keeper cross-slot drift!)
    let preBefore331 = 0
    let preAfter331 = 0
    let preRecipientLamA = 0
    let concurrentBalanceMoved = false
    let resA!: Awaited<ReturnType<typeof simulateOrSendLegacyStrict>>
    for (let attempt = 0; attempt < 2; attempt++) {
      const [bal331, balRecip] = await Promise.all([
        conn.getBalance(manager.publicKey, 'confirmed'),
        conn.getBalance(PROCEEDS_SPLIT_RECIPIENT, 'confirmed'),
      ])
      preBefore331 = bal331
      preRecipientLamA = balRecip
      resA = await simulateOrSendLegacyStrict(conn, txAIxs, manager, txAExtraSigners, {
        cuLimit: 320_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: `prune:${entry.id}:txA-close+reclaim`,
        inspectAccounts: [manager.publicKey, ataA, ataB, PROCEEDS_SPLIT_RECIPIENT],
      })
      if (cli.execute) break
      preAfter331 = await conn.getBalance(manager.publicKey, 'confirmed')
      concurrentBalanceMoved = preBefore331 !== preAfter331
      if (!concurrentBalanceMoved) break
      log(`  [retry] Concurrent Keeper wave moved 331n during TX A sim (${preBefore331} -> ${preAfter331}); retrying bracket once...`)
      await sleep(500)
    }

    const post331LamA = resA.postLamports[0] ?? preBefore331
    const postRecipientLamA = resA.postLamports[3] ?? preRecipientLamA
    const simRecipientDeltaLamA = postRecipientLamA - preRecipientLamA
    const simDelta331SolA = (post331LamA - preBefore331) / LAMPORTS_PER_SOL
    const reclaimedPosRentSol = exactClosedPositionRentSol
    const simPostBalA = parseTokenBalanceAndWithheld(resA.postAccounts[1])
    const simPostBalB = parseTokenBalanceAndWithheld(resA.postAccounts[2])
    const pruneSigs: string[] = []
    if (resA.sig) pruneSigs.push(resA.sig)

    if (splitAInline && splitPlanA.sendLamports > 0n) {
      recordAtomicProceedsSplit({
        source: 'dropin',
        grossLamports: grossProceedsLamA,
        sentLamports: splitPlanA.sendLamports,
        splitLamports: splitPlanA.splitLamports,
        signature: resA.sig,
        label: `prune-txA:${entry.id}`,
        dryRun: !cli.execute,
      })
    } else if (splitPlanA.splitLamports > 0n) {
      accruePendingProceedsSplit({
        source: 'dropin',
        grossLamports: grossProceedsLamA,
        splitLamports: splitPlanA.splitLamports,
        label: `prune-txA:${entry.id}`,
        dryRun: !cli.execute,
      })
    }

    log(
      `  [TX A OK] bytes=${resA.txBytes} cu=${resA.unitsConsumed} exactPosRent=+${exactClosedPositionRentSol.toFixed(6)} SOL ` +
        `(simDelta331=${simDelta331SolA >= 0 ? '+' : ''}${simDelta331SolA.toFixed(6)} SOL, concurrentMoved=${concurrentBalanceMoved}) ` +
        `| split=${(Number(splitAInline ? splitPlanA.sendLamports : 0n) / LAMPORTS_PER_SOL).toFixed(6)} SOL -> ${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)} (simRecipDelta=+${simRecipientDeltaLamA} lam) ` +
        `| postA=${simPostBalA.spendable} (+${simPostBalA.spendable - preBalA.spendable}) postB=${simPostBalB.spendable} (+${simPostBalB.spendable - preBalB.spendable})`,
    )

    // TX B: For each non-persistent counter-token, Jupiter swap -> SOL + closeAccount(counterATA)
    const otherLiveMints = new Set<string>()
    for (const r of gb?.rigs ?? []) {
      if (r.whirlpool === entry.whirlpool) continue
      otherLiveMints.add(r.tokenMintA)
      otherLiveMints.add(r.tokenMintB)
    }

    const txBReports: Record<string, unknown>[] = []
    let totalAtaRentReclaimedSol = 0
    let totalRecycledSolFromSwaps = 0

    const sides = [
      { sym: entry.tokenSymbolA, mint: mintA, prog: progA, ata: ataA, preBal: preBalA, simPostBal: simPostBalA },
      { sym: entry.tokenSymbolB, mint: mintB, prog: progB, ata: ataB, preBal: preBalB, simPostBal: simPostBalB },
    ]
    for (const side of sides) {
      const mStr = side.mint.toBase58()
      if (PERSISTENT_KEEP_MINTS.has(mStr) || side.mint.equals(toroMint)) continue

      const sharedWithOtherRig = otherLiveMints.has(mStr)
      const closeCounterAta = !sharedWithOtherRig

      // Live mode: read actual confirmed on-chain balance after TX A; dry-run: use current live balance for sigVerify=true proof + quote full simulated post-close amount!
      const liveBalNow = cli.execute ? await getTokenBalanceAndWithheld(conn, side.ata) : side.preBal
      const swapAmountForLiveProof = cli.execute ? liveBalNow.spendable : liveBalNow.spendable
      const fullRecoveredAtoms = side.simPostBal.spendable

      let fullRecoveredSolQuote = 0
      if (fullRecoveredAtoms > 0n) {
        try {
          const fq = await fetchJupiterQuote(mStr, WSOL_MINT.toBase58(), fullRecoveredAtoms.toString(), 300)
          fullRecoveredSolQuote = Number(fq.outAmount) / LAMPORTS_PER_SOL
        } catch {
          /* ignore quote failure on dust */
        }
      }

      const ataRentLam = closeCounterAta
        ? BigInt(await conn.getMinimumBalanceForRentExemption(side.prog.equals(TOKEN_2022_PROGRAM) ? 170 : 165))
        : 0n
      const ataRentEst = Number(ataRentLam) / LAMPORTS_PER_SOL
      // Tax ONLY reclaimed ATA rent proceeds (never principal swap value!)
      const splitPlanB =
        ataRentLam > 0n
          ? buildAtomicProceedsSplitIx(manager.publicKey, ataRentLam, {
              source: 'dropin',
              includePending: !splitAInline,
            })
          : null

      if (swapAmountForLiveProof > 0n) {
        const [preSwap331, preRecipB] = await Promise.all([
          conn.getBalance(manager.publicKey, 'confirmed'),
          conn.getBalance(PROCEEDS_SPLIT_RECIPIENT, 'confirmed'),
        ])
        const q = await fetchJupiterQuote(mStr, WSOL_MINT.toBase58(), swapAmountForLiveProof.toString(), 300)
        const resB = await simulateOrSendJupiterSwapAndCloseAta(
          conn,
          q,
          manager,
          closeCounterAta ? side.ata : null,
          closeCounterAta ? side.prog : null,
          !cli.execute,
          `prune:${entry.id}:txB-swap-${side.sym}+closeATA`,
          splitPlanB?.ix ?? null,
        )
        if (resB.sig) pruneSigs.push(resB.sig)
        if (splitPlanB && splitPlanB.splitLamports > 0n) {
          if (resB.splitIncludedAtomic && splitPlanB.sendLamports > 0n) {
            recordAtomicProceedsSplit({
              source: 'dropin',
              grossLamports: ataRentLam,
              sentLamports: splitPlanB.sendLamports,
              splitLamports: splitPlanB.splitLamports,
              signature: resB.sig,
              label: `prune-txB-ataRent:${entry.id}`,
              dryRun: !cli.execute,
            })
          } else {
            accruePendingProceedsSplit({
              source: 'dropin',
              grossLamports: ataRentLam,
              splitLamports: splitPlanB.splitLamports,
              label: `prune-txB-ataRent:${entry.id}`,
              dryRun: !cli.execute,
            })
          }
        }
        const deltaSolB = resB.post331Lamports !== null ? (resB.post331Lamports - preSwap331) / LAMPORTS_PER_SOL : Number(q.outAmount) / LAMPORTS_PER_SOL
        const simRecipDeltaB = resB.postSplitRecipientLamports !== null ? resB.postSplitRecipientLamports - preRecipB : 0
        totalAtaRentReclaimedSol += ataRentEst
        totalRecycledSolFromSwaps += cli.execute ? Math.max(0, deltaSolB - ataRentEst) : fullRecoveredSolQuote
        txBReports.push({
          symbol: side.sym,
          mint: mStr,
          simSwapAtoms: swapAmountForLiveProof.toString(),
          fullPostCloseAtoms: fullRecoveredAtoms.toString(),
          fullPostCloseQuoteSol: Number(fullRecoveredSolQuote.toFixed(6)),
          ataClosedAtomic: resB.ataClosedAtomic,
          txBytes: resB.txBytes,
          cu: resB.unitsConsumed,
          simDelta331Sol: Number(deltaSolB.toFixed(6)),
          estAtaRentSol: Number(ataRentEst.toFixed(6)),
          proceedsSplit: {
            recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
            bps: PROCEEDS_SPLIT_BPS,
            atomicInline: resB.splitIncludedAtomic,
            splitLamports: (splitPlanB?.splitLamports ?? 0n).toString(),
            sentLamports: (resB.splitIncludedAtomic ? splitPlanB?.sendLamports ?? 0n : 0n).toString(),
            simRecipientDeltaLamports: simRecipDeltaB,
          },
          sigVerify: true,
          sig: resB.sig,
        })
      } else if (closeCounterAta && liveBalNow.exists && liveBalNow.withheld === 0n) {
        const [preClose331, preRecipClose] = await Promise.all([
          conn.getBalance(manager.publicKey, 'confirmed'),
          conn.getBalance(PROCEEDS_SPLIT_RECIPIENT, 'confirmed'),
        ])
        const closeIxs: TransactionInstruction[] = [
          createCloseAccountInstruction(side.ata, manager.publicKey, manager.publicKey, [], side.prog),
        ]
        let closeSplitInline = false
        if (
          splitPlanB?.ix &&
          estimateLegacyTxBytes([...closeIxs, splitPlanB.ix], manager.publicKey, 0) <= 1215
        ) {
          closeIxs.push(splitPlanB.ix)
          closeSplitInline = true
        }
        const resClose = await simulateOrSendLegacyStrict(
          conn,
          closeIxs,
          manager,
          [],
          {
            cuLimit: 60_000,
            cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
            dryRun: !cli.execute,
            label: `prune:${entry.id}:txB-close-empty-${side.sym}-ATA`,
            inspectAccounts: [manager.publicKey, PROCEEDS_SPLIT_RECIPIENT],
          },
        )
        if (resClose.sig) pruneSigs.push(resClose.sig)
        if (splitPlanB && splitPlanB.splitLamports > 0n) {
          if (closeSplitInline && splitPlanB.sendLamports > 0n) {
            recordAtomicProceedsSplit({
              source: 'dropin',
              grossLamports: ataRentLam,
              sentLamports: splitPlanB.sendLamports,
              splitLamports: splitPlanB.splitLamports,
              signature: resClose.sig,
              label: `prune-txB-emptyAta:${entry.id}`,
              dryRun: !cli.execute,
            })
          } else {
            accruePendingProceedsSplit({
              source: 'dropin',
              grossLamports: ataRentLam,
              splitLamports: splitPlanB.splitLamports,
              label: `prune-txB-emptyAta:${entry.id}`,
              dryRun: !cli.execute,
            })
          }
        }
        const rentBack = ((resClose.postLamports[0] ?? preClose331) - preClose331) / LAMPORTS_PER_SOL
        const simRecipDeltaClose = (resClose.postLamports[1] ?? preRecipClose) - preRecipClose
        totalAtaRentReclaimedSol += Math.max(0, rentBack)
        totalRecycledSolFromSwaps += fullRecoveredSolQuote
        txBReports.push({
          symbol: side.sym,
          mint: mStr,
          simSwapAtoms: '0',
          fullPostCloseAtoms: fullRecoveredAtoms.toString(),
          fullPostCloseQuoteSol: Number(fullRecoveredSolQuote.toFixed(6)),
          ataClosedAtomic: true,
          txBytes: resClose.txBytes,
          cu: resClose.unitsConsumed,
          reclaimedAtaRentSol: Number(rentBack.toFixed(6)),
          proceedsSplit: {
            recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
            bps: PROCEEDS_SPLIT_BPS,
            atomicInline: closeSplitInline,
            splitLamports: (splitPlanB?.splitLamports ?? 0n).toString(),
            sentLamports: (closeSplitInline ? splitPlanB?.sendLamports ?? 0n : 0n).toString(),
            simRecipientDeltaLamports: simRecipDeltaClose,
          },
          sigVerify: true,
          sig: resClose.sig,
        })
      }
    }

    const totalReclaimedRentSol = Math.max(0, reclaimedPosRentSol) + totalAtaRentReclaimedSol

    // On LIVE execution: hot-remove pruned rig from graph_bridge_rigs.json (0 restarts!) + update ledger
    if (cli.execute) {
      await assertPostTxSolFloor(conn, manager.publicKey, `post-prune-${entry.id}`)
      const liveGb = readJsonSafe<Record<string, unknown> & { rigs?: GraphBridgeRigRecord[] }>(GRAPH_BRIDGE_RIGS_FILE)
      if (liveGb && Array.isArray(liveGb.rigs)) {
        liveGb.rigs = liveGb.rigs.filter((r) => r.whirlpool !== entry.whirlpool)
        liveGb.updatedAtUtc = new Date().toISOString()
        writeJsonAtomic(GRAPH_BRIDGE_RIGS_FILE, liveGb)
      }
      const ledgerRec = ledger.entries.find((e) => e.whirlpool === entry.whirlpool && e.status === 'live')
      if (ledgerRec) {
        ledgerRec.status = 'pruned'
        ledgerRec.prunedAtUtc = new Date().toISOString()
        ledgerRec.pruneTxSigs = pruneSigs
        ledgerRec.realizedYieldSolAtPrune = Number(realizedYieldSol.toFixed(6))
        ledgerRec.reclaimedRentSol = Number(totalReclaimedRentSol.toFixed(6))
        ledgerRec.recycledSol = Number(totalRecycledSolFromSwaps.toFixed(6))
        recomputeLedgerTotals(ledger)
        writeJsonAtomic(FACTORY_LEDGER_FILE, ledger)
      }
      log(`[LIVE PRUNE COMPLETE] ${entry.id} removed from graph_bridge_rigs.json (0 daemon restarts!)`)
    }

    prunedCount += 1
    results.push({
      id: entry.id,
      pair: entry.pair,
      whirlpool: entry.whirlpool,
      action: cli.execute ? 'pruned_live' : 'prune_dryrun_sim_ok',
      ageHours: Number(ageHours.toFixed(2)),
      realizedYieldSol: Number(realizedYieldSol.toFixed(6)),
      txA: {
        sigVerify: true,
        bytes: resA.txBytes,
        cu: resA.unitsConsumed,
        exactClosedPositionRentSol: Number(reclaimedPosRentSol.toFixed(6)),
        simDelta331Sol: Number(simDelta331SolA.toFixed(6)),
        concurrentBalanceMoved,
        proceedsSplit: {
          recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
          bps: PROCEEDS_SPLIT_BPS,
          atomicInline: splitAInline,
          grossLamports: grossProceedsLamA.toString(),
          splitLamports: splitPlanA.splitLamports.toString(),
          sentLamports: (splitAInline ? splitPlanA.sendLamports : 0n).toString(),
          simRecipientDeltaLamports: simRecipientDeltaLamA,
        },
        sig: resA.sig,
      },
      txB: txBReports,
      totalReclaimedRentSol: Number(totalReclaimedRentSol.toFixed(6)),
      estRecycledCapitalSol: Number(totalRecycledSolFromSwaps.toFixed(6)),
      stateMutated: cli.execute,
    })
  }

  console.log(
    JSON.stringify(
      {
        mode: 'prune',
        dryRun: !cli.execute,
        maxAgeHours: cli.maxAgeHours,
        minYieldSol: cli.minYieldSol,
        evaluatedCount: filteredList.length,
        prunedCount,
        stateMutated: cli.execute,
        results,
      },
      null,
      2,
    ),
  )
}

// ------------------------------------------------------------------- MODE 4: --deepen (ZERO-RENT increaseLiquidityV2)
const WAVE1_DEEPEN_PRESET: DeepenTarget[] = [
  { pool: 'FrBUDUUWnPE1RBq57SifgxqGnN1rNpBDu2zQsaBvMKYg', addSol: 0.12, label: 'HYPE/toroSOL' },
  { pool: '2oCcTmhR1a3XvtNaNoMk8QJXwyzoNfpZSnks8viKQfG9', addSol: 0.07, label: 'WETH/toroSOL' },
  { pool: '8oTGbivm4YitjtUBPip8z6DX68JCtBGigy5xLnA8Rq3C', addSol: 0.07, label: 'JUP/toroSOL' },
  { pool: 'CoLKiDQNvdVLELYSW4Cyt4L62TzWZVTGqK1VUuwP2Ykn', addSol: 0.07, label: 'Bonk/toroSOL' },
  { pool: 'GHqif3iYrrCospeATqUWsS76J8xVQMbh2SU4Fk8cWCz1', addSol: 0.06, label: 'CARDS/toroSOL' },
  { pool: 'EzNLiuxQV11kdcoNYGXMSikqDQmuKCBR6keor94sp6YM', addSol: 0.07, label: 'LIQENG/BUCKINGHAM' },
]

async function runDeepenMode(
  conn: Connection,
  cli: CliConfig,
  manager: Keypair,
  orcaAuth: Keypair,
  toroMint: PublicKey,
  stakePoolPk: PublicKey,
  sp: Awaited<ReturnType<typeof fetchStakePoolState>>,
  navSol: number,
  t22ToroBps: number,
  solUsd: number,
): Promise<void> {
  const modeLabel = cli.execute ? 'LIVE MAINNET EXECUTE' : 'DRY-RUN SIMULATION'
  const targets: DeepenTarget[] = cli.deepenTargets.length > 0 ? cli.deepenTargets : cli.deepenWave1 ? WAVE1_DEEPEN_PRESET : []
  if (targets.length === 0) {
    throw new Error('--deepen requires --pool <PK> --add-sol <N>, --batch <pk:sol,...>, or --wave1')
  }

  log(
    `=== 30_dropin_factory --deepen (${modeLabel}, $0.00 RENT increaseLiquidityV2) | targets=${targets.length} minPostSol=${cli.minPostSol.toFixed(2)} SOL ===`,
  )
  if (cli.explicitExecute && !cli.execute) {
    log('[guardrail] Fail-closed: BOTH DRY_RUN=0 AND --execute (without --dry-run) required for live -> FORCING DRY-RUN')
  }

  const protectedSet = loadProtectedPoolsAndPositions()
  const ledger = loadFactoryLedger(manager.publicKey, orcaAuth.publicKey)
  const gbState = readJsonSafe<Record<string, unknown> & { rigs?: GraphBridgeRigRecord[] }>(GRAPH_BRIDGE_RIGS_FILE)
  const budget = await computeDropInBudget(conn, manager.publicKey, orcaAuth.publicKey, solUsd)
  const effectiveGrossBudget = budget.totalRealizedNetProfitSol * cli.budgetPct
  let remainingBudget = Math.max(0, effectiveGrossBudget - budget.activeFactoryAllocatedSol)

  const results: Record<string, unknown>[] = []
  let deepenedCount = 0

  for (const tgt of targets) {
    const wpPk = tryParsePubkey(tgt.pool)
    if (!wpPk) throw new Error(`Invalid pool pubkey in --deepen: ${tgt.pool}`)
    if (protectedSet.pools.has(wpPk.toBase58())) {
      throw new Error(`HARD GUARDRAIL: refusing to --deepen protected Flagship/Kingmaker pool ${wpPk.toBase58()}!`)
    }

    const gbRig = (gbState?.rigs ?? []).find((r) => r.whirlpool === wpPk.toBase58())
    const ledRec = ledger.entries.find((e) => e.whirlpool === wpPk.toBase58() && e.status === 'live')
    if (!gbRig && !ledRec) {
      throw new Error(`Pool ${wpPk.toBase58()} not found in graph_bridge_rigs.json or dropin_factory_ledger.json`)
    }

    const posPk = new PublicKey(gbRig?.position ?? ledRec!.position)
    const posAtaPk = new PublicKey(gbRig?.positionTokenAccount ?? ledRec!.positionTokenAccount)
    const mintA = new PublicKey(gbRig?.tokenMintA ?? ledRec!.tokenMintA)
    const mintB = new PublicKey(gbRig?.tokenMintB ?? ledRec!.tokenMintB)
    const progA = new PublicKey(gbRig?.tokenProgramA ?? ledRec!.tokenProgramA)
    const progB = new PublicKey(gbRig?.tokenProgramB ?? ledRec!.tokenProgramB)
    const symA = gbRig?.tokenSymbolA ?? ledRec!.tokenSymbolA
    const symB = gbRig?.tokenSymbolB ?? ledRec!.tokenSymbolB
    const pairLabel = tgt.label ?? `${symA}/${symB}`
    const ataA = deriveAta(manager.publicKey, mintA, progA)
    const ataB = deriveAta(manager.publicKey, mintB, progB)

    const [wpAcc, posAcc, safeA, safeB, balA, balB, liveSolLam] = await Promise.all([
      conn.getAccountInfo(wpPk, 'confirmed'),
      conn.getAccountInfo(posPk, 'confirmed'),
      inspectMintOnChain(conn, mintA, mintA.equals(toroMint) ? 250 : 0),
      inspectMintOnChain(conn, mintB, mintB.equals(toroMint) ? 250 : 0),
      getTokenBalanceAndWithheld(conn, ataA),
      getTokenBalanceAndWithheld(conn, ataB),
      conn.getBalance(manager.publicKey, 'confirmed'),
    ])
    if (!wpAcc || !posAcc) throw new Error(`Pool or Position missing on-chain for ${pairLabel}`)
    if (!safeA.safe || !safeB.safe) {
      throw new Error(`SAFETY REJECT ${pairLabel}: ${[...safeA.rejectReasons, ...safeB.rejectReasons].join(', ')}`)
    }

    const wp = parseWhirlpool(Buffer.from(wpAcc.data))
    const pos = parsePosition(Buffer.from(posAcc.data))
    const inRange = pos.tickLowerIndex <= wp.tickCurrentIndex && wp.tickCurrentIndex < pos.tickUpperIndex
    const bandWidthTicks = Math.max(1, pos.tickUpperIndex - pos.tickLowerIndex)
    const relPosPct = ((wp.tickCurrentIndex - pos.tickLowerIndex) / bandWidthTicks) * 100
    const isPinnedNearEdge = !inRange || relPosPct < 5 || relPosPct > 95

    const quoteSolPx = async (mint: PublicKey, dec: number): Promise<number> => {
      if (mint.equals(WSOL_MINT)) return 1.0
      if (mint.equals(toroMint)) return navSol
      const q = await fetchJupiterQuote(WSOL_MINT.toBase58(), mint.toBase58(), '10000000', 250)
      const ui = Number(q.outAmount) / 10 ** dec
      return ui > 0 ? 0.01 / ui : 0
    }

    if (pos.liquidity <= 0n) {
      log(`[skip] ${pairLabel}: position L=0`)
      results.push({ pool: wpPk.toBase58(), pair: pairLabel, action: 'skip_zero_liquidity', inRange })
      continue
    }

    // Edge-guard (#502): NEVER dump fresh SOL into an OOR or <5% edge-pinned band without --recenter!
    if (isPinnedNearEdge && !cli.deepenRecenter) {
      log(
        `[skip-edge] ${pairLabel}: pinned/OOR (ticks=[${pos.tickLowerIndex},${wp.tickCurrentIndex},${pos.tickUpperIndex}], rel=${relPosPct.toFixed(1)}%) — pass --recenter to snap to fair NAV & recenter!`,
      )
      results.push({
        pool: wpPk.toBase58(),
        pair: pairLabel,
        action: 'skip_pinned_edge_use_recenter',
        inRange,
        relPosPct: Number(relPosPct.toFixed(2)),
      })
      continue
    }

    const [solPxA, solPxB] = await Promise.all([quoteSolPx(mintA, safeA.decimals), quoteSolPx(mintB, safeB.decimals)])

    // Branch B: Zero-LVR Fair-Snap + Wide Centered Reposition + Deepen (--recenter on OOR / pinned solo-LP pool!)
    if (isPinnedNearEdge && cli.deepenRecenter) {
      const isSoloLp = wp.liquidity === pos.liquidity || wp.liquidity === 0n
      if (!isSoloLp) {
        log(`[skip] ${pairLabel}: cannot fair-snap non-solo pool (poolL=${wp.liquidity} != posL=${pos.liquidity})`)
        results.push({ pool: wpPk.toBase58(), pair: pairLabel, action: 'skip_non_solo_recenter' })
        continue
      }

      const fairPriceBPerA = solPxA / solPxB
      const fairTick = priceToTickIndex(fairPriceBPerA, safeA.decimals, safeB.decimals)
      const fairSqrtPrice = priceToSqrtPriceX64(fairPriceBPerA, safeA.decimals, safeB.decimals)
      const newTickLower = alignTickFloor(
        priceToTickIndex(fairPriceBPerA * (1 - cli.recenterBandPct), safeA.decimals, safeB.decimals),
        wp.tickSpacing,
      )
      const newTickUpper = alignTickCeil(
        priceToTickIndex(fairPriceBPerA * (1 + cli.recenterBandPct), safeA.decimals, safeB.decimals),
        wp.tickSpacing,
      )
      if (!(newTickLower < fairTick && fairTick < newTickUpper)) {
        throw new Error(`Invalid recenter band [${newTickLower},${fairTick},${newTickUpper}] for ${pairLabel}`)
      }

      const oldAmts = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
      const oldSolVal =
        (Number(oldAmts.reqA) / 10 ** safeA.decimals) * solPxA + (Number(oldAmts.reqB) / 10 ** safeB.decimals) * solPxB
      const targetTotalSol = oldSolVal + tgt.addSol
      const halfTotalSol = targetTotalSol / 2
      const targetAtomsA = BigInt(Math.floor((halfTotalSol / solPxA) * 10 ** safeA.decimals))
      const targetAtomsB = BigInt(Math.floor((halfTotalSol / solPxB) * 10 ** safeB.decimals))
      const planCentered = computeLiquidityForAmounts(fairSqrtPrice, newTickLower, newTickUpper, targetAtomsA, targetAtomsB)
      if (planCentered.liquidity <= 0n) throw new Error(`Computed centered L <= 0 for ${pairLabel}`)

      // After TX 1 pulls oldAmts back into 331n, check exact shortfall of A & B for 50/50 centered band
      const postPullA = balA.spendable + oldAmts.reqA
      const postPullB = balB.spendable + oldAmts.reqB
      const needGrossA =
        grossUpT22(planCentered.reqA, safeA.transferFeeBps, 200) + (mintA.equals(toroMint) ? TORO_KEEP_CUSHION_ATOMS : 0n)
      const needGrossB =
        grossUpT22(planCentered.reqB, safeB.transferFeeBps, 200) + (mintB.equals(toroMint) ? TORO_KEEP_CUSHION_ATOMS : 0n)
      const shortA = needGrossA > postPullA ? needGrossA - postPullA : 0n
      const shortB = needGrossB > postPullB ? needGrossB - postPullB : 0n
      const solForA = shortA > 0n ? (Number(shortA) / 10 ** safeA.decimals) * solPxA * 1.02 : 0
      const solForB = shortB > 0n ? (Number(shortB) / 10 ** safeB.decimals) * solPxB * 1.02 : 0

      // Snap range + DynamicTickArrays needed
      const needsPriceSnap = Math.abs(wp.tickCurrentIndex - fairTick) > wp.tickSpacing
      const aToB = fairSqrtPrice < wp.sqrtPrice
      const snapLow = alignTickFloor(Math.min(wp.tickCurrentIndex, fairTick) - wp.tickSpacing * 2, wp.tickSpacing)
      const snapHigh = alignTickCeil(Math.max(wp.tickCurrentIndex, fairTick) + wp.tickSpacing * 2, wp.tickSpacing)

      const neededTaStarts = new Set<number>([
        getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing),
        getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing),
        getStartTickIndex(newTickLower, wp.tickSpacing),
        getStartTickIndex(newTickUpper, wp.tickSpacing),
        getStartTickIndex(snapLow, wp.tickSpacing),
        getStartTickIndex(snapHigh, wp.tickSpacing),
        getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing, 0),
        getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing, aToB ? -1 : 1),
      ])
      const taPdas = [...neededTaStarts].map((st) => ({ start: st, pda: deriveTickArrayPda(wpPk, st) }))
      const taInfos = await conn.getMultipleAccountsInfo(
        taPdas.map((x) => x.pda),
        'confirmed',
      )
      const missingTas = taPdas.filter((_, i) => !taInfos[i])
      const taRentSol = missingTas.length * ((await conn.getMinimumBalanceForRentExemption(320)) / LAMPORTS_PER_SOL)
      const estSolOutflow = solForA + solForB + taRentSol + 0.0005

      const liveSol = liveSolLam / LAMPORTS_PER_SOL
      const floorOk = liveSol - estSolOutflow >= cli.minPostSol
      const budgetOk = estSolOutflow <= remainingBudget

      log(
        `\n[RECENTER+DEEPEN ${pairLabel}] pool=${wpPk.toBase58().slice(0, 8)} old=[${pos.tickLowerIndex},${wp.tickCurrentIndex},${pos.tickUpperIndex}] (rel=${relPosPct.toFixed(1)}%) ` +
          `-> fairTick=${fairTick} new=[${newTickLower},${newTickUpper}] (±${(cli.recenterBandPct * 100).toFixed(0)}%, ZERO-LVR snap=${needsPriceSnap})\n` +
          `  OldLP=${oldSolVal.toFixed(4)} + add=${tgt.addSol.toFixed(4)} = ${targetTotalSol.toFixed(4)} SOL | newL=${planCentered.liquidity} | missingTAs=${missingTas.length}\n` +
          `  Acquire SOL: sideA(${symA})=${solForA.toFixed(5)} + sideB(${symB})=${solForB.toFixed(5)} + taRent=${taRentSol.toFixed(5)} | totalOutflow=${estSolOutflow.toFixed(5)} SOL\n` +
          `  Gates: floorOk=${floorOk} (331n=${liveSol.toFixed(5)} -> estPost=${(liveSol - estSolOutflow).toFixed(5)} >= ${cli.minPostSol.toFixed(2)}) | budgetOk=${budgetOk} (rem=${remainingBudget.toFixed(5)} SOL)`,
      )

      if (cli.execute) {
        if (!floorOk) {
          log(`[graceful-stop] Skipping recenter ${pairLabel}: floor ${cli.minPostSol.toFixed(2)} SOL`)
          results.push({ pool: wpPk.toBase58(), pair: pairLabel, action: 'blocked_floor' })
          break
        }
        if (!budgetOk) {
          log(`[graceful-stop] Skipping recenter ${pairLabel}: remBudget ${remainingBudget.toFixed(5)} SOL`)
          results.push({ pool: wpPk.toBase58(), pair: pairLabel, action: 'blocked_budget' })
          continue
        }
      }

      const txSigs: string[] = []
      const simProofs: Record<string, unknown>[] = []

      // Pre-tx: initialize any missing DynamicTickArrays cleanly (keeps TX 1 well under 1232 B!)
      if (missingTas.length > 0) {
        const taIxs = missingTas.map((t) =>
          ixInitializeDynamicTickArray({
            whirlpool: wpPk,
            funder: manager.publicKey,
            startTickIndex: t.start,
            idempotent: true,
          }),
        )
        const rTa = await simulateOrSendLegacyStrict(conn, taIxs, manager, [], {
          cuLimit: 120_000,
          cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
          dryRun: !cli.execute,
          label: `recenter:${pairLabel}:init-dyn-tas(${missingTas.length})`,
        })
        if (rTa.sig) txSigs.push(rTa.sig)
        simProofs.push({ step: 'init-dyn-tas', sigVerify: true, ok: true, bytes: rTa.txBytes, cu: rTa.unitsConsumed, sig: rTa.sig })
      }

      // Compute micro-liquidity across [snapLow, snapHigh] for zero-LVR self-snap to fairSqrtPrice
      const microAtomsA = BigInt(Math.max(100, Math.floor((0.0003 / solPxA) * 10 ** safeA.decimals)))
      const microAtomsB = BigInt(Math.max(10_000, Math.floor((0.0003 / solPxB) * 10 ** safeB.decimals)))
      const microFit = computeLiquidityForAmounts(wp.sqrtPrice, snapLow, snapHigh, microAtomsA, microAtomsB)
      const microL = microFit.liquidity > 1_000n ? microFit.liquidity : 1_000n
      const microAtCur = computeAmountsForLiquidity(wp.sqrtPrice, snapLow, snapHigh, microL)
      const microAtFair = computeAmountsForLiquidity(fairSqrtPrice, snapLow, snapHigh, microL)

      const oldTaLo = deriveTickArrayPda(wpPk, getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing))
      const oldTaHi = deriveTickArrayPda(wpPk, getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing))
      const snapTaLo = deriveTickArrayPda(wpPk, getStartTickIndex(snapLow, wp.tickSpacing))
      const snapTaHi = deriveTickArrayPda(wpPk, getStartTickIndex(snapHigh, wp.tickSpacing))
      const newTaLo = deriveTickArrayPda(wpPk, getStartTickIndex(newTickLower, wp.tickSpacing))
      const newTaHi = deriveTickArrayPda(wpPk, getStartTickIndex(newTickUpper, wp.tickSpacing))

      // TX 1: collectFees + reposition(old -> [snapLow,snapHigh], microL) + self-swap(sqrtPriceLimit=fairSqrtPrice)
      // (If missingTas > 0 in DRY-RUN, include initDynamicTickArray inline ONLY if wire <= 1210 B so dry-run simulates full chain!)
      const tx1Ixs: TransactionInstruction[] = []
      if (!cli.execute && missingTas.length > 0) {
        for (const t of missingTas) {
          tx1Ixs.push(
            ixInitializeDynamicTickArray({
              whirlpool: wpPk,
              funder: manager.publicKey,
              startTickIndex: t.start,
              idempotent: true,
            }),
          )
        }
      }
      tx1Ixs.push(
        ixUpdateFeesAndRewards({ whirlpool: wpPk, position: posPk, tickArrayLower: oldTaLo, tickArrayUpper: oldTaHi }),
        ixCollectFeesV2({
          whirlpool: wpPk,
          positionAuthority: manager.publicKey,
          position: posPk,
          positionTokenAccount: posAtaPk,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenOwnerAccountA: ataA,
          tokenVaultA: wp.tokenVaultA,
          tokenOwnerAccountB: ataB,
          tokenVaultB: wp.tokenVaultB,
          tokenProgramA: progA,
          tokenProgramB: progB,
        }),
        ixRepositionLiquidityV2({
          whirlpool: wpPk,
          tokenProgramA: progA,
          tokenProgramB: progB,
          positionAuthority: manager.publicKey,
          funder: manager.publicKey,
          position: posPk,
          positionTokenAccount: posAtaPk,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenOwnerAccountA: ataA,
          tokenOwnerAccountB: ataB,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          existingTickArrayLower: oldTaLo,
          existingTickArrayUpper: oldTaHi,
          newTickArrayLower: snapTaLo,
          newTickArrayUpper: snapTaHi,
          newTickLowerIndex: snapLow,
          newTickUpperIndex: snapHigh,
          newLiquidityAmount: microL,
          existingRangeTokenMinA: 0n,
          existingRangeTokenMinB: 0n,
          newRangeTokenMaxA: grossUpT22(microAtCur.reqA, safeA.transferFeeBps, 500) + 1000n,
          newRangeTokenMaxB: grossUpT22(microAtCur.reqB, safeB.transferFeeBps, 500) + 1000n,
        }),
      )

      if (needsPriceSnap) {
        const swapInNeed = aToB
          ? microAtFair.reqA > microAtCur.reqA
            ? (microAtFair.reqA - microAtCur.reqA) * 3n + 10_000n
            : microAtomsA * 3n
          : microAtFair.reqB > microAtCur.reqB
            ? (microAtFair.reqB - microAtCur.reqB) * 3n + 10_000n
            : microAtomsB * 3n
        const swTa0 = deriveTickArrayPda(wpPk, getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing, 0))
        const swTa1 = deriveTickArrayPda(wpPk, getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing, aToB ? -1 : 1))
        tx1Ixs.push(
          ixSwapV2({
            tokenProgramA: progA,
            tokenProgramB: progB,
            tokenAuthority: manager.publicKey,
            whirlpool: wpPk,
            tokenMintA: mintA,
            tokenMintB: mintB,
            tokenOwnerAccountA: ataA,
            tokenVaultA: wp.tokenVaultA,
            tokenOwnerAccountB: ataB,
            tokenVaultB: wp.tokenVaultB,
            tickArray0: swTa0,
            tickArray1: swTa1,
            tickArray2: swTa1,
            oracle: deriveOraclePda(wpPk),
            amount: swapInNeed,
            otherAmountThreshold: 0n,
            sqrtPriceLimit: fairSqrtPrice,
            amountSpecifiedIsInput: true,
            aToB,
          }),
        )
      }
      if (mintA.equals(toroMint) || mintB.equals(toroMint)) {
        const toroAta = mintA.equals(toroMint) ? ataA : ataB
        const toroVault = mintA.equals(toroMint) ? wp.tokenVaultA : wp.tokenVaultB
        tx1Ixs.push(
          ixWithdrawWithheldFromAccounts({
            mint: toroMint,
            destination: toroAta,
            authority: manager.publicKey,
            sources: [toroAta, toroVault],
          }),
        )
      }

      // Ongoing 1% atomic SOL proceeds split on LP fees + pre-existing toroVault T22 tax collected during --recenter (#523/#524)
      let vaultToroWithheldSol = 0
      if (mintA.equals(toroMint) || mintB.equals(toroMint)) {
        const toroVault = mintA.equals(toroMint) ? wp.tokenVaultA : wp.tokenVaultB
        const vBal = await getTokenBalanceAndWithheld(conn, toroVault)
        vaultToroWithheldSol = (Number(vBal.withheld) / 1e9) * navSol
      }
      const collectedFeeSolRecenter =
        (Number(pos.feeOwedA) / 10 ** safeA.decimals) * solPxA +
        (Number(pos.feeOwedB) / 10 ** safeB.decimals) * solPxB +
        vaultToroWithheldSol
      const grossFeeLamRecenter = BigInt(Math.round(collectedFeeSolRecenter * LAMPORTS_PER_SOL))
      const recenterSplitPlan = buildAtomicProceedsSplitIx(manager.publicKey, grossFeeLamRecenter, {
        source: 'dropin',
        includePending: true,
      })
      let recenterSplitInline = false
      if (recenterSplitPlan.ix && estimateLegacyTxBytes([...tx1Ixs, recenterSplitPlan.ix], manager.publicKey, 0) <= 1215) {
        tx1Ixs.push(recenterSplitPlan.ix)
        recenterSplitInline = true
      }

      const tx1BytesEst = estimateLegacyTxBytes(tx1Ixs, manager.publicKey, 0)
      if (tx1BytesEst <= 1232) {
        const preRecipSnap = await conn.getBalance(PROCEEDS_SPLIT_RECIPIENT, 'confirmed')
        const rSnap = await simulateOrSendLegacyStrict(conn, tx1Ixs, manager, [], {
          cuLimit: 340_000,
          cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
          dryRun: !cli.execute,
          label: `recenter:${pairLabel}:tx1-pull+snap-fair`,
          inspectAccounts: [wpPk, PROCEEDS_SPLIT_RECIPIENT],
        })
        if (rSnap.sig) txSigs.push(rSnap.sig)
        if (recenterSplitInline && recenterSplitPlan.sendLamports > 0n) {
          recordAtomicProceedsSplit({
            source: 'dropin',
            grossLamports: grossFeeLamRecenter,
            sentLamports: recenterSplitPlan.sendLamports,
            splitLamports: recenterSplitPlan.splitLamports,
            signature: rSnap.sig,
            label: `recenter-fees:${pairLabel}`,
            dryRun: !cli.execute,
          })
        } else if (recenterSplitPlan.splitLamports > 0n) {
          accruePendingProceedsSplit({
            source: 'dropin',
            grossLamports: grossFeeLamRecenter,
            splitLamports: recenterSplitPlan.splitLamports,
            label: `recenter-fees:${pairLabel}`,
            dryRun: !cli.execute,
          })
        }
        const postSnapWp = rSnap.postAccounts[0] ? parseWhirlpool(rSnap.postAccounts[0]) : null
        const simRecipDeltaSnap = (rSnap.postLamports[1] ?? preRecipSnap) - preRecipSnap
        log(
          `  [TX 1 SNAP OK] bytes=${rSnap.txBytes} cu=${rSnap.unitsConsumed} tick=${wp.tickCurrentIndex} -> ${postSnapWp?.tickCurrentIndex ?? '?'} (target fairTick=${fairTick}) ` +
            `| split=${(Number(recenterSplitInline ? recenterSplitPlan.sendLamports : 0n) / LAMPORTS_PER_SOL).toFixed(6)} SOL -> ${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)} (+${simRecipDeltaSnap} lam)`,
        )
        simProofs.push({
          step: 'tx1-pull-and-snap-fair',
          sigVerify: true,
          ok: true,
          bytes: rSnap.txBytes,
          cu: rSnap.unitsConsumed,
          snappedTick: postSnapWp?.tickCurrentIndex ?? null,
          targetFairTick: fairTick,
          proceedsSplit: {
            recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
            bps: PROCEEDS_SPLIT_BPS,
            atomicInline: recenterSplitInline,
            splitLamports: recenterSplitPlan.splitLamports.toString(),
            sentLamports: (recenterSplitInline ? recenterSplitPlan.sendLamports : 0n).toString(),
            simRecipientDeltaLamports: simRecipDeltaSnap,
          },
          sig: rSnap.sig,
        })
      } else {
        throw new Error(`TX 1 recenter+snap exceeds 1232 B (${tx1BytesEst} B) on ${pairLabel}`)
      }

      // Acquire shortfalls of side A / side B (for pre-jump bridges, usually ONLY mint-toroSOL at 0% fee!)
      const acquireRecenterLeg = async (sym: string, mint: PublicKey, ata: PublicKey, shortAtoms: bigint, solAmt: number) => {
        if (shortAtoms <= 0n || solAmt < 0.001) return
        const lam = BigInt(Math.ceil(solAmt * LAMPORTS_PER_SOL))
        if (mint.equals(toroMint)) {
          const r = await simulateOrSendLegacyStrict(
            conn,
            [
              ixDepositSol({
                stakePool: stakePoolPk,
                reserveStake: sp.reserveStake,
                funder: manager.publicKey,
                destinationTokenAccount: ata,
                managerFeeAccount: sp.managerFeeAccount,
                referrerTokenAccount: ata,
                poolMint: toroMint,
                lamports: lam,
              }),
            ],
            manager,
            [],
            { cuLimit: 100_000, cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS, dryRun: !cli.execute, label: `recenter:${pairLabel}:mint-${sym}` },
          )
          if (r.sig) txSigs.push(r.sig)
          simProofs.push({ step: `mint-${sym}`, sigVerify: true, ok: true, bytes: r.txBytes, cu: r.unitsConsumed, sig: r.sig })
        } else if (!mint.equals(WSOL_MINT)) {
          const q = await fetchJupiterQuote(WSOL_MINT.toBase58(), mint.toBase58(), lam.toString(), 250)
          const r = await simulateOrSendJupiterSwap(conn, q, manager, !cli.execute, `recenter:${pairLabel}:swap-${sym}`)
          if (r.sig) txSigs.push(r.sig)
          simProofs.push({ step: `swap-${sym}`, sigVerify: true, ok: true, bytes: r.txBytes, cu: r.unitsConsumed, sig: r.sig })
        }
      }
      await acquireRecenterLeg(symA, mintA, ataA, shortA, solForA)
      await acquireRecenterLeg(symB, mintB, ataB, shortB, solForB)

      if (!cli.execute) {
        const dryTx2Ixs: TransactionInstruction[] = [
          ixRepositionLiquidityV2({
            whirlpool: wpPk,
            tokenProgramA: progA,
            tokenProgramB: progB,
            positionAuthority: manager.publicKey,
            funder: manager.publicKey,
            position: posPk,
            positionTokenAccount: posAtaPk,
            tokenMintA: mintA,
            tokenMintB: mintB,
            tokenOwnerAccountA: ataA,
            tokenOwnerAccountB: ataB,
            tokenVaultA: wp.tokenVaultA,
            tokenVaultB: wp.tokenVaultB,
            existingTickArrayLower: snapTaLo,
            existingTickArrayUpper: snapTaHi,
            newTickArrayLower: newTaLo,
            newTickArrayUpper: newTaHi,
            newTickLowerIndex: newTickLower,
            newTickUpperIndex: newTickUpper,
            newLiquidityAmount: planCentered.liquidity,
            existingRangeTokenMinA: 0n,
            existingRangeTokenMinB: 0n,
            newRangeTokenMaxA: grossUpT22(planCentered.reqA, safeA.transferFeeBps, 200),
            newRangeTokenMaxB: grossUpT22(planCentered.reqB, safeB.transferFeeBps, 200),
          }),
        ]
        if (mintA.equals(toroMint) || mintB.equals(toroMint)) {
          const toroAta = mintA.equals(toroMint) ? ataA : ataB
          const toroVault = mintA.equals(toroMint) ? wp.tokenVaultA : wp.tokenVaultB
          dryTx2Ixs.push(
            ixWithdrawWithheldFromAccounts({
              mint: toroMint,
              destination: toroAta,
              authority: manager.publicKey,
              sources: [toroAta, toroVault],
            }),
          )
        }
        const tx2Bytes = estimateLegacyTxBytes(dryTx2Ixs, manager.publicKey, 0)
        if (tx2Bytes > 1232) throw new Error(`TX 2 centered reposition exceeds 1232 B (${tx2Bytes} B)`)
        log(`  [TX 2 dry-run wire check] ${pairLabel}: bytes=${tx2Bytes} (<= 1232, $0.00 pos rent; full sigVerify=true runs immediately after TX 1 in LIVE --execute)`)
        simProofs.push({ step: 'tx2-reposition-centered-deepen', sigVerify: false, wireBytesOk: tx2Bytes <= 1232, bytes: tx2Bytes, posRentSol: 0, sig: null })
        results.push({
          pool: wpPk.toBase58(),
          pair: pairLabel,
          action: 'recenter_deepen_dryrun_ok',
          oldTicks: [pos.tickLowerIndex, wp.tickCurrentIndex, pos.tickUpperIndex],
          newTicks: [newTickLower, fairTick, newTickUpper],
          plannedCenteredL: planCentered.liquidity.toString(),
          estSolOutflow: Number(estSolOutflow.toFixed(5)),
          gates: { floorOk, budgetOk },
          simProofs,
          stateMutated: false,
        })
        deepenedCount += 1
        continue
      }

      // LIVE TX 2: re-fetch freshly snapped pool + post-acquisition balances -> full centered repositionLiquidityV2!
      const [snappedWpAcc, snappedPosAcc, postBalA, postBalB] = await Promise.all([
        conn.getAccountInfo(wpPk, 'confirmed'),
        conn.getAccountInfo(posPk, 'confirmed'),
        getTokenBalanceAndWithheld(conn, ataA),
        getTokenBalanceAndWithheld(conn, ataB),
      ])
      const snappedWp = parseWhirlpool(Buffer.from(snappedWpAcc!.data))
      const snappedPos = parsePosition(Buffer.from(snappedPosAcc!.data))
      const liveAvailA = mintA.equals(toroMint)
        ? ((postBalA.spendable > TORO_KEEP_CUSHION_ATOMS ? postBalA.spendable - TORO_KEEP_CUSHION_ATOMS : postBalA.spendable) *
            BigInt(10_000 - t22ToroBps - 50)) /
          10_000n
        : (postBalA.spendable * 98n) / 100n
      const liveAvailB = mintB.equals(toroMint)
        ? ((postBalB.spendable > TORO_KEEP_CUSHION_ATOMS ? postBalB.spendable - TORO_KEEP_CUSHION_ATOMS : postBalB.spendable) *
            BigInt(10_000 - t22ToroBps - 50)) /
          10_000n
        : (postBalB.spendable * 98n) / 100n
      const capA = liveAvailA > (planCentered.reqA * 115n) / 100n ? (planCentered.reqA * 115n) / 100n : liveAvailA
      const capB = liveAvailB > (planCentered.reqB * 115n) / 100n ? (planCentered.reqB * 115n) / 100n : liveAvailB
      const liveCentered = computeLiquidityForAmounts(snappedWp.sqrtPrice, newTickLower, newTickUpper, capA, capB)
      if (liveCentered.liquidity <= 0n) throw new Error(`Computed liveCentered L <= 0 on ${pairLabel}`)

      const curTaLo = deriveTickArrayPda(wpPk, getStartTickIndex(snappedPos.tickLowerIndex, snappedWp.tickSpacing))
      const curTaHi = deriveTickArrayPda(wpPk, getStartTickIndex(snappedPos.tickUpperIndex, snappedWp.tickSpacing))
      const tx2LiveIxs: TransactionInstruction[] = [
        ixRepositionLiquidityV2({
          whirlpool: wpPk,
          tokenProgramA: progA,
          tokenProgramB: progB,
          positionAuthority: manager.publicKey,
          funder: manager.publicKey,
          position: posPk,
          positionTokenAccount: posAtaPk,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenOwnerAccountA: ataA,
          tokenOwnerAccountB: ataB,
          tokenVaultA: snappedWp.tokenVaultA,
          tokenVaultB: snappedWp.tokenVaultB,
          existingTickArrayLower: curTaLo,
          existingTickArrayUpper: curTaHi,
          newTickArrayLower: newTaLo,
          newTickArrayUpper: newTaHi,
          newTickLowerIndex: newTickLower,
          newTickUpperIndex: newTickUpper,
          newLiquidityAmount: liveCentered.liquidity,
          existingRangeTokenMinA: 0n,
          existingRangeTokenMinB: 0n,
          newRangeTokenMaxA: mintA.equals(toroMint) ? grossUpT22(liveCentered.reqA, t22ToroBps, 200) : postBalA.spendable,
          newRangeTokenMaxB: mintB.equals(toroMint) ? grossUpT22(liveCentered.reqB, t22ToroBps, 200) : postBalB.spendable,
        }),
      ]
      if (mintA.equals(toroMint) || mintB.equals(toroMint)) {
        const toroAta = mintA.equals(toroMint) ? ataA : ataB
        const toroVault = mintA.equals(toroMint) ? snappedWp.tokenVaultA : snappedWp.tokenVaultB
        tx2LiveIxs.push(
          ixWithdrawWithheldFromAccounts({
            mint: toroMint,
            destination: toroAta,
            authority: manager.publicKey,
            sources: [toroAta, toroVault],
          }),
        )
      }
      const rRep = await simulateOrSendLegacyStrict(conn, tx2LiveIxs, manager, [], {
        cuLimit: 240_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: false,
        label: `recenter:${pairLabel}:tx2-centered-deepen`,
      })
      if (rRep.sig) txSigs.push(rRep.sig)
      const postSol = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
      const [verWpAcc, verPosAcc] = await Promise.all([
        conn.getAccountInfo(wpPk, 'confirmed'),
        conn.getAccountInfo(posPk, 'confirmed'),
      ])
      const verWp = parseWhirlpool(Buffer.from(verWpAcc!.data))
      const verPos = parsePosition(Buffer.from(verPosAcc!.data))
      const verAmts = computeAmountsForLiquidity(verWp.sqrtPrice, verPos.tickLowerIndex, verPos.tickUpperIndex, verPos.liquidity)
      const nowIso = new Date().toISOString()
      if (gbState && Array.isArray(gbState.rigs)) {
        const targetRig = gbState.rigs.find((r) => r.whirlpool === wpPk.toBase58())
        if (targetRig) {
          targetRig.tickLower = verPos.tickLowerIndex
          targetRig.tickUpper = verPos.tickUpperIndex
          targetRig.currentTick = verWp.tickCurrentIndex
          targetRig.liquidity = verPos.liquidity.toString()
          targetRig.poolLiquidity = verWp.liquidity.toString()
          targetRig.depositedA = verAmts.reqA.toString()
          targetRig.depositedB = verAmts.reqB.toString()
          targetRig.depositedUiA = Number((Number(verAmts.reqA) / 10 ** safeA.decimals).toFixed(6))
          targetRig.depositedUiB = Number((Number(verAmts.reqB) / 10 ** safeB.decimals).toFixed(9))
          targetRig.swapSolSpent = Number((targetRig.swapSolSpent + solForA + solForB).toFixed(5))
          targetRig.txSigs = [...targetRig.txSigs, ...txSigs]
          gbState.updatedAtUtc = nowIso
          writeJsonAtomic(GRAPH_BRIDGE_RIGS_FILE, gbState)
        }
      }
      if (ledRec) {
        ledRec.tickLower = verPos.tickLowerIndex
        ledRec.tickUpper = verPos.tickUpperIndex
        ledRec.seedSol = Number((ledRec.seedSol + solForA + solForB).toFixed(5))
        ledRec.deployTxSigs = [...ledRec.deployTxSigs, ...txSigs]
        recomputeLedgerTotals(ledger)
        writeJsonAtomic(FACTORY_LEDGER_FILE, ledger)
      }
      remainingBudget = Math.max(0, remainingBudget - estSolOutflow)
      deepenedCount += 1
      results.push({
        pool: wpPk.toBase58(),
        pair: pairLabel,
        action: 'recentered_and_deepened_live',
        newTicks: [verPos.tickLowerIndex, verWp.tickCurrentIndex, verPos.tickUpperIndex],
        newLiquidity: verPos.liquidity.toString(),
        solSpent: Number((solForA + solForB).toFixed(5)),
        post331Sol: Number(postSol.toFixed(5)),
        txSigs,
        stateMutated: true,
      })
      continue
    }

    // Branch A: Cleanly Centered In-Range Zero-Rent increaseLiquidityV2
    const unitAmts = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, 1_000_000_000n)
    const unitSolValA = (Number(unitAmts.reqA) / 10 ** safeA.decimals) * solPxA
    const unitSolValB = (Number(unitAmts.reqB) / 10 ** safeB.decimals) * solPxB
    const unitTotalSol = unitSolValA + unitSolValB
    if (unitTotalSol <= 0) throw new Error(`Failed to price legs for ${pairLabel}`)

    const fracA = unitSolValA / unitTotalSol
    const fracB = unitSolValB / unitTotalSol
    const targetSolA = tgt.addSol * fracA
    const targetSolB = tgt.addSol * fracB
    const targetAtomsA = BigInt(Math.floor((targetSolA / solPxA) * 10 ** safeA.decimals))
    const targetAtomsB = BigInt(Math.floor((targetSolB / solPxB) * 10 ** safeB.decimals))

    const planAdd = computeLiquidityForAmounts(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, targetAtomsA, targetAtomsB)
    if (planAdd.liquidity <= 0n) throw new Error(`Computed planAdd.liquidity <= 0 for ${pairLabel}`)

    const needGrossA = grossUpT22(planAdd.reqA, safeA.transferFeeBps, 200) + (mintA.equals(toroMint) ? TORO_KEEP_CUSHION_ATOMS : 0n)
    const needGrossB = grossUpT22(planAdd.reqB, safeB.transferFeeBps, 200) + (mintB.equals(toroMint) ? TORO_KEEP_CUSHION_ATOMS : 0n)
    const shortA = needGrossA > balA.spendable ? needGrossA - balA.spendable : 0n
    const shortB = needGrossB > balB.spendable ? needGrossB - balB.spendable : 0n
    const solForA = shortA > 0n ? (Number(shortA) / 10 ** safeA.decimals) * solPxA * 1.02 : 0
    const solForB = shortB > 0n ? (Number(shortB) / 10 ** safeB.decimals) * solPxB * 1.02 : 0
    const estSolOutflow = solForA + solForB + 0.0002 // $0.00 rent! Gas only!

    const liveSol = liveSolLam / LAMPORTS_PER_SOL
    const floorOk = liveSol - estSolOutflow >= cli.minPostSol
    const budgetOk = estSolOutflow <= remainingBudget

    log(
      `\n[DEEPEN ${pairLabel}] pool=${wpPk.toBase58().slice(0, 8)} pos=${posPk.toBase58().slice(0, 8)} ` +
        `ratio=${(fracA * 100).toFixed(1)}%/${(fracB * 100).toFixed(1)}% addSol=${tgt.addSol.toFixed(4)} ($0.00 RENT!)\n` +
        `  Current L=${pos.liquidity} -> +${planAdd.liquidity} (+${((Number(planAdd.liquidity) / Number(pos.liquidity)) * 100).toFixed(1)}%)\n` +
        `  Shortfall SOL: sideA(${symA})=${solForA.toFixed(5)} + sideB(${symB})=${solForB.toFixed(5)} | totalOutflow=${estSolOutflow.toFixed(5)} SOL\n` +
        `  Gates: floorOk=${floorOk} (331n=${liveSol.toFixed(5)} -> estPost=${(liveSol - estSolOutflow).toFixed(5)} >= ${cli.minPostSol.toFixed(2)}) | ` +
        `budgetOk=${budgetOk} (remBudget=${remainingBudget.toFixed(5)} SOL)`,
    )

    if (cli.execute) {
      if (!floorOk) {
        log(`[graceful-stop] Skipping ${pairLabel} & remaining targets to strictly protect 331n >= ${cli.minPostSol.toFixed(2)} SOL!`)
        results.push({ pool: wpPk.toBase58(), pair: pairLabel, action: 'blocked_floor', liveSol, estSolOutflow, minPostSol: cli.minPostSol })
        break
      }
      if (!budgetOk) {
        log(`[graceful-stop] Skipping ${pairLabel}: outflow=${estSolOutflow.toFixed(5)} > remBudget=${remainingBudget.toFixed(5)} SOL`)
        results.push({ pool: wpPk.toBase58(), pair: pairLabel, action: 'blocked_budget', estSolOutflow, remainingBudget })
        continue
      }
    }

    const txSigs: string[] = []
    const simProofs: Record<string, unknown>[] = []

    const acquireLeg = async (sym: string, mint: PublicKey, ata: PublicKey, shortAtoms: bigint, solAmt: number) => {
      if (shortAtoms <= 0n || solAmt < 0.001) return
      const lam = BigInt(Math.ceil(solAmt * LAMPORTS_PER_SOL))
      if (mint.equals(toroMint)) {
        const r = await simulateOrSendLegacyStrict(
          conn,
          [
            ixDepositSol({
              stakePool: stakePoolPk,
              reserveStake: sp.reserveStake,
              funder: manager.publicKey,
              destinationTokenAccount: ata,
              managerFeeAccount: sp.managerFeeAccount,
              referrerTokenAccount: ata,
              poolMint: toroMint,
              lamports: lam,
            }),
          ],
          manager,
          [],
          { cuLimit: 100_000, cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS, dryRun: !cli.execute, label: `deepen:${pairLabel}:mint-${sym}` },
        )
        if (r.sig) {
          txSigs.push(r.sig)
          const post = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
          if (post < cli.minPostSol) throw new Error(`HARD FLOOR BREACH post-mint-${sym}: ${post.toFixed(5)} < ${cli.minPostSol}`)
        }
        simProofs.push({ step: `mint-${sym}`, sigVerify: true, ok: true, bytes: r.txBytes, cu: r.unitsConsumed, sig: r.sig })
      } else if (!mint.equals(WSOL_MINT)) {
        const q = await fetchJupiterQuote(WSOL_MINT.toBase58(), mint.toBase58(), lam.toString(), 250)
        const r = await simulateOrSendJupiterSwap(conn, q, manager, !cli.execute, `deepen:${pairLabel}:swap-${sym}`)
        if (r.sig) {
          txSigs.push(r.sig)
          const post = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
          if (post < cli.minPostSol) throw new Error(`HARD FLOOR BREACH post-swap-${sym}: ${post.toFixed(5)} < ${cli.minPostSol}`)
        }
        simProofs.push({ step: `swap-${sym}`, sigVerify: true, ok: true, bytes: r.txBytes, cu: r.unitsConsumed, sig: r.sig })
      }
    }

    await acquireLeg(symA, mintA, ataA, shortA, solForA)
    await acquireLeg(symB, mintB, ataB, shortB, solForB)

    // Build zero-rent increaseLiquidityV2 [+ toroSOL withheld self-recovery]
    const taLower = deriveTickArrayPda(wpPk, getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing))
    const taUpper = deriveTickArrayPda(wpPk, getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing))

    const buildIncreaseIxs = (liqDelta: bigint, maxA: bigint, maxB: bigint) => {
      const ixs: TransactionInstruction[] = [
        ixIncreaseLiquidityV2({
          whirlpool: wpPk,
          tokenProgramA: progA,
          tokenProgramB: progB,
          positionAuthority: manager.publicKey,
          position: posPk,
          positionTokenAccount: posAtaPk,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenOwnerAccountA: ataA,
          tokenOwnerAccountB: ataB,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          tickArrayLower: taLower,
          tickArrayUpper: taUpper,
          liquidityAmount: liqDelta,
          tokenMaxA: maxA,
          tokenMaxB: maxB,
        }),
      ]
      if (mintA.equals(toroMint) || mintB.equals(toroMint)) {
        const toroAta = mintA.equals(toroMint) ? ataA : ataB
        const toroVault = mintA.equals(toroMint) ? wp.tokenVaultA : wp.tokenVaultB
        ixs.push(
          ixWithdrawWithheldFromAccounts({
            mint: toroMint,
            destination: toroAta,
            authority: manager.publicKey,
            sources: [toroAta, toroVault],
          }),
        )
      }
      return ixs
    }

    if (!cli.execute) {
      // Dry-run: if 331n currently holds non-zero spendable A & B, simulate real increaseLiquidityV2 LIVE with sigVerify=true!
      const dryAvailA = mintA.equals(toroMint)
        ? ((balA.spendable > TORO_KEEP_CUSHION_ATOMS ? balA.spendable - TORO_KEEP_CUSHION_ATOMS : balA.spendable) *
            BigInt(10_000 - t22ToroBps - 50)) /
          10_000n
        : (balA.spendable * 95n) / 100n
      const dryAvailB = mintB.equals(toroMint)
        ? ((balB.spendable > TORO_KEEP_CUSHION_ATOMS ? balB.spendable - TORO_KEEP_CUSHION_ATOMS : balB.spendable) *
            BigInt(10_000 - t22ToroBps - 50)) /
          10_000n
        : (balB.spendable * 95n) / 100n
      const capA = dryAvailA < planAdd.reqA ? dryAvailA : planAdd.reqA
      const capB = dryAvailB < planAdd.reqB ? dryAvailB : planAdd.reqB
      const dryFit = capA > 0n && capB > 0n ? computeLiquidityForAmounts(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, capA, capB) : null

      if (dryFit && dryFit.liquidity > 0n) {
        const dryIxs = buildIncreaseIxs(
          dryFit.liquidity,
          grossUpT22(dryFit.reqA, safeA.transferFeeBps, 200),
          grossUpT22(dryFit.reqB, safeB.transferFeeBps, 200),
        )
        const preInc = await conn.getBalance(manager.publicKey, 'confirmed')
        const rInc = await simulateOrSendLegacyStrict(conn, dryIxs, manager, [], {
          cuLimit: 200_000,
          cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
          dryRun: true,
          label: `deepen:${pairLabel}:increaseLiquidityV2-0rent`,
          inspectAccounts: [manager.publicKey],
        })
        const solDelta = ((rInc.postLamports[0] ?? preInc) - preInc) / LAMPORTS_PER_SOL
        simProofs.push({
          step: 'increaseLiquidityV2',
          sigVerify: true,
          ok: true,
          bytes: rInc.txBytes,
          cu: rInc.unitsConsumed,
          rentSol: 0,
          simDelta331Sol: Number(solDelta.toFixed(6)),
          drySimLiqDelta: dryFit.liquidity.toString(),
          sig: null,
        })
      } else {
        const wireIxs = buildIncreaseIxs(
          planAdd.liquidity,
          grossUpT22(planAdd.reqA, safeA.transferFeeBps, 200),
          grossUpT22(planAdd.reqB, safeB.transferFeeBps, 200),
        )
        const bytes = estimateLegacyTxBytes(wireIxs, manager.publicKey, 0)
        if (bytes > 1232) throw new Error(`increaseLiquidityV2 tx exceeds 1232 B (${bytes} B)`)
        log(`  [increaseLiquidityV2 dry-run wire check] ${pairLabel}: bytes=${bytes} (<= 1232, $0.00 rent; full sigVerify=true runs right after swaps in LIVE --execute)`)
        simProofs.push({ step: 'increaseLiquidityV2', sigVerify: false, wireBytesOk: bytes <= 1232, bytes, rentSol: 0, sig: null })
      }

      results.push({
        pool: wpPk.toBase58(),
        pair: pairLabel,
        action: 'deepen_dryrun_ok',
        addSol: tgt.addSol,
        rentSol: 0,
        currentLiquidity: pos.liquidity.toString(),
        plannedAddLiquidity: planAdd.liquidity.toString(),
        estSolOutflow: Number(estSolOutflow.toFixed(5)),
        gates: { floorOk, budgetOk, inRange: true },
        simProofs,
        stateMutated: false,
      })
      deepenedCount += 1
      continue
    }

    // LIVE: re-fetch pool & post-acquisition balances so 100% of newly acquired tokens enter LP cleanly!
    const [freshWpAcc, postBalA, postBalB] = await Promise.all([
      conn.getAccountInfo(wpPk, 'confirmed'),
      getTokenBalanceAndWithheld(conn, ataA),
      getTokenBalanceAndWithheld(conn, ataB),
    ])
    const freshWp = parseWhirlpool(Buffer.from(freshWpAcc!.data))
    const availA = mintA.equals(toroMint)
      ? ((postBalA.spendable > TORO_KEEP_CUSHION_ATOMS ? postBalA.spendable - TORO_KEEP_CUSHION_ATOMS : postBalA.spendable) *
          BigInt(10_000 - t22ToroBps - 50)) /
        10_000n
      : (postBalA.spendable * 98n) / 100n
    const availB = mintB.equals(toroMint)
      ? ((postBalB.spendable > TORO_KEEP_CUSHION_ATOMS ? postBalB.spendable - TORO_KEEP_CUSHION_ATOMS : postBalB.spendable) *
          BigInt(10_000 - t22ToroBps - 50)) /
        10_000n
      : (postBalB.spendable * 98n) / 100n
    // Cap to planned target + 10% so we never pull unrelated wallet inventory (e.g. spare WBTC) accidentally unless intended
    const capLiveA = availA > (planAdd.reqA * 110n) / 100n ? (planAdd.reqA * 110n) / 100n : availA
    const capLiveB = availB > (planAdd.reqB * 110n) / 100n ? (planAdd.reqB * 110n) / 100n : availB
    const liveAdd = computeLiquidityForAmounts(freshWp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, capLiveA, capLiveB)
    if (liveAdd.liquidity <= 0n) throw new Error(`Computed liveAdd.liquidity <= 0 for ${pairLabel}`)

    const liveIxs = buildIncreaseIxs(
      liveAdd.liquidity,
      mintA.equals(toroMint) ? grossUpT22(liveAdd.reqA, t22ToroBps, 200) : postBalA.spendable,
      mintB.equals(toroMint) ? grossUpT22(liveAdd.reqB, t22ToroBps, 200) : postBalB.spendable,
    )
    const resInc = await simulateOrSendLegacyStrict(conn, liveIxs, manager, [], {
      cuLimit: 200_000,
      cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
      dryRun: false,
      label: `deepen:${pairLabel}:increaseLiquidityV2-0rent`,
    })
    if (resInc.sig) txSigs.push(resInc.sig)
    const postSol = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
    log(`[post-tx sol] post-deepen-${pairLabel}: 331n=${postSol.toFixed(5)} SOL (min=${cli.minPostSol.toFixed(2)} SOL)`)

    // Verify new on-chain L > old L
    const [verWpAcc, verPosAcc] = await Promise.all([
      conn.getAccountInfo(wpPk, 'confirmed'),
      conn.getAccountInfo(posPk, 'confirmed'),
    ])
    const verWp = parseWhirlpool(Buffer.from(verWpAcc!.data))
    const verPos = parsePosition(Buffer.from(verPosAcc!.data))
    const verAmts = computeAmountsForLiquidity(verWp.sqrtPrice, verPos.tickLowerIndex, verPos.tickUpperIndex, verPos.liquidity)
    if (verPos.liquidity <= pos.liquidity) {
      throw new Error(`Post-deepen verification failed on ${pairLabel}: L did not increase!`)
    }

    // Update graph_bridge_rigs.json & dropin_factory_ledger.json atomically (0 daemon restarts!)
    const nowIso = new Date().toISOString()
    if (gbState && Array.isArray(gbState.rigs)) {
      const targetRig = gbState.rigs.find((r) => r.whirlpool === wpPk.toBase58())
      if (targetRig) {
        targetRig.liquidity = verPos.liquidity.toString()
        targetRig.poolLiquidity = verWp.liquidity.toString()
        targetRig.currentTick = verWp.tickCurrentIndex
        targetRig.depositedA = verAmts.reqA.toString()
        targetRig.depositedB = verAmts.reqB.toString()
        targetRig.depositedUiA = Number((Number(verAmts.reqA) / 10 ** safeA.decimals).toFixed(6))
        targetRig.depositedUiB = Number((Number(verAmts.reqB) / 10 ** safeB.decimals).toFixed(9))
        targetRig.swapSolSpent = Number((targetRig.swapSolSpent + solForA + solForB).toFixed(5))
        targetRig.txSigs = [...targetRig.txSigs, ...txSigs]
        gbState.updatedAtUtc = nowIso
        writeJsonAtomic(GRAPH_BRIDGE_RIGS_FILE, gbState)
      }
    }
    if (ledRec) {
      ledRec.seedSol = Number((ledRec.seedSol + solForA + solForB).toFixed(5))
      ledRec.deployTxSigs = [...ledRec.deployTxSigs, ...txSigs]
      recomputeLedgerTotals(ledger)
      writeJsonAtomic(FACTORY_LEDGER_FILE, ledger)
    }

    remainingBudget = Math.max(0, remainingBudget - estSolOutflow)
    deepenedCount += 1
    results.push({
      pool: wpPk.toBase58(),
      pair: pairLabel,
      action: 'deepened_live',
      rentSol: 0,
      oldLiquidity: pos.liquidity.toString(),
      newLiquidity: verPos.liquidity.toString(),
      liquidityGainPct: Number((((Number(verPos.liquidity) - Number(pos.liquidity)) / Number(pos.liquidity)) * 100).toFixed(1)),
      solSpent: Number((solForA + solForB).toFixed(5)),
      post331Sol: Number(postSol.toFixed(5)),
      txSigs,
      stateMutated: true,
    })
  }

  console.log(
    JSON.stringify(
      {
        mode: 'deepen',
        dryRun: !cli.execute,
        minPostSol: cli.minPostSol,
        budgetPct: cli.budgetPct,
        deepenedCount,
        stateMutated: cli.execute && deepenedCount > 0,
        results,
      },
      null,
      2,
    ),
  )
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const dep = loadDeployment()
  if (!dep) throw new Error('state/deployment.json not found')

  const conn = createConnection()
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const toroMint = new PublicKey(dep.mint)
  const stakePoolPk = new PublicKey(dep.stakePool)

  const [sp, t22Info, solUsd] = await Promise.all([
    fetchStakePoolState(conn, stakePoolPk),
    fetchMintTransferFeeBps(conn, toroMint),
    fetchSolUsdPrice(conn),
  ])
  const navSol = Number(sp.totalLamports) / Number(sp.poolTokenSupply)

  log(
    `Context: mode=--${cli.mode} dryRun=${!cli.execute} operator=${manager.publicKey.toBase58().slice(0, 8)}.. ` +
      `orcaAuth=${orcaAuth.publicKey.toBase58().slice(0, 8)}.. NAV=${navSol.toFixed(6)} SOL ($${(navSol * solUsd).toFixed(2)}) ` +
      `SOL=$${solUsd.toFixed(2)} T22=${t22Info.bps}bp`,
  )

  if (cli.mode === 'plan') {
    await runPlanMode(conn, cli, manager, orcaAuth, toroMint, navSol, solUsd)
  } else if (cli.mode === 'deploy') {
    await runDeployMode(conn, cli, manager, orcaAuth, toroMint, stakePoolPk, sp, navSol, t22Info.bps, solUsd)
  } else if (cli.mode === 'deepen') {
    await runDeepenMode(conn, cli, manager, orcaAuth, toroMint, stakePoolPk, sp, navSol, t22Info.bps, solUsd)
  } else {
    await runPruneMode(conn, cli, manager, orcaAuth, toroMint, navSol, solUsd)
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('FATAL:', err)
    process.exit(1)
  })
}
