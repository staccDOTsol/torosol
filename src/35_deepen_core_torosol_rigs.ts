#!/usr/bin/env bun
/**
 * 35_deepen_core_torosol_rigs.ts — Zero-Position-Rent Recentering & Deepening for Core toroSOL Rigs
 *
 * Operates strictly on 331n's EXISTING non-flagship core Orca Whirlpool positions in
 * `state/kingmaker_rigs.json` (rigA..rigG), paying $0.00 new pool rent, $0.00 position NFT rent,
 * $0.00 counter-token ATA rent, and $0.00 intermediate tick-array rent:
 *
 *   1. Audits ALL 7 non-flagship core rigs against live toroSOL Sanctum Stake Pool NAV &
 *      live market counter-token prices (`USDC`, `USDT`, `SOL`, `JitoSOL`, `mSOL`, `INF`).
 *   2. Automatically selects the optimal mode per rig:
 *        - IN_RANGE_DEEPEN ($0.00 rent): pool is already cleanly centered around live fairTick
 *          (edgeMargin >= 15% and |curTick - fairTick| <= 200 ticks) -> pure SP12tWFx::DepositSol
 *          + counter top-up + Orca `increaseLiquidityV2` on existing range.
 *        - RECENTER_AND_DEEPEN ($0.00 pool/position/intermediate-TA rent; ~0.0014-0.0028 SOL only
 *          for new destination DynamicTickArrays if uninitialized): pool was pushed OOR or pinned
 *          at edge by toroSOL's NAV jump -> collects LP fees, withdraws 100% stale L (recycling
 *          existing counter-token to cut Jupiter swap size in half!), walks wp.tickCurrentIndex
 *          across L=0 to exact live fairTick via zero-rent pass-through `swapV2` hops, mints
 *          exact matching toroSOL at 0% fee via SP12tWFx::DepositSol, repositions the SAME
 *          Position NFT onto a wide centered band via `repositionLiquidityV2`, and reclaims our
 *          own 200bp T22 self-seed fee whenever pre-tx vault withheld === 0 (never touching
 *          organic withheld fees!).
 *   3. Uses Solana Transaction v1 (`0x81`, up to 4,096 B, zero ALT) via `buildV1Transaction`
 *      whenever the atomic bundle exceeds legacy 1,232 B (e.g. multi-hop walk on ts=4/ts=8).
 *   4. Persists sanitized audit + `sigVerify: true` proofs to
 *      `state/deepen_core_torosol_rigs_state.json` (NEVER mutates `state/kingmaker_rigs.json`
 *      in `--plan` or `DRY_RUN=1` mode!).
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   - Default is strictly DRY_RUN=1. LIVE execution requires BOTH `DRY_RUN=0` AND `--execute`
 *     (and NO `--dry-run` / `--plan`). `--dry-run` or `DRY_RUN=1` ALWAYS overrides `--execute`.
 *   - HARD-BLOCKS Flagship pool `3m5V1Ufe...` and position `88MWfACM...` unconditionally.
 *   - NEVER touches Holosol stake or 331n's Keeper toroSOL cushion.
 *   - Enforces `331n` native SOL >= `--floor-sol` (default 1.0 SOL per #500 post-Flagship-1.0-SOL
 *     war-chest floor; hard minimum 0.50 SOL) pre-tx, per-tx, and cumulatively across the batch.
 *   - ALWAYS simulates every transaction with `sigVerify: true, replaceRecentBlockhash: false`
 *     inside a tight `preBefore -> simulateTransaction -> preAfter` balance bracket.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/35_deepen_core_torosol_rigs.ts --plan
 *   DRY_RUN=1 bun run src/35_deepen_core_torosol_rigs.ts
 *   DRY_RUN=0 bun run src/35_deepen_core_torosol_rigs.ts --execute
 *   DRY_RUN=0 bun run src/35_deepen_core_torosol_rigs.ts --execute --rigs=rigA,rigF,rigB,rigD,rigE --floor-sol=1.0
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
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
} from '@solana/spl-token'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  loadDeployment,
  loadManagerKeypair,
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
  ParsedStakePool,
} from './sanctum'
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
  deriveOraclePda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixCollectFeesV2,
  ixDecreaseLiquidityV2,
  ixIncreaseLiquidityV2,
  ixInitializeDynamicTickArray,
  ixRepositionLiquidityV2,
  ixSwapV2,
  ixUpdateFeesAndRewards,
  ParsedPosition,
  ParsedWhirlpool,
  parsePosition,
  parseWhirlpool,
  priceToTickIndex,
  sqrtPriceX64ToPrice,
  tickIndexToSqrtPriceX64,
} from './whirlpool'
import { buildV1Transaction, inspectV1TransactionWire } from './lib_v1_atomic_claim'
import {
  AtomicProceedsSplitPlan,
  buildAtomicProceedsSplitIx,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  recordAtomicProceedsSplit,
} from './lib_proceeds_split'

// ------------------------------------------------------------------- hard constants
export const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
export const DEEPEN_STATE_FILE = path.join(STATE_DIR, 'deepen_core_torosol_rigs_state.json')

export const PROTECTED_FLAGSHIP_POOL = '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up'
export const PROTECTED_FLAGSHIP_POSITION = '88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB'

const USDT_MINT_STR = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
const JITOSOL_MINT_STR = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn'
const MSOL_MINT_STR = 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So'
const INF_MINT_STR = '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm'

const DEFAULT_MIN_POST_TX_SOL = 1.0
const HARD_MIN_FLOOR_SOL = 0.5
const FLOOR_RENT_GAS_BUFFER_SOL = 0.025
const DEFAULT_STABLE_BAND_PCT = 10 // ±10% around live NAV fairTick for USDC/USDT
const DEFAULT_LST_BAND_PCT = 5 // ±5% around live NAV fairTick for SOL/JitoSOL/mSOL/INF
const MAX_IN_RANGE_DRIFT_TICKS = 200 // ~2% drift threshold before recentering
const MIN_IN_RANGE_EDGE_MARGIN_PCT = 15.0
const DEFAULT_SLIPPAGE_BPS = 100
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.DEEPEN_PRIO_FEE ?? '10000')
const V1_PRIO_FEE_LAMPORTS = BigInt(process.env.DEEPEN_V1_PRIO_LAMPORTS ?? '10000')
const V1_CU_LIMIT = 650_000
const LEGACY_CU_LIMIT = 350_000
const MIN_RIG_SOL_WHEN_SCALING = 0.05

// Default top-5 highest-volume / highest-ROI core rigs (excluding flagship & 600bp FOMO shield)
const DEFAULT_RIG_ALLOCATIONS: Record<string, number> = {
  rigA: 0.22, // USDC/toroSOL (30bp, macro USD bridge)
  rigF: 0.18, // USDT/toroSOL (5bp, ultra-tight USD bridge)
  rigB: 0.22, // SOL/toroSOL (2bp, Jupiter arber funnel)
  rigD: 0.16, // JitoSOL/toroSOL (25bp, top LST bridge)
  rigE: 0.16, // mSOL/toroSOL (82bp, LST bridge)
}
const DEFAULT_RIG_ORDER = ['rigA', 'rigF', 'rigB', 'rigD', 'rigE'] as const

const FALLBACK_RIG_SOL: Record<string, number> = {
  ...DEFAULT_RIG_ALLOCATIONS,
  rigG: 0.15, // INF/toroSOL (25bp)
  rigC: 0.15, // SOL/toroSOL (600bp FOMO capture)
}

const KNOWN_DECIMALS: Record<string, number> = {
  [WSOL_MINT.toBase58()]: 9,
  [USDC_MINT.toBase58()]: 6,
  [USDT_MINT_STR]: 6,
  [JITOSOL_MINT_STR]: 9,
  [MSOL_MINT_STR]: 9,
  [INF_MINT_STR]: 9,
}

// ------------------------------------------------------------------- types
export interface KingmakerRigEntry {
  id: string
  rigKey: string
  tier: number
  tierLabel?: string
  pair: string
  status: string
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
  tokenVaultA: string
  tokenVaultB: string
  position: string
  positionMint: string
  positionTokenAccount: string
  tickLower: number
  tickUpper: number
  currentTick: number
  liquidity: string
  poolLiquidity?: string
  depositedA?: string
  depositedB?: string
  depositedUiA?: number
  depositedUiB?: number
  depositedSolEq?: number
  rentSol?: number
  txSigs?: string[]
  deployedAtUtc?: string
  deepenedAtUtc?: string
  recenteredAtUtc?: string
  [k: string]: unknown
}

export interface KingmakerRigsFile {
  schemaVersion: string
  updatedAtUtc: string
  rigs: KingmakerRigEntry[]
  [k: string]: unknown
}

export interface CliConfig {
  mode: 'plan' | 'dry-run' | 'execute'
  execute: boolean
  explicitExecute: boolean
  explicitDryRun: boolean
  envDryRun: string | undefined
  rigKeys: string[]
  overridePerRigSol: number | null
  budgetSol: number | null
  floorSol: number
  autoFitFloor: boolean
  stableBandPct: number
  lstBandPct: number
  slippageBps: number
}

export interface RigAuditSnapshot {
  rigKey: string
  id: string
  pair: string
  whirlpool: string
  position: string
  tickSpacing: number
  feeBps: number
  toroIsA: boolean
  counterSymbol: string
  counterMint: string
  curTick: number
  oldRange: [number, number]
  inRange: boolean
  edgeMarginPct: number
  isSoloPool: boolean
  posLiquidity: string
  poolLiquidity: string
  existingUiA: number
  existingUiB: number
  existingCounterSolEq: number
  existingToroSolEq: number
  existingTotalSolEq: number
  toroVaultWithheld: string
  feeOwedA: string
  feeOwedB: string
  fairTick: number
  deltaTicksToFair: number
  taHopsToFair: number
  recommendedAction: 'IN_RANGE_DEEPEN' | 'RECENTER_AND_DEEPEN' | 'BLOCKED_NON_SOLO'
  selected: boolean
}

export interface TxSimProof {
  label: string
  txVersion: 'legacy' | 'v0' | 'v1'
  txBytes: number
  sigVerify: true
  replaceRecentBlockhash: false
  err: unknown
  cu: number
  preBefore331Lamports: number
  preAfter331Lamports: number
  post331Lamports: number
  simDelta331Sol: number
  concurrentBalanceMoved: boolean
  sig: string | null
}

export interface RigExecutionReport {
  rigKey: string
  id: string
  pair: string
  whirlpool: string
  position: string
  action: 'IN_RANGE_DEEPEN' | 'RECENTER_AND_DEEPEN' | 'SKIPPED_FLOOR' | 'SKIPPED_NON_SOLO'
  dryRun: boolean
  addSolBudget: number
  solForToroMint: number
  solForCounterAcquire: number
  reclaimOwnT22Fee: boolean
  preTick: number
  fairTick: number
  postSimTick: number | null
  preRange: [number, number]
  targetRange: [number, number]
  postSimRange: [number, number] | null
  postSimInRange: boolean
  preLiquidity: string
  simProofNewLiquidity: string
  plannedFullNewLiquidity: string
  simProofBoostVsPreL: number | null
  plannedFullBoostVsPreL: number | null
  plannedTotalActiveTvlSol: number
  newDynamicTickArraysCreated: number
  estNewTickArrayRentSol: number
  newPoolOrPositionRentSol: 0
  tx1CounterSwap: TxSimProof | null
  tx2RecenterDeepen: TxSimProof | null
  proceedsSplit: {
    recipient: string
    grossFeeLamports: string
    sendLamports: string
    sentLive: boolean
  }
  liveConfirmedSigs: string[]
  livePostTick: number | null
  livePostRange: [number, number] | null
  livePostLiquidity: string | null
  livePostInRange: boolean | null
}

// ------------------------------------------------------------------- CLI parsing (strict fail-closed)
export function parseCliArgs(argv: string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): CliConfig {
  const hasFlag = (f: string) => argv.includes(f)
  const getVal = (name: string): string | null => {
    const eq = `${name}=`
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!
      if (a.startsWith(eq)) return a.slice(eq.length)
      if (a === name && i + 1 < argv.length) return argv[i + 1]!
    }
    return null
  }

  const isPlan = hasFlag('--plan')
  const explicitExecute = hasFlag('--execute')
  const explicitDryRun = hasFlag('--dry-run')
  const envDryRun = env.DRY_RUN

  // Strict fail-closed: LIVE requires BOTH DRY_RUN=0 (or 'false') AND --execute AND NO --dry-run / --plan
  const envAllowsLive = envDryRun === '0' || envDryRun?.toLowerCase() === 'false'
  const execute = !isPlan && !explicitDryRun && explicitExecute && envAllowsLive
  const mode: 'plan' | 'dry-run' | 'execute' = isPlan ? 'plan' : execute ? 'execute' : 'dry-run'

  const rigsRaw = getVal('--rigs')
  const rigKeys = rigsRaw
    ? rigsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [...DEFAULT_RIG_ORDER]

  const parsePosNum = (raw: string | null): number | null => {
    if (!raw) return null
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid positive numeric flag value: ${raw}`)
    return n
  }

  const overridePerRigSol = parsePosNum(getVal('--add-sol'))
  const budgetSol = parsePosNum(getVal('--budget-sol'))
  const rawFloor = parsePosNum(getVal('--floor-sol')) ?? DEFAULT_MIN_POST_TX_SOL
  if (rawFloor < HARD_MIN_FLOOR_SOL) {
    throw new Error(`--floor-sol (${rawFloor}) cannot be below hard safety floor ${HARD_MIN_FLOOR_SOL} SOL!`)
  }

  const stableBandPct = parsePosNum(getVal('--stable-band-pct')) ?? DEFAULT_STABLE_BAND_PCT
  const lstBandPct = parsePosNum(getVal('--lst-band-pct')) ?? DEFAULT_LST_BAND_PCT
  const slippageBps = Math.round(parsePosNum(getVal('--slippage-bps')) ?? DEFAULT_SLIPPAGE_BPS)
  const autoFitFloor = !hasFlag('--no-auto-fit')

  return {
    mode,
    execute,
    explicitExecute,
    explicitDryRun,
    envDryRun,
    rigKeys,
    overridePerRigSol,
    budgetSol,
    floorSol: rawFloor,
    autoFitFloor,
    stableBandPct,
    lstBandPct,
    slippageBps,
  }
}

// ------------------------------------------------------------------- helpers
function round(n: number, d = 6): number {
  const f = 10 ** d
  return Math.round(n * f) / f
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, filePath)
}

function assertNotProtectedFlagship(whirlpool: string, position: string): void {
  if (whirlpool === PROTECTED_FLAGSHIP_POOL || position === PROTECTED_FLAGSHIP_POSITION) {
    throw new Error(`HARD BLOCK: refusing to touch protected Flagship pool/position (${whirlpool} / ${position})!`)
  }
}

function computeRangeEdgeMarginPct(lower: number, upper: number, current: number): { inRange: boolean; edgeMarginPct: number } {
  const inRange = lower <= current && current < upper
  if (!inRange) return { inRange: false, edgeMarginPct: 0 }
  const span = Math.max(1, upper - lower)
  const distLo = current - lower
  const distHi = upper - current
  return { inRange: true, edgeMarginPct: round((Math.min(distLo, distHi) / span) * 100, 2) }
}

function grossUpT22(netAtoms: bigint, feeBps: number, extraBps = 250): bigint {
  if (netAtoms <= 0n) return 0n
  const denom = BigInt(Math.max(1, 10_000 - feeBps))
  const gross = (netAtoms * 10_000n + denom - 1n) / denom
  return (gross * BigInt(10_000 + extraBps)) / 10_000n + 100n
}

async function fetchLiveMarketPrices(conn: Connection): Promise<{
  solUsd: number
  perSol: Record<string, number>
  usdByMint: Record<string, number>
}> {
  // Primary on-chain SOL/USD from Orca SOL/USDC oracle pool
  let oracleSolUsd = 0
  try {
    const acc = await conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed')
    if (acc) {
      const wp = parseWhirlpool(Buffer.from(acc.data))
      // SOL (9 dec) is tokenMintA, USDC (6 dec) is tokenMintB -> rawPrice * 1e3 = USD per SOL
      const raw = sqrtPriceX64ToPrice(wp.sqrtPrice)
      oracleSolUsd = raw * 1e3
    }
  } catch {
    /* fallback below */
  }

  // Batch DexScreener lookup for SOL + LSTs (1 single HTTP request, zero rate-limit pressure)
  const mintList = [
    WSOL_MINT.toBase58(),
    USDC_MINT.toBase58(),
    USDT_MINT_STR,
    JITOSOL_MINT_STR,
    MSOL_MINT_STR,
    INF_MINT_STR,
  ]
  const usdByMint: Record<string, number> = {
    [USDC_MINT.toBase58()]: 1.0,
    [USDT_MINT_STR]: 1.0,
  }
  const res = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mintList.join(',')}`)
  if (!res.ok) throw new Error(`DexScreener HTTP ${res.status}`)
  const pairs = (await res.json()) as Array<{
    baseToken?: { address?: string }
    priceUsd?: string
    liquidity?: { usd?: number }
  }>
  for (const m of mintList) {
    if (usdByMint[m]) continue
    const matching = pairs
      .filter((p) => p.baseToken?.address === m && Number(p.liquidity?.usd ?? 0) > 50_000 && Number(p.priceUsd ?? 0) > 0)
      .sort((a, b) => Number(b.liquidity?.usd ?? 0) - Number(a.liquidity?.usd ?? 0))
    if (matching[0]?.priceUsd) {
      usdByMint[m] = Number(matching[0].priceUsd)
    }
  }

  const dsSolUsd = usdByMint[WSOL_MINT.toBase58()] ?? 0
  const solUsd = oracleSolUsd > 10 ? oracleSolUsd : dsSolUsd
  if (!(solUsd > 10)) throw new Error('Unable to determine live SOL/USD price')
  usdByMint[WSOL_MINT.toBase58()] = solUsd

  // Cross-check ratio vs DexScreener SOL so LST/SOL ratios are internally consistent
  const refSolUsd = dsSolUsd > 10 ? dsSolUsd : solUsd
  const jitoUsd = usdByMint[JITOSOL_MINT_STR]
  const msolUsd = usdByMint[MSOL_MINT_STR]
  const infUsd = usdByMint[INF_MINT_STR]
  if (!(jitoUsd > 0 && msolUsd > 0 && infUsd > 0)) {
    throw new Error(`Missing LST price(s) from DexScreener: Jito=${jitoUsd}, mSOL=${msolUsd}, INF=${infUsd}`)
  }

  const perSol: Record<string, number> = {
    SOL: 1.0,
    USDC: solUsd,
    USDT: solUsd,
    JitoSOL: refSolUsd / jitoUsd,
    mSOL: refSolUsd / msolUsd,
    INF: refSolUsd / infUsd,
  }

  return { solUsd: round(solUsd, 4), perSol, usdByMint }
}

// ------------------------------------------------------------------- Jupiter swap helpers (with 429 backoff)
interface JupQuoteResponse {
  inputMint: string
  inAmount: string
  outputMint: string
  outAmount: string
  otherAmountThreshold: string
  slippageBps: number
  priceImpactPct?: string
  routePlan?: Array<{ swapInfo?: { label?: string } }>
  [k: string]: unknown
}

async function fetchJupiterWithRetry<T>(url: string, init?: RequestInit, maxAttempts = 5): Promise<T> {
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> | undefined),
  }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  let lastErr: unknown = null
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const r = await fetch(url, { ...init, headers })
    if (r.ok) return (await r.json()) as T
    const body = await r.text().catch(() => '')
    lastErr = new Error(`Jupiter HTTP ${r.status}: ${body.slice(0, 180)}`)
    if (r.status === 429 || r.status >= 500) {
      await sleep(500 * attempt * attempt)
      continue
    }
    throw lastErr
  }
  throw lastErr
}

async function fetchJupiterQuote(
  inputMint: string,
  outputMint: string,
  amountAtoms: bigint,
  slippageBps: number,
): Promise<JupQuoteResponse> {
  await sleep(450)
  const url =
    `${JUPITER_URL}/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}` +
    `&amount=${amountAtoms.toString()}&slippageBps=${slippageBps}&restrictIntermediateTokens=true`
  return fetchJupiterWithRetry<JupQuoteResponse>(url)
}

interface JupIxJson {
  programId: string
  accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>
  data: string
}

function decodeJupIx(j: JupIxJson): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(j.programId),
    keys: j.accounts.map((a) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: a.isSigner,
      isWritable: a.isWritable,
    })),
    data: Buffer.from(j.data, 'base64'),
  })
}

async function buildSignedJupiterV0Tx(
  conn: Connection,
  quote: JupQuoteResponse,
  payer: Keypair,
): Promise<{ tx: VersionedTransaction; rawBytes: Uint8Array }> {
  await sleep(450)
  const resp = await fetchJupiterWithRetry<{
    computeBudgetInstructions?: JupIxJson[]
    setupInstructions?: JupIxJson[]
    swapInstruction: JupIxJson
    cleanupInstruction?: JupIxJson | null
    otherInstructions?: JupIxJson[]
    addressLookupTableAddresses?: string[]
  }>(`${JUPITER_URL}/swap/v1/swap-instructions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      quoteResponse: quote,
      userPublicKey: payer.publicKey.toBase58(),
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: Number(V1_PRIO_FEE_LAMPORTS),
    }),
  })

  const ixs: TransactionInstruction[] = []
  for (const x of resp.computeBudgetInstructions ?? []) ixs.push(decodeJupIx(x))
  for (const x of resp.setupInstructions ?? []) ixs.push(decodeJupIx(x))
  ixs.push(decodeJupIx(resp.swapInstruction))
  if (resp.cleanupInstruction) ixs.push(decodeJupIx(resp.cleanupInstruction))
  for (const x of resp.otherInstructions ?? []) ixs.push(decodeJupIx(x))

  const altAddrs = resp.addressLookupTableAddresses ?? []
  const alts: AddressLookupTableAccount[] = []
  if (altAddrs.length > 0) {
    const pks = altAddrs.map((s) => new PublicKey(s))
    const infos = await conn.getMultipleAccountsInfo(pks, 'confirmed')
    for (let i = 0; i < pks.length; i++) {
      const info = infos[i]
      if (!info) continue
      alts.push(
        new AddressLookupTableAccount({
          key: pks[i]!,
          state: AddressLookupTableAccount.deserialize(info.data),
        }),
      )
    }
  }

  const bh = await conn.getLatestBlockhash('confirmed')
  const msg = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: bh.blockhash,
    instructions: ixs,
  }).compileToV0Message(alts)

  const tx = new VersionedTransaction(msg)
  tx.sign([payer])
  return { tx, rawBytes: tx.serialize() }
}

// ------------------------------------------------------------------- Raw RPC simulate & send (supports legacy, v0, AND v1!)
interface RawSimValue {
  err: unknown
  logs?: string[] | null
  unitsConsumed?: number
  accounts?: Array<{ lamports: number; data: [string, string] } | null> | null
}

async function rawRpcCall<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  if (!res.ok) throw new Error(`RPC HTTP ${res.status} on ${method}`)
  const json = (await res.json()) as { result?: T; error?: { code: number; message: string; data?: unknown } }
  if (json.error) {
    throw new Error(`RPC ${method} error ${json.error.code}: ${json.error.message}`)
  }
  return json.result as T
}

async function simulateRawTxBracketed(args: {
  conn: Connection
  rawBytes: Uint8Array
  payer: PublicKey
  inspectAddresses: PublicKey[]
  label: string
  txVersion: 'legacy' | 'v0' | 'v1'
}): Promise<{ proof: TxSimProof; postAccounts: Array<{ lamports: number; data: Buffer } | null>; logs: string[] }> {
  const b64 = Buffer.from(args.rawBytes).toString('base64')
  const addresses = [args.payer.toBase58(), ...args.inspectAddresses.map((p) => p.toBase58())]

  let preBefore = 0
  let preAfter = 0
  let moved = false
  let simVal!: RawSimValue

  for (let attempt = 0; attempt < 2; attempt++) {
    preBefore = await args.conn.getBalance(args.payer, 'confirmed')
    const simResp = await rawRpcCall<{ value: RawSimValue }>(args.conn.rpcEndpoint, 'simulateTransaction', [
      b64,
      {
        encoding: 'base64',
        sigVerify: true,
        replaceRecentBlockhash: false,
        commitment: 'confirmed',
        accounts: { encoding: 'base64', addresses },
      },
    ])
    simVal = simResp.value
    preAfter = await args.conn.getBalance(args.payer, 'confirmed')
    moved = preBefore !== preAfter
    if (!moved) break
    log(`  [bracket retry] 331n moved concurrently during ${args.label} (${preBefore} -> ${preAfter}); retrying once...`)
    await sleep(450)
  }

  const accs = (simVal.accounts ?? []).map((a) =>
    a ? { lamports: a.lamports, data: Buffer.from(a.data[0], 'base64') } : null,
  )
  const postPayerLamports = accs[0]?.lamports ?? preBefore
  const simDelta331Sol = round((postPayerLamports - preBefore) / LAMPORTS_PER_SOL, 6)
  const proof: TxSimProof = {
    label: args.label,
    txVersion: args.txVersion,
    txBytes: args.rawBytes.length,
    sigVerify: true,
    replaceRecentBlockhash: false,
    err: simVal.err ?? null,
    cu: simVal.unitsConsumed ?? 0,
    preBefore331Lamports: preBefore,
    preAfter331Lamports: preAfter,
    post331Lamports: postPayerLamports,
    simDelta331Sol,
    concurrentBalanceMoved: moved,
    sig: null,
  }
  return { proof, postAccounts: accs.slice(1), logs: simVal.logs ?? [] }
}

async function broadcastAndConfirmRawTx(conn: Connection, rawBytes: Uint8Array, label: string): Promise<string> {
  const b64 = Buffer.from(rawBytes).toString('base64')
  const sig = await rawRpcCall<string>(conn.rpcEndpoint, 'sendTransaction', [
    b64,
    { encoding: 'base64', skipPreflight: true, maxRetries: 3 },
  ])
  log(`  [LIVE SENT] ${label}: ${sig}`)
  await confirmByPolling(conn, sig, 60_000)
  log(`  [LIVE CONFIRMED] ${label}: ${sig}`)
  return sig
}

// ------------------------------------------------------------------- Orca Whirlpool zero-liquidity walk builder
function buildZeroLiqWalkSwapIxs(args: {
  wpPk: PublicKey
  wp: ParsedWhirlpool
  tokenProgramA: PublicKey
  tokenProgramB: PublicKey
  ownerAtaA: PublicKey
  ownerAtaB: PublicKey
  authority: PublicKey
  targetTick: number
}): TransactionInstruction[] {
  const { wpPk, wp, targetTick } = args
  if (wp.tickCurrentIndex === targetTick) return []

  const aToB = targetTick < wp.tickCurrentIndex
  const taSpan = 88 * wp.tickSpacing
  const startTa = getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing)
  const endTa = getStartTickIndex(targetTick, wp.tickSpacing)
  const step = aToB ? -taSpan : taSpan

  const taStarts: number[] = []
  for (let s = startTa; aToB ? s >= endTa : s <= endTa; s += step) {
    taStarts.push(s)
    if (taStarts.length > 60) throw new Error(`Walk span too large (${taStarts.length} tick arrays)`)
  }

  const oracle = deriveOraclePda(wpPk)
  const ixs: TransactionInstruction[] = []
  let idx = 0
  while (true) {
    const s0 = taStarts[idx]!
    const s1 = taStarts[idx + 1] ?? s0 + step
    const s2 = taStarts[idx + 2] ?? s1 + step
    const reachesEnd = idx + 2 >= taStarts.length - 1
    const chunkTargetTick = reachesEnd ? targetTick : s2 + Math.floor(taSpan / 2)
    ixs.push(
      ixSwapV2({
        tokenProgramA: args.tokenProgramA,
        tokenProgramB: args.tokenProgramB,
        tokenAuthority: args.authority,
        whirlpool: wpPk,
        tokenMintA: wp.tokenMintA,
        tokenMintB: wp.tokenMintB,
        tokenOwnerAccountA: args.ownerAtaA,
        tokenVaultA: wp.tokenVaultA,
        tokenOwnerAccountB: args.ownerAtaB,
        tokenVaultB: wp.tokenVaultB,
        tickArray0: deriveTickArrayPda(wpPk, s0),
        tickArray1: deriveTickArrayPda(wpPk, s1),
        tickArray2: deriveTickArrayPda(wpPk, s2),
        oracle,
        amount: 100n,
        otherAmountThreshold: 0n,
        sqrtPriceLimit: tickIndexToSqrtPriceX64(chunkTargetTick),
        amountSpecifiedIsInput: true,
        aToB,
      }),
    )
    if (reachesEnd) break
    idx += 2
  }
  return ixs
}

/**
 * Compile instructions into legacy tx if <= 1,210 B, else Solana v1 (`0x81`, up to 4,096 B, zero ALT).
 */
async function compileLegacyOrV1Tx(args: {
  conn: Connection
  coreIxs: TransactionInstruction[]
  payer: Keypair
}): Promise<{ txVersion: 'legacy' | 'v1'; rawBytes: Uint8Array }> {
  const bh = await args.conn.getLatestBlockhash('confirmed')

  // First try legacy with ComputeBudget ixs
  try {
    const legacyTx = new Transaction()
    legacyTx.add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: LEGACY_CU_LIMIT }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
      ...args.coreIxs,
    )
    legacyTx.recentBlockhash = bh.blockhash
    legacyTx.feePayer = args.payer.publicKey
    legacyTx.sign(args.payer)
    const raw = legacyTx.serialize()
    if (raw.length <= 1_210) {
      return { txVersion: 'legacy', rawBytes: raw }
    }
  } catch {
    // Exceeds legacy packet size -> fall through cleanly to Solana v1
  }

  // Solana v1 (SIMD-0385): ComputeBudget encoded in config header (no ComputeBudget ixs allowed!)
  const v1 = buildV1Transaction({
    instructions: args.coreIxs,
    feePayer: args.payer.publicKey,
    recentBlockhash: bh.blockhash,
    signers: [args.payer],
    config: {
      computeUnitLimit: V1_CU_LIMIT,
      priorityFeeLamports: V1_PRIO_FEE_LAMPORTS,
    },
  })
  const wire = inspectV1TransactionWire(v1.serializedTx)
  if (wire.version !== 1 || v1.txBytesLength > 4_096) {
    throw new Error(`Invalid v1 wire: version=${wire.version} bytes=${v1.txBytesLength}`)
  }
  return { txVersion: 'v1', rawBytes: v1.serializedTx }
}

// ------------------------------------------------------------------- core tx2 builder (both IN_RANGE_DEEPEN & RECENTER_AND_DEEPEN)
async function buildCoreRigBundle(args: {
  conn: Connection
  manager: Keypair
  toroMint: PublicKey
  stakePoolPk: PublicKey
  sp: ParsedStakePool
  t22Bps: number
  rig: KingmakerRigEntry
  wp: ParsedWhirlpool
  pos: ParsedPosition
  preVaultWithheld: bigint
  mode: 'IN_RANGE_DEEPEN' | 'RECENTER_AND_DEEPEN'
  fairTick: number
  targetRange: [number, number]
  mintSolLamports: bigint
  counterAvailableAtoms: bigint
  extraWrapSolLamports: bigint
  toroReleasedAtoms: bigint
  realizedFeeLamports: bigint
}): Promise<{
  coreIxs: TransactionInstruction[]
  newL: bigint
  reqA: bigint
  reqB: bigint
  newDynamicTasCreated: number
  reclaimOwnT22Fee: boolean
  proceedsSplitPlan: AtomicProceedsSplitPlan
}> {
  const { conn, manager, toroMint, stakePoolPk, sp, t22Bps, rig, wp, pos } = args
  const wpPk = new PublicKey(rig.whirlpool)
  const posPk = new PublicKey(rig.position)
  const posTokenAta = new PublicKey(rig.positionTokenAccount)
  const toroIsA = wp.tokenMintA.equals(toroMint)
  const counterMint = toroIsA ? wp.tokenMintB : wp.tokenMintA
  const counterIsSol = counterMint.equals(WSOL_MINT)
  const tokenProgramA = toroIsA ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM
  const tokenProgramB = toroIsA ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM
  const toroAta = deriveAta(manager.publicKey, toroMint, TOKEN_2022_PROGRAM)
  const counterAta = deriveAta(manager.publicKey, counterMint, TOKEN_PROGRAM)
  const ownerAtaA = toroIsA ? toroAta : counterAta
  const ownerAtaB = toroIsA ? counterAta : toroAta
  const toroVault = toroIsA ? wp.tokenVaultA : wp.tokenVaultB

  // Compute exact newly minted toroSOL from SP12tWFx::DepositSol (0% deposit fee)
  const mintedToroAtoms =
    args.mintSolLamports > 0n ? (args.mintSolLamports * sp.poolTokenSupply) / sp.totalLamports : 0n
  // Net toroSOL that enters the pool after 200bp T22 transfer fee + 40bp rounding cushion
  const grossToroAvail = mintedToroAtoms + args.toroReleasedAtoms
  const netToroBudget = (grossToroAvail * BigInt(10_000 - t22Bps - 40)) / 10_000n
  const netCounterBudget = (args.counterAvailableAtoms * 992n) / 1000n

  const budgetA = toroIsA ? netToroBudget : netCounterBudget
  const budgetB = toroIsA ? netCounterBudget : netToroBudget

  const [newLo, newHi] = args.targetRange
  const refSqrtPrice = args.mode === 'RECENTER_AND_DEEPEN' ? tickIndexToSqrtPriceX64(args.fairTick) : wp.sqrtPrice
  const liqRes = computeLiquidityForAmounts(refSqrtPrice, newLo, newHi, budgetA, budgetB)
  if (liqRes.liquidity <= 0n) {
    throw new Error(
      `Computed liquidity <= 0 for ${rig.rigKey} (budgetA=${budgetA}, budgetB=${budgetB}, range=[${newLo},${newHi}])`,
    )
  }

  const maxA = toroIsA ? grossUpT22(liqRes.reqA, t22Bps, 250) : (liqRes.reqA * 102n) / 100n + 1_000n
  const maxB = toroIsA ? (liqRes.reqB * 102n) / 100n + 1_000n : grossUpT22(liqRes.reqB, t22Bps, 250)

  const exTaLo = deriveTickArrayPda(wpPk, getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing))
  const exTaHi = deriveTickArrayPda(wpPk, getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing))
  const newStartLo = getStartTickIndex(newLo, wp.tickSpacing)
  const newStartHi = getStartTickIndex(newHi, wp.tickSpacing)
  const newTaLo = deriveTickArrayPda(wpPk, newStartLo)
  const newTaHi = deriveTickArrayPda(wpPk, newStartHi)

  const coreIxs: TransactionInstruction[] = []

  // Ensure counter ATA exists (WSOL temp ATA or existing SPL ATA)
  if (counterIsSol) {
    coreIxs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        manager.publicKey,
        counterAta,
        manager.publicKey,
        WSOL_MINT,
        TOKEN_PROGRAM,
      ),
    )
    if (args.extraWrapSolLamports > 0n) {
      coreIxs.push(
        SystemProgram.transfer({
          fromPubkey: manager.publicKey,
          toPubkey: counterAta,
          lamports: Number(args.extraWrapSolLamports),
        }),
        createSyncNativeInstruction(counterAta, TOKEN_PROGRAM),
      )
    }
  }

  // Mint fresh toroSOL at 0% deposit fee via SP12tWFx::DepositSol
  if (args.mintSolLamports > 0n) {
    coreIxs.push(
      ixDepositSol({
        stakePool: stakePoolPk,
        reserveStake: sp.reserveStake,
        funder: manager.publicKey,
        destinationTokenAccount: toroAta,
        managerFeeAccount: sp.managerFeeAccount,
        referrerTokenAccount: toroAta,
        poolMint: toroMint,
        lamports: args.mintSolLamports,
      }),
    )
  }

  let newDynamicTasCreated = 0

  if (args.mode === 'IN_RANGE_DEEPEN') {
    // Pure $0.00-rent deepening directly onto existing position range
    coreIxs.push(
      ixIncreaseLiquidityV2({
        whirlpool: wpPk,
        tokenProgramA,
        tokenProgramB,
        positionAuthority: manager.publicKey,
        position: posPk,
        positionTokenAccount: posTokenAta,
        tokenMintA: wp.tokenMintA,
        tokenMintB: wp.tokenMintB,
        tokenOwnerAccountA: ownerAtaA,
        tokenOwnerAccountB: ownerAtaB,
        tokenVaultA: wp.tokenVaultA,
        tokenVaultB: wp.tokenVaultB,
        tickArrayLower: exTaLo,
        tickArrayUpper: exTaHi,
        liquidityAmount: liqRes.liquidity,
        tokenMaxA: maxA,
        tokenMaxB: maxB,
      }),
    )
  } else {
    // Zero-position-rent Recenter + Walk across L=0 + Deepen
    if (pos.liquidity > 0n) {
      coreIxs.push(
        ixUpdateFeesAndRewards({
          whirlpool: wpPk,
          position: posPk,
          tickArrayLower: exTaLo,
          tickArrayUpper: exTaHi,
        }),
        ixCollectFeesV2({
          whirlpool: wpPk,
          positionAuthority: manager.publicKey,
          position: posPk,
          positionTokenAccount: posTokenAta,
          tokenMintA: wp.tokenMintA,
          tokenMintB: wp.tokenMintB,
          tokenOwnerAccountA: ownerAtaA,
          tokenVaultA: wp.tokenVaultA,
          tokenOwnerAccountB: ownerAtaB,
          tokenVaultB: wp.tokenVaultB,
          tokenProgramA,
          tokenProgramB,
        }),
        ixDecreaseLiquidityV2({
          whirlpool: wpPk,
          tokenProgramA,
          tokenProgramB,
          positionAuthority: manager.publicKey,
          position: posPk,
          positionTokenAccount: posTokenAta,
          tokenMintA: wp.tokenMintA,
          tokenMintB: wp.tokenMintB,
          tokenOwnerAccountA: ownerAtaA,
          tokenOwnerAccountB: ownerAtaB,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          tickArrayLower: exTaLo,
          tickArrayUpper: exTaHi,
          liquidityAmount: pos.liquidity,
          tokenMinA: 0n,
          tokenMinB: 0n,
        }),
      )
    }

    // Walk wp.tickCurrentIndex -> fairTick across L=0 with $0.00 intermediate tick-array rent!
    coreIxs.push(
      ...buildZeroLiqWalkSwapIxs({
        wpPk,
        wp,
        tokenProgramA,
        tokenProgramB,
        ownerAtaA,
        ownerAtaB,
        authority: manager.publicKey,
        targetTick: args.fairTick,
      }),
    )

    // Initialize ONLY missing destination DynamicTickArrays at [newStartLo, newStartHi]
    const uniqueDestStarts = Array.from(new Set([newStartLo, newStartHi]))
    const destInfos = await conn.getMultipleAccountsInfo(
      uniqueDestStarts.map((s) => deriveTickArrayPda(wpPk, s)),
      'confirmed',
    )
    for (let i = 0; i < uniqueDestStarts.length; i++) {
      if (!destInfos[i]) {
        newDynamicTasCreated += 1
        coreIxs.push(
          ixInitializeDynamicTickArray({
            whirlpool: wpPk,
            funder: manager.publicKey,
            startTickIndex: uniqueDestStarts[i]!,
            idempotent: true,
          }),
        )
      }
    }

    // Reposition SAME Position NFT ($0.00 position rent!) + deposit deepened 50/50 liquidity
    coreIxs.push(
      ixRepositionLiquidityV2({
        whirlpool: wpPk,
        tokenProgramA,
        tokenProgramB,
        positionAuthority: manager.publicKey,
        funder: manager.publicKey,
        position: posPk,
        positionTokenAccount: posTokenAta,
        tokenMintA: wp.tokenMintA,
        tokenMintB: wp.tokenMintB,
        tokenOwnerAccountA: ownerAtaA,
        tokenOwnerAccountB: ownerAtaB,
        tokenVaultA: wp.tokenVaultA,
        tokenVaultB: wp.tokenVaultB,
        existingTickArrayLower: exTaLo,
        existingTickArrayUpper: exTaHi,
        newTickArrayLower: newTaLo,
        newTickArrayUpper: newTaHi,
        newTickLowerIndex: newLo,
        newTickUpperIndex: newHi,
        newLiquidityAmount: liqRes.liquidity,
        existingRangeTokenMinA: 0n,
        existingRangeTokenMinB: 0n,
        newRangeTokenMaxA: maxA,
        newRangeTokenMaxB: maxB,
      }),
    )
  }

  // Reclaim our OWN 200bp T22 self-seed fee ONLY when pre-tx vault withheld === 0 (never touch organic fees!)
  const reclaimOwnT22Fee = args.preVaultWithheld === 0n
  if (reclaimOwnT22Fee) {
    coreIxs.push(
      ixWithdrawWithheldFromAccounts({
        mint: toroMint,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [toroVault],
      }),
    )
  }

  // Atomic 1% SOL proceeds split -> Fy61NW... on any harvested LP fees (+ pending accrued)
  const proceedsSplitPlan = buildAtomicProceedsSplitIx(manager.publicKey, args.realizedFeeLamports, {
    source: 'core_deepen',
    includePending: true,
  })
  if (proceedsSplitPlan.ix) {
    coreIxs.push(proceedsSplitPlan.ix)
  }

  // Close temp WSOL ATA so $0.00 ATA rent is ever stranded
  if (counterIsSol) {
    coreIxs.push(
      createCloseAccountInstruction(counterAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
    )
  }

  return {
    coreIxs,
    newL: liqRes.liquidity,
    reqA: liqRes.reqA,
    reqB: liqRes.reqB,
    newDynamicTasCreated,
    reclaimOwnT22Fee,
    proceedsSplitPlan,
  }
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const dep = loadDeployment()
  if (!dep) throw new Error('state/deployment.json not found')
  if (!fs.existsSync(KINGMAKER_RIGS_FILE)) throw new Error('state/kingmaker_rigs.json not found')

  const rigsFile = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf8')) as KingmakerRigsFile
  const conn = createConnection()
  const manager = loadManagerKeypair()
  const toroMint = new PublicKey(dep.mint)
  const stakePoolPk = new PublicKey(dep.stakePool)

  const modeBanner =
    cli.mode === 'plan'
      ? 'PLAN (READ-ONLY AUDIT)'
      : cli.execute
        ? 'LIVE MAINNET EXECUTE'
        : 'DRY-RUN SIMULATION (FAIL-CLOSED)'

  log(`=== 35_deepen_core_torosol_rigs | ${modeBanner} | floor=${cli.floorSol.toFixed(3)} SOL ===`)
  if (cli.explicitExecute && !cli.execute) {
    log(
      '[guardrail] Fail-closed: LIVE requires BOTH DRY_RUN=0 AND --execute (and NO --dry-run / --plan) -> FORCING DRY-RUN',
    )
  }

  const [sp, t22Info, market, start331Lamports, dynTaRentLamports] = await Promise.all([
    fetchStakePoolState(conn, stakePoolPk),
    fetchMintTransferFeeBps(conn, toroMint),
    fetchLiveMarketPrices(conn),
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getMinimumBalanceForRentExemption(100), // DynamicTickArray initial header (~100 B, ~0.00142 SOL)
  ])
  const navSol = Number(sp.totalLamports) / Number(sp.poolTokenSupply)
  const start331Sol = start331Lamports / LAMPORTS_PER_SOL
  const estTaRentSol = Math.max(dynTaRentLamports, 1_450_000) / LAMPORTS_PER_SOL
  const t22Bps = t22Info.bps

  log(
    `[live] toroSOL NAV=${navSol.toFixed(6)} SOL ($${(navSol * market.solUsd).toFixed(2)}) | ` +
      `SOL=$${market.solUsd.toFixed(2)} | T22=${t22Bps}bp | 331n=${start331Sol.toFixed(6)} SOL`,
  )

  // Step 1: Audit ALL non-flagship core rigs in state/kingmaker_rigs.json
  const nonFlagshipRigs = rigsFile.rigs.filter((r) => {
    if (r.whirlpool === PROTECTED_FLAGSHIP_POOL || r.position === PROTECTED_FLAGSHIP_POSITION) return false
    return r.status === 'live'
  })

  const wpPks = nonFlagshipRigs.map((r) => new PublicKey(r.whirlpool))
  const posPks = nonFlagshipRigs.map((r) => new PublicKey(r.position))
  const [wpAccs, posAccs] = await Promise.all([
    conn.getMultipleAccountsInfo(wpPks, 'confirmed'),
    conn.getMultipleAccountsInfo(posPks, 'confirmed'),
  ])

  const wpByRig = new Map<string, ParsedWhirlpool>()
  const posByRig = new Map<string, ParsedPosition>()
  const vaultWithheldByRig = new Map<string, bigint>()
  const audits: RigAuditSnapshot[] = []
  const selectedSet = new Set(cli.rigKeys)

  for (let i = 0; i < nonFlagshipRigs.length; i++) {
    const r = nonFlagshipRigs[i]!
    assertNotProtectedFlagship(r.whirlpool, r.position)
    const wpAcc = wpAccs[i]
    const posAcc = posAccs[i]
    if (!wpAcc || !posAcc) throw new Error(`Missing on-chain whirlpool or position for ${r.rigKey}`)

    const wp = parseWhirlpool(Buffer.from(wpAcc.data))
    const pos = parsePosition(Buffer.from(posAcc.data))
    wpByRig.set(r.rigKey, wp)
    posByRig.set(r.rigKey, pos)

    const toroIsA = wp.tokenMintA.equals(toroMint)
    const counterMintStr = toroIsA ? r.tokenMintB : r.tokenMintA
    const counterSymbol = toroIsA ? r.tokenSymbolB : r.tokenSymbolA
    const decA = KNOWN_DECIMALS[r.tokenMintA] ?? 9
    const decB = KNOWN_DECIMALS[r.tokenMintB] ?? 9
    const counterPerSol = market.perSol[counterSymbol]
    if (!(counterPerSol > 0)) throw new Error(`Missing live market ratio for ${counterSymbol}`)

    const humanFairBPerA = toroIsA ? navSol * counterPerSol : 1 / (navSol * counterPerSol)
    const rawFairBPerA = humanFairBPerA * 10 ** (decB - decA)
    const fairTick = priceToTickIndex(rawFairBPerA)

    const amts = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const uiA = Number(amts.reqA) / 10 ** decA
    const uiB = Number(amts.reqB) / 10 ** decB
    const toroUi = toroIsA ? uiA : uiB
    const counterUi = toroIsA ? uiB : uiA
    const existingCounterSolEq = counterUi / counterPerSol
    const existingToroSolEq = toroUi * navSol

    const health = computeRangeEdgeMarginPct(pos.tickLowerIndex, pos.tickUpperIndex, wp.tickCurrentIndex)
    const fairHealth = computeRangeEdgeMarginPct(pos.tickLowerIndex, pos.tickUpperIndex, fairTick)
    const isSoloPool = wp.liquidity === 0n || wp.liquidity === pos.liquidity
    const deltaTicksToFair = fairTick - wp.tickCurrentIndex
    const taSpan = 88 * wp.tickSpacing
    const taHopsToFair = Math.abs(
      Math.round((getStartTickIndex(fairTick, wp.tickSpacing) - getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing)) / taSpan),
    )

    const toroVault = toroIsA ? wp.tokenVaultA : wp.tokenVaultB
    const vBal = await getTokenBalanceAndWithheld(conn, toroVault)
    vaultWithheldByRig.set(r.rigKey, vBal.withheld)

    const cleanlyCentered =
      health.inRange &&
      fairHealth.inRange &&
      health.edgeMarginPct >= MIN_IN_RANGE_EDGE_MARGIN_PCT &&
      fairHealth.edgeMarginPct >= MIN_IN_RANGE_EDGE_MARGIN_PCT &&
      Math.abs(deltaTicksToFair) <= MAX_IN_RANGE_DRIFT_TICKS

    const recommendedAction: RigAuditSnapshot['recommendedAction'] = cleanlyCentered
      ? 'IN_RANGE_DEEPEN'
      : isSoloPool
        ? 'RECENTER_AND_DEEPEN'
        : 'BLOCKED_NON_SOLO'

    audits.push({
      rigKey: r.rigKey,
      id: r.id,
      pair: r.pair,
      whirlpool: r.whirlpool,
      position: r.position,
      tickSpacing: wp.tickSpacing,
      feeBps: wp.feeRate / 100,
      toroIsA,
      counterSymbol,
      counterMint: counterMintStr,
      curTick: wp.tickCurrentIndex,
      oldRange: [pos.tickLowerIndex, pos.tickUpperIndex],
      inRange: health.inRange,
      edgeMarginPct: health.edgeMarginPct,
      isSoloPool,
      posLiquidity: pos.liquidity.toString(),
      poolLiquidity: wp.liquidity.toString(),
      existingUiA: round(uiA, 6),
      existingUiB: round(uiB, 6),
      existingCounterSolEq: round(existingCounterSolEq, 6),
      existingToroSolEq: round(existingToroSolEq, 6),
      existingTotalSolEq: round(existingCounterSolEq + existingToroSolEq, 6),
      toroVaultWithheld: vBal.withheld.toString(),
      feeOwedA: pos.feeOwedA.toString(),
      feeOwedB: pos.feeOwedB.toString(),
      fairTick,
      deltaTicksToFair,
      taHopsToFair,
      recommendedAction,
      selected: selectedSet.has(r.rigKey),
    })

    log(
      `  [audit] ${r.rigKey} (${r.pair}, ${wp.feeRate / 100}bp, ts=${wp.tickSpacing}): ` +
        `cur=${wp.tickCurrentIndex} old=[${pos.tickLowerIndex},${pos.tickUpperIndex}] ` +
        `inRange=${health.inRange}(edge=${health.edgeMarginPct}%) fair=${fairTick}(Δ=${deltaTicksToFair}, hops=${taHopsToFair}) ` +
        `solo=${isSoloPool} existing=${(existingCounterSolEq + existingToroSolEq).toFixed(4)} SOL -> ${recommendedAction}${selectedSet.has(r.rigKey) ? ' [SELECTED]' : ''}`,
    )
  }

  // Step 2: Compute per-rig fresh SOL budgets respecting floorSol
  const selectedRigs = cli.rigKeys.map((k) => {
    const r = nonFlagshipRigs.find((x) => x.rigKey === k || x.id === k)
    if (!r) throw new Error(`Requested rig '${k}' not found among live non-flagship core rigs`)
    assertNotProtectedFlagship(r.whirlpool, r.position)
    return r
  })

  const rawAlloc = new Map<string, number>()
  for (const r of selectedRigs) {
    rawAlloc.set(r.rigKey, cli.overridePerRigSol ?? FALLBACK_RIG_SOL[r.rigKey] ?? 0.16)
  }
  let requestedTotalSol = Array.from(rawAlloc.values()).reduce((s, v) => s + v, 0)
  if (cli.budgetSol !== null && requestedTotalSol > 0) {
    const scale = cli.budgetSol / requestedTotalSol
    for (const [k, v] of rawAlloc.entries()) rawAlloc.set(k, round(v * scale, 4))
    requestedTotalSol = Array.from(rawAlloc.values()).reduce((s, v) => s + v, 0)
  }

  const deployableAboveFloorSol = Math.max(0, start331Sol - cli.floorSol - FLOOR_RENT_GAS_BUFFER_SOL)
  let floorScaled = false
  if (requestedTotalSol > deployableAboveFloorSol) {
    if (!cli.autoFitFloor || deployableAboveFloorSol < MIN_RIG_SOL_WHEN_SCALING) {
      throw new Error(
        `FLOOR_GUARD_BLOCKED: requested ${requestedTotalSol.toFixed(4)} SOL exceeds deployable headroom ` +
          `${deployableAboveFloorSol.toFixed(4)} SOL (start331=${start331Sol.toFixed(4)}, floor=${cli.floorSol.toFixed(4)})`,
      )
    }
    const scale = deployableAboveFloorSol / requestedTotalSol
    for (const [k, v] of rawAlloc.entries()) {
      rawAlloc.set(k, Math.max(MIN_RIG_SOL_WHEN_SCALING, round(v * scale, 4)))
    }
    requestedTotalSol = Array.from(rawAlloc.values()).reduce((s, v) => s + v, 0)
    floorScaled = true
    log(
      `[floor-fit] Scaled batch fresh SOL -> ${requestedTotalSol.toFixed(4)} SOL to keep 331n >= ${cli.floorSol.toFixed(3)} SOL ` +
        `(headroom=${deployableAboveFloorSol.toFixed(4)} SOL)`,
    )
  }

  const reports: RigExecutionReport[] = []
  let cumulativePlannedOutflowSol = 0
  let rigsFileMutated = false

  // Step 3: Plan / Simulate / Execute each selected rig
  for (const rig of selectedRigs) {
    assertNotProtectedFlagship(rig.whirlpool, rig.position)
    const audit = audits.find((a) => a.rigKey === rig.rigKey)!
    const addSolBudget = rawAlloc.get(rig.rigKey)!

    // Live safety re-read before each rig in execute mode
    const live331SolNow = cli.execute
      ? (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
      : start331Sol - cumulativePlannedOutflowSol

    const maxRentForRigSol = audit.recommendedAction === 'RECENTER_AND_DEEPEN' ? estTaRentSol * 2 + 0.001 : 0.0005
    if (live331SolNow - addSolBudget - maxRentForRigSol < cli.floorSol) {
      log(
        `[SKIPPED_FLOOR] ${rig.rigKey}: remaining331=${live331SolNow.toFixed(4)} - add=${addSolBudget.toFixed(4)} - rent=${maxRentForRigSol.toFixed(4)} < floor=${cli.floorSol.toFixed(3)}`,
      )
      reports.push({
        rigKey: rig.rigKey,
        id: rig.id,
        pair: rig.pair,
        whirlpool: rig.whirlpool,
        position: rig.position,
        action: 'SKIPPED_FLOOR',
        dryRun: !cli.execute,
        addSolBudget,
        solForToroMint: 0,
        solForCounterAcquire: 0,
        reclaimOwnT22Fee: false,
        preTick: audit.curTick,
        fairTick: audit.fairTick,
        postSimTick: null,
        preRange: audit.oldRange,
        targetRange: audit.oldRange,
        postSimRange: null,
        postSimInRange: false,
        preLiquidity: audit.posLiquidity,
        simProofNewLiquidity: '0',
        plannedFullNewLiquidity: '0',
        simProofBoostVsPreL: null,
        plannedFullBoostVsPreL: null,
        plannedTotalActiveTvlSol: audit.existingTotalSolEq,
        newDynamicTickArraysCreated: 0,
        estNewTickArrayRentSol: 0,
        newPoolOrPositionRentSol: 0,
        tx1CounterSwap: null,
        tx2RecenterDeepen: null,
        proceedsSplit: {
          recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
          grossFeeLamports: '0',
          sendLamports: '0',
          sentLive: false,
        },
        liveConfirmedSigs: [],
        livePostTick: null,
        livePostRange: null,
        livePostLiquidity: null,
        livePostInRange: null,
      })
      continue
    }

    if (audit.recommendedAction === 'BLOCKED_NON_SOLO') {
      log(`[SKIPPED_NON_SOLO] ${rig.rigKey}: third-party LP present (wpL=${audit.poolLiquidity} != posL=${audit.posLiquidity})`)
      reports.push({
        rigKey: rig.rigKey,
        id: rig.id,
        pair: rig.pair,
        whirlpool: rig.whirlpool,
        position: rig.position,
        action: 'SKIPPED_NON_SOLO',
        dryRun: !cli.execute,
        addSolBudget,
        solForToroMint: 0,
        solForCounterAcquire: 0,
        reclaimOwnT22Fee: false,
        preTick: audit.curTick,
        fairTick: audit.fairTick,
        postSimTick: null,
        preRange: audit.oldRange,
        targetRange: audit.oldRange,
        postSimRange: null,
        postSimInRange: false,
        preLiquidity: audit.posLiquidity,
        simProofNewLiquidity: '0',
        plannedFullNewLiquidity: '0',
        simProofBoostVsPreL: null,
        plannedFullBoostVsPreL: null,
        plannedTotalActiveTvlSol: audit.existingTotalSolEq,
        newDynamicTickArraysCreated: 0,
        estNewTickArrayRentSol: 0,
        newPoolOrPositionRentSol: 0,
        tx1CounterSwap: null,
        tx2RecenterDeepen: null,
        proceedsSplit: {
          recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
          grossFeeLamports: '0',
          sendLamports: '0',
          sentLive: false,
        },
        liveConfirmedSigs: [],
        livePostTick: null,
        livePostRange: null,
        livePostLiquidity: null,
        livePostInRange: null,
      })
      continue
    }

    // Re-fetch live pool + position in execute mode right before building txs
    const wpPk = new PublicKey(rig.whirlpool)
    const posPk = new PublicKey(rig.position)
    let wp = wpByRig.get(rig.rigKey)!
    let pos = posByRig.get(rig.rigKey)!
    let preVaultWithheld = vaultWithheldByRig.get(rig.rigKey)!
    if (cli.execute) {
      const [wpAcc, posAcc] = await conn.getMultipleAccountsInfo([wpPk, posPk], 'confirmed')
      if (!wpAcc || !posAcc) throw new Error(`Failed live re-fetch for ${rig.rigKey}`)
      wp = parseWhirlpool(Buffer.from(wpAcc.data))
      pos = parsePosition(Buffer.from(posAcc.data))
      const toroVault = audit.toroIsA ? wp.tokenVaultA : wp.tokenVaultB
      preVaultWithheld = (await getTokenBalanceAndWithheld(conn, toroVault)).withheld
    }

    const isStable = audit.counterSymbol === 'USDC' || audit.counterSymbol === 'USDT'
    const bandPct = isStable ? cli.stableBandPct : cli.lstBandPct
    const halfTicks = Math.round(Math.log(1 + bandPct / 100) / Math.log(1.0001))
    const targetRange: [number, number] =
      audit.recommendedAction === 'IN_RANGE_DEEPEN'
        ? [pos.tickLowerIndex, pos.tickUpperIndex]
        : [
            alignTickFloor(audit.fairTick - halfTicks, wp.tickSpacing),
            alignTickCeil(audit.fairTick + halfTicks, wp.tickSpacing),
          ]

    // Exact closed-form 50/50 split recycling existing position counter-token!
    // E_c + s_c = E_t*(1-t22) + s_t*(1-t22), with s_c + s_t = A:
    //   s_t = clamp((A + E_c - E_t*(1-t22)) / (2 - t22), 0, A)
    const t22Frac = t22Bps / 10_000
    const ec = audit.recommendedAction === 'RECENTER_AND_DEEPEN' ? audit.existingCounterSolEq : 0
    const etNet = audit.recommendedAction === 'RECENTER_AND_DEEPEN' ? audit.existingToroSolEq * (1 - t22Frac) : 0
    const solForToroMint = round(Math.max(0, Math.min(addSolBudget, (addSolBudget + ec - etNet) / (2 - t22Frac))), 6)
    const solForCounterAcquire = round(Math.max(0, addSolBudget - solForToroMint), 6)

    const counterMintPk = new PublicKey(audit.counterMint)
    const counterIsSol = counterMintPk.equals(WSOL_MINT)
    const counterAta = deriveAta(manager.publicKey, counterMintPk, TOKEN_PROGRAM)
    const oldAmts = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const releasedCounterAtoms =
      audit.recommendedAction === 'RECENTER_AND_DEEPEN' ? (audit.toroIsA ? oldAmts.reqB : oldAmts.reqA) : 0n
    const releasedToroRaw =
      audit.recommendedAction === 'RECENTER_AND_DEEPEN' ? (audit.toroIsA ? oldAmts.reqA : oldAmts.reqB) : 0n
    const releasedToroNetAtoms = (releasedToroRaw * BigInt(10_000 - t22Bps)) / 10_000n

    const counterDec = KNOWN_DECIMALS[audit.counterMint] ?? 9
    const counterPerSol = market.perSol[audit.counterSymbol]!
    const estCounterFromSwapAtoms = BigInt(Math.floor(solForCounterAcquire * counterPerSol * 10 ** counterDec))

    // Compute exact planned full post-deepening liquidity (using full released + acquired counter & full s_t toroSOL)
    const fullMintLam = BigInt(Math.floor(solForToroMint * LAMPORTS_PER_SOL))
    const fullMintedToro = (fullMintLam * sp.poolTokenSupply) / sp.totalLamports
    const fullNetToro = ((fullMintedToro + releasedToroNetAtoms) * BigInt(10_000 - t22Bps - 40)) / 10_000n
    const fullNetCounter = ((releasedCounterAtoms + estCounterFromSwapAtoms) * 992n) / 1000n
    const refSqrt =
      audit.recommendedAction === 'RECENTER_AND_DEEPEN' ? tickIndexToSqrtPriceX64(audit.fairTick) : wp.sqrtPrice
    const plannedFullLiq = computeLiquidityForAmounts(
      refSqrt,
      targetRange[0],
      targetRange[1],
      audit.toroIsA ? fullNetToro : fullNetCounter,
      audit.toroIsA ? fullNetCounter : fullNetToro,
    )
    const plannedTotalL =
      audit.recommendedAction === 'IN_RANGE_DEEPEN' ? pos.liquidity + plannedFullLiq.liquidity : plannedFullLiq.liquidity

    log(
      `\n[${rig.rigKey} ${rig.pair}] mode=${audit.recommendedAction} addSol=${addSolBudget.toFixed(4)} ` +
        `(mintToro=${solForToroMint.toFixed(4)} SOL + acquire${audit.counterSymbol}=${solForCounterAcquire.toFixed(4)} SOL) ` +
        `| range=[${targetRange[0]},${targetRange[1]}] around fair=${audit.fairTick} (±${bandPct}%)`,
    )

    if (cli.mode === 'plan') {
      cumulativePlannedOutflowSol += addSolBudget + maxRentForRigSol
      reports.push({
        rigKey: rig.rigKey,
        id: rig.id,
        pair: rig.pair,
        whirlpool: rig.whirlpool,
        position: rig.position,
        action: audit.recommendedAction,
        dryRun: true,
        addSolBudget,
        solForToroMint,
        solForCounterAcquire,
        reclaimOwnT22Fee: preVaultWithheld === 0n,
        preTick: wp.tickCurrentIndex,
        fairTick: audit.fairTick,
        postSimTick: null,
        preRange: [pos.tickLowerIndex, pos.tickUpperIndex],
        targetRange,
        postSimRange: null,
        postSimInRange: false,
        preLiquidity: pos.liquidity.toString(),
        simProofNewLiquidity: '0',
        plannedFullNewLiquidity: plannedTotalL.toString(),
        simProofBoostVsPreL: null,
        plannedFullBoostVsPreL: pos.liquidity > 0n ? round(Number(plannedTotalL) / Number(pos.liquidity), 2) : null,
        plannedTotalActiveTvlSol: round(audit.existingTotalSolEq + addSolBudget, 6),
        newDynamicTickArraysCreated: 0,
        estNewTickArrayRentSol: 0,
        newPoolOrPositionRentSol: 0,
        tx1CounterSwap: null,
        tx2RecenterDeepen: null,
        proceedsSplit: {
          recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
          grossFeeLamports: '0',
          sendLamports: '0',
          sentLive: false,
        },
        liveConfirmedSigs: [],
        livePostTick: null,
        livePostRange: null,
        livePostLiquidity: null,
        livePostInRange: null,
      })
      continue
    }

    // ---- TX 1: Jupiter swap SOL -> counterMint (ONLY for non-WSOL counter-tokens when solForCounterAcquire > 0.002 SOL)
    let tx1Proof: TxSimProof | null = null
    let acquiredCounterAtomsLive = 0n
    const liveConfirmedSigs: string[] = []
    let swapLamports = BigInt(Math.floor(solForCounterAcquire * LAMPORTS_PER_SOL))

    if (!counterIsSol && solForCounterAcquire >= 0.002) {
      const preCounterBal = (await getTokenBalanceAndWithheld(conn, counterAta)).spendable
      const quote = await fetchJupiterQuote(WSOL_MINT.toBase58(), audit.counterMint, swapLamports, cli.slippageBps)
      const { rawBytes: swapRaw } = await buildSignedJupiterV0Tx(conn, quote, manager)

      const sim1 = await simulateRawTxBracketed({
        conn,
        rawBytes: swapRaw,
        payer: manager.publicKey,
        inspectAddresses: [counterAta],
        label: `${rig.rigKey}:tx1-jup-SOL->${audit.counterSymbol}`,
        txVersion: 'v0',
      })
      tx1Proof = sim1.proof
      if (tx1Proof.err !== null) {
        log(`  [TX1 FAIL] ${rig.rigKey} swap err=${JSON.stringify(tx1Proof.err)} logs=${sim1.logs.slice(-6).join(' | ')}`)
        throw new Error(`TX1 Jupiter swap simulation failed on ${rig.rigKey}: ${JSON.stringify(tx1Proof.err)}`)
      }
      const simPostCounter = parseTokenBalanceAndWithheld(sim1.postAccounts[0]?.data ?? null).spendable
      const simOutAtoms = simPostCounter > preCounterBal ? simPostCounter - preCounterBal : BigInt(quote.outAmount)
      log(
        `  [TX1 SIM OK] v0 bytes=${tx1Proof.txBytes} cu=${tx1Proof.cu} sigVerify=true ` +
          `simDelta331=${tx1Proof.simDelta331Sol.toFixed(6)} SOL | +${(Number(simOutAtoms) / 10 ** counterDec).toFixed(6)} ${audit.counterSymbol}`,
      )

      if (cli.execute) {
        const postBalFloorCheck = tx1Proof.post331Lamports / LAMPORTS_PER_SOL
        if (postBalFloorCheck < cli.floorSol) {
          throw new Error(`TX1 post-balance ${postBalFloorCheck.toFixed(4)} < floor ${cli.floorSol.toFixed(3)}`)
        }
        const sig1 = await broadcastAndConfirmRawTx(conn, swapRaw, `${rig.rigKey}:tx1-jup-SOL->${audit.counterSymbol}`)
        tx1Proof.sig = sig1
        liveConfirmedSigs.push(sig1)
        const postCounterBal = (await getTokenBalanceAndWithheld(conn, counterAta)).spendable
        acquiredCounterAtomsLive = postCounterBal > preCounterBal ? postCounterBal - preCounterBal : 0n
        if (acquiredCounterAtomsLive <= 0n) {
          throw new Error(`TX1 confirmed (${sig1}) but counter balance did not increase on ${rig.rigKey}`)
        }
        // Re-fetch StakePool & Whirlpool fresh before TX 2
        const [wpAcc2, posAcc2] = await conn.getMultipleAccountsInfo([wpPk, posPk], 'confirmed')
        if (!wpAcc2 || !posAcc2) throw new Error(`Failed post-TX1 re-fetch for ${rig.rigKey}`)
        wp = parseWhirlpool(Buffer.from(wpAcc2.data))
        pos = parsePosition(Buffer.from(posAcc2.data))
      }
    }

    // ---- TX 2: Atomic Recenter + Walk + Mint toroSOL + Deepen (legacy <= 1210 B OR Solana v1 <= 4096 B)
    let tx2MintLam: bigint
    let tx2CounterAvail: bigint
    let tx2ExtraWrapLam = 0n

    if (counterIsSol) {
      // WSOL counter requires NO TX 1 — 100% of full deepened L runs atomically in TX 2 (both DRY-RUN & LIVE)!
      tx2MintLam = fullMintLam
      const wrapNeeded = BigInt(Math.floor(solForCounterAcquire * LAMPORTS_PER_SOL))
      tx2ExtraWrapLam = wrapNeeded + 500_000n // +0.0005 SOL cushion, closed back to 331n at end of tx!
      tx2CounterAvail = releasedCounterAtoms + wrapNeeded
    } else if (cli.execute) {
      // LIVE: TX 1 already confirmed on-chain — deposit full recycled + newly swapped counter & full s_t toroSOL!
      tx2MintLam = fullMintLam
      tx2CounterAvail = releasedCounterAtoms + acquiredCounterAtomsLive
    } else {
      // DRY_RUN=1: TX 1 was simulated (not broadcast), so on-chain counterAta does not yet contain TX 1's output.
      // Prove the EXACT SAME TX 2 instruction pipeline on-chain with sigVerify:true using the real counter atoms
      // released inside TX 2 by decreaseLiquidityV2 (+ current idle balance if IN_RANGE_DEEPEN) & matching DepositSol!
      if (audit.recommendedAction === 'RECENTER_AND_DEEPEN') {
        tx2CounterAvail = releasedCounterAtoms
        const matchingToroSol = round(audit.existingCounterSolEq / (1 - t22Frac) * 1.015, 6)
        tx2MintLam = BigInt(Math.max(1_000_000, Math.floor(matchingToroSol * LAMPORTS_PER_SOL)))
      } else {
        const curCounter = (await getTokenBalanceAndWithheld(conn, counterAta)).spendable
        tx2CounterAvail = curCounter
        const curCounterSolEq = Number(curCounter) / 10 ** counterDec / counterPerSol
        const matchingToroSol = round((curCounterSolEq / (1 - t22Frac)) * 1.015, 6)
        tx2MintLam = BigInt(Math.max(1_000_000, Math.floor(matchingToroSol * LAMPORTS_PER_SOL)))
      }
    }

    const decAForFee = KNOWN_DECIMALS[rig.tokenMintA] ?? 9
    const decBForFee = KNOWN_DECIMALS[rig.tokenMintB] ?? 9
    const feeSolEqA =
      audit.recommendedAction === 'RECENTER_AND_DEEPEN'
        ? (Number(pos.feeOwedA) / 10 ** decAForFee) * (audit.toroIsA ? navSol : 1 / counterPerSol)
        : 0
    const feeSolEqB =
      audit.recommendedAction === 'RECENTER_AND_DEEPEN'
        ? (Number(pos.feeOwedB) / 10 ** decBForFee) * (audit.toroIsA ? 1 / counterPerSol : navSol)
        : 0
    const realizedFeeLamports = BigInt(Math.max(0, Math.floor((feeSolEqA + feeSolEqB) * LAMPORTS_PER_SOL)))

    const bundle = await buildCoreRigBundle({
      conn,
      manager,
      toroMint,
      stakePoolPk,
      sp,
      t22Bps,
      rig,
      wp,
      pos,
      preVaultWithheld,
      mode: audit.recommendedAction,
      fairTick: audit.fairTick,
      targetRange,
      mintSolLamports: tx2MintLam,
      counterAvailableAtoms: tx2CounterAvail,
      extraWrapSolLamports: tx2ExtraWrapLam,
      toroReleasedAtoms: releasedToroNetAtoms,
      realizedFeeLamports,
    })

    const compiled = await compileLegacyOrV1Tx({
      conn,
      coreIxs: bundle.coreIxs,
      payer: manager,
    })

    const sim2 = await simulateRawTxBracketed({
      conn,
      rawBytes: compiled.rawBytes,
      payer: manager.publicKey,
      inspectAddresses: [wpPk, posPk],
      label: `${rig.rigKey}:tx2-${audit.recommendedAction.toLowerCase()}`,
      txVersion: compiled.txVersion,
    })

    if (sim2.proof.err !== null) {
      log(`  [TX2 FAIL] ${rig.rigKey} err=${JSON.stringify(sim2.proof.err)} logs=${sim2.logs.slice(-10).join(' | ')}`)
      throw new Error(`TX2 simulation failed on ${rig.rigKey}: ${JSON.stringify(sim2.proof.err)}`)
    }

    const postWpAcc = sim2.postAccounts[0]
    const postPosAcc = sim2.postAccounts[1]
    if (!postWpAcc || !postPosAcc) {
      throw new Error(`Missing simulated post-state accounts on ${rig.rigKey}`)
    }
    const postWp = parseWhirlpool(postWpAcc.data)
    const postPos = parsePosition(postPosAcc.data)
    const postInRange = postPos.tickLowerIndex <= postWp.tickCurrentIndex && postWp.tickCurrentIndex < postPos.tickUpperIndex
    const tickDriftAfter = Math.abs(postWp.tickCurrentIndex - audit.fairTick)

    if (!postInRange || postPos.liquidity <= 0n || postWp.liquidity <= 0n) {
      throw new Error(
        `Post-simulation invariant FAILED on ${rig.rigKey}: inRange=${postInRange} posL=${postPos.liquidity} wpL=${postWp.liquidity}`,
      )
    }
    if (audit.recommendedAction === 'RECENTER_AND_DEEPEN' && tickDriftAfter > Math.max(2, wp.tickSpacing)) {
      throw new Error(
        `Post-simulation fairTick drift too large on ${rig.rigKey}: postTick=${postWp.tickCurrentIndex} vs fair=${audit.fairTick}`,
      )
    }

    const simPost331Sol = sim2.proof.post331Lamports / LAMPORTS_PER_SOL
    if (simPost331Sol < cli.floorSol) {
      throw new Error(
        `TX2 post-balance floor breach on ${rig.rigKey}: ${simPost331Sol.toFixed(6)} < ${cli.floorSol.toFixed(3)} SOL`,
      )
    }

    const estTaRentActualSol = round(bundle.newDynamicTasCreated * estTaRentSol, 6)
    const effectiveSimL = postPos.liquidity
    const effectivePlannedL = counterIsSol || cli.execute ? effectiveSimL : plannedTotalL

    log(
      `  [TX2 SIM OK] ${compiled.txVersion} bytes=${sim2.proof.txBytes} cu=${sim2.proof.cu} sigVerify=true ` +
        `postTick=${postWp.tickCurrentIndex} (fair=${audit.fairTick}) range=[${postPos.tickLowerIndex},${postPos.tickUpperIndex}] ` +
        `inRange=${postInRange} newTas=${bundle.newDynamicTasCreated} simDelta331=${sim2.proof.simDelta331Sol.toFixed(6)} SOL ` +
        `| simL=${effectiveSimL} plannedFullL=${effectivePlannedL} ` +
        `(boost=${pos.liquidity > 0n ? (Number(effectivePlannedL) / Number(pos.liquidity)).toFixed(2) : 'inf'}x)`,
    )

    let livePostTick: number | null = null
    let livePostRange: [number, number] | null = null
    let livePostLiquidity: string | null = null
    let livePostInRange: boolean | null = null

    if (cli.execute) {
      const sig2 = await broadcastAndConfirmRawTx(conn, compiled.rawBytes, sim2.proof.label)
      sim2.proof.sig = sig2
      liveConfirmedSigs.push(sig2)

      // Post-tx on-chain verification + floor check
      const [verWpAcc, verPosAcc, post331Lam] = await Promise.all([
        conn.getAccountInfo(wpPk, 'confirmed'),
        conn.getAccountInfo(posPk, 'confirmed'),
        conn.getBalance(manager.publicKey, 'confirmed'),
      ])
      if (!verWpAcc || !verPosAcc) throw new Error(`Missing confirmed accounts after TX2 on ${rig.rigKey}`)
      const verWp = parseWhirlpool(Buffer.from(verWpAcc.data))
      const verPos = parsePosition(Buffer.from(verPosAcc.data))
      const verAmts = computeAmountsForLiquidity(verWp.sqrtPrice, verPos.tickLowerIndex, verPos.tickUpperIndex, verPos.liquidity)
      const decA = KNOWN_DECIMALS[rig.tokenMintA] ?? 9
      const decB = KNOWN_DECIMALS[rig.tokenMintB] ?? 9

      livePostTick = verWp.tickCurrentIndex
      livePostRange = [verPos.tickLowerIndex, verPos.tickUpperIndex]
      livePostLiquidity = verPos.liquidity.toString()
      livePostInRange = verPos.tickLowerIndex <= verWp.tickCurrentIndex && verWp.tickCurrentIndex < verPos.tickUpperIndex

      // Update state/kingmaker_rigs.json cleanly ONLY after confirmed live execution
      const nowIso = new Date().toISOString()
      rig.tickLower = verPos.tickLowerIndex
      rig.tickUpper = verPos.tickUpperIndex
      rig.currentTick = verWp.tickCurrentIndex
      rig.liquidity = verPos.liquidity.toString()
      rig.poolLiquidity = verWp.liquidity.toString()
      rig.depositedA = verAmts.reqA.toString()
      rig.depositedB = verAmts.reqB.toString()
      rig.depositedUiA = round(Number(verAmts.reqA) / 10 ** decA, 6)
      rig.depositedUiB = round(Number(verAmts.reqB) / 10 ** decB, 9)
      rig.depositedSolEq = round(audit.existingTotalSolEq + addSolBudget, 6)
      rig.deepenedAtUtc = nowIso
      if (audit.recommendedAction === 'RECENTER_AND_DEEPEN') {
        rig.recenteredAtUtc = nowIso
      }
      rig.txSigs = [...(rig.txSigs ?? []), ...liveConfirmedSigs]
      rigsFile.updatedAtUtc = nowIso
      writeJsonAtomic(KINGMAKER_RIGS_FILE, rigsFile)
      rigsFileMutated = true

      log(
        `  [LIVE VERIFIED] ${rig.rigKey}: tick=${livePostTick} range=[${livePostRange[0]},${livePostRange[1]}] ` +
          `L=${livePostLiquidity} inRange=${livePostInRange} | 331n=${(post331Lam / LAMPORTS_PER_SOL).toFixed(6)} SOL`,
      )
      if (post331Lam / LAMPORTS_PER_SOL < cli.floorSol) {
        throw new Error(`Post-live 331n balance ${(post331Lam / LAMPORTS_PER_SOL).toFixed(6)} breached floor ${cli.floorSol}`)
      }
      if (bundle.proceedsSplitPlan.sendLamports > 0n || bundle.proceedsSplitPlan.splitLamports > 0n) {
        recordAtomicProceedsSplit({
          source: 'core_deepen',
          grossLamports: bundle.proceedsSplitPlan.grossLamports,
          sentLamports: bundle.proceedsSplitPlan.sendLamports,
          splitLamports: bundle.proceedsSplitPlan.splitLamports,
          signature: sig2,
          label: `core-deepen:${rig.rigKey}`,
          idempotencyKey: sig2,
          dryRun: false,
        })
      }
    }

    cumulativePlannedOutflowSol += addSolBudget + estTaRentActualSol + 0.0001
    reports.push({
      rigKey: rig.rigKey,
      id: rig.id,
      pair: rig.pair,
      whirlpool: rig.whirlpool,
      position: rig.position,
      action: audit.recommendedAction,
      dryRun: !cli.execute,
      addSolBudget,
      solForToroMint,
      solForCounterAcquire,
      reclaimOwnT22Fee: bundle.reclaimOwnT22Fee,
      preTick: wp.tickCurrentIndex,
      fairTick: audit.fairTick,
      postSimTick: postWp.tickCurrentIndex,
      preRange: [pos.tickLowerIndex, pos.tickUpperIndex],
      targetRange,
      postSimRange: [postPos.tickLowerIndex, postPos.tickUpperIndex],
      postSimInRange: postInRange,
      preLiquidity: pos.liquidity.toString(),
      simProofNewLiquidity: effectiveSimL.toString(),
      plannedFullNewLiquidity: effectivePlannedL.toString(),
      simProofBoostVsPreL: pos.liquidity > 0n ? round(Number(effectiveSimL) / Number(pos.liquidity), 2) : null,
      plannedFullBoostVsPreL: pos.liquidity > 0n ? round(Number(effectivePlannedL) / Number(pos.liquidity), 2) : null,
      plannedTotalActiveTvlSol: round(audit.existingTotalSolEq + addSolBudget, 6),
      newDynamicTickArraysCreated: bundle.newDynamicTasCreated,
      estNewTickArrayRentSol: estTaRentActualSol,
      newPoolOrPositionRentSol: 0,
      tx1CounterSwap: tx1Proof,
      tx2RecenterDeepen: sim2.proof,
      proceedsSplit: {
        recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
        grossFeeLamports: bundle.proceedsSplitPlan.grossLamports.toString(),
        sendLamports: bundle.proceedsSplitPlan.sendLamports.toString(),
        sentLive: cli.execute && bundle.proceedsSplitPlan.sendLamports > 0n,
      },
      liveConfirmedSigs,
      livePostTick,
      livePostRange,
      livePostLiquidity,
      livePostInRange,
    })
  }

  const end331Sol = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
  const projectedPost331Sol = round(start331Sol - cumulativePlannedOutflowSol, 6)
  const totalPlannedTvlSol = round(
    reports.filter((r) => r.action === 'IN_RANGE_DEEPEN' || r.action === 'RECENTER_AND_DEEPEN').reduce((s, r) => s + r.plannedTotalActiveTvlSol, 0),
    6,
  )
  const totalEstRentSol = round(reports.reduce((s, r) => s + r.estNewTickArrayRentSol, 0), 6)

  const summary = {
    schemaVersion: '1.0.0',
    updatedAtUtc: new Date().toISOString(),
    mode: cli.mode,
    dryRun: !cli.execute,
    operator: manager.publicKey.toBase58(),
    toroMint: toroMint.toBase58(),
    flagshipProtectedPool: PROTECTED_FLAGSHIP_POOL,
    flagshipProtectedPosition: PROTECTED_FLAGSHIP_POSITION,
    flagshipUntouched: true,
    holosolUntouched: true,
    kingmakerRigsMutated: rigsFileMutated,
    market: {
      navSol: round(navSol, 6),
      toroUsd: round(navSol * market.solUsd, 2),
      solUsd: market.solUsd,
      t22Bps,
    },
    guardrails: {
      floorSol: cli.floorSol,
      floorScaled,
      start331Sol: round(start331Sol, 6),
      projectedPost331Sol,
      end331Sol: round(end331Sol, 6),
      projectedAboveFloor: projectedPost331Sol >= cli.floorSol,
      newPoolOrPositionRentSol: 0,
      estTotalDynamicTickArrayRentSol: totalEstRentSol,
      plannedFreshSolTotal: round(
        reports
          .filter((r) => r.action === 'IN_RANGE_DEEPEN' || r.action === 'RECENTER_AND_DEEPEN')
          .reduce((s, r) => s + r.addSolBudget, 0),
        6,
      ),
      plannedCombinedActiveTvlSol: totalPlannedTvlSol,
      plannedCombinedActiveTvlUsd: round(totalPlannedTvlSol * market.solUsd, 2),
    },
    allCoreRigsAudit: audits,
    selectedRigReports: reports,
  }

  if (cli.execute) {
    writeJsonAtomic(DEEPEN_STATE_FILE, summary)
    log(`\n[DONE] Wrote live report -> state/deepen_core_torosol_rigs_state.json (kingmakerRigsMutated=${rigsFileMutated})`)
  } else {
    log(`\n[DONE] DRY-RUN complete — 0 state files mutated (kingmakerRigsMutated=false)`)
  }
  console.log(JSON.stringify(summary, null, 2))
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('[35_deepen_core_torosol_rigs ERROR]', err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
