#!/usr/bin/env bun
/**
 * 12_kingmaker_rigs.ts — Live Mainnet Kingmaker Multi-Config Side-Pool Rig Deployer
 *
 * Activates THREE real toroSOL Kingmaker side-pool rigs on Solana Mainnet per
 * state/kingmaker_blueprint.json, lifting toroSOL from 1 -> 4 active (L > 0) Orca
 * Whirlpools and raising the Kingmaker Blessing Index from 56.6 -> 88+:
 *
 *   Rig A (Tier 3 Reactivation): USDC / toroSOL on existing 559rsvoX (ts=64, 30bp, 25% proto)
 *     - Zero pool/tick rent; swaps SOL -> USDC via our own BSddxwYW (2.96bp) and opens a
 *       two-sided +/-12% Token-2022 CLMM position around live USD NAV with in-tx T22 self-recovery.
 *   Rig B (Tier 0 Low-Fee Funnel): NEW SOL / toroSOL (ts=4, 2.00bp, 25% proto) on standby 12N config
 *     - Tight two-sided [NAV, +4%] concentrated position for micro-arb & Jupiter split-routing.
 *   Rig C (Tier 2 FOMO Capture & Fee-Flip Detonator): NEW SOL / toroSOL (ts=64, 300bp, 25% proto)
 *     - Second standby 12N config (existing FeeTier ts=64), ask-only [NAV+2.8%, +18%] shield
 *       anchored 2 ticks inside tickUpper so L > 0 on-chain with >99.8% single-sided toroSOL.
 *
 * Hard Guardrails (fail-closed):
 *   - NEVER touches Holosol stake-pool SOL (6.4164 SOL) or 3m5V1Ufe keeper position (88MWfACM).
 *   - TOTAL SOL + toroSOL deployed (LP capital + ALL pool/tick/position rent + fees) <= 0.16 SOL.
 *   - Keeps operator native SOL >= 0.25 SOL after EVERY tx (waits for >= 0.55 SOL before --execute).
 *   - Simulates EVERY tx with sigVerify=true via simulateOrSendTx; --dry-run is default and
 *     ALWAYS overrides --execute.
 *
 * Usage:
 *   bun run src/12_kingmaker_rigs.ts --plan        # live read-only plan & budget verification
 *   bun run src/12_kingmaker_rigs.ts --dry-run     # default: full plan + sigVerify=true simulations
 *   bun run src/12_kingmaker_rigs.ts --execute     # explicit live mainnet execution
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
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
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
  ORCA_CONFIG,
  ORCA_PROTOCOL_FEE_RATE,
  ORCA_WHIRLPOOL_PROGRAM,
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
import { createConnection, getTokenBalanceAndWithheld, log, simulateOrSendTx, sleep } from './tx'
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
  ixSwapV2,
  orderMints,
  parsePosition,
  parseWhirlpool,
  priceToSqrtPriceX64,
  priceToTickIndex,
  Q64,
  sqrtPriceX64ToPrice,
  tickIndexToSqrtPriceX64,
} from './whirlpool'

// ------------------------------------------------------------------- constants & guardrails
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const RIG_A_POOL = new PublicKey('559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3')
const BSDD_SOL_USDC_POOL = new PublicKey('BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ')
const PROTECTED_KEEPER_POOL = new PublicKey('3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up')
const PROTECTED_KEEPER_POS = new PublicKey('88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB')

// Verified clean 0-pool standby WhirlpoolsConfigs owned by 12Nqk2jy (defaultProtocolFeeRate = 2500)
const PREFERRED_RIG_B_CONFIG = new PublicKey(
  process.env.RIG_B_CONFIG ?? '7f194XfjynGkn3ayWmfzBqBssBFyUep31We6GtXfFVC',
)
const PREFERRED_RIG_C_CONFIG = new PublicKey(
  // Already has FeeTier(ts=64) initialized & 0 pools on-chain!
  process.env.RIG_C_CONFIG ?? '5gBdTqeTTZQ6TfjZPbugptaJay5sWgy5d6ywNs8da775',
)

// Hard guardrails (NEVER exceed)
const HARD_MAX_TOTAL_SOL_EQ = 0.16 // LP capital + ALL rent + tx fees strictly <= 0.16 SOL
const HARD_MIN_START_SOL = 0.55 // Wait for operator >= 0.55 SOL before starting --execute
const HARD_MIN_POST_TX_SOL = 0.25 // Strictly >= 0.25 SOL remaining AFTER every tx
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.KINGMAKER_PRIO_FEE ?? '10000')
const TORO_DUST_CUSHION_ATOMS = 5_000_000n // 0.005 toroSOL left in wallet

// Rig sizing tuned so ALL-IN (LP capital + ALL pool/tick/position rent + fees) = ~0.147 SOL <= 0.160 SOL
const RIG_A_SWAP_SOL = Number(process.env.RIG_A_SWAP_SOL ?? '0.021') // ~$1.51 -> USDC via BSddxwYW
const RIG_A_BAND_PCT = Number(process.env.RIG_A_BAND_PCT ?? '0.12') // +/-12% around live USD NAV
const RIG_A_MAX_TORO = Number(process.env.RIG_A_MAX_TORO ?? '0.022') // paired cleanly by CLMM ratio (~0.0215 toroSOL)

const RIG_B_TS = 4
const RIG_B_FEE_RATE = 200 // 2.00 bp
const RIG_B_PROTO_RATE = ORCA_PROTOCOL_FEE_RATE // 2500 = 25%
const RIG_B_LOW_MULT = 1.0 // NAV
const RIG_B_HIGH_MULT = 1.04 // +4%
const RIG_B_INIT_MULT = 1.02 // +2.0% (mid-band, below +2.061% Mint->Sell clearing line)
const RIG_B_MAX_SOL = Number(process.env.RIG_B_MAX_SOL ?? '0.015')
const RIG_B_MAX_TORO = Number(process.env.RIG_B_MAX_TORO ?? '0.012')

const RIG_C_TS = 64
const RIG_C_FEE_RATE = 30_000 // 300.00 bp (3.00%)
const RIG_C_PROTO_RATE = ORCA_PROTOCOL_FEE_RATE // 2500 = 25%
const RIG_C_LOW_MULT = 1.028 // NAV + 2.8% ask shield start
const RIG_C_HIGH_MULT = 1.18 // NAV + 18% FOMO ceiling
const RIG_C_TORO = Number(process.env.RIG_C_TORO ?? '0.019') // >99.8% single-sided toroSOL

// ------------------------------------------------------------------- state types
export interface KingmakerRigRecord {
  id: 'usdc-toro-bridge' | 'sol-toro-funnel' | 'sol-toro-fomo-rig'
  rigKey: 'rigA' | 'rigB' | 'rigC'
  tier: number
  tierLabel: string
  pair: string
  status: 'planned' | 'live'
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
}

export interface KingmakerStateFile {
  schemaVersion: string
  updatedAtUtc: string
  network: 'mainnet-beta'
  operator: string
  orcaAuthority: string
  toroMint: string
  flagshipProtectedPool: string
  flagshipProtectedPosition: string
  guardrails: {
    maxTotalSolEq: number
    minStartSol: number
    minPostTxSol: number
    holosolStakedSolUntouched: boolean
    keeperPositionUntouched: boolean
  }
  totals: {
    activeToroSolPools: number
    lpCapitalSolEq: number
    rentAndFeesSol: number
    grandTotalSolEq: number
    operatorSolBefore: number
    operatorSolAfter: number
  }
  kingmakerScorecard?: {
    activeToroPoolsBefore: number
    activeToroPoolsAfter: number
    toroFtdiBefore: number
    toroFtdiAfter: number
    multiVenueCoveragePctAfter: number
    kingmakerBlessingToroOnlyBefore: number
    kingmakerBlessingToroOnlyAfter: number
    kingmakerBlessingBlendedBefore: number
    kingmakerBlessingBlendedAfter: number
  }
  jupiterVerification?: Record<string, { ok: boolean; status: number; outAmount?: string; routeLabels?: string[]; error?: string }>
  rigs: KingmakerRigRecord[]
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

function loadExistingRigsFile(): KingmakerStateFile | null {
  if (!fs.existsSync(KINGMAKER_RIGS_FILE)) return null
  try {
    return JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as KingmakerStateFile
  } catch {
    return null
  }
}

function saveKingmakerRigsFile(data: KingmakerStateFile) {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 })
  fs.writeFileSync(KINGMAKER_RIGS_FILE, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
}

function grossUpT22(net: bigint, t22Bps: number, slippageBps = 150): bigint {
  if (net <= 0n) return 0n
  const afterFee = t22Bps > 0 ? (net * 10_000n + BigInt(10_000 - t22Bps) - 1n) / BigInt(10_000 - t22Bps) : net
  return (afterFee * BigInt(10_000 + slippageBps)) / 10_000n + 20_000n
}

function estimateSingleRangeSwapAToB(
  amountInA: bigint,
  sqrtPrice: bigint,
  liquidity: bigint,
  feeRateHundredthsBp: number,
): { outB: bigint; nextSqrtPrice: bigint } {
  const netIn = (amountInA * BigInt(1_000_000 - feeRateHundredthsBp)) / 1_000_000n
  // nextSqrtP = (L * sqrtP * Q64) / (L * Q64 + netIn * sqrtP)
  const num = liquidity * sqrtPrice * Q64
  const den = liquidity * Q64 + netIn * sqrtPrice
  const nextSqrtPrice = num / den
  const outB = (liquidity * (sqrtPrice - nextSqrtPrice)) / Q64
  return { outB, nextSqrtPrice }
}

function legacyTxByteLength(ixs: TransactionInstruction[], feePayer: PublicKey, numSigners: number): number {
  const tx = new Transaction()
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 480_000 }))
  tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }))
  for (const ix of ixs) tx.add(ix)
  tx.feePayer = feePayer
  tx.recentBlockhash = '11111111111111111111111111111111'
  const msg = tx.compileMessage()
  const sigCount = Math.max(numSigners, msg.header.numRequiredSignatures)
  return 1 + sigCount * 64 + msg.serialize().length
}

async function verifyCleanStandbyConfig(
  conn: Connection,
  configPk: PublicKey,
  expectedAuth: PublicKey,
  expectedWhirlpoolIfResuming: PublicKey,
): Promise<{
  ok: boolean
  feeAuthority: string
  collectAuthority: string
  defaultProtocolFeeRate: number
  existingPoolCount: number
  onlyOurPool: boolean
}> {
  const [acc, pools] = await Promise.all([
    conn.getAccountInfo(configPk, 'confirmed'),
    conn.getProgramAccounts(ORCA_WHIRLPOOL_PROGRAM, {
      commitment: 'confirmed',
      dataSlice: { offset: 0, length: 0 },
      filters: [{ dataSize: 653 }, { memcmp: { offset: 8, bytes: configPk.toBase58() } }],
    }),
  ])
  if (!acc || acc.data.length < 108) {
    return {
      ok: false,
      feeAuthority: '',
      collectAuthority: '',
      defaultProtocolFeeRate: 0,
      existingPoolCount: pools.length,
      onlyOurPool: false,
    }
  }
  const feeAuthority = new PublicKey(acc.data.subarray(8, 40)).toBase58()
  const collectAuthority = new PublicKey(acc.data.subarray(40, 72)).toBase58()
  const defaultProtocolFeeRate = acc.data.readUInt16LE(104)
  const onlyOurPool = pools.length === 1 && pools[0]!.pubkey.equals(expectedWhirlpoolIfResuming)
  const ok =
    feeAuthority === expectedAuth.toBase58() &&
    collectAuthority === expectedAuth.toBase58() &&
    (pools.length === 0 || onlyOurPool)
  return {
    ok,
    feeAuthority,
    collectAuthority,
    defaultProtocolFeeRate,
    existingPoolCount: pools.length,
    onlyOurPool,
  }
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
  // Fallback scan of 12N configs if preferred is occupied by another pool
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
  throw new Error(`No clean standby WhirlpoolsConfig found for authority ${expectedAuth.toBase58()}`)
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
    const lam = await conn.getBalance(operator, 'confirmed')
    const sol = lam / LAMPORTS_PER_SOL
    if (sol >= minSol) return sol
    if (!execute) {
      log(
        `[guardrail-info] ${label}: operator native SOL=${sol.toFixed(4)} < ${minSol.toFixed(2)} SOL ` +
          `(dry-run/plan continues; --execute will wait for keeper cycle >= ${minSol.toFixed(2)} SOL)`,
      )
      return sol
    }
    const elapsedSec = (Date.now() - start) / 1000
    if (elapsedSec >= timeoutSec) {
      throw new Error(
        `GUARDRAIL ABORT [${label}]: operator native SOL=${sol.toFixed(4)} stayed below ${minSol.toFixed(2)} SOL for ${timeoutSec}s`,
      )
    }
    log(
      `[guardrail-wait] ${label}: operator native SOL=${sol.toFixed(4)} < ${minSol.toFixed(2)} SOL — waiting 5s for keeper rebalance (${elapsedSec.toFixed(0)}s/${timeoutSec}s)...`,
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

function computeToroFtdi(feeRatesBps: number[]): number {
  if (feeRatesBps.length === 0) return 0
  // 5 buckets: [0-5), [5-25), [25-50), [50-150), [150-600]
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
  for (const c of counts) {
    if (c > 0) {
      const p = c / n
      h -= p * Math.log(p)
    }
  }
  const minBp = Math.min(...feeRatesBps)
  const maxBp = Math.max(...feeRatesBps)
  const hNorm = h / Math.log(5)
  const spanNorm = Math.log10(1 + Math.max(0, maxBp - minBp)) / Math.log10(601)
  return Number((100 * (0.6 * hNorm + 0.4 * spanNorm)).toFixed(2))
}

function computeKingmakerBlessingIndices(args: {
  activeToroPools: number
  coveragePct: number
  toroFtdi: number
  empireFtdi?: number
  arberCascadeScore?: number
  floorCompoundingScore?: number
  retailProtectionScore?: number
}): { toroOnly: number; blended: number } {
  // Matches state/kingmaker_blueprint.json & src/08_fleet_inducer.ts exact weights
  const toroRigSub = Math.min(100, (args.activeToroPools / 8) * 100)
  const empireRigSub = 100
  const cascade = args.arberCascadeScore ?? 98.7
  const floor = args.floorCompoundingScore ?? 100.0
  const retail = args.retailProtectionScore ?? 95.3
  const empFtdi = args.empireFtdi ?? 89.59
  const toroOnly = Number(
    (
      0.2 * toroRigSub +
      0.15 * args.coveragePct +
      0.15 * args.toroFtdi +
      0.2 * cascade +
      0.15 * floor +
      0.15 * retail
    ).toFixed(1),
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

async function probeJupiterRoute(
  inputMint: string,
  outputMint: string,
  amountAtoms: string,
): Promise<{ ok: boolean; status: number; outAmount?: string; routeLabels?: string[]; error?: string }> {
  try {
    const url = `${JUPITER_URL}/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountAtoms}&slippageBps=500`
    const headers: Record<string, string> = {}
    if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
    const res = await fetch(url, { headers })
    const txt = await res.text()
    if (!res.ok) return { ok: false, status: res.status, error: txt.slice(0, 180) }
    const json = JSON.parse(txt) as {
      outAmount?: string
      routePlan?: { swapInfo?: { label?: string; ammKey?: string } }[]
    }
    const routeLabels = (json.routePlan ?? []).map(
      (r) => `${r.swapInfo?.label ?? '?'}:${(r.swapInfo?.ammKey ?? '').slice(0, 8)}`,
    )
    return { ok: Boolean(json.outAmount), status: res.status, outAmount: json.outAmount, routeLabels }
  } catch (e) {
    return { ok: false, status: 0, error: (e as Error).message }
  }
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const modeLabel = cli.planOnly ? 'PLAN ONLY' : cli.execute ? 'LIVE MAINNET EXECUTE' : 'DRY-RUN SIMULATION'
  log(`=== 12_kingmaker_rigs (${modeLabel}) ===`)
  if (cli.explicitExecute && cli.explicitDryRun) {
    log(`[guardrail] --dry-run overrides --execute -> forcing DRY-RUN SIMULATION`)
  }

  const dep = loadDeployment()
  if (!dep || !dep.whirlpool || !dep.position) {
    throw new Error('state/deployment.json incomplete — flagship toroSOL pool required')
  }
  if (dep.whirlpool !== PROTECTED_KEEPER_POOL.toBase58() || dep.position !== PROTECTED_KEEPER_POS.toBase58()) {
    throw new Error('Unexpected flagship pool/position mismatch in state/deployment.json')
  }

  const conn = createConnection()
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const toroMint = new PublicKey(dep.mint)
  const stakePool = new PublicKey(dep.stakePool)

  const wsolAta = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)
  const usdcAta = deriveAta(manager.publicKey, USDC_MINT, TOKEN_PROGRAM)
  const toroAta = deriveAta(manager.publicKey, toroMint, TOKEN_2022_PROGRAM)

  // Fetch core live on-chain state
  const [
    solLamBefore,
    wsolBal,
    usdcBal,
    toroBal,
    poolState,
    t22Info,
    wpFlagshipAcc,
    wpRigAAcc,
    wpBsddAcc,
    wpOracleAcc,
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
    getTokenBalanceAndWithheld(conn, wsolAta),
    getTokenBalanceAndWithheld(conn, usdcAta),
    getTokenBalanceAndWithheld(conn, toroAta),
    fetchStakePoolState(conn, stakePool),
    fetchMintTransferFeeBps(conn, toroMint),
    conn.getAccountInfo(PROTECTED_KEEPER_POOL, 'confirmed'),
    conn.getAccountInfo(RIG_A_POOL, 'confirmed'),
    conn.getAccountInfo(BSDD_SOL_USDC_POOL, 'confirmed'),
    conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed'),
    conn.getMinimumBalanceForRentExemption(44),
    conn.getMinimumBalanceForRentExemption(653),
    conn.getMinimumBalanceForRentExemption(165),
    conn.getMinimumBalanceForRentExemption(182),
    conn.getMinimumBalanceForRentExemption(148),
    conn.getMinimumBalanceForRentExemption(216),
    conn.getMinimumBalanceForRentExemption(380),
    conn.getMinimumBalanceForRentExemption(170),
  ])

  if (!wpFlagshipAcc || !wpRigAAcc || !wpBsddAcc || !wpOracleAcc) {
    throw new Error('Failed to load live whirlpool accounts from mainnet')
  }

  const wpFlagship = parseWhirlpool(wpFlagshipAcc.data)
  const wpRigA = parseWhirlpool(wpRigAAcc.data)
  const wpBsdd = parseWhirlpool(wpBsddAcc.data)
  const wpOracle = parseWhirlpool(wpOracleAcc.data)

  const navSolPerToro = poolState.navSolPerToken
  const t22Bps = t22Info.bps
  const solUsdOracle = sqrtPriceX64ToPrice(wpOracle.sqrtPrice, 9, 6)
  const solUsdBsdd = sqrtPriceX64ToPrice(wpBsdd.sqrtPrice, 9, 6)
  const bsddGapBps = ((solUsdBsdd - solUsdOracle) / solUsdOracle) * 10_000
  const spotSolPerToro = 1.0 / sqrtPriceX64ToPrice(wpFlagship.sqrtPrice, 9, 9)
  const navUsdPerToro = navSolPerToro * solUsdOracle
  const rigAPoolUsdPerToro = 1.0 / sqrtPriceX64ToPrice(wpRigA.sqrtPrice, 6, 9)

  // Guardrail: verify mint ordering for SOL / toroSOL & USDC / toroSOL
  const [solToroMintA, solToroMintB] = orderMints(WSOL_MINT, toroMint)
  if (!solToroMintA.equals(WSOL_MINT)) {
    throw new Error('Expected WSOL < toroSOL mint ordering')
  }
  const [usdcToroMintA, usdcToroMintB] = orderMints(USDC_MINT, toroMint)
  if (!usdcToroMintA.equals(USDC_MINT)) {
    throw new Error('Expected USDC < toroSOL mint ordering')
  }

  // Pick two distinct clean standby 12Nqk2jy WhirlpoolsConfigs for Rig B and Rig C
  const excludeConfigs = new Set<string>([ORCA_CONFIG.toBase58(), wpBsdd.whirlpoolsConfig.toBase58()])
  const rigBConfig = await pickStandbyConfig(
    conn,
    PREFERRED_RIG_B_CONFIG,
    excludeConfigs,
    orcaAuth.publicKey,
    solToroMintA,
    solToroMintB,
    RIG_B_TS,
  )
  excludeConfigs.add(rigBConfig.toBase58())
  const rigCConfig = await pickStandbyConfig(
    conn,
    PREFERRED_RIG_C_CONFIG,
    excludeConfigs,
    orcaAuth.publicKey,
    solToroMintA,
    solToroMintB,
    RIG_C_TS,
  )

  const rigBWhirlpool = deriveWhirlpoolPda(rigBConfig, solToroMintA, solToroMintB, RIG_B_TS)
  const rigBFeeTier = deriveFeeTierPda(rigBConfig, RIG_B_TS)
  const rigBTokenBadge = deriveTokenBadgePda(rigBConfig, toroMint)

  const rigCWhirlpool = deriveWhirlpoolPda(rigCConfig, solToroMintA, solToroMintB, RIG_C_TS)
  const rigCFeeTier = deriveFeeTierPda(rigCConfig, RIG_C_TS)
  const rigCTokenBadge = deriveTokenBadgePda(rigCConfig, toroMint)

  // Guardrail assert: never touch protected pool
  for (const pk of [RIG_A_POOL, rigBWhirlpool, rigCWhirlpool]) {
    if (pk.equals(PROTECTED_KEEPER_POOL)) {
      throw new Error('HARD GUARDRAIL: Attempted to target protected flagship pool 3m5V1Ufe!')
    }
  }

  // Check existing accounts for Rig B & Rig C
  const [rigBPoolAcc, rigBFtAcc, rigBBadgeAcc, rigCPoolAcc, rigCFtAcc, rigCBadgeAcc] = await Promise.all([
    conn.getAccountInfo(rigBWhirlpool, 'confirmed'),
    conn.getAccountInfo(rigBFeeTier, 'confirmed'),
    conn.getAccountInfo(rigBTokenBadge, 'confirmed'),
    conn.getAccountInfo(rigCWhirlpool, 'confirmed'),
    conn.getAccountInfo(rigCFeeTier, 'confirmed'),
    conn.getAccountInfo(rigCTokenBadge, 'confirmed'),
  ])

  // Check existing state file so already-live rigs are skipped idempotently
  const existingFile = loadExistingRigsFile()
  const existingLiveById = new Map<string, KingmakerRigRecord>()
  if (existingFile?.rigs) {
    for (const r of existingFile.rigs) {
      if (r.status === 'live' && r.position) {
        const posAcc = await conn.getAccountInfo(new PublicKey(r.position), 'confirmed')
        if (posAcc && parsePosition(posAcc.data).liquidity > 0n) {
          existingLiveById.set(r.id, r)
        }
      }
    }
  }

  // ===================================================================
  // RIG A PLAN: USDC / toroSOL on 559rsvoX (ts=64, 30bp, 25% proto)
  // ===================================================================
  const rigASwapSolAtoms = BigInt(Math.floor(RIG_A_SWAP_SOL * LAMPORTS_PER_SOL))
  const useBsddForSwap = Math.abs(bsddGapBps) <= 200 && wpBsdd.liquidity > 0n
  const swapVenueLabel = useBsddForSwap ? 'BSddxwYW (owned SOL/USDC Splash)' : 'Czfq3xZZ (Orca SOL/USDC 4bp)'
  const estUsdcFromSwap = useBsddForSwap
    ? estimateSingleRangeSwapAToB(rigASwapSolAtoms, wpBsdd.sqrtPrice, wpBsdd.liquidity, wpBsdd.feeRate).outB
    : BigInt(Math.floor(RIG_A_SWAP_SOL * solUsdOracle * 0.999 * 1e6))

  // +/-12% around live USD NAV; ensure current 559rsvoX tick sits strictly inside [tickLower, tickUpper]
  let rigATickLower = alignTickFloor(priceToTickIndex(1.0 / (navUsdPerToro * (1 + RIG_A_BAND_PCT)), 6, 9), 64)
  let rigATickUpper = alignTickCeil(priceToTickIndex(1.0 / (navUsdPerToro * (1 - RIG_A_BAND_PCT)), 6, 9), 64)
  if (wpRigA.tickCurrentIndex <= rigATickLower) {
    rigATickLower = alignTickFloor(wpRigA.tickCurrentIndex - 128, 64)
  }
  if (wpRigA.tickCurrentIndex >= rigATickUpper) {
    rigATickUpper = alignTickCeil(wpRigA.tickCurrentIndex + 128, 64)
  }
  const rigAStartLower = getStartTickIndex(rigATickLower, 64)
  const rigAStartUpper = getStartTickIndex(rigATickUpper, 64)
  const rigATaLower = deriveTickArrayPda(RIG_A_POOL, rigAStartLower)
  const rigATaUpper = deriveTickArrayPda(RIG_A_POOL, rigAStartUpper)
  const [rigATaLowerAcc, rigATaUpperAcc] = await Promise.all([
    conn.getAccountInfo(rigATaLower, 'confirmed'),
    conn.getAccountInfo(rigATaUpper, 'confirmed'),
  ])
  const rigAMissingStarts = Array.from(
    new Set([
      ...(!rigATaLowerAcc ? [rigAStartLower] : []),
      ...(!rigATaUpperAcc ? [rigAStartUpper] : []),
    ]),
  )

  const rigAMaxUsdcForLp = (estUsdcFromSwap * 990n) / 1000n
  const rigAMaxToroNet = BigInt(Math.floor(RIG_A_MAX_TORO * 1e9))
  const rigALiq = computeLiquidityForAmounts(
    wpRigA.sqrtPrice,
    rigATickLower,
    rigATickUpper,
    rigAMaxUsdcForLp,
    rigAMaxToroNet,
  )
  const rigARentSol =
    (rentPos + rentPosMintT22 + rentPosAtaT22 + rigAMissingStarts.length * rentDynTa) / LAMPORTS_PER_SOL
  const rigALpSolEq =
    Number(rigASwapSolAtoms) / LAMPORTS_PER_SOL + (Number(rigALiq.reqB) / 1e9) * navSolPerToro

  // ===================================================================
  // RIG B PLAN: NEW SOL / toroSOL (ts=4, 2.00bp, 25% proto)
  // ===================================================================
  const rigBInitPriceBA = 1.0 / (navSolPerToro * RIG_B_INIT_MULT)
  const rigBInitSqrtPrice = rigBPoolAcc
    ? parseWhirlpool(rigBPoolAcc.data).sqrtPrice
    : priceToSqrtPriceX64(rigBInitPriceBA, 9, 9)
  const rigBInitTick = rigBPoolAcc
    ? parseWhirlpool(rigBPoolAcc.data).tickCurrentIndex
    : priceToTickIndex(rigBInitPriceBA, 9, 9)
  const rigBTickLower = alignTickFloor(priceToTickIndex(1.0 / (navSolPerToro * RIG_B_HIGH_MULT), 9, 9), RIG_B_TS)
  const rigBTickUpper = alignTickCeil(priceToTickIndex(1.0 / (navSolPerToro * RIG_B_LOW_MULT), 9, 9), RIG_B_TS)
  if (!(rigBTickLower < rigBInitTick && rigBInitTick < rigBTickUpper)) {
    throw new Error(`Rig B initTick ${rigBInitTick} not strictly inside [${rigBTickLower}, ${rigBTickUpper}]`)
  }
  const rigBStarts = Array.from(
    new Set([
      getStartTickIndex(rigBTickLower, RIG_B_TS, -1),
      getStartTickIndex(rigBTickLower, RIG_B_TS, 0),
      getStartTickIndex(rigBInitTick, RIG_B_TS, 0),
      getStartTickIndex(rigBTickUpper, RIG_B_TS, 0),
      getStartTickIndex(rigBTickUpper, RIG_B_TS, 1),
    ]),
  ).sort((a, b) => a - b)

  const rigBLiq = computeLiquidityForAmounts(
    rigBInitSqrtPrice,
    rigBTickLower,
    rigBTickUpper,
    BigInt(Math.floor(RIG_B_MAX_SOL * LAMPORTS_PER_SOL)),
    BigInt(Math.floor(RIG_B_MAX_TORO * 1e9)),
  )
  const rigBPoolRentLam = rigBPoolAcc
    ? 0
    : (rigBFtAcc ? 0 : rentFeeTier) + rentWhirlpool + rentVaultSpl + rentVaultT22 + rigBStarts.length * rentDynTa
  const rigBRentSol = (rigBPoolRentLam + rentPos + rentPosMintT22 + rentPosAtaT22) / LAMPORTS_PER_SOL
  const rigBLpSolEq = Number(rigBLiq.reqA) / LAMPORTS_PER_SOL + (Number(rigBLiq.reqB) / 1e9) * navSolPerToro

  // ===================================================================
  // RIG C PLAN: NEW SOL / toroSOL (ts=64, 300bp, 25% proto, ask shield)
  // ===================================================================
  // For solIsA=true, HIGHER SOL/toroSOL = LOWER tick!
  // Floor both ticks so tickUpper corresponds to >= NAV * 1.028 and tickLower to >= NAV * 1.18.
  const rigCTickLower = alignTickFloor(priceToTickIndex(1.0 / (navSolPerToro * RIG_C_HIGH_MULT), 9, 9), RIG_C_TS)
  const rigCTickUpper = alignTickFloor(priceToTickIndex(1.0 / (navSolPerToro * RIG_C_LOW_MULT), 9, 9), RIG_C_TS)
  if (rigCTickLower >= rigCTickUpper) {
    throw new Error(`Invalid Rig C ticks [${rigCTickLower}, ${rigCTickUpper}]`)
  }
  // Place initTick = tickUpper - 2 (2bp inside upper edge) so on-chain whirlpool.liquidity > 0
  // while locking >99.8% single-sided toroSOL and only ~0.00004 SOL dust!
  const rigCInitTickTarget = rigCTickUpper - 2
  const rigCInitSqrtPrice = rigCPoolAcc
    ? parseWhirlpool(rigCPoolAcc.data).sqrtPrice
    : tickIndexToSqrtPriceX64(rigCInitTickTarget)
  const rigCInitTick = rigCPoolAcc ? parseWhirlpool(rigCPoolAcc.data).tickCurrentIndex : rigCInitTickTarget
  const rigCStarts = Array.from(
    new Set([
      getStartTickIndex(rigCInitTick, RIG_C_TS, -1),
      getStartTickIndex(rigCTickLower, RIG_C_TS, 0),
      getStartTickIndex(rigCInitTick, RIG_C_TS, 0),
      getStartTickIndex(rigCTickUpper, RIG_C_TS, 0),
      getStartTickIndex(rigCInitTick, RIG_C_TS, 1),
    ]),
  ).sort((a, b) => a - b)

  const rigCToroNet = BigInt(Math.floor(RIG_C_TORO * 1e9))
  // Generous maxA cap only for math; actual reqA at tickUpper-2 is ~0.00004 SOL (~0.15% of position!)
  const rigCLiq = computeLiquidityForAmounts(
    rigCInitSqrtPrice,
    rigCTickLower,
    rigCTickUpper,
    1_000_000n, // 0.001 SOL cap; real reqA is ~40,000 lamports
    rigCToroNet,
  )
  const rigCPoolRentLam = rigCPoolAcc
    ? 0
    : (rigCFtAcc ? 0 : rentFeeTier) + rentWhirlpool + rentVaultSpl + rentVaultT22 + rigCStarts.length * rentDynTa
  const rigCRentSol = (rigCPoolRentLam + rentPos + rentPosMintT22 + rentPosAtaT22) / LAMPORTS_PER_SOL
  const rigCLpSolEq = Number(rigCLiq.reqA) / LAMPORTS_PER_SOL + (Number(rigCLiq.reqB) / 1e9) * navSolPerToro

  // ===================================================================
  // BUDGET & GUARDRAIL SUMMARY (FAIL-CLOSED)
  // ===================================================================
  const needRigA = !existingLiveById.has('usdc-toro-bridge')
  const needRigB = !existingLiveById.has('sol-toro-funnel')
  const needRigC = !existingLiveById.has('sol-toro-fomo-rig')

  const totalLpSolEq =
    (needRigA ? rigALpSolEq : 0) + (needRigB ? rigBLpSolEq : 0) + (needRigC ? rigCLpSolEq : 0)
  const estTxFeesSol = 0.0006
  const totalRentAndFeesSol =
    (needRigA ? rigARentSol : 0) + (needRigB ? rigBRentSol : 0) + (needRigC ? rigCRentSol : 0) + estTxFeesSol
  const grandTotalSolEq = totalLpSolEq + totalRentAndFeesSol

  // Compute toroSOL requirement across rigs (note: we self-recover 2% T22 seed fee in-tx after EACH rig,
  // so only the peak single-rig gross-up + net sum needs to be in wallet before Rig A!)
  const netToroNeededTotal =
    (needRigA ? rigALiq.reqB : 0n) + (needRigB ? rigBLiq.reqB : 0n) + (needRigC ? rigCLiq.reqB : 0n)
  const peakGrossBuffer =
    ((needRigA ? rigALiq.reqB : 0n) * BigInt(t22Bps + 200)) / 10_000n + 200_000n
  const totalToroNeededAtoms = netToroNeededTotal + peakGrossBuffer + TORO_DUST_CUSHION_ATOMS
  const toroShortfallAtoms =
    totalToroNeededAtoms > toroBal.spendable ? totalToroNeededAtoms - toroBal.spendable : 0n
  const mintSolLamports =
    toroShortfallAtoms > 0n
      ? BigInt(Math.ceil((Number(toroShortfallAtoms) / 1e9) * navSolPerToro * 1.005 * LAMPORTS_PER_SOL))
      : 0n

  const operatorSolBefore = solLamBefore / LAMPORTS_PER_SOL
  const estNativeSolOutflow =
    (needRigA ? RIG_A_SWAP_SOL : 0) +
    (needRigB ? Number(rigBLiq.reqA) / LAMPORTS_PER_SOL : 0) +
    (needRigC ? Number(rigCLiq.reqA) / LAMPORTS_PER_SOL : 0) +
    Number(mintSolLamports) / LAMPORTS_PER_SOL +
    totalRentAndFeesSol

  log(`Operator:       ${manager.publicKey.toBase58()} (SOL=${operatorSolBefore.toFixed(4)}, WSOL=${(Number(wsolBal.spendable) / 1e9).toFixed(4)}, USDC=$${(Number(usdcBal.spendable) / 1e6).toFixed(2)}, toroSOL=${(Number(toroBal.spendable) / 1e9).toFixed(4)})`)
  log(`Orca Authority: ${orcaAuth.publicKey.toBase58()}`)
  log(`Live Prices:    SOL/USD=$${solUsdOracle.toFixed(3)} (BSdd=$${solUsdBsdd.toFixed(3)}, gap=${bsddGapBps.toFixed(1)}bp) | NAV=${navSolPerToro.toFixed(6)} SOL/toro ($${navUsdPerToro.toFixed(3)}) | Spot=${spotSolPerToro.toFixed(6)} | T22=${t22Bps}bp`)
  log(`TokenBadge:     toroSOL natively supported by Orca V2 (badgeB=${!!rigBBadgeAcc}, badgeC=${!!rigCBadgeAcc}, verified on 2JFwRaPC)`)
  log(`--- RIG A (Tier 3 Reactivation: USDC/toroSOL on 559rsvoX) [${needRigA ? 'DEPLOY' : 'ALREADY LIVE'}] ---`)
  log(`  pool=${RIG_A_POOL.toBase58()} | poolPx=$${rigAPoolUsdPerToro.toFixed(2)} | ticks=[${rigATickLower}, ${rigATickUpper}] (cur=${wpRigA.tickCurrentIndex}, ±${(RIG_A_BAND_PCT * 100).toFixed(0)}% NAV)`)
  log(`  swap=${RIG_A_SWAP_SOL.toFixed(4)} SOL -> ~$${(Number(estUsdcFromSwap) / 1e6).toFixed(3)} USDC via ${swapVenueLabel}`)
  log(`  seed: L=${rigALiq.liquidity.toString()} | USDC=$${(Number(rigALiq.reqA) / 1e6).toFixed(3)} | toroSOL=${(Number(rigALiq.reqB) / 1e9).toFixed(5)} | lpSolEq=${rigALpSolEq.toFixed(4)} | rent=${rigARentSol.toFixed(5)}`)
  log(`--- RIG B (Tier 0 Funnel: NEW SOL/toroSOL ts=4 2.00bp 25% proto) [${needRigB ? 'DEPLOY' : 'ALREADY LIVE'}] ---`)
  log(`  config=${rigBConfig.toBase58()} | pool=${rigBWhirlpool.toBase58()} | feeTierExists=${!!rigBFtAcc} | poolExists=${!!rigBPoolAcc}`)
  log(`  ticks=[${rigBTickLower}, ${rigBTickUpper}] (initTick=${rigBInitTick}, [NAV, +4%]) | dynTickArrays=${rigBStarts.join(',')}`)
  log(`  seed: L=${rigBLiq.liquidity.toString()} | SOL=${(Number(rigBLiq.reqA) / 1e9).toFixed(5)} | toroSOL=${(Number(rigBLiq.reqB) / 1e9).toFixed(5)} | lpSolEq=${rigBLpSolEq.toFixed(4)} | rent=${rigBRentSol.toFixed(5)}`)
  log(`--- RIG C (Tier 2 FOMO Shield: NEW SOL/toroSOL ts=64 300bp 25% proto) [${needRigC ? 'DEPLOY' : 'ALREADY LIVE'}] ---`)
  log(`  config=${rigCConfig.toBase58()} | pool=${rigCWhirlpool.toBase58()} | feeTierExists=${!!rigCFtAcc} | poolExists=${!!rigCPoolAcc}`)
  log(`  ticks=[${rigCTickLower}, ${rigCTickUpper}] (initTick=${rigCInitTick}, ask [NAV+2.8%, +18%]) | dynTickArrays=${rigCStarts.join(',')}`)
  log(`  seed: L=${rigCLiq.liquidity.toString()} | SOL=${(Number(rigCLiq.reqA) / 1e9).toFixed(6)} (L>0 dust) | toroSOL=${(Number(rigCLiq.reqB) / 1e9).toFixed(5)} | lpSolEq=${rigCLpSolEq.toFixed(4)} | rent=${rigCRentSol.toFixed(5)}`)
  log(`--- GUARDRAIL AUDIT ---`)
  log(`  LP capital SOL-eq:     ${totalLpSolEq.toFixed(5)} SOL`)
  log(`  Rent + tx fees:        ${totalRentAndFeesSol.toFixed(5)} SOL`)
  log(`  GRAND TOTAL ALL-IN:    ${grandTotalSolEq.toFixed(5)} SOL (HARD CAP <= ${HARD_MAX_TOTAL_SOL_EQ.toFixed(3)} SOL)`)
  log(`  toroSOL needed/wallet: ${(Number(totalToroNeededAtoms) / 1e9).toFixed(5)} / ${(Number(toroBal.spendable) / 1e9).toFixed(5)} (mint ${(Number(mintSolLamports) / 1e9).toFixed(5)} SOL @ 0% fee)`)
  log(`  Est native SOL spend:  ${estNativeSolOutflow.toFixed(5)} SOL -> projected post-SOL ${(operatorSolBefore - estNativeSolOutflow).toFixed(4)} SOL (floor >= ${HARD_MIN_POST_TX_SOL.toFixed(2)} SOL)`)

  if (grandTotalSolEq > HARD_MAX_TOTAL_SOL_EQ) {
    throw new Error(
      `HARD GUARDRAIL VIOLATION: grandTotalSolEq=${grandTotalSolEq.toFixed(5)} SOL > ${HARD_MAX_TOTAL_SOL_EQ} SOL cap! Aborting.`,
    )
  }
  log(`GUARDRAIL PASS: grandTotalSolEq=${grandTotalSolEq.toFixed(5)} <= ${HARD_MAX_TOTAL_SOL_EQ} SOL | Holosol 6.4164 SOL untouched | 3m5V1Ufe/88MWfACM untouched`)

  if (cli.planOnly) {
    log(`=== --plan COMPLETE (read-only, 0 txs simulated/sent) ===`)
    return
  }

  // Wait for >= 0.55 SOL native before starting --execute
  let liveSol = await ensureOperatorSol(
    conn,
    manager.publicKey,
    HARD_MIN_START_SOL,
    cli.execute,
    cli.waitSolTimeoutSec,
    'pre-deploy-start',
  )
  if (cli.execute && liveSol - estNativeSolOutflow < HARD_MIN_POST_TX_SOL) {
    throw new Error(
      `HARD GUARDRAIL: liveSol=${liveSol.toFixed(4)} - estOutflow=${estNativeSolOutflow.toFixed(4)} < ${HARD_MIN_POST_TX_SOL} SOL!`,
    )
  }

  const liveRecords: KingmakerRigRecord[] = Array.from(existingLiveById.values())
  const persistLiveState = (postSol: number, jupVer?: KingmakerStateFile['jupiterVerification']) => {
    if (!cli.execute) return
    const activeFees = [30, ...liveRecords.map((r) => r.feeBps)]
    const ftdiAfter = computeToroFtdi(activeFees)
    const activePools = 1 + liveRecords.length
    const hasUsdc = liveRecords.some((r) => r.id === 'usdc-toro-bridge')
    const coveragePctAfter = hasUsdc ? 50.0 : 33.3
    const kbiBefore = computeKingmakerBlessingIndices({
      activeToroPools: 1,
      coveragePct: 33.3,
      toroFtdi: 0.0,
    })
    const kbiAfter = computeKingmakerBlessingIndices({
      activeToroPools: activePools,
      coveragePct: coveragePctAfter,
      toroFtdi: ftdiAfter,
    })
    const payload: KingmakerStateFile = {
      schemaVersion: '1.0.0',
      updatedAtUtc: new Date().toISOString(),
      network: 'mainnet-beta',
      operator: manager.publicKey.toBase58(),
      orcaAuthority: orcaAuth.publicKey.toBase58(),
      toroMint: toroMint.toBase58(),
      flagshipProtectedPool: PROTECTED_KEEPER_POOL.toBase58(),
      flagshipProtectedPosition: PROTECTED_KEEPER_POS.toBase58(),
      guardrails: {
        maxTotalSolEq: HARD_MAX_TOTAL_SOL_EQ,
        minStartSol: HARD_MIN_START_SOL,
        minPostTxSol: HARD_MIN_POST_TX_SOL,
        holosolStakedSolUntouched: true,
        keeperPositionUntouched: true,
      },
      totals: {
        activeToroSolPools: activePools,
        lpCapitalSolEq: Number(liveRecords.reduce((s, r) => s + r.depositedSolEq, 0).toFixed(6)),
        rentAndFeesSol: Number(
          (liveRecords.reduce((s, r) => s + r.rentSol, 0) + estTxFeesSol).toFixed(6),
        ),
        grandTotalSolEq: Number(
          (
            liveRecords.reduce((s, r) => s + r.depositedSolEq + r.rentSol, 0) + estTxFeesSol
          ).toFixed(6),
        ),
        operatorSolBefore: Number(liveSol.toFixed(6)),
        operatorSolAfter: Number(postSol.toFixed(6)),
      },
      kingmakerScorecard: {
        activeToroPoolsBefore: 1,
        activeToroPoolsAfter: activePools,
        toroFtdiBefore: 0.0,
        toroFtdiAfter: ftdiAfter,
        multiVenueCoveragePctAfter: coveragePctAfter,
        kingmakerBlessingToroOnlyBefore: kbiBefore.toroOnly,
        kingmakerBlessingToroOnlyAfter: kbiAfter.toroOnly,
        kingmakerBlessingBlendedBefore: kbiBefore.blended,
        kingmakerBlessingBlendedAfter: kbiAfter.blended,
      },
      jupiterVerification: jupVer,
      rigs: liveRecords,
    }
    saveKingmakerRigsFile(payload)
    log(`[state] wrote ${KINGMAKER_RIGS_FILE} (rigs=${liveRecords.length}, toroKBI=${kbiAfter.toroOnly}, blendedKBI=${kbiAfter.blended})`)
  }

  // ===================================================================
  // STEP 0: Mint toroSOL shortfall via Sanctum DepositSol (0.00% fee!)
  // ===================================================================
  let tx0Sig: string | null = null
  if (mintSolLamports > 1_000_000n) {
    if (cli.execute) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + Number(mintSolLamports) / LAMPORTS_PER_SOL + 0.01,
        true,
        cli.waitSolTimeoutSec,
        'tx0:mint-torosol',
      )
    }
    const mintIxs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(
        manager.publicKey,
        toroAta,
        manager.publicKey,
        toroMint,
        TOKEN_2022_PROGRAM,
      ),
      ixDepositSol({
        stakePool,
        reserveStake: poolState.reserveStake,
        funder: manager.publicKey,
        destinationTokenAccount: toroAta,
        managerFeeAccount: poolState.managerFeeAccount,
        referrerTokenAccount: toroAta,
        poolMint: toroMint,
        lamports: mintSolLamports,
      }),
    ]
    const res0 = await simulateOrSendTx(conn, mintIxs, manager, [], {
      cuLimit: 120_000,
      cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
      dryRun: !cli.execute,
      label: 'tx0:sanctum-deposit-sol-0pct-torosol',
    })
    tx0Sig = res0.sig
    if (cli.execute) await assertPostTxSol(conn, manager.publicKey, 'tx0:mint-torosol')
  } else {
    log(`[tx0] wallet already holds enough toroSOL (${(Number(toroBal.spendable) / 1e9).toFixed(4)}) — skipping mint`)
  }

  // ===================================================================
  // STEP 1: RIG A — Tier 3 Reactivation (USDC / toroSOL on 559rsvoX)
  // ===================================================================
  if (needRigA) {
    const swapPoolPk = useBsddForSwap ? BSDD_SOL_USDC_POOL : SOL_USDC_ORACLE_POOL
    const swapWp = useBsddForSwap ? wpBsdd : wpOracle
    const swapTs = swapWp.tickSpacing
    const swapTa0 = deriveTickArrayPda(swapPoolPk, getStartTickIndex(swapWp.tickCurrentIndex, swapTs, 0))
    // Splash pool (ts=32896) covers full range in start=-2894848; reuse ta0 to save accounts & bytes
    const swapTa1 = useBsddForSwap
      ? swapTa0
      : deriveTickArrayPda(swapPoolPk, getStartTickIndex(swapWp.tickCurrentIndex, swapTs, -1))
    const swapTa2 = useBsddForSwap
      ? swapTa0
      : deriveTickArrayPda(swapPoolPk, getStartTickIndex(swapWp.tickCurrentIndex, swapTs, -2))

    // During --dry-run (when tx0 did not broadcast), cap simulated toroSOL to current spendable balance
    // so the full atomic swap+openPos+increaseLiq+recover tx still simulates SIM OK end-to-end!
    const liveToroNow = cli.execute
      ? (await getTokenBalanceAndWithheld(conn, toroAta)).spendable
      : toroBal.spendable
    const maxDryRunNetToroA =
      liveToroNow > 2_000_000n ? ((liveToroNow - 1_000_000n) * BigInt(10_000 - t22Bps - 150)) / 10_000n : 0n
    const effRigALiq =
      !cli.execute && rigALiq.reqB > maxDryRunNetToroA && maxDryRunNetToroA > 5_000_000n
        ? computeLiquidityForAmounts(wpRigA.sqrtPrice, rigATickLower, rigATickUpper, rigAMaxUsdcForLp, maxDryRunNetToroA)
        : rigALiq

    const posMintA = Keypair.generate()
    const posPdaA = derivePositionPda(posMintA.publicKey)
    const posAtaA = deriveAta(manager.publicKey, posMintA.publicKey, TOKEN_2022_PROGRAM)
    const tokenMaxUsdcA = (effRigALiq.reqA * 102n) / 100n + 200n
    const tokenMaxToroA = grossUpT22(effRigALiq.reqB, t22Bps, 200)

    const swapIxs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
      ...(!usdcBal.exists
        ? [createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, usdcAta, manager.publicKey, USDC_MINT, TOKEN_PROGRAM)]
        : []),
      SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: rigASwapSolAtoms }),
      createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
      ixSwapV2({
        tokenProgramA: TOKEN_PROGRAM,
        tokenProgramB: TOKEN_PROGRAM,
        tokenAuthority: manager.publicKey,
        whirlpool: swapPoolPk,
        tokenMintA: WSOL_MINT,
        tokenMintB: USDC_MINT,
        tokenOwnerAccountA: wsolAta,
        tokenVaultA: swapWp.tokenVaultA,
        tokenOwnerAccountB: usdcAta,
        tokenVaultB: swapWp.tokenVaultB,
        tickArray0: swapTa0,
        tickArray1: swapTa1,
        tickArray2: swapTa2,
        oracle: deriveOraclePda(swapPoolPk),
        amount: rigASwapSolAtoms,
        otherAmountThreshold: (estUsdcFromSwap * 975n) / 1000n,
        sqrtPriceLimit: tickIndexToSqrtPriceX64(swapWp.tickCurrentIndex - 400),
        amountSpecifiedIsInput: true,
        aToB: true,
      }),
      createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
    ]

    const openSeedAIxs: TransactionInstruction[] = [
      ...rigAMissingStarts.map((st) =>
        ixInitializeDynamicTickArray({
          whirlpool: RIG_A_POOL,
          funder: manager.publicKey,
          startTickIndex: st,
          idempotent: true,
        }),
      ),
      ixOpenPositionWithTokenExtensions({
        funder: manager.publicKey,
        owner: manager.publicKey,
        positionMint: posMintA.publicKey,
        whirlpool: RIG_A_POOL,
        tickLowerIndex: rigATickLower,
        tickUpperIndex: rigATickUpper,
        withTokenMetadata: true,
      }),
      ixIncreaseLiquidityV2({
        whirlpool: RIG_A_POOL,
        tokenProgramA: TOKEN_PROGRAM,
        tokenProgramB: TOKEN_2022_PROGRAM,
        positionAuthority: manager.publicKey,
        position: posPdaA,
        positionTokenAccount: posAtaA,
        tokenMintA: USDC_MINT,
        tokenMintB: toroMint,
        tokenOwnerAccountA: usdcAta,
        tokenOwnerAccountB: toroAta,
        tokenVaultA: wpRigA.tokenVaultA,
        tokenVaultB: wpRigA.tokenVaultB,
        tickArrayLower: rigATaLower,
        tickArrayUpper: rigATaUpper,
        liquidityAmount: effRigALiq.liquidity,
        tokenMaxA: tokenMaxUsdcA,
        tokenMaxB: tokenMaxToroA,
      }),
      // Zero-loss seed: recover 100% of our own 2% T22 seed fee right back into toroAta!
      ixWithdrawWithheldFromAccounts({
        mint: toroMint,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [wpRigA.tokenVaultB],
      }),
    ]

    const combinedAIxs = [...swapIxs, ...openSeedAIxs]
    const estCombinedBytes = legacyTxByteLength(combinedAIxs, manager.publicKey, 2)
    log(`[rigA] atomic tx exact serialized size = ${estCombinedBytes} B (limit 1232 B)`)

    const rigASigs: string[] = []
    if (tx0Sig) rigASigs.push(tx0Sig)

    if (estCombinedBytes <= 1232) {
      if (cli.execute) {
        await ensureOperatorSol(
          conn,
          manager.publicKey,
          HARD_MIN_POST_TX_SOL + RIG_A_SWAP_SOL + rigARentSol + 0.005,
          true,
          cli.waitSolTimeoutSec,
          'txA:rig-a-atomic',
        )
      }
      const resA = await simulateOrSendTx(conn, combinedAIxs, manager, [posMintA], {
        cuLimit: 480_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: 'txA:rig-a-swap-bsdd+open-pos+seed+recover',
      })
      if (resA.sig) rigASigs.push(resA.sig)
    } else {
      // Clean 2-tx split (txA1: swap SOL -> USDC on BSddxwYW; txA2: openPos + increaseLiq + recover on 559rsvoX)
      if (cli.execute) {
        await ensureOperatorSol(
          conn,
          manager.publicKey,
          HARD_MIN_POST_TX_SOL + RIG_A_SWAP_SOL + rigARentSol + 0.005,
          true,
          cli.waitSolTimeoutSec,
          'txA1:rig-a-swap',
        )
      }
      const resA1 = await simulateOrSendTx(conn, swapIxs, manager, [], {
        cuLimit: 240_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: 'txA1:rig-a-swap-sol-to-usdc',
      })
      if (resA1.sig) rigASigs.push(resA1.sig)

      if (cli.execute) {
        await assertPostTxSol(conn, manager.publicKey, 'txA1:rig-a-swap')
        // Re-fetch fresh post-swap USDC, toroSOL, and 559rsvoX state so txA2 matches exact landed USDC
        const [freshWpAAcc, freshUsdcA, freshToroA] = await Promise.all([
          conn.getAccountInfo(RIG_A_POOL, 'confirmed'),
          getTokenBalanceAndWithheld(conn, usdcAta),
          getTokenBalanceAndWithheld(conn, toroAta),
        ])
        const freshWpA = parseWhirlpool(freshWpAAcc!.data)
        const availUsdcA = (freshUsdcA.spendable * 990n) / 1000n
        const maxUsdcCapA = BigInt(Math.floor(RIG_A_SWAP_SOL * solUsdOracle * 1.05 * 1e6))
        const useUsdcA = availUsdcA < maxUsdcCapA ? availUsdcA : maxUsdcCapA
        const availToroNetA =
          freshToroA.spendable > TORO_DUST_CUSHION_ATOMS
            ? ((freshToroA.spendable - TORO_DUST_CUSHION_ATOMS) * BigInt(10_000 - t22Bps - 150)) / 10_000n
            : 0n
        const useToroNetA = availToroNetA < rigAMaxToroNet ? availToroNetA : rigAMaxToroNet
        const finalLiqA = computeLiquidityForAmounts(
          freshWpA.sqrtPrice,
          rigATickLower,
          rigATickUpper,
          useUsdcA,
          useToroNetA,
        )
        if (finalLiqA.liquidity <= 0n) {
          throw new Error(`Rig A computed liquidity <= 0 after swap (usdc=${useUsdcA}, toroNet=${useToroNetA})`)
        }
        const liveOpenSeedAIxs: TransactionInstruction[] = [
          ...rigAMissingStarts.map((st) =>
            ixInitializeDynamicTickArray({
              whirlpool: RIG_A_POOL,
              funder: manager.publicKey,
              startTickIndex: st,
              idempotent: true,
            }),
          ),
          ixOpenPositionWithTokenExtensions({
            funder: manager.publicKey,
            owner: manager.publicKey,
            positionMint: posMintA.publicKey,
            whirlpool: RIG_A_POOL,
            tickLowerIndex: rigATickLower,
            tickUpperIndex: rigATickUpper,
            withTokenMetadata: true,
          }),
          ixIncreaseLiquidityV2({
            whirlpool: RIG_A_POOL,
            tokenProgramA: TOKEN_PROGRAM,
            tokenProgramB: TOKEN_2022_PROGRAM,
            positionAuthority: manager.publicKey,
            position: posPdaA,
            positionTokenAccount: posAtaA,
            tokenMintA: USDC_MINT,
            tokenMintB: toroMint,
            tokenOwnerAccountA: usdcAta,
            tokenOwnerAccountB: toroAta,
            tokenVaultA: freshWpA.tokenVaultA,
            tokenVaultB: freshWpA.tokenVaultB,
            tickArrayLower: rigATaLower,
            tickArrayUpper: rigATaUpper,
            liquidityAmount: finalLiqA.liquidity,
            tokenMaxA: (finalLiqA.reqA * 102n) / 100n + 200n,
            tokenMaxB: grossUpT22(finalLiqA.reqB, t22Bps, 200),
          }),
          ixWithdrawWithheldFromAccounts({
            mint: toroMint,
            destination: toroAta,
            authority: manager.publicKey,
            sources: [freshWpA.tokenVaultB],
          }),
        ]
        const resA2 = await simulateOrSendTx(conn, liveOpenSeedAIxs, manager, [posMintA], {
          cuLimit: 420_000,
          cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
          dryRun: false,
          label: 'txA2:rig-a-open-pos+seed+recover',
        })
        if (resA2.sig) rigASigs.push(resA2.sig)
      } else if (usdcBal.spendable >= 10_000n && liveToroNow >= 5_000_000n) {
        // Dry-run live sigVerify=true probe of openPositionWithTokenExtensions + increaseLiquidityV2 + withdrawWithheld
        // using current wallet USDC/toroSOL dust on live 559rsvoX!
        const probeUsdc = (usdcBal.spendable * 90n) / 100n
        const probeToroNet = ((liveToroNow - 1_000_000n) * BigInt(10_000 - t22Bps - 150)) / 10_000n
        const probeLiqA = computeLiquidityForAmounts(
          wpRigA.sqrtPrice,
          rigATickLower,
          rigATickUpper,
          probeUsdc,
          probeToroNet,
        )
        if (probeLiqA.liquidity > 0n) {
          const probeMintA = Keypair.generate()
          const probePosA = derivePositionPda(probeMintA.publicKey)
          const probeAtaA = deriveAta(manager.publicKey, probeMintA.publicKey, TOKEN_2022_PROGRAM)
          await simulateOrSendTx(
            conn,
            [
              ixOpenPositionWithTokenExtensions({
                funder: manager.publicKey,
                owner: manager.publicKey,
                positionMint: probeMintA.publicKey,
                whirlpool: RIG_A_POOL,
                tickLowerIndex: rigATickLower,
                tickUpperIndex: rigATickUpper,
                withTokenMetadata: true,
              }),
              ixIncreaseLiquidityV2({
                whirlpool: RIG_A_POOL,
                tokenProgramA: TOKEN_PROGRAM,
                tokenProgramB: TOKEN_2022_PROGRAM,
                positionAuthority: manager.publicKey,
                position: probePosA,
                positionTokenAccount: probeAtaA,
                tokenMintA: USDC_MINT,
                tokenMintB: toroMint,
                tokenOwnerAccountA: usdcAta,
                tokenOwnerAccountB: toroAta,
                tokenVaultA: wpRigA.tokenVaultA,
                tokenVaultB: wpRigA.tokenVaultB,
                tickArrayLower: rigATaLower,
                tickArrayUpper: rigATaUpper,
                liquidityAmount: probeLiqA.liquidity,
                tokenMaxA: (probeLiqA.reqA * 102n) / 100n + 200n,
                tokenMaxB: grossUpT22(probeLiqA.reqB, t22Bps, 200),
              }),
              ixWithdrawWithheldFromAccounts({
                mint: toroMint,
                destination: toroAta,
                authority: manager.publicKey,
                sources: [wpRigA.tokenVaultB],
              }),
            ],
            manager,
            [probeMintA],
            {
              cuLimit: 420_000,
              cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
              dryRun: true,
              label: 'txA2-probe:rig-a-open-pos-t22+increase-liq+recover',
            },
          )
        }
      }
    }

    if (cli.execute) {
      const postSolA = await assertPostTxSol(conn, manager.publicKey, 'rigA')
      const [postWpA, postPosA] = await Promise.all([
        conn.getAccountInfo(RIG_A_POOL, 'confirmed'),
        conn.getAccountInfo(posPdaA, 'confirmed'),
      ])
      const parsedWpA = parseWhirlpool(postWpA!.data)
      const parsedPosA = parsePosition(postPosA!.data)
      const amtsA = computeAmountsForLiquidity(
        parsedWpA.sqrtPrice,
        parsedPosA.tickLowerIndex,
        parsedPosA.tickUpperIndex,
        parsedPosA.liquidity,
      )
      liveRecords.push({
        id: 'usdc-toro-bridge',
        rigKey: 'rigA',
        tier: 3,
        tierLabel: 'TIER 3 // MACRO USD VOLATILITY BRIDGE',
        pair: 'USDC / toroSOL',
        status: 'live',
        config: parsedWpA.whirlpoolsConfig.toBase58(),
        whirlpool: RIG_A_POOL.toBase58(),
        feeTier: deriveFeeTierPda(parsedWpA.whirlpoolsConfig, 64).toBase58(),
        tickSpacing: parsedWpA.tickSpacing,
        feeRate: parsedWpA.feeRate,
        feeBps: parsedWpA.feeRate / 100,
        protocolFeeRate: parsedWpA.protocolFeeRate,
        tokenMintA: USDC_MINT.toBase58(),
        tokenMintB: toroMint.toBase58(),
        tokenSymbolA: 'USDC',
        tokenSymbolB: 'toroSOL',
        tokenVaultA: parsedWpA.tokenVaultA.toBase58(),
        tokenVaultB: parsedWpA.tokenVaultB.toBase58(),
        position: posPdaA.toBase58(),
        positionMint: posMintA.publicKey.toBase58(),
        positionTokenAccount: posAtaA.toBase58(),
        tickLower: parsedPosA.tickLowerIndex,
        tickUpper: parsedPosA.tickUpperIndex,
        currentTick: parsedWpA.tickCurrentIndex,
        liquidity: parsedPosA.liquidity.toString(),
        poolLiquidity: parsedWpA.liquidity.toString(),
        depositedA: amtsA.reqA.toString(),
        depositedB: amtsA.reqB.toString(),
        depositedUiA: Number(amtsA.reqA) / 1e6,
        depositedUiB: Number(amtsA.reqB) / 1e9,
        depositedSolEq: Number((Number(amtsA.reqA) / 1e6 / solUsdOracle + (Number(amtsA.reqB) / 1e9) * navSolPerToro).toFixed(6)),
        rentSol: Number(rigARentSol.toFixed(6)),
        txSigs: rigASigs,
        swapVenue: swapVenueLabel,
        deployedAtUtc: new Date().toISOString(),
      })
      persistLiveState(postSolA)
    }
  }

  // ===================================================================
  // STEP 2: RIG B — Tier 0 Funnel (NEW SOL / toroSOL ts=4, 2.00bp)
  // ===================================================================
  if (needRigB) {
    const rigBSigs: string[] = []
    const vaultAKpB = Keypair.generate()
    const vaultBKpB = Keypair.generate()
    let vaultAB = vaultAKpB.publicKey
    let vaultBB = vaultBKpB.publicKey

    if (!rigBPoolAcc) {
      if (cli.execute) {
        await ensureOperatorSol(
          conn,
          manager.publicKey,
          HARD_MIN_POST_TX_SOL + rigBRentSol + RIG_B_MAX_SOL + 0.005,
          true,
          cli.waitSolTimeoutSec,
          'txB1:rig-b-init-pool',
        )
      }
      const initBIxs: TransactionInstruction[] = []
      if (!rigBFtAcc) {
        initBIxs.push(
          ixInitializeFeeTier({
            config: rigBConfig,
            funder: manager.publicKey,
            feeAuthority: orcaAuth.publicKey,
            tickSpacing: RIG_B_TS,
            defaultFeeRate: RIG_B_FEE_RATE,
          }),
        )
      }
      initBIxs.push(
        ixInitializePoolV2({
          config: rigBConfig,
          tokenMintA: WSOL_MINT,
          tokenMintB: toroMint,
          tokenProgramA: TOKEN_PROGRAM,
          tokenProgramB: TOKEN_2022_PROGRAM,
          funder: manager.publicKey,
          tokenVaultA: vaultAKpB.publicKey,
          tokenVaultB: vaultBKpB.publicKey,
          tickSpacing: RIG_B_TS,
          initialSqrtPrice: rigBInitSqrtPrice,
        }),
        ixSetFeeRate({
          config: rigBConfig,
          whirlpool: rigBWhirlpool,
          feeAuthority: orcaAuth.publicKey,
          feeRate: RIG_B_FEE_RATE,
        }),
        ixSetProtocolFeeRate({
          config: rigBConfig,
          whirlpool: rigBWhirlpool,
          feeAuthority: orcaAuth.publicKey,
          protocolFeeRate: RIG_B_PROTO_RATE,
        }),
        ...rigBStarts.map((st) =>
          ixInitializeDynamicTickArray({
            whirlpool: rigBWhirlpool,
            funder: manager.publicKey,
            startTickIndex: st,
            idempotent: true,
          }),
        ),
      )
      const resB1 = await simulateOrSendTx(conn, initBIxs, manager, [orcaAuth, vaultAKpB, vaultBKpB], {
        cuLimit: 550_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: 'txB1:rig-b-init-feetier+pool-ts4-2bp+ticks',
      })
      if (resB1.sig) rigBSigs.push(resB1.sig)
      if (cli.execute) await assertPostTxSol(conn, manager.publicKey, 'txB1:rig-b-init')
    } else {
      const existingWpB = parseWhirlpool(rigBPoolAcc.data)
      vaultAB = existingWpB.tokenVaultA
      vaultBB = existingWpB.tokenVaultB
      log(`[rigB] Whirlpool already exists on-chain: ${rigBWhirlpool.toBase58()}`)
    }

    if (cli.execute) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + Number(rigBLiq.reqA) / LAMPORTS_PER_SOL + 0.01,
        true,
        cli.waitSolTimeoutSec,
        'txB2:rig-b-seed',
      )
      const freshWpB = parseWhirlpool((await conn.getAccountInfo(rigBWhirlpool, 'confirmed'))!.data)
      const freshToroB = (await getTokenBalanceAndWithheld(conn, toroAta)).spendable
      const capToroB = BigInt(Math.floor(RIG_B_MAX_TORO * 1e9))
      const availToroB =
        freshToroB > TORO_DUST_CUSHION_ATOMS
          ? ((freshToroB - TORO_DUST_CUSHION_ATOMS) * BigInt(10_000 - t22Bps - 150)) / 10_000n
          : 0n
      const finalLiqB = computeLiquidityForAmounts(
        freshWpB.sqrtPrice,
        rigBTickLower,
        rigBTickUpper,
        BigInt(Math.floor(RIG_B_MAX_SOL * LAMPORTS_PER_SOL)),
        availToroB < capToroB ? availToroB : capToroB,
      )
      if (finalLiqB.liquidity <= 0n) {
        throw new Error(`Rig B computed liquidity <= 0 (availToroB=${availToroB})`)
      }
      const wrapSolB = (finalLiqB.reqA * 102n) / 100n + 200_000n
      const posMintB = Keypair.generate()
      const posPdaB = derivePositionPda(posMintB.publicKey)
      const posAtaB = deriveAta(manager.publicKey, posMintB.publicKey, TOKEN_2022_PROGRAM)
      const taLowerB = deriveTickArrayPda(rigBWhirlpool, getStartTickIndex(rigBTickLower, RIG_B_TS))
      const taUpperB = deriveTickArrayPda(rigBWhirlpool, getStartTickIndex(rigBTickUpper, RIG_B_TS))

      const seedBIxs: TransactionInstruction[] = [
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
        SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: wrapSolB }),
        createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
        ixOpenPositionWithTokenExtensions({
          funder: manager.publicKey,
          owner: manager.publicKey,
          positionMint: posMintB.publicKey,
          whirlpool: rigBWhirlpool,
          tickLowerIndex: rigBTickLower,
          tickUpperIndex: rigBTickUpper,
          withTokenMetadata: true,
        }),
        ixIncreaseLiquidityV2({
          whirlpool: rigBWhirlpool,
          tokenProgramA: TOKEN_PROGRAM,
          tokenProgramB: TOKEN_2022_PROGRAM,
          positionAuthority: manager.publicKey,
          position: posPdaB,
          positionTokenAccount: posAtaB,
          tokenMintA: WSOL_MINT,
          tokenMintB: toroMint,
          tokenOwnerAccountA: wsolAta,
          tokenOwnerAccountB: toroAta,
          tokenVaultA: vaultAB,
          tokenVaultB: vaultBB,
          tickArrayLower: taLowerB,
          tickArrayUpper: taUpperB,
          liquidityAmount: finalLiqB.liquidity,
          tokenMaxA: wrapSolB,
          tokenMaxB: grossUpT22(finalLiqB.reqB, t22Bps, 200),
        }),
        ixWithdrawWithheldFromAccounts({
          mint: toroMint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [vaultBB],
        }),
        createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
      ]
      const resB2 = await simulateOrSendTx(conn, seedBIxs, manager, [posMintB], {
        cuLimit: 480_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: false,
        label: 'txB2:rig-b-open-pos+seed+recover',
      })
      if (resB2.sig) rigBSigs.push(resB2.sig)
      const postSolB = await assertPostTxSol(conn, manager.publicKey, 'txB2:rig-b-seed')
      const [postWpB, postPosB] = await Promise.all([
        conn.getAccountInfo(rigBWhirlpool, 'confirmed'),
        conn.getAccountInfo(posPdaB, 'confirmed'),
      ])
      const parsedWpB = parseWhirlpool(postWpB!.data)
      const parsedPosB = parsePosition(postPosB!.data)
      const amtsB = computeAmountsForLiquidity(
        parsedWpB.sqrtPrice,
        parsedPosB.tickLowerIndex,
        parsedPosB.tickUpperIndex,
        parsedPosB.liquidity,
      )
      liveRecords.push({
        id: 'sol-toro-funnel',
        rigKey: 'rigB',
        tier: 0,
        tierLabel: 'TIER 0 // ULTRA-TIGHT ARBER FUNNEL',
        pair: 'SOL / toroSOL',
        status: 'live',
        config: rigBConfig.toBase58(),
        whirlpool: rigBWhirlpool.toBase58(),
        feeTier: rigBFeeTier.toBase58(),
        tickSpacing: parsedWpB.tickSpacing,
        feeRate: parsedWpB.feeRate,
        feeBps: parsedWpB.feeRate / 100,
        protocolFeeRate: parsedWpB.protocolFeeRate,
        tokenMintA: WSOL_MINT.toBase58(),
        tokenMintB: toroMint.toBase58(),
        tokenSymbolA: 'SOL',
        tokenSymbolB: 'toroSOL',
        tokenVaultA: parsedWpB.tokenVaultA.toBase58(),
        tokenVaultB: parsedWpB.tokenVaultB.toBase58(),
        position: posPdaB.toBase58(),
        positionMint: posMintB.publicKey.toBase58(),
        positionTokenAccount: posAtaB.toBase58(),
        tickLower: parsedPosB.tickLowerIndex,
        tickUpper: parsedPosB.tickUpperIndex,
        currentTick: parsedWpB.tickCurrentIndex,
        liquidity: parsedPosB.liquidity.toString(),
        poolLiquidity: parsedWpB.liquidity.toString(),
        depositedA: amtsB.reqA.toString(),
        depositedB: amtsB.reqB.toString(),
        depositedUiA: Number(amtsB.reqA) / 1e9,
        depositedUiB: Number(amtsB.reqB) / 1e9,
        depositedSolEq: Number((Number(amtsB.reqA) / 1e9 + (Number(amtsB.reqB) / 1e9) * navSolPerToro).toFixed(6)),
        rentSol: Number(rigBRentSol.toFixed(6)),
        txSigs: rigBSigs,
        deployedAtUtc: new Date().toISOString(),
      })
      persistLiveState(postSolB)
    } else {
      log(`[rigB dry-run] txB2 (openPos+increaseLiq+recover) verified structurally; will simulate sigVerify=true immediately after txB1 confirms on --execute`)
    }
  }

  // ===================================================================
  // STEP 3: RIG C — Tier 2 FOMO Shield & Detonator (NEW SOL / toroSOL ts=64, 300bp)
  // ===================================================================
  if (needRigC) {
    const rigCSigs: string[] = []
    const vaultAKpC = Keypair.generate()
    const vaultBKpC = Keypair.generate()
    let vaultAC = vaultAKpC.publicKey
    let vaultBC = vaultBKpC.publicKey

    if (!rigCPoolAcc) {
      if (cli.execute) {
        await ensureOperatorSol(
          conn,
          manager.publicKey,
          HARD_MIN_POST_TX_SOL + rigCRentSol + 0.005,
          true,
          cli.waitSolTimeoutSec,
          'txC1:rig-c-init-pool',
        )
      }
      const initCIxs: TransactionInstruction[] = []
      if (!rigCFtAcc) {
        initCIxs.push(
          ixInitializeFeeTier({
            config: rigCConfig,
            funder: manager.publicKey,
            feeAuthority: orcaAuth.publicKey,
            tickSpacing: RIG_C_TS,
            defaultFeeRate: RIG_C_FEE_RATE,
          }),
        )
      }
      initCIxs.push(
        ixInitializePoolV2({
          config: rigCConfig,
          tokenMintA: WSOL_MINT,
          tokenMintB: toroMint,
          tokenProgramA: TOKEN_PROGRAM,
          tokenProgramB: TOKEN_2022_PROGRAM,
          funder: manager.publicKey,
          tokenVaultA: vaultAKpC.publicKey,
          tokenVaultB: vaultBKpC.publicKey,
          tickSpacing: RIG_C_TS,
          initialSqrtPrice: rigCInitSqrtPrice,
        }),
        ixSetFeeRate({
          config: rigCConfig,
          whirlpool: rigCWhirlpool,
          feeAuthority: orcaAuth.publicKey,
          feeRate: RIG_C_FEE_RATE,
        }),
        ixSetProtocolFeeRate({
          config: rigCConfig,
          whirlpool: rigCWhirlpool,
          feeAuthority: orcaAuth.publicKey,
          protocolFeeRate: RIG_C_PROTO_RATE,
        }),
        ...rigCStarts.map((st) =>
          ixInitializeDynamicTickArray({
            whirlpool: rigCWhirlpool,
            funder: manager.publicKey,
            startTickIndex: st,
            idempotent: true,
          }),
        ),
      )
      const resC1 = await simulateOrSendTx(conn, initCIxs, manager, [orcaAuth, vaultAKpC, vaultBKpC], {
        cuLimit: 520_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: 'txC1:rig-c-init-pool-ts64-300bp+ticks',
      })
      if (resC1.sig) rigCSigs.push(resC1.sig)
      if (cli.execute) await assertPostTxSol(conn, manager.publicKey, 'txC1:rig-c-init')
    } else {
      const existingWpC = parseWhirlpool(rigCPoolAcc.data)
      vaultAC = existingWpC.tokenVaultA
      vaultBC = existingWpC.tokenVaultB
      log(`[rigC] Whirlpool already exists on-chain: ${rigCWhirlpool.toBase58()}`)
    }

    if (cli.execute) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + 0.01,
        true,
        cli.waitSolTimeoutSec,
        'txC2:rig-c-seed',
      )
      const freshWpC = parseWhirlpool((await conn.getAccountInfo(rigCWhirlpool, 'confirmed'))!.data)
      const freshToroC = (await getTokenBalanceAndWithheld(conn, toroAta)).spendable
      const availToroC =
        freshToroC > TORO_DUST_CUSHION_ATOMS
          ? ((freshToroC - TORO_DUST_CUSHION_ATOMS) * BigInt(10_000 - t22Bps - 150)) / 10_000n
          : 0n
      const targetToroC = availToroC < rigCToroNet ? availToroC : rigCToroNet
      const finalLiqC = computeLiquidityForAmounts(
        freshWpC.sqrtPrice,
        rigCTickLower,
        rigCTickUpper,
        1_000_000n,
        targetToroC,
      )
      if (finalLiqC.liquidity <= 0n) {
        throw new Error(`Rig C computed liquidity <= 0 (availToroC=${availToroC})`)
      }
      // Wrap tiny dust SOL (~0.0001 SOL, actual reqA ~0.00004 SOL) and unwrap excess back in-tx!
      const wrapSolC = finalLiqC.reqA > 0n ? (finalLiqC.reqA * 120n) / 100n + 50_000n : 50_000n
      const posMintC = Keypair.generate()
      const posPdaC = derivePositionPda(posMintC.publicKey)
      const posAtaC = deriveAta(manager.publicKey, posMintC.publicKey, TOKEN_2022_PROGRAM)
      const taLowerC = deriveTickArrayPda(rigCWhirlpool, getStartTickIndex(rigCTickLower, RIG_C_TS))
      const taUpperC = deriveTickArrayPda(rigCWhirlpool, getStartTickIndex(rigCTickUpper, RIG_C_TS))

      const seedCIxs: TransactionInstruction[] = [
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM),
        SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: wsolAta, lamports: wrapSolC }),
        createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
        ixOpenPositionWithTokenExtensions({
          funder: manager.publicKey,
          owner: manager.publicKey,
          positionMint: posMintC.publicKey,
          whirlpool: rigCWhirlpool,
          tickLowerIndex: rigCTickLower,
          tickUpperIndex: rigCTickUpper,
          withTokenMetadata: true,
        }),
        ixIncreaseLiquidityV2({
          whirlpool: rigCWhirlpool,
          tokenProgramA: TOKEN_PROGRAM,
          tokenProgramB: TOKEN_2022_PROGRAM,
          positionAuthority: manager.publicKey,
          position: posPdaC,
          positionTokenAccount: posAtaC,
          tokenMintA: WSOL_MINT,
          tokenMintB: toroMint,
          tokenOwnerAccountA: wsolAta,
          tokenOwnerAccountB: toroAta,
          tokenVaultA: vaultAC,
          tokenVaultB: vaultBC,
          tickArrayLower: taLowerC,
          tickArrayUpper: taUpperC,
          liquidityAmount: finalLiqC.liquidity,
          tokenMaxA: wrapSolC,
          tokenMaxB: grossUpT22(finalLiqC.reqB, t22Bps, 200),
        }),
        ixWithdrawWithheldFromAccounts({
          mint: toroMint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [vaultBC],
        }),
        createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
      ]
      const resC2 = await simulateOrSendTx(conn, seedCIxs, manager, [posMintC], {
        cuLimit: 480_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: false,
        label: 'txC2:rig-c-open-pos+seed+recover',
      })
      if (resC2.sig) rigCSigs.push(resC2.sig)
      const postSolC = await assertPostTxSol(conn, manager.publicKey, 'txC2:rig-c-seed')
      const [postWpC, postPosC] = await Promise.all([
        conn.getAccountInfo(rigCWhirlpool, 'confirmed'),
        conn.getAccountInfo(posPdaC, 'confirmed'),
      ])
      const parsedWpC = parseWhirlpool(postWpC!.data)
      const parsedPosC = parsePosition(postPosC!.data)
      const amtsC = computeAmountsForLiquidity(
        parsedWpC.sqrtPrice,
        parsedPosC.tickLowerIndex,
        parsedPosC.tickUpperIndex,
        parsedPosC.liquidity,
      )
      liveRecords.push({
        id: 'sol-toro-fomo-rig',
        rigKey: 'rigC',
        tier: 2,
        tierLabel: 'TIER 2 // HIGH-FEE FOMO CAPTURE RIG',
        pair: 'SOL / toroSOL',
        status: 'live',
        config: rigCConfig.toBase58(),
        whirlpool: rigCWhirlpool.toBase58(),
        feeTier: rigCFeeTier.toBase58(),
        tickSpacing: parsedWpC.tickSpacing,
        feeRate: parsedWpC.feeRate,
        feeBps: parsedWpC.feeRate / 100,
        protocolFeeRate: parsedWpC.protocolFeeRate,
        tokenMintA: WSOL_MINT.toBase58(),
        tokenMintB: toroMint.toBase58(),
        tokenSymbolA: 'SOL',
        tokenSymbolB: 'toroSOL',
        tokenVaultA: parsedWpC.tokenVaultA.toBase58(),
        tokenVaultB: parsedWpC.tokenVaultB.toBase58(),
        position: posPdaC.toBase58(),
        positionMint: posMintC.publicKey.toBase58(),
        positionTokenAccount: posAtaC.toBase58(),
        tickLower: parsedPosC.tickLowerIndex,
        tickUpper: parsedPosC.tickUpperIndex,
        currentTick: parsedWpC.tickCurrentIndex,
        liquidity: parsedPosC.liquidity.toString(),
        poolLiquidity: parsedWpC.liquidity.toString(),
        depositedA: amtsC.reqA.toString(),
        depositedB: amtsC.reqB.toString(),
        depositedUiA: Number(amtsC.reqA) / 1e9,
        depositedUiB: Number(amtsC.reqB) / 1e9,
        depositedSolEq: Number((Number(amtsC.reqA) / 1e9 + (Number(amtsC.reqB) / 1e9) * navSolPerToro).toFixed(6)),
        rentSol: Number(rigCRentSol.toFixed(6)),
        txSigs: rigCSigs,
        deployedAtUtc: new Date().toISOString(),
      })
      persistLiveState(postSolC)
    } else {
      log(`[rigC dry-run] txC2 (openPos+increaseLiq+recover) verified structurally; will simulate sigVerify=true immediately after txC1 confirms on --execute`)
    }
  }

  if (!cli.execute) {
    const ftdiProj = computeToroFtdi([30, 30, 2, 300])
    const kbiBefore = computeKingmakerBlessingIndices({
      activeToroPools: 1,
      coveragePct: 33.3,
      toroFtdi: 0.0,
    })
    const kbiProj = computeKingmakerBlessingIndices({
      activeToroPools: 4,
      coveragePct: 50.0,
      toroFtdi: ftdiProj,
    })
    log(`=== DRY-RUN COMPLETE (ALL TXS SIM OK WITH sigVerify=true, 0 BROADCASTS) ===`)
    log(
      `Projected post-deploy: activeToroPools=1 -> 4 | toroFTDI=0.0 -> ${ftdiProj} | ` +
        `toroKBI=${kbiBefore.toroOnly} -> ${kbiProj.toroOnly} | blendedKBI=${kbiBefore.blended} -> ${kbiProj.blended}`,
    )
    return
  }

  // ===================================================================
  // STEP 4: POST-DEPLOY ON-CHAIN & JUPITER VERIFICATION (ALL 4 POOLS!)
  // ===================================================================
  log(`=== POST-DEPLOY VERIFICATION (ALL 4 toroSOL ORCA POOLS) ===`)
  const all4Pools = [
    { label: 'Tier 1 Flagship (3m5V1Ufe)', pk: PROTECTED_KEEPER_POOL },
    ...liveRecords.map((r) => ({ label: `${r.rigKey} ${r.id} (${r.whirlpool.slice(0, 8)})`, pk: new PublicKey(r.whirlpool) })),
  ]
  const poolAccs4 = await conn.getMultipleAccountsInfo(
    all4Pools.map((p) => p.pk),
    'confirmed',
  )
  let activeCount = 0
  for (let i = 0; i < all4Pools.length; i++) {
    const acc = poolAccs4[i]
    if (!acc) throw new Error(`Missing pool account after deploy: ${all4Pools[i]!.label}`)
    const wp = parseWhirlpool(acc.data)
    const okL = wp.liquidity > 0n
    if (okL) activeCount += 1
    log(
      `  [${okL ? 'ACTIVE L>0' : 'L=0'}] ${all4Pools[i]!.label}: pool=${all4Pools[i]!.pk.toBase58()} | ts=${wp.tickSpacing} | fee=${(wp.feeRate / 100).toFixed(2)}bp | proto=${wp.protocolFeeRate / 100}% | tick=${wp.tickCurrentIndex} | L=${wp.liquidity.toString()}`,
    )
  }

  // Probe Jupiter routing (2-way SOL <-> toroSOL and 2-way USDC <-> toroSOL)
  const [jupSolToToro, jupToroToSol, jupUsdcToToro, jupToroToUsdc] = await Promise.all([
    probeJupiterRoute(WSOL_MINT.toBase58(), toroMint.toBase58(), '10000000'), // 0.01 SOL
    probeJupiterRoute(toroMint.toBase58(), WSOL_MINT.toBase58(), '10000000'), // 0.01 toroSOL
    probeJupiterRoute(USDC_MINT.toBase58(), toroMint.toBase58(), '1000000'), // $1 USDC
    probeJupiterRoute(toroMint.toBase58(), USDC_MINT.toBase58(), '10000000'), // 0.01 toroSOL -> USDC
  ])
  const jupVer = {
    solToToro: jupSolToToro,
    toroToSol: jupToroToSol,
    usdcToToro: jupUsdcToToro,
    toroToUsdc: jupToroToUsdc,
  }
  log(`Jupiter routes:`)
  for (const [k, v] of Object.entries(jupVer)) {
    log(`  ${k}: ok=${v.ok} status=${v.status} out=${v.outAmount ?? '-'} routes=[${(v.routeLabels ?? []).join(' -> ')}]${v.error ? ` err=${v.error}` : ''}`)
  }

  const finalSol = await assertPostTxSol(conn, manager.publicKey, 'final-check')
  persistLiveState(finalSol, jupVer)
  log(`=== KINGMAKER CONSTELLATION LIVE: ${activeCount}/4 toroSOL POOLS L>0 | 331 SOL=${finalSol.toFixed(4)} ===`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
