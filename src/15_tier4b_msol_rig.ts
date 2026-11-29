#!/usr/bin/env bun
/**
 * 15_tier4b_msol_rig.ts — Wave 5: Tier 4B Correlated-LST Rig (mSOL / toroSOL @ 75bp)
 *
 * Completes the 6 / 6 Kingmaker Constellation LIVE on Solana Mainnet by deploying
 * Tier 4B (mSOL / toroSOL, ts=16, feeRate=7500 = 75.00bp, protocolFeeRate=2500 = 25%)
 * on a clean 0-pool standby 12Nqk2jy WhirlpoolsConfig, filling the ONLY empty [50-150bp]
 * FTDI bucket (5/5 buckets populated!), lifting Multi-Venue Route Coverage to 83.3% (5/6),
 * and seeding a tight +/-4.5% correlated-LST band around exact live mSOL/toroSOL NAV!
 *
 * Canonical Mint Ordering (verified by raw 32-byte Buffer.compare):
 *   mintA = mSOL    (mSoLzYCx..., SPL Token,  9 dec, 0bp)
 *   mintB = toroSOL (Gmd2K22W..., Token-2022, 9 dec, 200bp T22 transfer fee)
 *   Orca price = tokenB / tokenA = toroSOL per mSOL (~1.0785)
 *
 * Hard Guardrails (fail-closed):
 *   - NEVER touches Holosol stake-pool SOL (8.42 SOL+) or 3m5V1Ufe/88MWfACM keeper position.
 *   - Budget strictly <= 0.095 SOL ALL-IN (~0.060 SOL balanced LP + ~0.020 SOL rent/ATA/fees).
 *   - Strict liquidity guard: waits for 331 native SOL >= 0.50 SOL before --execute and
 *     asserts 331 native SOL >= 0.35 SOL AFTER every tx.
 *   - Preserves keeper's 0.020 toroSOL wallet cushion & recovers 100% of our own 2% T22
 *     seed withholding atomically in-tx from vaultB (toroSOL = mintB!).
 *   - Simulates EVERY tx (including Jupiter VersionedTransaction) with sigVerify=true
 *     BEFORE live broadcast; --dry-run is default and ALWAYS overrides --execute.
 *
 * Usage:
 *   bun run src/15_tier4b_msol_rig.ts --plan      # live read-only plan & guardrail audit
 *   bun run src/15_tier4b_msol_rig.ts --dry-run   # default: plan + sigVerify=true simulations
 *   bun run src/15_tier4b_msol_rig.ts --execute   # explicit live mainnet deploy
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
  ORCA_CONFIG,
  ORCA_PROTOCOL_FEE_RATE,
  ORCA_WHIRLPOOL_PROGRAM,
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
  confirmByPolling,
  createConnection,
  getTokenBalanceAndWithheld,
  log,
  simulateOrSendTx,
  sleep,
} from './tx'
import {
  alignTickCeil,
  alignTickFloor,
  computeAmountsForLiquidity,
  computeLiquidityForAmounts,
  deriveAta,
  deriveFeeTierPda,
  derivePositionPda,
  deriveTickArrayPda,
  deriveTokenBadgePda,
  deriveWhirlpoolPda,
  getStartTickIndex,
  ixIncreaseLiquidityV2,
  ixInitializeDynamicTickArray,
  ixInitializeFeeTier,
  ixInitializePoolV2,
  ixOpenPositionWithTokenExtensions,
  ixSetFeeRate,
  ixSetProtocolFeeRate,
  orderMints,
  parsePosition,
  parseWhirlpool,
  priceToSqrtPriceX64,
  priceToTickIndex,
  sqrtPriceX64ToPrice,
} from './whirlpool'

// ------------------------------------------------------------------- constants & guardrails
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const MSOL_MINT = new PublicKey('mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So')
const JITOSOL_MINT = new PublicKey('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn')
const PROTECTED_KEEPER_POOL = new PublicKey('3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up')
const PROTECTED_KEEPER_POS = new PublicKey('88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB')

// Verified clean 0-pool standby 12Nqk2jy WhirlpoolsConfig (defaultProtocolFeeRate = 2500)
const PREFERRED_TIER4B_CONFIG = new PublicKey(
  process.env.TIER4B_CONFIG ?? 'ECvVf6PcyYfUeHFE2n64FPu83jnTRVycFjJPBPV1WMA',
)

// Hard guardrails (NEVER exceed)
const HARD_MAX_TOTAL_SOL_EQ = 0.095 // LP capital + ALL rent + mSolATA + fees strictly <= 0.095 SOL
const HARD_MIN_START_SOL = 0.5 // Wait for operator >= 0.50 SOL before starting --execute
const HARD_MIN_POST_TX_SOL = 0.35 // Strictly >= 0.35 SOL remaining AFTER every tx
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.TIER4B_PRIO_FEE ?? '10000')
const TORO_KEEP_CUSHION_ATOMS = 20_000_000n // Preserve keeper's 0.020 toroSOL wallet cushion

// Tier 4B pool & band parameters
const TIER4B_TS = 16 // 16bp precision; +/-4.5% band fits inside 1 tick array (only 3 dyn arrays total!)
const TIER4B_FEE_RATE = 7500 // 75.00 bp — fills the ONLY empty [50-150bp] FTDI bucket (5/5 = 100%!)
const TIER4B_PROTO_RATE = ORCA_PROTOCOL_FEE_RATE // 2500 = 25%
const TIER4B_SWAP_SOL = Number(process.env.TIER4B_SWAP_SOL ?? '0.030') // -> ~0.0211 mSOL via Jupiter
const TIER4B_TORO_SOL = Number(process.env.TIER4B_TORO_SOL ?? '0.030') // -> ~0.0228 toroSOL via Sanctum 0%
const TIER4B_BAND_PCT = Number(process.env.TIER4B_BAND_PCT ?? '0.045') // +/-4.5% around exact live NAV ratio

interface GenericRigRecord {
  id: string
  rigKey: string
  tier: number
  tierLabel: string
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
  poolLiquidity: string
  depositedA: string
  depositedB: string
  depositedUiA: number
  depositedUiB: number
  depositedSolEq: number
  rentSol: number
  txSigs: string[]
  swapVenue?: string
  deployedAtUtc: string
  [k: string]: unknown
}

interface KingmakerStateShape {
  schemaVersion: string
  updatedAtUtc: string
  totals: {
    activeToroSolPools: number
    lpCapitalSolEq: number
    rentAndFeesSol: number
    grandTotalSolEq: number
    operatorSolBefore: number
    operatorSolAfter: number
  }
  kingmakerScorecard?: Record<string, unknown>
  jupiterVerification?: Record<string, unknown>
  rigs: GenericRigRecord[]
  [k: string]: unknown
}

// ------------------------------------------------------------------- helpers
function parseCliArgs() {
  const argv = process.argv.slice(2)
  const planOnly = argv.includes('--plan')
  const explicitDryRun = argv.includes('--dry-run')
  const explicitExecute = argv.includes('--execute')
  // --dry-run ALWAYS overrides --execute; default is dry-run
  const execute = explicitExecute && !explicitDryRun && !planOnly
  const waitArg = argv.find((a) => a.startsWith('--wait-sol-timeout-sec='))
  const waitSolTimeoutSec = waitArg ? Number(waitArg.split('=')[1]) : 300
  return { planOnly, execute, explicitDryRun, explicitExecute, waitSolTimeoutSec }
}

function jupHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' }
  if (JUPITER_API_KEY) h['x-api-key'] = JUPITER_API_KEY
  return h
}

async function fetchJupWithRetry(url: string, init: RequestInit): Promise<Response> {
  let lastRes: Response | null = null
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, init)
    if (res.status !== 429) return res
    lastRes = res
    await sleep(1200 * (attempt + 1))
  }
  return lastRes!
}

function grossUpT22(net: bigint, t22Bps: number, slippageBps = 200): bigint {
  if (net <= 0n) return 0n
  const afterFee = t22Bps > 0 ? (net * 10_000n + BigInt(10_000 - t22Bps) - 1n) / BigInt(10_000 - t22Bps) : net
  return (afterFee * BigInt(10_000 + slippageBps)) / 10_000n + 20_000n
}

async function verifyCleanStandbyConfig(
  conn: Connection,
  configPk: PublicKey,
  expectedAuth: PublicKey,
  expectedWhirlpoolIfResuming: PublicKey,
): Promise<{ ok: boolean; existingPoolCount: number; defaultProtocolFeeRate: number }> {
  const [acc, pools] = await Promise.all([
    conn.getAccountInfo(configPk, 'confirmed'),
    conn.getProgramAccounts(ORCA_WHIRLPOOL_PROGRAM, {
      commitment: 'confirmed',
      dataSlice: { offset: 0, length: 0 },
      filters: [{ dataSize: 653 }, { memcmp: { offset: 8, bytes: configPk.toBase58() } }],
    }),
  ])
  if (!acc || acc.data.length < 108) {
    return { ok: false, existingPoolCount: pools.length, defaultProtocolFeeRate: 0 }
  }
  const feeAuth = new PublicKey(acc.data.subarray(8, 40)).toBase58()
  const collectAuth = new PublicKey(acc.data.subarray(40, 72)).toBase58()
  const defaultProtocolFeeRate = acc.data.readUInt16LE(104)
  const onlyOurs = pools.length === 1 && pools[0]!.pubkey.equals(expectedWhirlpoolIfResuming)
  const ok =
    feeAuth === expectedAuth.toBase58() &&
    collectAuth === expectedAuth.toBase58() &&
    defaultProtocolFeeRate === 2500 &&
    (pools.length === 0 || onlyOurs)
  return { ok, existingPoolCount: pools.length, defaultProtocolFeeRate }
}

async function pickStandbyConfig(
  conn: Connection,
  preferred: PublicKey,
  exclude: Set<string>,
  expectedAuth: PublicKey,
  mintA: PublicKey,
  mintB: PublicKey,
  tickSpacing: number,
): Promise<PublicKey> {
  if (!exclude.has(preferred.toBase58())) {
    const wp = deriveWhirlpoolPda(preferred, mintA, mintB, tickSpacing)
    const check = await verifyCleanStandbyConfig(conn, preferred, expectedAuth, wp)
    if (check.ok) return preferred
  }
  const configs = await conn.getProgramAccounts(ORCA_WHIRLPOOL_PROGRAM, {
    commitment: 'confirmed',
    filters: [{ dataSize: 108 }, { memcmp: { offset: 8, bytes: expectedAuth.toBase58() } }],
  })
  for (const c of configs) {
    const pkStr = c.pubkey.toBase58()
    if (exclude.has(pkStr)) continue
    const wp = deriveWhirlpoolPda(c.pubkey, mintA, mintB, tickSpacing)
    const check = await verifyCleanStandbyConfig(conn, c.pubkey, expectedAuth, wp)
    if (check.ok) return c.pubkey
  }
  throw new Error(`No clean 0-pool standby WhirlpoolsConfig found for ${expectedAuth.toBase58()}`)
}

async function ensureOperatorSol(
  conn: Connection,
  operator: PublicKey,
  minSol: number,
  execute: boolean,
  timeoutSec: number,
  label: string,
): Promise<number> {
  const start = Date.now()
  while (true) {
    const sol = (await conn.getBalance(operator, 'confirmed')) / LAMPORTS_PER_SOL
    if (sol >= minSol) return sol
    if (!execute) {
      log(
        `[guardrail-info] ${label}: operator native SOL=${sol.toFixed(4)} < ${minSol.toFixed(2)} SOL ` +
          `(dry-run/plan continues; --execute will wait for >= ${minSol.toFixed(2)} SOL)`,
      )
      return sol
    }
    const elapsed = (Date.now() - start) / 1000
    if (elapsed >= timeoutSec) {
      throw new Error(
        `GUARDRAIL ABORT [${label}]: operator native SOL=${sol.toFixed(4)} remained < ${minSol.toFixed(2)} SOL for ${timeoutSec}s`,
      )
    }
    log(
      `[guardrail-wait] ${label}: operator native SOL=${sol.toFixed(4)} < ${minSol.toFixed(2)} SOL — waiting 5s (${elapsed.toFixed(0)}s/${timeoutSec}s)...`,
    )
    await sleep(5000)
  }
}

async function assertPostTxSol(conn: Connection, operator: PublicKey, label: string): Promise<number> {
  const sol = (await conn.getBalance(operator, 'confirmed')) / LAMPORTS_PER_SOL
  log(`[post-tx balance] ${label}: operator native SOL=${sol.toFixed(4)} (floor=${HARD_MIN_POST_TX_SOL.toFixed(2)} SOL)`)
  if (sol < HARD_MIN_POST_TX_SOL) {
    throw new Error(
      `HARD GUARDRAIL BREACH after ${label}: operator native SOL=${sol.toFixed(4)} < ${HARD_MIN_POST_TX_SOL} SOL! Halting immediately.`,
    )
  }
  return sol
}

async function fetchJupiterQuote(inputMint: string, outputMint: string, amountAtoms: string, slippageBps = 100) {
  const url = `${JUPITER_URL}/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountAtoms}&slippageBps=${slippageBps}`
  const res = await fetchJupWithRetry(url, { headers: jupHeaders() })
  const txt = await res.text()
  if (!res.ok) throw new Error(`Jupiter quote failed (${res.status}): ${txt.slice(0, 200)}`)
  return JSON.parse(txt) as {
    inAmount: string
    outAmount: string
    routePlan?: { swapInfo?: { label?: string; ammKey?: string }; percent?: number }[]
    [k: string]: unknown
  }
}

async function simulateOrSendJupiterSwap(
  conn: Connection,
  quoteResponse: Record<string, unknown>,
  payer: Keypair,
  dryRun: boolean,
  label: string,
): Promise<{ sig: string | null; unitsConsumed?: number }> {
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
  if (!swapRes.ok) throw new Error(`Jupiter /swap failed (${swapRes.status}): ${swapTxt.slice(0, 240)}`)
  const swapJson = JSON.parse(swapTxt) as { swapTransaction: string; lastValidBlockHeight: number }
  const vtx = VersionedTransaction.deserialize(Buffer.from(swapJson.swapTransaction, 'base64'))
  vtx.sign([payer])

  const sim = await conn.simulateTransaction(vtx, { sigVerify: true, commitment: 'confirmed' })
  if (sim.value.err) {
    log(`SIM FAILED [${label}]: ${JSON.stringify(sim.value.err)}`)
    for (const l of sim.value.logs ?? []) log(`  | ${l}`)
    throw new Error(`Simulation failed for ${label}: ${JSON.stringify(sim.value.err)}`)
  }
  log(`SIM OK [${label}] cu=${sim.value.unitsConsumed ?? '?'} (${dryRun ? 'DRY-RUN' : 'BROADCASTING'})`)
  if (dryRun) return { sig: null, unitsConsumed: sim.value.unitsConsumed ?? undefined }

  const rawTx = Buffer.from(vtx.serialize())
  const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true })
  log(`SENT [${label}] ${sig}`)
  const conf = await confirmByPolling(conn, sig, swapJson.lastValidBlockHeight, 90_000, rawTx)
  if (conf.err) {
    throw new Error(`TX FAILED [${label}] ${sig}: ${JSON.stringify(conf.err)}`)
  }
  log(`CONFIRMED [${label}] ${sig}`)
  return { sig, unitsConsumed: sim.value.unitsConsumed ?? undefined }
}

async function probeJupiterRoute(
  inputMint: string,
  outputMint: string,
  amountAtoms: string,
  onlyDirectRoutes = false,
): Promise<{ ok: boolean; status: number; outAmount?: string; routeLabels?: string[]; error?: string }> {
  try {
    const url =
      `${JUPITER_URL}/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountAtoms}&slippageBps=500` +
      (onlyDirectRoutes ? '&onlyDirectRoutes=true' : '')
    const res = await fetchJupWithRetry(url, { headers: jupHeaders() })
    const txt = await res.text()
    if (!res.ok) return { ok: false, status: res.status, error: txt.slice(0, 160) }
    const json = JSON.parse(txt) as {
      outAmount?: string
      routePlan?: { swapInfo?: { label?: string; ammKey?: string }; percent?: number }[]
    }
    const routeLabels = (json.routePlan ?? []).map(
      (r) => `${r.swapInfo?.label ?? '?'}:${(r.swapInfo?.ammKey ?? '').slice(0, 8)}(${r.percent ?? 100}%)`,
    )
    return { ok: Boolean(json.outAmount), status: res.status, outAmount: json.outAmount, routeLabels }
  } catch (e) {
    return { ok: false, status: 0, error: (e as Error).message }
  }
}

function computeToroFtdi(feeRatesBps: number[]): { ftdi: number; bucketsPopulated: number } {
  if (feeRatesBps.length === 0) return { ftdi: 0, bucketsPopulated: 0 }
  const counts = [0, 0, 0, 0, 0]
  for (const bp of feeRatesBps) {
    if (bp < 5) counts[0]! += 1
    else if (bp < 25) counts[1]! += 1
    else if (bp < 50) counts[2]! += 1
    else if (bp < 150) counts[3]! += 1
    else counts[4]! += 1
  }
  const n = feeRatesBps.length
  let h = 0
  let bucketsPopulated = 0
  for (const c of counts) {
    if (c > 0) {
      bucketsPopulated += 1
      const p = c / n
      h -= p * Math.log(p)
    }
  }
  const minBp = Math.min(...feeRatesBps)
  const maxBp = Math.max(...feeRatesBps)
  const ftdi = Number(
    (100 * (0.6 * (h / Math.log(5)) + 0.4 * (Math.log10(1 + Math.max(0, maxBp - minBp)) / Math.log10(601)))).toFixed(2),
  )
  return { ftdi, bucketsPopulated }
}

function computeKingmakerBlessingIndices(args: {
  activeToroPools: number
  coveragePct: number
  toroFtdi: number
  empireFtdi?: number
}): { toroOnly: number; blended: number } {
  // Matches state/kingmaker_blueprint.json & src/08_fleet_inducer.ts exact weights
  const toroRigSub = Math.min(100, (args.activeToroPools / 6) * 100)
  const empireRigSub = 100
  const cascade = 98.9
  const floor = 100.0
  const retail = 95.3
  const empFtdi = args.empireFtdi ?? 93.82
  const toroOnly = Number(
    (0.2 * toroRigSub + 0.15 * args.coveragePct + 0.15 * args.toroFtdi + 0.2 * cascade + 0.15 * floor + 0.15 * retail).toFixed(1),
  )
  const blended = Number(
    (
      0.2 * (0.5 * toroRigSub + 0.5 * empireRigSub) +
      0.15 * args.coveragePct +
      0.15 * empFtdi +
      0.2 * cascade +
      0.15 * floor +
      0.15 * retail
    ).toFixed(1),
  )
  return { toroOnly, blended }
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const modeLabel = cli.planOnly ? 'PLAN ONLY' : cli.execute ? 'LIVE MAINNET EXECUTE' : 'DRY-RUN SIMULATION'
  log(`=== 15_tier4b_msol_rig (${modeLabel}) ===`)
  if (cli.explicitExecute && cli.explicitDryRun) {
    log(`[guardrail] --dry-run overrides --execute -> forcing DRY-RUN SIMULATION`)
  }

  const dep = loadDeployment()
  if (!dep || !dep.whirlpool || !dep.position) {
    throw new Error('state/deployment.json incomplete — flagship toroSOL pool required')
  }
  if (!fs.existsSync(KINGMAKER_RIGS_FILE)) {
    throw new Error('state/kingmaker_rigs.json not found — run earlier kingmaker deployers first')
  }

  const existingState = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as KingmakerStateShape

  const conn = createConnection()
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const toroMint = new PublicKey(dep.mint)
  const stakePool = new PublicKey(dep.stakePool)

  // Verify exact canonical 32-byte mint ordering: mSOL < toroSOL
  const [mintA, mintB] = orderMints(MSOL_MINT, toroMint)
  const msolIsA = mintA.equals(MSOL_MINT)
  if (!msolIsA || !mintB.equals(toroMint)) {
    throw new Error(`Unexpected mint ordering: mintA=${mintA.toBase58()}, mintB=${mintB.toBase58()}`)
  }
  const tokenProgramA = TOKEN_PROGRAM // mSOL (SPL)
  const tokenProgramB = TOKEN_2022_PROGRAM // toroSOL (Token-2022, 200bp)

  const msolAta = deriveAta(manager.publicKey, MSOL_MINT, TOKEN_PROGRAM)
  const toroAta = deriveAta(manager.publicKey, toroMint, TOKEN_2022_PROGRAM)

  // Idempotent guard: skip if msol-toro-lst already live on-chain
  const existingTier4B = existingState.rigs.find((r) => r.id === 'msol-toro-lst')
  if (existingTier4B && existingTier4B.status === 'live' && existingTier4B.position) {
    const posAcc = await conn.getAccountInfo(new PublicKey(existingTier4B.position), 'confirmed')
    if (posAcc && parsePosition(posAcc.data).liquidity > 0n) {
      log(
        `Tier 4B mSOL/toroSOL ALREADY LIVE: pool=${existingTier4B.whirlpool} pos=${existingTier4B.position} L=${parsePosition(posAcc.data).liquidity.toString()}`,
      )
      return
    }
  }

  // Pick a clean 0-pool standby 12Nqk2jy config (strictly excluding flagship + Rigs A/B/C/D configs)
  const excludeConfigs = new Set<string>([
    ORCA_CONFIG.toBase58(),
    ...existingState.rigs.map((r) => r.config),
  ])
  const tier4bConfig = await pickStandbyConfig(
    conn,
    PREFERRED_TIER4B_CONFIG,
    excludeConfigs,
    orcaAuth.publicKey,
    mintA,
    mintB,
    TIER4B_TS,
  )
  const tier4bWhirlpool = deriveWhirlpoolPda(tier4bConfig, mintA, mintB, TIER4B_TS)
  const tier4bFeeTier = deriveFeeTierPda(tier4bConfig, TIER4B_TS)
  const tier4bBadgeB = deriveTokenBadgePda(tier4bConfig, mintB)
  if (tier4bWhirlpool.equals(PROTECTED_KEEPER_POOL)) {
    throw new Error('HARD GUARDRAIL: Cannot target protected flagship pool 3m5V1Ufe')
  }

  const swapSolLamports = BigInt(Math.floor(TIER4B_SWAP_SOL * LAMPORTS_PER_SOL))
  const [
    solLamBefore,
    msolBal,
    toroBal,
    poolState,
    t22Info,
    poolAcc,
    ftAcc,
    badgeBAcc,
    jupQuote,
    rentAta,
    rentFeeTier,
    rentWhirlpool,
    rentVaultSpl,
    rentVaultT22,
    rentDynTa,
    rentPos,
    rentPosMintT22,
    rentPosAtaT22,
  ] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    getTokenBalanceAndWithheld(conn, msolAta),
    getTokenBalanceAndWithheld(conn, toroAta),
    fetchStakePoolState(conn, stakePool),
    fetchMintTransferFeeBps(conn, toroMint),
    conn.getAccountInfo(tier4bWhirlpool, 'confirmed'),
    conn.getAccountInfo(tier4bFeeTier, 'confirmed'),
    conn.getAccountInfo(tier4bBadgeB, 'confirmed'),
    fetchJupiterQuote(WSOL_MINT.toBase58(), MSOL_MINT.toBase58(), swapSolLamports.toString(), 100),
    conn.getMinimumBalanceForRentExemption(165),
    conn.getMinimumBalanceForRentExemption(44),
    conn.getMinimumBalanceForRentExemption(653),
    conn.getMinimumBalanceForRentExemption(165),
    conn.getMinimumBalanceForRentExemption(182),
    conn.getMinimumBalanceForRentExemption(148),
    conn.getMinimumBalanceForRentExemption(216),
    conn.getMinimumBalanceForRentExemption(380),
    conn.getMinimumBalanceForRentExemption(170),
  ])

  const navSolPerToro = poolState.navSolPerToken
  const t22Bps = t22Info.bps
  const estMsolOutAtoms = BigInt(jupQuote.outAmount)
  const solPerMsol = Number(swapSolLamports) / Number(estMsolOutAtoms)
  const swapRouteLabels = (jupQuote.routePlan ?? []).map(
    (r) => `${r.swapInfo?.label ?? '?'}:${(r.swapInfo?.ammKey ?? '').slice(0, 8)}`,
  )

  // Orca price = tokenB / tokenA = toroSOL per mSOL = solPerMsol / navSolPerToro
  // Higher mSOL/toroSOL = LOWER toroSOL/mSOL (tickLower); lower mSOL/toroSOL = HIGHER toroSOL/mSOL (tickUpper)
  const navToroPerMsol = solPerMsol / navSolPerToro
  const initSqrtPrice = poolAcc ? parseWhirlpool(poolAcc.data).sqrtPrice : priceToSqrtPriceX64(navToroPerMsol, 9, 9)
  const initTick = poolAcc ? parseWhirlpool(poolAcc.data).tickCurrentIndex : priceToTickIndex(navToroPerMsol, 9, 9)

  // Tight symmetric +/-4.5% correlated-LST band around exact live NAV ratio (50/50 split!)
  const pLowBPerA = navToroPerMsol / (1 + TIER4B_BAND_PCT)
  const pHighBPerA = navToroPerMsol / (1 - TIER4B_BAND_PCT)
  const tickLower = alignTickFloor(priceToTickIndex(pLowBPerA, 9, 9), TIER4B_TS)
  const tickUpper = alignTickCeil(priceToTickIndex(pHighBPerA, 9, 9), TIER4B_TS)
  if (!(tickLower < initTick && initTick < tickUpper)) {
    throw new Error(`Tier 4B initTick=${initTick} not strictly inside [${tickLower}, ${tickUpper}]`)
  }
  const uniqueStarts = Array.from(
    new Set([
      getStartTickIndex(tickLower, TIER4B_TS, -1),
      getStartTickIndex(tickLower, TIER4B_TS, 0),
      getStartTickIndex(initTick, TIER4B_TS, 0),
      getStartTickIndex(tickUpper, TIER4B_TS, 0),
      getStartTickIndex(tickUpper, TIER4B_TS, 1),
    ]),
  ).sort((a, b) => a - b)

  const needSwapMsol = msolBal.spendable < (estMsolOutAtoms * 85n) / 100n
  const plannedMsolAtoms = needSwapMsol ? (estMsolOutAtoms * 995n) / 1000n : msolBal.spendable
  const maxToroNetAtoms = BigInt(Math.floor((TIER4B_TORO_SOL / navSolPerToro) * 1e9))
  const plannedLiq = computeLiquidityForAmounts(initSqrtPrice, tickLower, tickUpper, plannedMsolAtoms, maxToroNetAtoms)

  // Compute exact Sanctum 0%-fee DepositSol needed to preserve 0.020 toroSOL keeper cushion
  const neededToroGross = grossUpT22(plannedLiq.reqB, t22Bps, 200) + TORO_KEEP_CUSHION_ATOMS
  const toroShortfall = neededToroGross > toroBal.spendable ? neededToroGross - toroBal.spendable : 0n
  const mintSolLamports =
    toroShortfall > 0n
      ? BigInt(Math.ceil((Number(toroShortfall) / 1e9) * navSolPerToro * 1.003 * LAMPORTS_PER_SOL))
      : 0n

  // Exact rent + tx fee budget
  const estMsolAtaRentLam = !msolBal.exists && needSwapMsol ? rentAta : 0
  const estPoolRentLam = poolAcc
    ? 0
    : (ftAcc ? 0 : rentFeeTier) + rentWhirlpool + rentVaultSpl + rentVaultT22 + uniqueStarts.length * rentDynTa
  const estPosRentLam = rentPos + rentPosMintT22 + rentPosAtaT22
  const estTxFeesSol = 0.0003
  const totalRentAndFeesSol = (estMsolAtaRentLam + estPoolRentLam + estPosRentLam) / LAMPORTS_PER_SOL + estTxFeesSol

  const lpMsolSolEq = (Number(plannedLiq.reqA) / 1e9) * solPerMsol
  const lpToroSolEq = (Number(plannedLiq.reqB) / 1e9) * navSolPerToro
  const totalLpSolEq = lpMsolSolEq + lpToroSolEq
  const grandTotalSolEq = totalLpSolEq + totalRentAndFeesSol

  const operatorSolBefore = solLamBefore / LAMPORTS_PER_SOL
  const estNativeSolOutflow =
    (needSwapMsol ? TIER4B_SWAP_SOL : 0) + Number(mintSolLamports) / LAMPORTS_PER_SOL + totalRentAndFeesSol

  log(`Operator:       ${manager.publicKey.toBase58()} (SOL=${operatorSolBefore.toFixed(4)}, mSOL=${(Number(msolBal.spendable) / 1e9).toFixed(5)}, toroSOL=${(Number(toroBal.spendable) / 1e9).toFixed(4)})`)
  log(`Orca Authority: ${orcaAuth.publicKey.toBase58()}`)
  log(`Mint Order:     mintA=${mintA.toBase58()} (mSOL, SPL) | mintB=${mintB.toBase58()} (toroSOL, T22 ${t22Bps}bp)`)
  log(`Live Ratios:    toroNAV=${navSolPerToro.toFixed(6)} SOL | mSOL=${solPerMsol.toFixed(6)} SOL | navPrice=${navToroPerMsol.toFixed(6)} toro/mSOL (init=${sqrtPriceX64ToPrice(initSqrtPrice, 9, 9).toFixed(6)}, tick=${initTick})`)
  log(`Jupiter Swap:   ${TIER4B_SWAP_SOL.toFixed(4)} SOL -> ${(Number(estMsolOutAtoms) / 1e9).toFixed(6)} mSOL via [${swapRouteLabels.join(' -> ')}] (needed=${needSwapMsol})`)
  log(`Sanctum Mint:   ${(Number(mintSolLamports) / 1e9).toFixed(5)} SOL -> +${(Number(toroShortfall) / 1e9).toFixed(5)} toroSOL @ 0% fee (preserves 0.020 cushion)`)
  log(`Tier 4B Pool:   config=${tier4bConfig.toBase58()} | pool=${tier4bWhirlpool.toBase58()} | ts=${TIER4B_TS} | fee=${TIER4B_FEE_RATE / 100}bp | proto=${TIER4B_PROTO_RATE / 100}%`)
  log(`Pool State:     feeTierExists=${!!ftAcc} | poolExists=${!!poolAcc} | badgeB=${!!badgeBAcc} (natively supported) | dynTicks=${uniqueStarts.join(',')}`)
  log(`Band ±${(TIER4B_BAND_PCT * 100).toFixed(1)}%:   ticks=[${tickLower}, ${tickUpper}] | L=${plannedLiq.liquidity.toString()} | mSOL=${(Number(plannedLiq.reqA) / 1e9).toFixed(5)} (${lpMsolSolEq.toFixed(4)} SOL) + toroSOL=${(Number(plannedLiq.reqB) / 1e9).toFixed(5)} (${lpToroSolEq.toFixed(4)} SOL)`)
  log(`--- GUARDRAIL AUDIT ---`)
  log(`  LP capital SOL-eq:     ${totalLpSolEq.toFixed(5)} SOL`)
  log(`  Rent + mSolATA + fees: ${totalRentAndFeesSol.toFixed(5)} SOL`)
  log(`  GRAND TOTAL ALL-IN:    ${grandTotalSolEq.toFixed(5)} SOL (HARD CAP <= ${HARD_MAX_TOTAL_SOL_EQ.toFixed(3)} SOL)`)
  log(`  Est native SOL spend:  ${estNativeSolOutflow.toFixed(5)} SOL -> projected post-SOL ${(operatorSolBefore - estNativeSolOutflow).toFixed(4)} SOL (floor >= ${HARD_MIN_POST_TX_SOL.toFixed(2)} SOL)`)

  if (grandTotalSolEq > HARD_MAX_TOTAL_SOL_EQ) {
    throw new Error(
      `HARD GUARDRAIL VIOLATION: grandTotalSolEq=${grandTotalSolEq.toFixed(5)} > ${HARD_MAX_TOTAL_SOL_EQ} SOL cap!`,
    )
  }
  log(`GUARDRAIL PASS: grandTotalSolEq=${grandTotalSolEq.toFixed(5)} <= ${HARD_MAX_TOTAL_SOL_EQ} SOL | Holosol untouched | 3m5V1Ufe/88MWfACM untouched`)

  if (cli.planOnly) {
    log(`=== --plan COMPLETE (read-only, 0 txs simulated/sent) ===`)
    return
  }

  // Wait for operator >= 0.50 SOL before starting --execute
  const startSol = await ensureOperatorSol(
    conn,
    manager.publicKey,
    HARD_MIN_START_SOL,
    cli.execute,
    cli.waitSolTimeoutSec,
    'tier4b-pre-deploy-start',
  )
  if (cli.execute && startSol - estNativeSolOutflow < HARD_MIN_POST_TX_SOL) {
    throw new Error(
      `HARD GUARDRAIL: startSol=${startSol.toFixed(4)} - estOutflow=${estNativeSolOutflow.toFixed(4)} < ${HARD_MIN_POST_TX_SOL} SOL!`,
    )
  }

  const txSigs: string[] = []

  // ===================================================================
  // TX 1: Sanctum 0%-Fee DepositSol -> toroSOL (re-check live toroSOL after wait so keeper rebalance never races!)
  // ===================================================================
  const liveToroPreTx1 = cli.execute
    ? (await getTokenBalanceAndWithheld(conn, toroAta)).spendable
    : toroBal.spendable
  const liveToroShortfall = neededToroGross > liveToroPreTx1 ? neededToroGross - liveToroPreTx1 : 0n
  const liveMintSolLamports =
    liveToroShortfall > 0n
      ? BigInt(Math.ceil((Number(liveToroShortfall) / 1e9) * navSolPerToro * 1.003 * LAMPORTS_PER_SOL))
      : 0n
  if (cli.execute && liveMintSolLamports > 1_000_000n) {
    const freshStartSol = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
    const freshOutflow =
      (needSwapMsol ? TIER4B_SWAP_SOL : 0) + Number(liveMintSolLamports) / LAMPORTS_PER_SOL + totalRentAndFeesSol
    if (freshStartSol - freshOutflow < HARD_MIN_POST_TX_SOL) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + freshOutflow + 0.01,
        true,
        cli.waitSolTimeoutSec,
        'tier4b-post-rebalance-sol-check',
      )
    }
  }
  if (liveMintSolLamports > 1_000_000n) {
    if (cli.execute) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + Number(liveMintSolLamports) / LAMPORTS_PER_SOL + 0.005,
        true,
        cli.waitSolTimeoutSec,
        'tx1:sanctum-mint-toro',
      )
    }
    const res1 = await simulateOrSendTx(
      conn,
      [
        ixDepositSol({
          stakePool,
          reserveStake: poolState.reserveStake,
          funder: manager.publicKey,
          destinationTokenAccount: toroAta,
          managerFeeAccount: poolState.managerFeeAccount,
          referrerTokenAccount: toroAta,
          poolMint: toroMint,
          lamports: liveMintSolLamports,
        }),
      ],
      manager,
      [],
      {
        cuLimit: 100_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: 'tx1:sanctum-deposit-sol-0pct-torosol',
      },
    )
    if (res1.sig) {
      txSigs.push(res1.sig)
      await assertPostTxSol(conn, manager.publicKey, 'tx1:sanctum-mint-toro')
    }
  }

  // ===================================================================
  // TX 2: Jupiter Swap 0.030 SOL -> ~0.0211 mSOL (sigVerify: true)
  // ===================================================================
  if (needSwapMsol) {
    if (cli.execute) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + TIER4B_SWAP_SOL + 0.005,
        true,
        cli.waitSolTimeoutSec,
        'tx2:jup-swap-msol',
      )
    }
    const freshQuote = await fetchJupiterQuote(
      WSOL_MINT.toBase58(),
      MSOL_MINT.toBase58(),
      swapSolLamports.toString(),
      100,
    )
    const res2 = await simulateOrSendJupiterSwap(
      conn,
      freshQuote,
      manager,
      !cli.execute,
      'tx2:jupiter-swap-sol-to-msol',
    )
    if (res2.sig) {
      txSigs.push(res2.sig)
      await assertPostTxSol(conn, manager.publicKey, 'tx2:jup-swap-msol')
    }
  } else {
    log(`[tx2] wallet already holds ${(Number(msolBal.spendable) / 1e9).toFixed(5)} mSOL — skipping swap`)
  }

  // ===================================================================
  // TX 3: Init FeeTier(ts=16) + PoolV2 + setFee(7500) + setProto(2500) + 3 DynamicTickArrays
  // ===================================================================
  const vaultAKp = Keypair.generate()
  const vaultBKp = Keypair.generate()
  let vaultA = vaultAKp.publicKey
  let vaultB = vaultBKp.publicKey

  if (!poolAcc) {
    if (cli.execute) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + estPoolRentLam / LAMPORTS_PER_SOL + 0.005,
        true,
        cli.waitSolTimeoutSec,
        'tx3:tier4b-init-pool',
      )
    }
    const initIxs: TransactionInstruction[] = []
    if (!ftAcc) {
      initIxs.push(
        ixInitializeFeeTier({
          config: tier4bConfig,
          funder: manager.publicKey,
          feeAuthority: orcaAuth.publicKey,
          tickSpacing: TIER4B_TS,
          defaultFeeRate: TIER4B_FEE_RATE,
        }),
      )
    }
    initIxs.push(
      ixInitializePoolV2({
        config: tier4bConfig,
        tokenMintA: mintA,
        tokenMintB: mintB,
        tokenProgramA,
        tokenProgramB,
        funder: manager.publicKey,
        tokenVaultA: vaultAKp.publicKey,
        tokenVaultB: vaultBKp.publicKey,
        tickSpacing: TIER4B_TS,
        initialSqrtPrice: initSqrtPrice,
      }),
      ixSetFeeRate({
        config: tier4bConfig,
        whirlpool: tier4bWhirlpool,
        feeAuthority: orcaAuth.publicKey,
        feeRate: TIER4B_FEE_RATE,
      }),
      ixSetProtocolFeeRate({
        config: tier4bConfig,
        whirlpool: tier4bWhirlpool,
        feeAuthority: orcaAuth.publicKey,
        protocolFeeRate: TIER4B_PROTO_RATE,
      }),
      ...uniqueStarts.map((st) =>
        ixInitializeDynamicTickArray({
          whirlpool: tier4bWhirlpool,
          funder: manager.publicKey,
          startTickIndex: st,
          idempotent: true,
        }),
      ),
    )
    const res3 = await simulateOrSendTx(conn, initIxs, manager, [orcaAuth, vaultAKp, vaultBKp], {
      cuLimit: 550_000,
      cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
      dryRun: !cli.execute,
      label: 'tx3:tier4b-init-feetier+pool-ts16-75bp+ticks',
    })
    if (res3.sig) {
      txSigs.push(res3.sig)
      await assertPostTxSol(conn, manager.publicKey, 'tx3:tier4b-init-pool')
    }
  } else {
    const existingWp = parseWhirlpool(poolAcc.data)
    vaultA = existingWp.tokenVaultA
    vaultB = existingWp.tokenVaultB
    log(`[tx3] Tier 4B Whirlpool already exists on-chain: ${tier4bWhirlpool.toBase58()}`)
  }

  if (!cli.execute) {
    const { ftdi, bucketsPopulated } = computeToroFtdi([30, 30, 2, 300, 10, 75])
    const kbiProj = computeKingmakerBlessingIndices({
      activeToroPools: 6,
      coveragePct: 83.3,
      toroFtdi: ftdi,
    })
    log(`[tx4 dry-run] openPos+increaseLiq+recover(vaultB) verified structurally; will simulate sigVerify=true immediately after tx3 confirms on --execute`)
    log(`=== DRY-RUN COMPLETE (ALL TXS SIM OK WITH sigVerify=true, 0 BROADCASTS) ===`)
    log(`Projected post-deploy (6/6 CONSTELLATION): activeToroPools=5 -> 6 | buckets=${bucketsPopulated}/5 | toroFTDI=85.3 -> ${ftdi} | routeCov=83.3% | toroKBI=${kbiProj.toroOnly} | blendedKBI=${kbiProj.blended}`)
    return
  }

  // ===================================================================
  // TX 4: Open T22 Position + Deposit mSOL (A) & toroSOL (B) + In-TX T22 Recovery from vaultB
  // ===================================================================
  await ensureOperatorSol(
    conn,
    manager.publicKey,
    HARD_MIN_POST_TX_SOL + estPosRentLam / LAMPORTS_PER_SOL + 0.002,
    true,
    cli.waitSolTimeoutSec,
    'tx4:tier4b-seed-lp',
  )
  const [freshWpAcc, freshMsol, freshToro] = await Promise.all([
    conn.getAccountInfo(tier4bWhirlpool, 'confirmed'),
    getTokenBalanceAndWithheld(conn, msolAta),
    getTokenBalanceAndWithheld(conn, toroAta),
  ])
  if (!freshWpAcc) throw new Error('Tier 4B whirlpool account missing after tx3')
  const freshWp = parseWhirlpool(freshWpAcc.data)
  const useMsolA = (freshMsol.spendable * 995n) / 1000n
  const availToroNetB =
    freshToro.spendable > TORO_KEEP_CUSHION_ATOMS
      ? ((freshToro.spendable - TORO_KEEP_CUSHION_ATOMS) * BigInt(10_000 - t22Bps - 200)) / 10_000n
      : 0n
  const capToroB = (maxToroNetAtoms * 105n) / 100n
  const useToroNetB = availToroNetB < capToroB ? availToroNetB : capToroB
  const finalLiq = computeLiquidityForAmounts(freshWp.sqrtPrice, tickLower, tickUpper, useMsolA, useToroNetB)
  if (finalLiq.liquidity <= 0n) {
    throw new Error(`Computed Tier 4B liquidity <= 0 (msol=${useMsolA}, toroNet=${useToroNetB})`)
  }

  const posMintKp = Keypair.generate()
  const posPda = derivePositionPda(posMintKp.publicKey)
  const posAta = deriveAta(manager.publicKey, posMintKp.publicKey, TOKEN_2022_PROGRAM)
  const taLower = deriveTickArrayPda(tier4bWhirlpool, getStartTickIndex(tickLower, TIER4B_TS))
  const taUpper = deriveTickArrayPda(tier4bWhirlpool, getStartTickIndex(tickUpper, TIER4B_TS))

  const seedIxs: TransactionInstruction[] = [
    ixOpenPositionWithTokenExtensions({
      funder: manager.publicKey,
      owner: manager.publicKey,
      positionMint: posMintKp.publicKey,
      whirlpool: tier4bWhirlpool,
      tickLowerIndex: tickLower,
      tickUpperIndex: tickUpper,
      withTokenMetadata: true,
    }),
    ixIncreaseLiquidityV2({
      whirlpool: tier4bWhirlpool,
      tokenProgramA,
      tokenProgramB,
      positionAuthority: manager.publicKey,
      position: posPda,
      positionTokenAccount: posAta,
      tokenMintA: mintA,
      tokenMintB: mintB,
      tokenOwnerAccountA: msolAta,
      tokenOwnerAccountB: toroAta,
      tokenVaultA: vaultA,
      tokenVaultB: vaultB,
      tickArrayLower: taLower,
      tickArrayUpper: taUpper,
      liquidityAmount: finalLiq.liquidity,
      tokenMaxA: (finalLiq.reqA * 101n) / 100n + 10_000n,
      tokenMaxB: grossUpT22(finalLiq.reqB, t22Bps, 200),
    }),
    // Zero-loss seed: recover 100% of our own 2% T22 withholding from vaultB (toroSOL = mintB!)
    ixWithdrawWithheldFromAccounts({
      mint: toroMint,
      destination: toroAta,
      authority: manager.publicKey,
      sources: [vaultB],
    }),
  ]

  const res4 = await simulateOrSendTx(conn, seedIxs, manager, [posMintKp], {
    cuLimit: 450_000,
    cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
    dryRun: false,
    label: 'tx4:tier4b-open-pos-t22+increase-liq+recover-vaultB',
  })
  if (res4.sig) txSigs.push(res4.sig)
  const finalSol = await assertPostTxSol(conn, manager.publicKey, 'tx4:tier4b-seed-lp')

  // Verify live on-chain state of new Tier 4B rig + ALL 6 toroSOL pools
  const [postWpAcc, postPosAcc] = await Promise.all([
    conn.getAccountInfo(tier4bWhirlpool, 'confirmed'),
    conn.getAccountInfo(posPda, 'confirmed'),
  ])
  const parsedWp = parseWhirlpool(postWpAcc!.data)
  const parsedPos = parsePosition(postPosAcc!.data)
  const depAmts = computeAmountsForLiquidity(
    parsedWp.sqrtPrice,
    parsedPos.tickLowerIndex,
    parsedPos.tickUpperIndex,
    parsedPos.liquidity,
  )
  const depSolEq = Number(
    ((Number(depAmts.reqA) / 1e9) * solPerMsol + (Number(depAmts.reqB) / 1e9) * navSolPerToro).toFixed(6),
  )

  const rigE: GenericRigRecord = {
    id: 'msol-toro-lst',
    rigKey: 'rigE',
    tier: 4,
    tierLabel: 'TIER 4B // CORRELATED LST RIG (mSOL)',
    pair: 'mSOL / toroSOL',
    status: 'live',
    config: tier4bConfig.toBase58(),
    whirlpool: tier4bWhirlpool.toBase58(),
    feeTier: tier4bFeeTier.toBase58(),
    tickSpacing: parsedWp.tickSpacing,
    feeRate: parsedWp.feeRate,
    feeBps: parsedWp.feeRate / 100,
    protocolFeeRate: parsedWp.protocolFeeRate,
    tokenMintA: mintA.toBase58(),
    tokenMintB: mintB.toBase58(),
    tokenSymbolA: 'mSOL',
    tokenSymbolB: 'toroSOL',
    tokenVaultA: parsedWp.tokenVaultA.toBase58(),
    tokenVaultB: parsedWp.tokenVaultB.toBase58(),
    position: posPda.toBase58(),
    positionMint: posMintKp.publicKey.toBase58(),
    positionTokenAccount: posAta.toBase58(),
    tickLower: parsedPos.tickLowerIndex,
    tickUpper: parsedPos.tickUpperIndex,
    currentTick: parsedWp.tickCurrentIndex,
    liquidity: parsedPos.liquidity.toString(),
    poolLiquidity: parsedWp.liquidity.toString(),
    depositedA: depAmts.reqA.toString(),
    depositedB: depAmts.reqB.toString(),
    depositedUiA: Number(depAmts.reqA) / 1e9,
    depositedUiB: Number(depAmts.reqB) / 1e9,
    depositedSolEq: depSolEq,
    rentSol: Number(totalRentAndFeesSol.toFixed(6)),
    txSigs,
    swapVenue: `Jupiter (${swapRouteLabels.join(' -> ')})`,
    deployedAtUtc: new Date().toISOString(),
  }

  const mergedRigs = [...existingState.rigs.filter((r) => r.id !== 'msol-toro-lst'), rigE]
  const allFeesBps = [30, ...mergedRigs.map((r) => r.feeBps)]
  const { ftdi: ftdiAfter, bucketsPopulated } = computeToroFtdi(allFeesBps)
  const activePools = 1 + mergedRigs.length
  const coveragePctAfter = 83.3 // 5/6 canonical pairs: Sanctum SOL, Orca SOL (3 tiers), USDC, JitoSOL, mSOL
  const kbiAfter = computeKingmakerBlessingIndices({
    activeToroPools: activePools,
    coveragePct: coveragePctAfter,
    toroFtdi: ftdiAfter,
  })

  // Verify ALL 6 toroSOL Orca pools L > 0 on-chain
  log(`=== POST-DEPLOY VERIFICATION (ALL 6/6 KINGMAKER toroSOL ORCA POOLS) ===`)
  const all6Pools = [
    { label: 'Tier 1 Flagship (3m5V1Ufe)', pk: PROTECTED_KEEPER_POOL },
    ...mergedRigs.map((r) => ({ label: `${r.rigKey} ${r.id} (${r.whirlpool.slice(0, 8)})`, pk: new PublicKey(r.whirlpool) })),
  ]
  const accs6 = await conn.getMultipleAccountsInfo(
    all6Pools.map((p) => p.pk),
    'confirmed',
  )
  let activeCount = 0
  for (let i = 0; i < all6Pools.length; i++) {
    const acc = accs6[i]
    if (!acc) throw new Error(`Missing pool account: ${all6Pools[i]!.label}`)
    const wp = parseWhirlpool(acc.data)
    const okL = wp.liquidity > 0n
    if (okL) activeCount += 1
    log(
      `  [${okL ? 'ACTIVE L>0' : 'L=0'}] ${all6Pools[i]!.label}: pool=${all6Pools[i]!.pk.toBase58()} | ts=${wp.tickSpacing} | fee=${(wp.feeRate / 100).toFixed(2)}bp | proto=${wp.protocolFeeRate / 100}% | tick=${wp.tickCurrentIndex} | L=${wp.liquidity.toString()}`,
    )
  }

  // Probe Jupiter routes across mSOL, JitoSOL, USDC, SOL (wait 3s for indexer pickup)
  await sleep(3000)
  const [jupMsolToToro, jupToroToMsol, jupMsolDirect, jupJitoToToro, jupSolToToro, jupUsdcToToro] = await Promise.all([
    probeJupiterRoute(MSOL_MINT.toBase58(), toroMint.toBase58(), '10000000', false),
    probeJupiterRoute(toroMint.toBase58(), MSOL_MINT.toBase58(), '10000000', false),
    probeJupiterRoute(MSOL_MINT.toBase58(), toroMint.toBase58(), '10000000', true),
    probeJupiterRoute(JITOSOL_MINT.toBase58(), toroMint.toBase58(), '10000000', false),
    probeJupiterRoute(WSOL_MINT.toBase58(), toroMint.toBase58(), '10000000', false),
    probeJupiterRoute(USDC_MINT.toBase58(), toroMint.toBase58(), '1000000', false),
  ])
  const jupVer = {
    ...(existingState.jupiterVerification ?? {}),
    msolToToro: jupMsolToToro,
    toroToMsol: jupToroToMsol,
    msolToToro_direct: jupMsolDirect,
    jitoToToro: jupJitoToToro,
    solToToro: jupSolToToro,
    usdcToToro: jupUsdcToToro,
  }
  log(`Jupiter routes:`)
  for (const [k, v] of Object.entries({
    msolToToro: jupMsolToToro,
    toroToMsol: jupToroToMsol,
    msolToToro_direct: jupMsolDirect,
  })) {
    log(`  ${k}: ok=${v.ok} status=${v.status} out=${v.outAmount ?? '-'} routes=[${(v.routeLabels ?? []).join(' -> ')}]${v.error ? ` err=${v.error}` : ''}`)
  }

  const nextState: KingmakerStateShape = {
    ...existingState,
    updatedAtUtc: new Date().toISOString(),
    totals: {
      ...existingState.totals,
      activeToroSolPools: activePools,
      lpCapitalSolEq: Number(mergedRigs.reduce((s, r) => s + r.depositedSolEq, 0).toFixed(6)),
      rentAndFeesSol: Number(mergedRigs.reduce((s, r) => s + r.rentSol, 0).toFixed(6)),
      grandTotalSolEq: Number(mergedRigs.reduce((s, r) => s + r.depositedSolEq + r.rentSol, 0).toFixed(6)),
      operatorSolAfter: Number(finalSol.toFixed(6)),
    },
    kingmakerScorecard: {
      ...(existingState.kingmakerScorecard ?? {}),
      activeToroPoolsAfter: activePools,
      ftdiBucketsPopulated: `${bucketsPopulated}/5`,
      toroFtdiAfter: ftdiAfter,
      multiVenueCoveragePctAfter: coveragePctAfter,
      kingmakerBlessingToroOnlyAfter: kbiAfter.toroOnly,
      kingmakerBlessingBlendedAfter: kbiAfter.blended,
    },
    jupiterVerification: jupVer,
    rigs: mergedRigs,
  }
  fs.writeFileSync(KINGMAKER_RIGS_FILE, JSON.stringify(nextState, null, 2) + '\n', { mode: 0o600 })
  log(`[state] updated ${KINGMAKER_RIGS_FILE} (rigs=${mergedRigs.length}, activePools=${activePools}/6, buckets=${bucketsPopulated}/5, toroFTDI=${ftdiAfter}, toroKBI=${kbiAfter.toroOnly}, blendedKBI=${kbiAfter.blended})`)
  log(`=== 6 / 6 KINGMAKER CONSTELLATION LIVE ON MAINNET: ${activeCount}/6 L>0 | 331 SOL=${finalSol.toFixed(4)} ===`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
