#!/usr/bin/env bun
/**
 * lib_fleet_to_floor.ts — Wave 10 Beat #5: Fleet-to-Floor External Subsidy Flywheel.
 *
 * Converts a configurable slice (default 50%) of non-toroSOL Orca Kingmaker fleet
 * protocol-fee harvests (12N 25% config rake from external Solana DEX volume) directly
 * into atomic toroSOL Burn-to-NAV — permanently pumping the toroSOL SOL floor!
 *
 * Single-TX Atomic Flow (sigVerify: true, ~41k CU, 0 supply drift, 0 keeper toroSOL spent):
 *   1. SP12tWFx::DepositSol           (deposits subsidyLamports into ReserveStake, mints exact toroSOL)
 *   2. Token-2022::BurnChecked        (burns those exact newly-minted toroSOL atoms forever)
 *   3. SP12tWFx::UpdateValidatorList  (noMerge: true whenever transient stake active or same epoch)
 *   4. SP12tWFx::UpdateStakePoolBal   (syncs poolTokenSupply === mint.supply -> 0 drift, instant NAV lift!)
 *
 * Hard Guardrails:
 *   - pendingSubsidySol >= 0.008 SOL (~$0.55, >= 80x tx fee)
 *   - 331 native SOL >= 0.30 SOL pre-burn AND strictly >= 0.25 SOL post-burn (+ tx fee buffer)
 *   - Cooldown >= 30 minutes between live burns
 *   - Pre-broadcast simulation with sigVerify: true + post-state account verification
 *     asserting supplyDrift === 0n, toroAtaDelta === 0n, reserveLamportsDelta === subsidyLamports,
 *     and navAfter > navBefore
 *   - Zero new ATA creation (requires existing 331 toroSOL ATA -> 0 stranded rent)
 *   - DRY_RUN=1 or --dry-run ALWAYS overrides --execute
 *
 * Usage:
 *   DRY_RUN=1 bun run src/lib_fleet_to_floor.ts
 *   bun run src/lib_fleet_to_floor.ts --dry-run
 *   bun run src/lib_fleet_to_floor.ts --execute [--max-sol 0.01]
 */
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js'
import fs from 'node:fs'
import path from 'node:path'
import {
  STATE_DIR,
  TOKEN_DECIMALS,
  loadDeployment,
  loadManagerKeypair,
} from './config'
import {
  deriveManagerAta,
  fetchMintTransferFeeBps,
  fetchStakePoolState,
  ixBurnChecked2022,
  ixDepositSol,
  ixUpdateStakePoolBalance,
  ixUpdateValidatorListBalance,
  parseMintTransferFeeData,
  parseStakePoolData,
  parseValidatorListData,
  validatorStakePairs,
} from './sanctum'
import {
  confirmByPolling,
  createConnection,
  log,
  parseTokenBalanceAndWithheld,
} from './tx'
import {
  buildAtomicProceedsSplitIx,
  claimPendingProceedsSplit,
  PROCEEDS_SPLIT_RECIPIENT_STR,
} from './lib_proceeds_split'

// ------------------------------------------------------------------- constants & guardrails
export const FLEET_TO_FLOOR_VERSION = '1.0.0'
export const FLEET_TO_FLOOR_STATE_FILE = path.join(STATE_DIR, 'fleet_to_floor_state.json')

export const DEFAULT_SUBSIDY_RATE_PCT = 50
export const MIN_SUBSIDY_SOL = 0.008 // ~$0.55, >= 80x tx fee
export const MIN_GAS_ROI_MULTIPLE = 80
export const MIN_SOL_PRE_BURN = 0.30 // 331 must hold >= 0.30 SOL before firing
export const MIN_SOL_POST_BURN = 0.25 // 331 strictly >= 0.25 SOL after burn + fee buffer
export const TX_FEE_BUFFER_SOL = 0.001 // conservative buffer vs ~0.0000058 SOL actual fee
export const SUBSIDY_COOLDOWN_MS = 30 * 60_000 // 30 minutes
export const DEFAULT_CU_LIMIT = 150_000
export const DEFAULT_CU_PRICE_MICRO_LAMPORTS = Number(
  process.env.FLEET_TO_FLOOR_PRIO_FEE ?? '4000',
)
export const MAX_LEGACY_TX_BYTES = 1232

// Wave 8 confirmed zero-rent non-toroSOL fleet harvest baseline (#306: +0.020185 SOL / +$1.45 across 19 pools)
export const WAVE8_SEED_IDEMPOTENCY_KEY = 'wave8-19pool-zero-rent-harvest-2026-11-30'
export const WAVE8_SEED_HARVEST_SOL = 0.020185
export const WAVE8_SEED_HARVEST_USD = 1.45
export const WAVE8_SEED_SOURCE = 'wave8-zero-rent-19pool-harvest'
export const WAVE8_SEED_TS = '2026-11-30T03:00:00.000Z'

export const MAX_HARVEST_LEDGER_ENTRIES = 100
export const MAX_SUBSIDY_TX_ENTRIES = 100

// ------------------------------------------------------------------- types
export interface FleetHarvestEntry {
  ts: string
  solAmount: number
  subsidyCreditedSol: number
  subsidyRatePct: number
  sourceLabel: string
  usdValue?: number
  txSig?: string
  idempotencyKey?: string
}

export interface SubsidyTxRecord {
  ts: string
  sig: string
  slot: number
  epoch: number
  subsidySol: number
  subsidyLamports: string
  burnedToroAtoms: string
  burnedToro: number
  navBefore: number
  navAfter: number
  navLiftSol: number
  navLiftBps: number
  supplyDrift: string
  toroAtaDelta: string
  cu: number
  txBytes: number
  gasRoiMultiple: number
  sol331Before: number
  sol331After: number
  noMerge: boolean
  hasTransient: boolean
}

export type SubsidizeAction =
  | 'subsidized'
  | 'simulated_ready'
  | 'below_min_pending'
  | 'sol_guard_pre_burn'
  | 'sol_guard_post_burn'
  | 'cooldown'
  | 'stake_pool_epoch_stale'
  | 'missing_toro_ata'
  | 'manager_fee_account_mismatch'
  | 'gas_roi_too_low'
  | 'sim_failed'
  | 'invariant_failed'
  | 'tx_failed'

export interface LastSubsidyEval {
  ts: string
  dryRun: boolean
  action: SubsidizeAction
  eligible: boolean
  reason: string
  slot: number
  epoch: number
  operatorSol: number
  navBefore: number
  navAfter: number
  navLiftSol: number
  navLiftBps: number
  subsidySol: number
  subsidyLamports: string
  mintedAndBurnedAtoms: string
  supplyDrift: string
  toroAtaDelta: string
  reserveLamportsDelta: string
  hasTransient: boolean
  noMerge: boolean
  simulated: boolean
  simOk: boolean
  sigVerify: boolean
  cu: number
  txBytes: number
  gasRoiMultiple: number
  sig: string | null
}

export interface FleetToFloorState {
  version: string
  updatedAt: string
  dryRun: boolean
  slot: number
  epoch: number
  operatorSol: number
  navSol: number
  cumulativeFleetHarvestSol: number
  subsidyRatePct: number
  pendingSubsidySol: number
  totalSubsidizedSol: number
  totalBurnedToroAtoms: string
  totalBurnedToro: number
  totalNavLiftBps: number
  lastSubsidyAtMs: number
  lastSubsidyAt: string | null
  guardrails: {
    minSubsidySol: number
    minSolPreBurn: number
    minSolPostBurn: number
    txFeeBufferSol: number
    cooldownMs: number
    minGasRoiMultiple: number
    sigVerifyRequired: boolean
  }
  lastEval: LastSubsidyEval | null
  harvestLedger: FleetHarvestEntry[]
  subsidyTxs: SubsidyTxRecord[]
}

export interface FleetToFloorSummary {
  version: string
  updatedAt: string
  subsidyRatePct: number
  cumulativeFleetHarvestSol: number
  pendingSubsidySol: number
  totalSubsidizedSol: number
  totalBurnedToroAtoms: string
  totalBurnedToro: number
  totalNavLiftBps: number
  subsidyTxCount: number
  lastSubsidyAt: string | null
  lastAction: SubsidizeAction | 'idle'
  lastSimOk: boolean
  lastNavLiftBps: number
  readyToBurn: boolean
  operatorSol: number
  navSol: number
}

export interface RecordHarvestOpts {
  usdValue?: number
  txSig?: string
  idempotencyKey?: string
  statePath?: string
  nowMs?: number
}

export interface MaybeSubsidizeArgs {
  conn?: Connection
  manager?: Keypair
  dryRun?: boolean
  statePath?: string
  nowMs?: number
  maxSubsidySol?: number
  cuLimit?: number
  cuPriceMicroLamports?: number
}

export interface SubsidizeFloorResult {
  action: SubsidizeAction
  eligible: boolean
  dryRun: boolean
  simulated: boolean
  simOk: boolean
  broadcast: boolean
  sig: string | null
  reason: string
  subsidySol: number
  subsidyLamports: bigint
  burnedToroAtoms: bigint
  navBefore: number
  navAfter: number
  navLiftBps: number
  supplyDrift: bigint
  toroAtaDelta: bigint
  cu: number
  txBytes: number
  gasRoiMultiple: number
  operatorSolBefore: number
  operatorSolAfter: number
  state: FleetToFloorState
}

// ------------------------------------------------------------------- helpers
function safeNum(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : fallback
}

function round(v: number, dp = 6): number {
  if (!Number.isFinite(v)) return 0
  const m = 10 ** dp
  return Math.round(v * m) / m
}

function parseBigIntSafe(v: unknown, fallback = 0n): bigint {
  try {
    if (typeof v === 'bigint') return v
    if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return BigInt(v.trim())
    if (typeof v === 'number' && Number.isFinite(v)) return BigInt(Math.trunc(v))
  } catch {
    /* ignore */
  }
  return fallback
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', { mode: 0o644 })
  fs.renameSync(tmpPath, filePath)
}

function buildGuardrailsSnapshot() {
  return {
    minSubsidySol: MIN_SUBSIDY_SOL,
    minSolPreBurn: MIN_SOL_PRE_BURN,
    minSolPostBurn: MIN_SOL_POST_BURN,
    txFeeBufferSol: TX_FEE_BUFFER_SOL,
    cooldownMs: SUBSIDY_COOLDOWN_MS,
    minGasRoiMultiple: MIN_GAS_ROI_MULTIPLE,
    sigVerifyRequired: true,
  }
}

export function createSeededFleetToFloorState(nowMs = Date.now()): FleetToFloorState {
  const subsidyRatePct = DEFAULT_SUBSIDY_RATE_PCT
  const seededPending = round((WAVE8_SEED_HARVEST_SOL * subsidyRatePct) / 100, 9)
  return {
    version: FLEET_TO_FLOOR_VERSION,
    updatedAt: new Date(nowMs).toISOString(),
    dryRun: true,
    slot: 0,
    epoch: 0,
    operatorSol: 0,
    navSol: 0,
    cumulativeFleetHarvestSol: round(WAVE8_SEED_HARVEST_SOL, 9),
    subsidyRatePct,
    pendingSubsidySol: seededPending,
    totalSubsidizedSol: 0,
    totalBurnedToroAtoms: '0',
    totalBurnedToro: 0,
    totalNavLiftBps: 0,
    lastSubsidyAtMs: 0,
    lastSubsidyAt: null,
    guardrails: buildGuardrailsSnapshot(),
    lastEval: null,
    harvestLedger: [
      {
        ts: WAVE8_SEED_TS,
        solAmount: round(WAVE8_SEED_HARVEST_SOL, 9),
        subsidyCreditedSol: seededPending,
        subsidyRatePct,
        sourceLabel: WAVE8_SEED_SOURCE,
        usdValue: WAVE8_SEED_HARVEST_USD,
        idempotencyKey: WAVE8_SEED_IDEMPOTENCY_KEY,
      },
    ],
    subsidyTxs: [],
  }
}

function normalizeState(raw: Partial<FleetToFloorState>, nowMs = Date.now()): FleetToFloorState {
  const seed = createSeededFleetToFloorState(nowMs)
  const rate = Math.min(100, Math.max(1, safeNum(raw.subsidyRatePct, DEFAULT_SUBSIDY_RATE_PCT)))
  const burnedAtoms = parseBigIntSafe(raw.totalBurnedToroAtoms, 0n)
  return {
    version: FLEET_TO_FLOOR_VERSION,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : seed.updatedAt,
    dryRun: typeof raw.dryRun === 'boolean' ? raw.dryRun : true,
    slot: Math.max(0, Math.trunc(safeNum(raw.slot, 0))),
    epoch: Math.max(0, Math.trunc(safeNum(raw.epoch, 0))),
    operatorSol: round(Math.max(0, safeNum(raw.operatorSol, 0)), 6),
    navSol: round(Math.max(0, safeNum(raw.navSol, 0)), 6),
    cumulativeFleetHarvestSol: round(
      Math.max(0, safeNum(raw.cumulativeFleetHarvestSol, seed.cumulativeFleetHarvestSol)),
      9,
    ),
    subsidyRatePct: rate,
    pendingSubsidySol: round(
      Math.max(0, safeNum(raw.pendingSubsidySol, seed.pendingSubsidySol)),
      9,
    ),
    totalSubsidizedSol: round(Math.max(0, safeNum(raw.totalSubsidizedSol, 0)), 9),
    totalBurnedToroAtoms: burnedAtoms.toString(),
    totalBurnedToro: round(Number(burnedAtoms) / 1e9, 9),
    totalNavLiftBps: round(Math.max(0, safeNum(raw.totalNavLiftBps, 0)), 4),
    lastSubsidyAtMs: Math.max(0, Math.trunc(safeNum(raw.lastSubsidyAtMs, 0))),
    lastSubsidyAt: typeof raw.lastSubsidyAt === 'string' ? raw.lastSubsidyAt : null,
    guardrails: buildGuardrailsSnapshot(),
    lastEval: raw.lastEval && typeof raw.lastEval === 'object' ? raw.lastEval : null,
    harvestLedger: Array.isArray(raw.harvestLedger)
      ? raw.harvestLedger.slice(0, MAX_HARVEST_LEDGER_ENTRIES)
      : seed.harvestLedger,
    subsidyTxs: Array.isArray(raw.subsidyTxs)
      ? raw.subsidyTxs.slice(0, MAX_SUBSIDY_TX_ENTRIES)
      : [],
  }
}

export function loadFleetToFloorState(
  statePath: string = FLEET_TO_FLOOR_STATE_FILE,
  nowMs = Date.now(),
): FleetToFloorState {
  if (fs.existsSync(statePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<FleetToFloorState>
      return normalizeState(parsed, nowMs)
    } catch {
      /* fall through to fresh seeded state */
    }
  }
  const seeded = createSeededFleetToFloorState(nowMs)
  writeJsonAtomic(statePath, seeded)
  return seeded
}

export function saveFleetToFloorState(
  state: FleetToFloorState,
  statePath: string = FLEET_TO_FLOOR_STATE_FILE,
): void {
  const normalized = normalizeState(state, Date.now())
  writeJsonAtomic(statePath, normalized)
}

/**
 * Credits a confirmed non-toroSOL Orca fleet protocol-fee harvest into the Fleet-to-Floor ledger.
 * Safe against NaN/<=0 amounts and duplicate credits via idempotencyKey/txSig.
 */
export function recordNonToroFleetHarvest(
  solAmount: number,
  sourceLabel: string,
  opts: RecordHarvestOpts = {},
): FleetToFloorState {
  const statePath = opts.statePath ?? FLEET_TO_FLOOR_STATE_FILE
  const nowMs = opts.nowMs ?? Date.now()
  const state = loadFleetToFloorState(statePath, nowMs)

  if (!Number.isFinite(solAmount) || solAmount <= 0) {
    return state
  }
  const cleanLabel = String(sourceLabel || 'fleet-harvest').trim().slice(0, 120)
  const dedupeKey = opts.idempotencyKey ?? opts.txSig
  if (
    dedupeKey &&
    state.harvestLedger.some(
      (e) =>
        (e.idempotencyKey && e.idempotencyKey === dedupeKey) ||
        (e.txSig && e.txSig === dedupeKey),
    )
  ) {
    return state
  }

  const cleanSol = round(solAmount, 9)
  const subsidyCredit = round((cleanSol * state.subsidyRatePct) / 100, 9)
  const entry: FleetHarvestEntry = {
    ts: new Date(nowMs).toISOString(),
    solAmount: cleanSol,
    subsidyCreditedSol: subsidyCredit,
    subsidyRatePct: state.subsidyRatePct,
    sourceLabel: cleanLabel,
    ...(opts.usdValue !== undefined && Number.isFinite(opts.usdValue)
      ? { usdValue: round(opts.usdValue, 4) }
      : {}),
    ...(opts.txSig ? { txSig: opts.txSig } : {}),
    ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
  }

  state.cumulativeFleetHarvestSol = round(state.cumulativeFleetHarvestSol + cleanSol, 9)
  state.pendingSubsidySol = round(state.pendingSubsidySol + subsidyCredit, 9)
  state.harvestLedger = [entry, ...state.harvestLedger].slice(0, MAX_HARVEST_LEDGER_ENTRIES)
  state.updatedAt = new Date(nowMs).toISOString()

  saveFleetToFloorState(state, statePath)
  return state
}

export function getFleetToFloorSummary(
  stateOrPath?: FleetToFloorState | string,
): FleetToFloorSummary {
  const st =
    typeof stateOrPath === 'string'
      ? loadFleetToFloorState(stateOrPath)
      : stateOrPath ?? loadFleetToFloorState()
  const lastEval = st.lastEval
  const maxAffordableSol = Math.max(0, st.operatorSol - MIN_SOL_POST_BURN - TX_FEE_BUFFER_SOL)
  const effectiveBurnSol = Math.min(st.pendingSubsidySol, maxAffordableSol)
  const cooldownClear =
    st.lastSubsidyAtMs === 0 || Date.now() - st.lastSubsidyAtMs >= SUBSIDY_COOLDOWN_MS
  const readyToBurn =
    cooldownClear &&
    st.pendingSubsidySol >= MIN_SUBSIDY_SOL &&
    st.operatorSol >= MIN_SOL_PRE_BURN &&
    effectiveBurnSol >= MIN_SUBSIDY_SOL &&
    st.operatorSol - effectiveBurnSol - TX_FEE_BUFFER_SOL >= MIN_SOL_POST_BURN - 1e-9
  return {
    version: st.version,
    updatedAt: st.updatedAt,
    subsidyRatePct: st.subsidyRatePct,
    cumulativeFleetHarvestSol: round(st.cumulativeFleetHarvestSol, 6),
    pendingSubsidySol: round(st.pendingSubsidySol, 6),
    totalSubsidizedSol: round(st.totalSubsidizedSol, 6),
    totalBurnedToroAtoms: st.totalBurnedToroAtoms,
    totalBurnedToro: round(st.totalBurnedToro, 6),
    totalNavLiftBps: round(st.totalNavLiftBps, 4),
    subsidyTxCount: st.subsidyTxs.length,
    lastSubsidyAt: st.lastSubsidyAt,
    lastAction: lastEval?.action ?? 'idle',
    lastSimOk: lastEval?.simOk ?? true,
    lastNavLiftBps: round(lastEval?.navLiftBps ?? 0, 4),
    readyToBurn,
    operatorSol: round(st.operatorSol, 6),
    navSol: round(st.navSol, 6),
  }
}

// ------------------------------------------------------------------- atomic tx builder & simulator
interface VerifiedSimResult {
  simOk: boolean
  errMsg?: string
  cu: number
  txBytes: number
  rawTx: Buffer
  lastValidBlockHeight: number
  navBefore: number
  navAfter: number
  navLiftSol: number
  navLiftBps: number
  supplyDrift: bigint
  toroAtaDelta: bigint
  reserveLamportsDelta: bigint
  logs: string[]
}

async function buildAndVerifyAtomicSubsidyTx(args: {
  conn: Connection
  manager: Keypair
  stakePool: PublicKey
  mint: PublicKey
  toroAta: PublicKey
  validatorList: PublicKey
  reserveStake: PublicKey
  managerFeeAccount: PublicKey
  validatorPairs: { validatorStake: PublicKey; transientStake: PublicKey }[]
  noMerge: boolean
  subsidyLamports: bigint
  mintedAtoms: bigint
  poolTotalLamportsBefore: bigint
  poolTokenSupplyBefore: bigint
  toroAtaAmountBefore: bigint
  reserveLamportsBefore: bigint
  epoch: number
  cuLimit: number
  cuPriceMicroLamports: number
  extraProceedsSplitIx?: TransactionInstruction | null
}): Promise<VerifiedSimResult> {
  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: args.cuLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: args.cuPriceMicroLamports }),
    ixDepositSol({
      stakePool: args.stakePool,
      reserveStake: args.reserveStake,
      funder: args.manager.publicKey,
      destinationTokenAccount: args.toroAta,
      managerFeeAccount: args.managerFeeAccount,
      referrerTokenAccount: args.toroAta,
      poolMint: args.mint,
      lamports: args.subsidyLamports,
    }),
    ixBurnChecked2022({
      account: args.toroAta,
      mint: args.mint,
      authority: args.manager.publicKey,
      amount: args.mintedAtoms,
      decimals: TOKEN_DECIMALS,
    }),
    ixUpdateValidatorListBalance({
      stakePool: args.stakePool,
      validatorList: args.validatorList,
      reserveStake: args.reserveStake,
      validatorPairs: args.validatorPairs,
      noMerge: args.noMerge,
    }),
    ixUpdateStakePoolBalance({
      stakePool: args.stakePool,
      validatorList: args.validatorList,
      reserveStake: args.reserveStake,
      managerFeeAccount: args.managerFeeAccount,
      poolMint: args.mint,
    }),
    ...(args.extraProceedsSplitIx ? [args.extraProceedsSplitIx] : []),
  ]

  const tx = new Transaction()
  for (const ix of ixs) tx.add(ix)
  tx.feePayer = args.manager.publicKey
  const { blockhash, lastValidBlockHeight } = await args.conn.getLatestBlockhash('confirmed')
  tx.recentBlockhash = blockhash
  tx.sign(args.manager)

  const rawTx = tx.serialize()
  const navBefore = Number(args.poolTotalLamportsBefore) / Number(args.poolTokenSupplyBefore)
  if (rawTx.length > MAX_LEGACY_TX_BYTES) {
    return {
      simOk: false,
      errMsg: `tx size ${rawTx.length}B exceeds legacy limit ${MAX_LEGACY_TX_BYTES}B`,
      cu: 0,
      txBytes: rawTx.length,
      rawTx,
      lastValidBlockHeight,
      navBefore,
      navAfter: navBefore,
      navLiftSol: 0,
      navLiftBps: 0,
      supplyDrift: 0n,
      toroAtaDelta: 0n,
      reserveLamportsDelta: 0n,
      logs: [],
    }
  }

  const vtx = VersionedTransaction.deserialize(rawTx)
  const sim = await args.conn.simulateTransaction(vtx, {
    sigVerify: true,
    commitment: 'confirmed',
    accounts: {
      encoding: 'base64',
      addresses: [
        args.stakePool.toBase58(),
        args.mint.toBase58(),
        args.reserveStake.toBase58(),
        args.toroAta.toBase58(),
      ],
    },
  })

  const logs = sim.value.logs ?? []
  const cu = sim.value.unitsConsumed ?? 0
  if (sim.value.err) {
    return {
      simOk: false,
      errMsg: `RPC simulation failed: ${JSON.stringify(sim.value.err)}`,
      cu,
      txBytes: rawTx.length,
      rawTx,
      lastValidBlockHeight,
      navBefore,
      navAfter: navBefore,
      navLiftSol: 0,
      navLiftBps: 0,
      supplyDrift: 0n,
      toroAtaDelta: 0n,
      reserveLamportsDelta: 0n,
      logs,
    }
  }

  const accs = sim.value.accounts ?? []
  if (accs.length < 4 || !accs[0] || !accs[1] || !accs[2] || !accs[3]) {
    return {
      simOk: false,
      errMsg: 'Simulation returned incomplete post-tx account states',
      cu,
      txBytes: rawTx.length,
      rawTx,
      lastValidBlockHeight,
      navBefore,
      navAfter: navBefore,
      navLiftSol: 0,
      navLiftBps: 0,
      supplyDrift: 0n,
      toroAtaDelta: 0n,
      reserveLamportsDelta: 0n,
      logs,
    }
  }

  const decodeAccBuf = (a: { data: string | string[] }): Buffer => {
    const b64 = Array.isArray(a.data) ? (a.data[0] ?? '') : a.data
    return Buffer.from(b64, 'base64')
  }

  const spAfter = parseStakePoolData(decodeAccBuf(accs[0]))
  const mintAfter = parseMintTransferFeeData(decodeAccBuf(accs[1]), args.epoch)
  const reserveLamportsAfter = BigInt(accs[2].lamports)
  const ataAfter = parseTokenBalanceAndWithheld(decodeAccBuf(accs[3]))

  const supplyDrift = spAfter.poolTokenSupply - mintAfter.supply
  const toroAtaDelta = ataAfter.amount - args.toroAtaAmountBefore
  const reserveLamportsDelta = reserveLamportsAfter - args.reserveLamportsBefore
  const navAfter =
    spAfter.poolTokenSupply > 0n
      ? Number(spAfter.totalLamports) / Number(spAfter.poolTokenSupply)
      : navBefore
  const navLiftSol = navAfter - navBefore
  const navLiftBps = navBefore > 0 ? (navAfter / navBefore - 1) * 10_000 : 0

  // Hard mathematical post-tx invariants (zero supply drift, zero keeper toroSOL leak, strict NAV lift!)
  const invariantErrors: string[] = []
  if (supplyDrift !== 0n) {
    invariantErrors.push(`non-zero supplyDrift=${supplyDrift.toString()}`)
  }
  if (toroAtaDelta !== 0n) {
    invariantErrors.push(`non-zero toroAtaDelta=${toroAtaDelta.toString()}`)
  }
  if (reserveLamportsDelta !== args.subsidyLamports) {
    invariantErrors.push(
      `reserveLamportsDelta=${reserveLamportsDelta.toString()} !== subsidyLamports=${args.subsidyLamports.toString()}`,
    )
  }
  if (spAfter.totalLamports < args.poolTotalLamportsBefore + args.subsidyLamports) {
    invariantErrors.push(
      `totalLamports did not rise by subsidy (${args.poolTotalLamportsBefore} -> ${spAfter.totalLamports})`,
    )
  }
  if (!(navAfter > navBefore) || !(navLiftBps > 0)) {
    invariantErrors.push(`NAV did not strictly increase (${navBefore} -> ${navAfter})`)
  }

  if (invariantErrors.length > 0) {
    return {
      simOk: false,
      errMsg: `Post-tx invariant check failed: ${invariantErrors.join('; ')}`,
      cu,
      txBytes: rawTx.length,
      rawTx,
      lastValidBlockHeight,
      navBefore,
      navAfter,
      navLiftSol,
      navLiftBps,
      supplyDrift,
      toroAtaDelta,
      reserveLamportsDelta,
      logs,
    }
  }

  return {
    simOk: true,
    cu,
    txBytes: rawTx.length,
    rawTx,
    lastValidBlockHeight,
    navBefore,
    navAfter,
    navLiftSol,
    navLiftBps,
    supplyDrift,
    toroAtaDelta,
    reserveLamportsDelta,
    logs,
  }
}

// ------------------------------------------------------------------- main flywheel controller
export async function maybeSubsidizeFloorFromFleet(
  args: MaybeSubsidizeArgs = {},
): Promise<SubsidizeFloorResult> {
  const conn = args.conn ?? createConnection()
  const manager = args.manager ?? loadManagerKeypair()
  const dryRun = args.dryRun ?? true
  const statePath = args.statePath ?? FLEET_TO_FLOOR_STATE_FILE
  const nowMs = args.nowMs ?? Date.now()
  const cuLimit = args.cuLimit ?? DEFAULT_CU_LIMIT
  const cuPriceMicroLamports = args.cuPriceMicroLamports ?? DEFAULT_CU_PRICE_MICRO_LAMPORTS

  const dep = loadDeployment()
  if (!dep) {
    throw new Error('Missing deployment.json — cannot resolve stakePool & toroSOL mint')
  }
  const stakePool = new PublicKey(dep.stakePool)
  const mint = new PublicKey(dep.mint)
  const toroAta = deriveManagerAta(manager.publicKey, mint)

  const state = loadFleetToFloorState(statePath, nowMs)

  // Live on-chain state fetch
  const [sol331Lamports, pool, mintInfo, toroAcc, epochInfo] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    fetchStakePoolState(conn, stakePool),
    fetchMintTransferFeeBps(conn, mint),
    conn.getAccountInfo(toroAta, 'confirmed'),
    conn.getEpochInfo('confirmed'),
  ])
  const [vlAcc, reserveAcc] = await conn.getMultipleAccountsInfo(
    [pool.validatorList, pool.reserveStake],
    'confirmed',
  )
  if (!vlAcc || !reserveAcc) {
    throw new Error('Missing StakePool validatorList or reserveStake account on-chain')
  }

  const sol331 = sol331Lamports / LAMPORTS_PER_SOL
  const toroBal = parseTokenBalanceAndWithheld(toroAcc?.data)
  const validators = parseValidatorListData(vlAcc.data)
  const valPairs = validatorStakePairs(stakePool, validators)
  const hasTransient = validators.some((v) => v.transientStakeLamports > 0n)
  const noMerge = hasTransient || Number(pool.lastUpdateEpoch) >= epochInfo.epoch
  const navBefore =
    pool.poolTokenSupply > 0n ? Number(pool.totalLamports) / Number(pool.poolTokenSupply) : 1.0

  const finalizeSkip = (action: SubsidizeAction, reason: string): SubsidizeFloorResult => {
    const evalRec: LastSubsidyEval = {
      ts: new Date(nowMs).toISOString(),
      dryRun,
      action,
      eligible: false,
      reason,
      slot: epochInfo.absoluteSlot,
      epoch: epochInfo.epoch,
      operatorSol: round(sol331, 6),
      navBefore: round(navBefore, 6),
      navAfter: round(navBefore, 6),
      navLiftSol: 0,
      navLiftBps: 0,
      subsidySol: 0,
      subsidyLamports: '0',
      mintedAndBurnedAtoms: '0',
      supplyDrift: (pool.poolTokenSupply - mintInfo.supply).toString(),
      toroAtaDelta: '0',
      reserveLamportsDelta: '0',
      hasTransient,
      noMerge,
      simulated: false,
      simOk: true,
      sigVerify: true,
      cu: 0,
      txBytes: 0,
      gasRoiMultiple: 0,
      sig: null,
    }
    state.updatedAt = evalRec.ts
    state.dryRun = dryRun
    state.slot = epochInfo.absoluteSlot
    state.epoch = epochInfo.epoch
    state.operatorSol = round(sol331, 6)
    state.navSol = round(navBefore, 6)
    state.lastEval = evalRec
    saveFleetToFloorState(state, statePath)

    return {
      action,
      eligible: false,
      dryRun,
      simulated: false,
      simOk: true,
      broadcast: false,
      sig: null,
      reason,
      subsidySol: 0,
      subsidyLamports: 0n,
      burnedToroAtoms: 0n,
      navBefore,
      navAfter: navBefore,
      navLiftBps: 0,
      supplyDrift: pool.poolTokenSupply - mintInfo.supply,
      toroAtaDelta: 0n,
      cu: 0,
      txBytes: 0,
      gasRoiMultiple: 0,
      operatorSolBefore: sol331,
      operatorSolAfter: sol331,
      state,
    }
  }

  // Guard 1: Zero ATA rent — 331 toroSOL ATA must already exist
  if (!toroBal.exists) {
    return finalizeSkip(
      'missing_toro_ata',
      `331 toroSOL ATA (${toroAta.toBase58().slice(0, 8)}) does not exist — refusing to pay ATA rent`,
    )
  }

  // Guard 2: managerFeeAccount must equal 331 toroAta so 100% of DepositSol mints land in toroAta & burn
  if (!pool.managerFeeAccount.equals(toroAta)) {
    return finalizeSkip(
      'manager_fee_account_mismatch',
      `StakePool managerFeeAccount (${pool.managerFeeAccount.toBase58().slice(0, 8)}) != 331 toroAta (${toroAta.toBase58().slice(0, 8)})`,
    )
  }

  // Guard 3: Epoch freshness (never compute DepositSol mint across uncranked epoch reward boundary)
  if (Number(pool.lastUpdateEpoch) < epochInfo.epoch) {
    return finalizeSkip(
      'stake_pool_epoch_stale',
      `StakePool lastUpdateEpoch=${pool.lastUpdateEpoch} < currentEpoch=${epochInfo.epoch} — deferring until crank`,
    )
  }

  // Guard 4: Cooldown (>= 30m between live burns)
  const elapsedMs = state.lastSubsidyAtMs > 0 ? nowMs - state.lastSubsidyAtMs : Infinity
  if (elapsedMs < SUBSIDY_COOLDOWN_MS) {
    const remMin = Math.ceil((SUBSIDY_COOLDOWN_MS - elapsedMs) / 60_000)
    return finalizeSkip(
      'cooldown',
      `Cooldown active (${remMin}m remaining of ${Math.round(SUBSIDY_COOLDOWN_MS / 60_000)}m)`,
    )
  }

  // Guard 5: Minimum pending subsidy (>= 0.008 SOL)
  if (state.pendingSubsidySol < MIN_SUBSIDY_SOL) {
    return finalizeSkip(
      'below_min_pending',
      `pendingSubsidySol=${state.pendingSubsidySol.toFixed(6)} SOL < min ${MIN_SUBSIDY_SOL.toFixed(3)} SOL`,
    )
  }

  // Guard 6: 331 pre-burn SOL guard (>= 0.30 SOL)
  if (sol331 < MIN_SOL_PRE_BURN) {
    return finalizeSkip(
      'sol_guard_pre_burn',
      `331 native SOL=${sol331.toFixed(4)} < pre-burn floor ${MIN_SOL_PRE_BURN.toFixed(2)} SOL`,
    )
  }

  // Guard 7: 331 post-burn SOL guard (strictly >= 0.25 SOL after burn + fee buffer)
  const maxAffordableSol = Math.max(0, sol331 - MIN_SOL_POST_BURN - TX_FEE_BUFFER_SOL)
  const capSol =
    args.maxSubsidySol !== undefined &&
    Number.isFinite(args.maxSubsidySol) &&
    args.maxSubsidySol > 0
      ? args.maxSubsidySol
      : Infinity
  const plannedSolRaw = Math.min(state.pendingSubsidySol, maxAffordableSol, capSol)
  const subsidyLamports = BigInt(Math.floor(plannedSolRaw * LAMPORTS_PER_SOL))
  const subsidySol = Number(subsidyLamports) / LAMPORTS_PER_SOL

  const minPostBurnLamports = BigInt(Math.ceil((MIN_SOL_POST_BURN + TX_FEE_BUFFER_SOL) * LAMPORTS_PER_SOL))
  if (
    subsidySol < MIN_SUBSIDY_SOL ||
    BigInt(sol331Lamports) - subsidyLamports < minPostBurnLamports
  ) {
    return finalizeSkip(
      'sol_guard_post_burn',
      `Affordable burn ${subsidySol.toFixed(6)} SOL < min ${MIN_SUBSIDY_SOL.toFixed(3)} SOL while keeping 331 >= ${MIN_SOL_POST_BURN.toFixed(2)} SOL post-burn (now=${sol331.toFixed(4)} SOL)`,
    )
  }

  // Guard 8: Gas ROI >= 80x tx fee
  const estTxFeeLamports =
    5_000n + BigInt(Math.ceil((cuLimit * cuPriceMicroLamports) / 1_000_000))
  const gasRoiMultiple = Number(subsidyLamports) / Math.max(1, Number(estTxFeeLamports))
  if (subsidyLamports < estTxFeeLamports * BigInt(MIN_GAS_ROI_MULTIPLE)) {
    return finalizeSkip(
      'gas_roi_too_low',
      `Gas ROI ${gasRoiMultiple.toFixed(1)}x < minimum ${MIN_GAS_ROI_MULTIPLE}x (subsidy=${subsidyLamports} lamports, estFee=${estTxFeeLamports})`,
    )
  }

  // Compute exact toroSOL atoms minted by DepositSol
  const mintedAtoms = (subsidyLamports * pool.poolTokenSupply) / pool.totalLamports
  if (mintedAtoms <= 0n || mintedAtoms >= mintInfo.supply) {
    return finalizeSkip(
      'invariant_failed',
      `Invalid computed mintedAtoms=${mintedAtoms.toString()} (mintSupply=${mintInfo.supply.toString()})`,
    )
  }

  // Atomically carry any pending Fleet 1% proceeds split inside this ~701 B Beat #5 tx (ZERO double-taxing!
  // Only drains already-accrued pendingLamports from state/proceeds_split_fleet.json while respecting MIN_SOL_POST_BURN = 0.25 SOL!)
  const spareLamForPendingSplit =
    BigInt(sol331Lamports) > subsidyLamports + minPostBurnLamports
      ? BigInt(sol331Lamports) - subsidyLamports - minPostBurnLamports
      : 0n
  const carriedFleetSplitPlan = buildAtomicProceedsSplitIx(manager.publicKey, 0n, {
    source: 'fleet',
    includePending: true,
    maxSendLamports: spareLamForPendingSplit,
  })
  const carriedFleetSplitLam = carriedFleetSplitPlan.sendLamports

  // Always simulate with sigVerify: true and verify exact post-tx account states
  const sim = await buildAndVerifyAtomicSubsidyTx({
    conn,
    manager,
    stakePool,
    mint,
    toroAta,
    validatorList: pool.validatorList,
    reserveStake: pool.reserveStake,
    managerFeeAccount: pool.managerFeeAccount,
    validatorPairs: valPairs,
    noMerge,
    subsidyLamports,
    mintedAtoms,
    poolTotalLamportsBefore: pool.totalLamports,
    poolTokenSupplyBefore: pool.poolTokenSupply,
    toroAtaAmountBefore: toroBal.amount,
    reserveLamportsBefore: BigInt(reserveAcc.lamports),
    epoch: epochInfo.epoch,
    cuLimit,
    cuPriceMicroLamports,
    extraProceedsSplitIx: carriedFleetSplitPlan.ix,
  })

  if (!sim.simOk) {
    const failAction: SubsidizeAction = sim.errMsg?.includes('invariant')
      ? 'invariant_failed'
      : 'sim_failed'
    log(`[fleet-to-floor] SIM FAILED (${failAction}): ${sim.errMsg}`)
    for (const l of sim.logs.slice(0, 12)) log(`  | ${l}`)

    const evalRec: LastSubsidyEval = {
      ts: new Date(nowMs).toISOString(),
      dryRun,
      action: failAction,
      eligible: true,
      reason: sim.errMsg ?? 'Simulation failed',
      slot: epochInfo.absoluteSlot,
      epoch: epochInfo.epoch,
      operatorSol: round(sol331, 6),
      navBefore: round(sim.navBefore, 6),
      navAfter: round(sim.navAfter, 6),
      navLiftSol: round(sim.navLiftSol, 8),
      navLiftBps: round(sim.navLiftBps, 4),
      subsidySol: round(subsidySol, 9),
      subsidyLamports: subsidyLamports.toString(),
      mintedAndBurnedAtoms: mintedAtoms.toString(),
      supplyDrift: sim.supplyDrift.toString(),
      toroAtaDelta: sim.toroAtaDelta.toString(),
      reserveLamportsDelta: sim.reserveLamportsDelta.toString(),
      hasTransient,
      noMerge,
      simulated: true,
      simOk: false,
      sigVerify: true,
      cu: sim.cu,
      txBytes: sim.txBytes,
      gasRoiMultiple: round(gasRoiMultiple, 1),
      sig: null,
    }
    state.updatedAt = evalRec.ts
    state.dryRun = dryRun
    state.slot = epochInfo.absoluteSlot
    state.epoch = epochInfo.epoch
    state.operatorSol = round(sol331, 6)
    state.navSol = round(navBefore, 6)
    state.lastEval = evalRec
    saveFleetToFloorState(state, statePath)

    return {
      action: failAction,
      eligible: true,
      dryRun,
      simulated: true,
      simOk: false,
      broadcast: false,
      sig: null,
      reason: sim.errMsg ?? 'Simulation failed',
      subsidySol,
      subsidyLamports,
      burnedToroAtoms: mintedAtoms,
      navBefore: sim.navBefore,
      navAfter: sim.navAfter,
      navLiftBps: sim.navLiftBps,
      supplyDrift: sim.supplyDrift,
      toroAtaDelta: sim.toroAtaDelta,
      cu: sim.cu,
      txBytes: sim.txBytes,
      gasRoiMultiple,
      operatorSolBefore: sol331,
      operatorSolAfter: sol331,
      state,
    }
  }

  log(
    `[fleet-to-floor] SIM OK (sigVerify=true, ${dryRun ? 'DRY-RUN' : 'BROADCASTING'}) ` +
      `subsidy=${subsidySol.toFixed(6)} SOL burn=${(Number(mintedAtoms) / 1e9).toFixed(6)} toroSOL ` +
      `NAV ${sim.navBefore.toFixed(6)} -> ${sim.navAfter.toFixed(6)} (+${sim.navLiftBps.toFixed(2)} bps) ` +
      `${carriedFleetSplitLam > 0n ? `splitCarried=${(Number(carriedFleetSplitLam) / 1e9).toFixed(6)} SOL -> ${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)} ` : ''}` +
      `drift=${sim.supplyDrift} toroDelta=${sim.toroAtaDelta} cu=${sim.cu} bytes=${sim.txBytes} roi=${gasRoiMultiple.toFixed(0)}x`,
  )

  if (dryRun) {
    const evalRec: LastSubsidyEval = {
      ts: new Date(nowMs).toISOString(),
      dryRun: true,
      action: 'simulated_ready',
      eligible: true,
      reason: `SIM OK (sigVerify=true): ${subsidySol.toFixed(6)} SOL -> +${sim.navLiftBps.toFixed(2)} bps NAV lift, 0 supply drift, 0 keeper toroSOL delta`,
      slot: epochInfo.absoluteSlot,
      epoch: epochInfo.epoch,
      operatorSol: round(sol331, 6),
      navBefore: round(sim.navBefore, 6),
      navAfter: round(sim.navAfter, 6),
      navLiftSol: round(sim.navLiftSol, 8),
      navLiftBps: round(sim.navLiftBps, 4),
      subsidySol: round(subsidySol, 9),
      subsidyLamports: subsidyLamports.toString(),
      mintedAndBurnedAtoms: mintedAtoms.toString(),
      supplyDrift: sim.supplyDrift.toString(),
      toroAtaDelta: sim.toroAtaDelta.toString(),
      reserveLamportsDelta: sim.reserveLamportsDelta.toString(),
      hasTransient,
      noMerge,
      simulated: true,
      simOk: true,
      sigVerify: true,
      cu: sim.cu,
      txBytes: sim.txBytes,
      gasRoiMultiple: round(gasRoiMultiple, 1),
      sig: null,
    }
    state.updatedAt = evalRec.ts
    state.dryRun = true
    state.slot = epochInfo.absoluteSlot
    state.epoch = epochInfo.epoch
    state.operatorSol = round(sol331, 6)
    state.navSol = round(navBefore, 6)
    state.lastEval = evalRec
    saveFleetToFloorState(state, statePath)

    return {
      action: 'simulated_ready',
      eligible: true,
      dryRun: true,
      simulated: true,
      simOk: true,
      broadcast: false,
      sig: null,
      reason: evalRec.reason,
      subsidySol,
      subsidyLamports,
      burnedToroAtoms: mintedAtoms,
      navBefore: sim.navBefore,
      navAfter: sim.navAfter,
      navLiftBps: sim.navLiftBps,
      supplyDrift: sim.supplyDrift,
      toroAtaDelta: sim.toroAtaDelta,
      cu: sim.cu,
      txBytes: sim.txBytes,
      gasRoiMultiple,
      operatorSolBefore: sol331,
      operatorSolAfter: sol331,
      state,
    }
  }

  // LIVE EXECUTION — broadcast exact simulated & verified transaction
  const sig = await conn.sendRawTransaction(sim.rawTx, { skipPreflight: true })
  log(`[fleet-to-floor] SENT ${sig}`)
  const conf = await confirmByPolling(conn, sig, sim.lastValidBlockHeight, 90_000, sim.rawTx)
  if (conf.err) {
    const errReason = `Broadcast failed (${sig}): ${JSON.stringify(conf.err)}`
    log(`[fleet-to-floor] TX FAILED: ${errReason}`)
    state.updatedAt = new Date(nowMs).toISOString()
    state.dryRun = false
    state.lastEval = {
      ts: state.updatedAt,
      dryRun: false,
      action: 'tx_failed',
      eligible: true,
      reason: errReason,
      slot: epochInfo.absoluteSlot,
      epoch: epochInfo.epoch,
      operatorSol: round(sol331, 6),
      navBefore: round(sim.navBefore, 6),
      navAfter: round(sim.navBefore, 6),
      navLiftSol: 0,
      navLiftBps: 0,
      subsidySol: round(subsidySol, 9),
      subsidyLamports: subsidyLamports.toString(),
      mintedAndBurnedAtoms: mintedAtoms.toString(),
      supplyDrift: sim.supplyDrift.toString(),
      toroAtaDelta: sim.toroAtaDelta.toString(),
      reserveLamportsDelta: '0',
      hasTransient,
      noMerge,
      simulated: true,
      simOk: true,
      sigVerify: true,
      cu: sim.cu,
      txBytes: sim.txBytes,
      gasRoiMultiple: round(gasRoiMultiple, 1),
      sig,
    }
    saveFleetToFloorState(state, statePath)
    throw new Error(errReason)
  }

  // Post-confirmation live on-chain verification
  const [postSolLamports, postPool, postMint, postEpoch] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    fetchStakePoolState(conn, stakePool),
    fetchMintTransferFeeBps(conn, mint),
    conn.getEpochInfo('confirmed'),
  ])
  const sol331After = postSolLamports / LAMPORTS_PER_SOL
  const actualSupplyDrift = postPool.poolTokenSupply - postMint.supply
  const actualNavAfter =
    postPool.poolTokenSupply > 0n
      ? Number(postPool.totalLamports) / Number(postPool.poolTokenSupply)
      : sim.navAfter
  const actualNavLiftSol = Math.max(0, actualNavAfter - sim.navBefore)
  const actualNavLiftBps =
    sim.navBefore > 0 ? Math.max(0, (actualNavAfter / sim.navBefore - 1) * 10_000) : sim.navLiftBps
  // Use simulation's isolated NAV lift for cumulative attribution if concurrent keeper trades moved NAV
  const attributedNavLiftBps = sim.navLiftBps

  const confirmedIso = new Date(nowMs).toISOString()
  const txRecord: SubsidyTxRecord = {
    ts: confirmedIso,
    sig,
    slot: postEpoch.absoluteSlot,
    epoch: postEpoch.epoch,
    subsidySol: round(subsidySol, 9),
    subsidyLamports: subsidyLamports.toString(),
    burnedToroAtoms: mintedAtoms.toString(),
    burnedToro: round(Number(mintedAtoms) / 1e9, 9),
    navBefore: round(sim.navBefore, 6),
    navAfter: round(actualNavAfter, 6),
    navLiftSol: round(actualNavLiftSol, 8),
    navLiftBps: round(attributedNavLiftBps, 4),
    supplyDrift: actualSupplyDrift.toString(),
    toroAtaDelta: sim.toroAtaDelta.toString(),
    cu: sim.cu,
    txBytes: sim.txBytes,
    gasRoiMultiple: round(gasRoiMultiple, 1),
    sol331Before: round(sol331, 6),
    sol331After: round(sol331After, 6),
    noMerge,
    hasTransient,
  }

  const prevBurned = parseBigIntSafe(state.totalBurnedToroAtoms, 0n)
  const nextBurned = prevBurned + mintedAtoms
  if (carriedFleetSplitLam > 0n) {
    claimPendingProceedsSplit({
      source: 'fleet',
      sentLamports: carriedFleetSplitLam,
      signature: sig,
      label: 'beat5:atomic-carry-fleet-pending',
      dryRun: false,
    })
  }
  state.pendingSubsidySol = round(Math.max(0, state.pendingSubsidySol - subsidySol), 9)
  state.totalSubsidizedSol = round(state.totalSubsidizedSol + subsidySol, 9)
  state.totalBurnedToroAtoms = nextBurned.toString()
  state.totalBurnedToro = round(Number(nextBurned) / 1e9, 9)
  state.totalNavLiftBps = round(state.totalNavLiftBps + attributedNavLiftBps, 4)
  state.lastSubsidyAtMs = nowMs
  state.lastSubsidyAt = confirmedIso
  state.subsidyTxs = [txRecord, ...state.subsidyTxs].slice(0, MAX_SUBSIDY_TX_ENTRIES)
  state.updatedAt = confirmedIso
  state.dryRun = false
  state.slot = postEpoch.absoluteSlot
  state.epoch = postEpoch.epoch
  state.operatorSol = round(sol331After, 6)
  state.navSol = round(actualNavAfter, 6)
  state.lastEval = {
    ts: confirmedIso,
    dryRun: false,
    action: 'subsidized',
    eligible: true,
    reason: `CONFIRMED ${sig}: ${subsidySol.toFixed(6)} SOL -> burned ${(Number(mintedAtoms) / 1e9).toFixed(6)} toroSOL, NAV ${sim.navBefore.toFixed(6)} -> ${actualNavAfter.toFixed(6)} (+${attributedNavLiftBps.toFixed(2)} bps), drift=${actualSupplyDrift}`,
    slot: postEpoch.absoluteSlot,
    epoch: postEpoch.epoch,
    operatorSol: round(sol331After, 6),
    navBefore: round(sim.navBefore, 6),
    navAfter: round(actualNavAfter, 6),
    navLiftSol: round(actualNavLiftSol, 8),
    navLiftBps: round(attributedNavLiftBps, 4),
    subsidySol: round(subsidySol, 9),
    subsidyLamports: subsidyLamports.toString(),
    mintedAndBurnedAtoms: mintedAtoms.toString(),
    supplyDrift: actualSupplyDrift.toString(),
    toroAtaDelta: sim.toroAtaDelta.toString(),
    reserveLamportsDelta: sim.reserveLamportsDelta.toString(),
    hasTransient,
    noMerge,
    simulated: true,
    simOk: true,
    sigVerify: true,
    cu: sim.cu,
    txBytes: sim.txBytes,
    gasRoiMultiple: round(gasRoiMultiple, 1),
    sig,
  }
  saveFleetToFloorState(state, statePath)

  log(
    `[fleet-to-floor] CONFIRMED ${sig} | NAV ${sim.navBefore.toFixed(6)} -> ${actualNavAfter.toFixed(6)} ` +
      `(+${attributedNavLiftBps.toFixed(2)} bps, obs +${actualNavLiftBps.toFixed(2)} bps) | ` +
      `331 SOL ${sol331.toFixed(4)} -> ${sol331After.toFixed(4)} | drift=${actualSupplyDrift}`,
  )

  return {
    action: 'subsidized',
    eligible: true,
    dryRun: false,
    simulated: true,
    simOk: true,
    broadcast: true,
    sig,
    reason: state.lastEval.reason,
    subsidySol,
    subsidyLamports,
    burnedToroAtoms: mintedAtoms,
    navBefore: sim.navBefore,
    navAfter: actualNavAfter,
    navLiftBps: attributedNavLiftBps,
    supplyDrift: actualSupplyDrift,
    toroAtaDelta: sim.toroAtaDelta,
    cu: sim.cu,
    txBytes: sim.txBytes,
    gasRoiMultiple,
    operatorSolBefore: sol331,
    operatorSolAfter: sol331After,
    state,
  }
}

// ------------------------------------------------------------------- CLI entrypoint
export function parseFleetToFloorCli(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): {
  dryRun: boolean
  maxSubsidySol?: number
  recordHarvestSol?: number
  recordSource?: string
  recordUsd?: number
  recordTx?: string
} {
  const hasExecute = argv.includes('--execute')
  const flagDry = argv.includes('--dry-run')
  const envDry = env.DRY_RUN === '1' || env.DRY_RUN === 'true'
  // DRY_RUN=1 and --dry-run ALWAYS override --execute
  const dryRun = envDry || flagDry || !hasExecute

  const readArg = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag)
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined
  }
  const maxStr = readArg('--max-sol')
  const recStr = readArg('--record-harvest')
  const usdStr = readArg('--usd')

  return {
    dryRun,
    maxSubsidySol: maxStr !== undefined ? Number(maxStr) : undefined,
    recordHarvestSol: recStr !== undefined ? Number(recStr) : undefined,
    recordSource: readArg('--source'),
    recordUsd: usdStr !== undefined ? Number(usdStr) : undefined,
    recordTx: readArg('--tx'),
  }
}

async function cliMain() {
  const cli = parseFleetToFloorCli(process.argv.slice(2))
  log(`=== lib_fleet_to_floor v${FLEET_TO_FLOOR_VERSION} (${cli.dryRun ? 'DRY-RUN' : 'LIVE'}) ===`)

  if (cli.recordHarvestSol !== undefined) {
    if (!Number.isFinite(cli.recordHarvestSol) || cli.recordHarvestSol <= 0) {
      throw new Error(`Invalid --record-harvest amount: ${cli.recordHarvestSol}`)
    }
    if (cli.dryRun) {
      log(
        `[record-harvest] DRY-RUN skipped ledger mutation for +${cli.recordHarvestSol} SOL (${cli.recordSource ?? 'manual-cli'})`,
      )
    } else {
      const updated = recordNonToroFleetHarvest(
        cli.recordHarvestSol,
        cli.recordSource ?? 'manual-cli',
        { usdValue: cli.recordUsd, txSig: cli.recordTx },
      )
      log(
        `[record-harvest] credited +${cli.recordHarvestSol} SOL -> cumulative=${updated.cumulativeFleetHarvestSol.toFixed(6)} SOL pending=${updated.pendingSubsidySol.toFixed(6)} SOL`,
      )
    }
  }

  const res = await maybeSubsidizeFloorFromFleet({
    dryRun: cli.dryRun,
    maxSubsidySol: cli.maxSubsidySol,
  })
  const summary = getFleetToFloorSummary(res.state)

  log(
    `[snapshot] slot=${res.state.slot} epoch=${res.state.epoch} opSol=${res.operatorSolBefore.toFixed(4)}->${res.operatorSolAfter.toFixed(4)} SOL nav=${res.navBefore.toFixed(6)}->${res.navAfter.toFixed(6)}`,
  )
  log(
    `[ledger] cumulativeHarvest=${summary.cumulativeFleetHarvestSol.toFixed(6)} SOL rate=${summary.subsidyRatePct}% pending=${summary.pendingSubsidySol.toFixed(6)} SOL subsidized=${summary.totalSubsidizedSol.toFixed(6)} SOL burned=${summary.totalBurnedToro.toFixed(6)} toroSOL totalLift=+${summary.totalNavLiftBps.toFixed(2)} bps`,
  )
  log(
    `[result] action=${res.action} eligible=${res.eligible} simulated=${res.simulated} simOk=${res.simOk} broadcast=${res.broadcast} cu=${res.cu} bytes=${res.txBytes} lift=+${res.navLiftBps.toFixed(2)} bps drift=${res.supplyDrift} toroDelta=${res.toroAtaDelta} roi=${res.gasRoiMultiple.toFixed(0)}x | ${res.reason}`,
  )
}

if (import.meta.main) {
  cliMain().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
