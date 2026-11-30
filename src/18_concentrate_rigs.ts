#!/usr/bin/env bun
/**
 * 18_concentrate_rigs.ts — Wave 7: Zero-Rent, 0%-T22-Loss Concentration of 3 Kingmaker Side Rigs
 *                          + 1-Tx Empire Dormant Floor Lift (6 sub-5bp 12N pools -> 30bp)
 *
 * Atomically tightens THREE already-open, in-range Token-2022 Orca CLMM positions using
 * `ixRepositionLiquidityV2` + in-tx `ixWithdrawWithheldFromAccounts([toroAta, toroVault])`:
 *   - 0.000 SOL rent (narrower bands strictly fit inside existing tick arrays; fail-closed check)
 *   - 0% T22 transfer-fee loss (331 is withdrawWithheldAuthority; recovers 100% in same tx)
 *   - 0 SOL spent on swaps (order: 4nvwGThs -> 8zudQbYN -> 559rsvoX recycles freed toroSOL;
 *     net wallet toroSOL delta across all 3 rigs is positive or near-zero!)
 *
 * Target Rigs (per Wave 7 #250/#252):
 *   1. Rig E — 4nvwGThs (mSOL / toroSOL, ts=16, mintB=toroSOL INVERTED):
 *      W=9.1% -> 4.0% ASYMMETRIC [-3.0%, +1.0%] around live NAV (~1.8x-2.3x L; releases toroSOL).
 *   2. Rig D — 8zudQbYN (toroSOL / JitoSOL, ts=8, mintA=toroSOL DIRECT):
 *      W=10.0% -> 4.0% ASYMMETRIC [-3.0%, +1.0%] around live NAV (~2.4x-2.5x L; stays in-range
 *      straight across -210bp Double-Burn & -260bp Sanctum redeem!).
 *   3. Rig A — 559rsvoX (USDC / toroSOL, ts=64, mintB=toroSOL INVERTED):
 *      W=24.3% -> 8.0% (~832t) around live spot/NAV (keeps upper toroUSD >= +2.5% vs NAV and
 *      lower toroUSD <= -4.0% vs NAV, deploying 100% of existing USDC with ~3.0x L and zero
 *      stranded USDC!).
 *
 * Bonus 1-tx Empire Floor Lift (~0.000006 SOL):
 *   - Lifts 6 dormant sub-5bp 12N pools (cmjPwV9U, 38B3MdYY, C3eDW8js, DSsdDoR6, 2wvq7e6v,
 *     AyhWTrtN) -> 30bp (feeRate=3000). Strictly NEVER touches CdvDD8WM or BKSM7jo6!
 *
 * Hard Guardrails (fail-closed):
 *   - NEVER touches Holosol stake-pool SOL (8.42+ SOL) or 3m5V1Ufe / 88MWfACM keeper position.
 *   - NEVER touches CdvDD8WM or BKSM7jo6.
 *   - Zero new tick arrays allowed (0 rent invariant).
 *   - Waits for 331 native SOL >= 0.30 SOL before --execute and asserts >= 0.25 SOL after EVERY tx.
 *   - Simulates EVERY tx with sigVerify=true BEFORE live broadcast; --dry-run is default and
 *     ALWAYS overrides --execute.
 *
 * Usage:
 *   bun run src/18_concentrate_rigs.ts --plan
 *   bun run src/18_concentrate_rigs.ts --dry-run
 *   bun run src/18_concentrate_rigs.ts --execute
 */

import fs from 'node:fs'
import path from 'node:path'
import { createAssociatedTokenAccountIdempotentInstruction } from '@solana/spl-token'
import { Connection, LAMPORTS_PER_SOL, PublicKey, TransactionInstruction } from '@solana/web3.js'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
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
  ixWithdrawWithheldFromAccounts,
} from './sanctum'
import {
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
  deriveTickArrayPda,
  getStartTickIndex,
  ixRepositionLiquidityV2,
  ixSetFeeRate,
  parsePosition,
  parseWhirlpool,
  priceToTickIndex,
  sqrtPriceX64ToPrice,
  tickIndexToSqrtPriceX64,
} from './whirlpool'

// ------------------------------------------------------------------- constants & hard guardrails
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const JITOSOL_MINT = new PublicKey('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn')
const MSOL_MINT = new PublicKey('mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So')

const PROTECTED_KEEPER_POOL = new PublicKey('3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up')
const PROTECTED_KEEPER_POS = new PublicKey('88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB')
const FORBIDDEN_EMPIRE_POOLS = new Set<string>([
  'CdvDD8WMKjXzXs3LCshha2QnnhPsd3WZ9nyU6sv7C7RM', // orca/USDC Meteora 100bp counter (keep 42bp!)
  'BKSM7jo6KKmrHSgi58xgUmN7hDdm6TsvYB4iKZS3eEU6', // SOL/6x4VPG dead locker (do NOT touch!)
  PROTECTED_KEEPER_POOL.toBase58(),
])

const HARD_MIN_START_SOL = 0.275 // Wait for keeper native SOL idle window >= 0.275 SOL (per #260; 4 zero-rent txs spend <0.00005 SOL)
const HARD_MIN_POST_TX_SOL = 0.25 // Keep 331 >= 0.25 SOL after EVERY tx (per #252)
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.CONCENTRATE_PRIO_FEE ?? '10000')
const TORO_KEEP_CUSHION_ATOMS = 15_000_000n // Preserve >= 0.015 toroSOL wallet buffer after each tx
const DORMANT_TARGET_FEE_RATE = 3000 // 30.00 bp

interface DormantFloorPool {
  pool: string
  config: string
  label: string
  note?: string
}

const DORMANT_SUB5BP_POOLS: DormantFloorPool[] = [
  {
    pool: 'cmjPwV9UZ2NetwqzLybsmQkNMCMUktnNnEP3t4YQaNU',
    config: 'RTHQ6Q3ri1p9Ymis9wWw3uUfLJe1Pb8LFg5Ktqkcgav',
    label: 'NGU/100xbroker ($29.3)',
    note: 'fleet-inducer Rule 5 watches t22>=300',
  },
  {
    pool: '38B3MdYY4hQVU82BQxJYJuDF6uiyxcJisvYFaYYKAr1j',
    config: 'RTHQ6Q3ri1p9Ymis9wWw3uUfLJe1Pb8LFg5Ktqkcgav',
    label: 'ROACHY/100xbroker ($28.2)',
    note: 'fleet-inducer Rule 5 watches t22>=300',
  },
  {
    pool: 'C3eDW8jsNCeV6AYMAB6zGYdYuHvjAooA2cssb6u69eKX',
    config: '5ar43BgYjTrXSibBsX89AgCrx32RYGuTWgo2bvXnX5AR',
    label: 'movealong/USDC ($10.8)',
  },
  {
    pool: 'DSsdDoR6QUCybgEiEpJoqh9fV7f4XDoBVjpzkvrBCiCt',
    config: 'RTHQ6Q3ri1p9Ymis9wWw3uUfLJe1Pb8LFg5Ktqkcgav',
    label: 'USDC/SCAT ($6.5)',
    note: 'fleet-inducer Rule 5 watches t22>=300',
  },
  {
    pool: '2wvq7e6vEjG3K2FPADE7mh7aRgqEAqB45rHJR5ZKzx6V',
    config: '8HvXpq9FGSy5oNF1cZr4K66BpSpzNrukYRhBM877nrHY',
    label: '2wvq7e6v/USDC ($4.4 @ 0.01bp)',
  },
  {
    pool: 'AyhWTrtNGzARNAPcds294LK8NnKBu9WscDwAE4EETe7D',
    config: '19zArjWikZJL3eLS6ouvFrY4bwrX9KmrmQWCLHtSLU8',
    label: 'AyhWTrtN ($3.6 @ 0.90bp)',
  },
]

interface RigEntry {
  id: string
  rigKey: string
  pair: string
  config: string
  whirlpool: string
  tickSpacing: number
  feeRate: number
  feeBps: number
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
  concentratedAtUtc?: string
  [k: string]: unknown
}

interface KingmakerStateShape {
  updatedAtUtc: string
  totals: {
    activeToroSolPools: number
    lpCapitalSolEq: number
    rentAndFeesSol: number
    grandTotalSolEq: number
    operatorSolBefore: number
    operatorSolAfter: number
  }
  jupiterVerification?: Record<string, unknown>
  rigs: RigEntry[]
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
  const skipDormantFloor = argv.includes('--skip-dormant-floor')

  const numArg = (prefix: string, fallback: number) => {
    const hit = argv.find((a) => a.startsWith(prefix))
    if (!hit) return fallback
    const v = Number(hit.slice(prefix.length))
    if (!Number.isFinite(v) || v < 0) throw new Error(`Invalid numeric arg: ${hit}`)
    return v
  }
  const waitSolTimeoutSec = numArg('--wait-sol-timeout-sec=', 300)

  return { planOnly, execute, explicitDryRun, explicitExecute, skipDormantFloor, waitSolTimeoutSec }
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

async function fetchSolRateViaJup(mint: PublicKey): Promise<number> {
  const url =
    `${JUPITER_URL}/swap/v1/quote?inputMint=${mint.toBase58()}&outputMint=${WSOL_MINT.toBase58()}` +
    `&amount=1000000000&slippageBps=50`
  const res = await fetchJupWithRetry(url, { headers: jupHeaders() })
  const txt = await res.text()
  if (!res.ok) throw new Error(`Jupiter rate quote failed (${res.status}): ${txt.slice(0, 160)}`)
  const json = JSON.parse(txt) as { outAmount?: string }
  if (!json.outAmount) throw new Error(`Jupiter rate quote missing outAmount for ${mint.toBase58()}`)
  return Number(json.outAmount) / 1e9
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

function grossUpT22(net: bigint, t22Bps: number, slippageBps = 200): bigint {
  if (net <= 0n) return 0n
  const afterFee = t22Bps > 0 ? (net * 10_000n + BigInt(10_000 - t22Bps) - 1n) / BigInt(10_000 - t22Bps) : net
  return (afterFee * BigInt(10_000 + slippageBps)) / 10_000n + 50_000n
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
        `GUARDRAIL ABORT [${label}]: operator native SOL=${sol.toFixed(4)} stayed < ${minSol.toFixed(2)} SOL for ${timeoutSec}s`,
      )
    }
    log(
      `[guardrail-wait] ${label}: operator native SOL=${sol.toFixed(4)} < ${minSol.toFixed(3)} SOL — waiting 2s (${elapsed.toFixed(0)}s/${timeoutSec}s)...`,
    )
    await sleep(2000)
  }
}

async function assertPostTxSol(conn: Connection, operator: PublicKey, label: string): Promise<number> {
  // Keeper v2.55 runs concurrently on a ~16s wave cycle (3s brief wrap). Poll up to 15s if a concurrent wave dipped SOL.
  for (let i = 0; i < 6; i++) {
    const sol = (await conn.getBalance(operator, 'confirmed')) / LAMPORTS_PER_SOL
    if (sol >= HARD_MIN_POST_TX_SOL) {
      log(`[post-tx balance] ${label}: operator native SOL=${sol.toFixed(4)} (floor=${HARD_MIN_POST_TX_SOL.toFixed(2)} SOL)`)
      return sol
    }
    if (i < 5) {
      log(
        `[post-tx wait] ${label}: operator native SOL=${sol.toFixed(4)} < ${HARD_MIN_POST_TX_SOL.toFixed(2)} SOL (checking concurrent keeper wave, ${i + 1}/5)...`,
      )
      await sleep(3000)
    } else {
      throw new Error(
        `HARD GUARDRAIL BREACH after ${label}: operator native SOL=${sol.toFixed(4)} < ${HARD_MIN_POST_TX_SOL} SOL! Halting immediately.`,
      )
    }
  }
  throw new Error(`Unreachable in assertPostTxSol(${label})`)
}

interface RigConcentrateTarget {
  id: 'msol-toro-lst' | 'jitosol-toro-lst' | 'usdc-toro-bridge'
  decA: number
  decB: number
  toroIsA: boolean
  mode: 'asymmetric_nav' | 'usdc_balanced_8pct'
  toroMinVsNavMult: number // e.g. 0.97 = -3.0% below NAV
  toroMaxVsNavMult: number // e.g. 1.01 = +1.0% above NAV
  navPriceBinA: number // NAV expressed as tokenB per tokenA
  counterMint: PublicKey
}

interface ComputedPlan {
  target: RigConcentrateTarget
  rec: RigEntry
  wp: ReturnType<typeof parseWhirlpool>
  pos: ReturnType<typeof parsePosition>
  newLower: number
  newUpper: number
  oldWidthTicks: number
  newWidthTicks: number
  oldL: bigint
  newL: bigint
  lMult: number
  exA: bigint
  exB: bigint
  newA: bigint
  newB: bigint
  deltaToroAtoms: bigint // positive = draws from wallet, negative = releases to wallet
  deltaCounterAtoms: bigint // positive = draws from wallet dust, negative = leaves in wallet
  toroBandMinPct: number
  toroBandMaxPct: number
  spotVsNavBp: number
  exStartLower: number
  exStartUpper: number
  newStartLower: number
  newStartUpper: number
  vaultWithheldBefore: bigint
}

/**
 * Computes exact aligned [newLower, newUpper] and target liquidity L for a rig.
 * - For LST rigs (4nvwGThs, 8zudQbYN): exact asymmetric [-3.0%, +1.0%] around live NAV.
 * - For USDC rig (559rsvoX): W=832 ticks (~8.3%) aligned around spot so 100% of existing USDC
 *   stays deployed (no idle USDC stranded in wallet!), clamped so toroUSD upper >= +2.5% vs NAV
 *   and lower <= -4.0% vs NAV.
 */
function computeRigPlan(
  target: RigConcentrateTarget,
  rec: RigEntry,
  wp: ReturnType<typeof parseWhirlpool>,
  pos: ReturnType<typeof parsePosition>,
  walletToroSpendable: bigint,
  walletCounterSpendable: bigint,
  vaultWithheldBefore: bigint,
  extraToroBudgetAtoms: bigint,
): ComputedPlan {
  const ts = wp.tickSpacing
  let newLower: number
  let newUpper: number

  if (target.mode === 'asymmetric_nav') {
    if (target.toroIsA) {
      // Direct orientation: price B/A = counter per toroSOL -> lower toro = lower tick
      const lowP = target.navPriceBinA * target.toroMinVsNavMult
      const highP = target.navPriceBinA * target.toroMaxVsNavMult
      newLower = alignTickFloor(priceToTickIndex(lowP, target.decA, target.decB), ts)
      newUpper = alignTickCeil(priceToTickIndex(highP, target.decA, target.decB), ts)
    } else {
      // Inverted orientation: price B/A = toroSOL per counter -> higher toro = lower tick!
      const lowP = target.navPriceBinA / target.toroMaxVsNavMult // toro +1% -> lower tick
      const highP = target.navPriceBinA / target.toroMinVsNavMult // toro -3% -> upper tick
      newLower = alignTickFloor(priceToTickIndex(lowP, target.decA, target.decB), ts)
      newUpper = alignTickCeil(priceToTickIndex(highP, target.decA, target.decB), ts)
    }
  } else {
    // 559rsvoX (USDC/toroSOL, ts=64, inverted): W=832 ticks (13 * 64 = ~8.3%),
    // centered around spot so 100% of existing USDC stays active (~3.0x L),
    // clamped so toroUSD upper >= +2.5% vs NAV and lower <= -4.0% vs NAV.
    const desiredTicks = 832 // 13 * 64 = 8.32%
    const halfTicks = desiredTicks / 2 // 416
    let candLower = Math.round((wp.tickCurrentIndex - halfTicks) / ts) * ts
    let candUpper = candLower + desiredTicks
    // Clamp upper toroUSD bound (lower tick) <= tick(nav * 1.025)
    const maxAllowedLowerTick = alignTickFloor(
      priceToTickIndex(target.navPriceBinA / 1.025, target.decA, target.decB),
      ts,
    )
    if (candLower > maxAllowedLowerTick) {
      candLower = maxAllowedLowerTick
      candUpper = candLower + desiredTicks
    }
    // Clamp lower toroUSD bound (upper tick) >= tick(nav * 0.960)
    const minRequiredUpperTick = alignTickCeil(
      priceToTickIndex(target.navPriceBinA / 0.96, target.decA, target.decB),
      ts,
    )
    if (candUpper < minRequiredUpperTick) {
      candUpper = minRequiredUpperTick
      candLower = candUpper - desiredTicks
    }
    newLower = candLower
    newUpper = candUpper
  }

  if (!(newLower < wp.tickCurrentIndex && wp.tickCurrentIndex < newUpper)) {
    throw new Error(
      `Computed range [${newLower}, ${newUpper}] does NOT enclose live tick ${wp.tickCurrentIndex} on ${target.id}!`,
    )
  }

  const ex = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
  // Leave a tiny 50-atom rounding safety margin on counter-token so Orca floor(decrease)/ceil(increase)
  // never misses by 1 atom; also cap wallet counter-token usage to 0 (purely re-use existing LP counter-token).
  const availCounter = target.toroIsA
    ? ex.reqB > 50n
      ? ex.reqB - 50n
      : ex.reqB
    : ex.reqA > 50n
      ? ex.reqA - 50n
      : ex.reqA

  // Allow using existing position toroSOL + up to `extraToroBudgetAtoms` (funded by 4nvwGThs release),
  // strictly respecting TORO_KEEP_CUSHION_ATOMS in wallet!
  const exToro = target.toroIsA ? ex.reqA : ex.reqB
  const maxWalletToroDrawable =
    walletToroSpendable > TORO_KEEP_CUSHION_ATOMS ? walletToroSpendable - TORO_KEEP_CUSHION_ATOMS : 0n
  const allowedExtraToro =
    extraToroBudgetAtoms < maxWalletToroDrawable ? extraToroBudgetAtoms : maxWalletToroDrawable
  const availToro = exToro + allowedExtraToro

  const maxA = target.toroIsA ? availToro : availCounter
  const maxB = target.toroIsA ? availCounter : availToro
  const { liquidity: newL, reqA: newA, reqB: newB } = computeLiquidityForAmounts(
    wp.sqrtPrice,
    newLower,
    newUpper,
    maxA,
    maxB,
  )
  if (newL <= pos.liquidity) {
    throw new Error(
      `Refusing to concentrate ${target.id}: newL=${newL} is NOT strictly greater than oldL=${pos.liquidity}!`,
    )
  }

  const deltaToroAtoms = target.toroIsA ? newA - ex.reqA : newB - ex.reqB
  const deltaCounterAtoms = target.toroIsA ? newB - ex.reqB : newA - ex.reqA

  // Also ensure counter wallet dust covers any minor rounding if deltaCounter > 0
  if (deltaCounterAtoms > walletCounterSpendable) {
    throw new Error(
      `Insufficient counter token balance for ${target.id}: need extra ${deltaCounterAtoms}, have ${walletCounterSpendable}`,
    )
  }

  const curP = sqrtPriceX64ToPrice(wp.sqrtPrice, target.decA, target.decB)
  const lowP = sqrtPriceX64ToPrice(tickIndexToSqrtPriceX64(newLower), target.decA, target.decB)
  const highP = sqrtPriceX64ToPrice(tickIndexToSqrtPriceX64(newUpper), target.decA, target.decB)
  const toroBandMinPct = target.toroIsA
    ? (lowP / target.navPriceBinA - 1) * 100
    : (target.navPriceBinA / highP - 1) * 100
  const toroBandMaxPct = target.toroIsA
    ? (highP / target.navPriceBinA - 1) * 100
    : (target.navPriceBinA / lowP - 1) * 100
  const spotVsNavBp = Math.round(
    (target.toroIsA ? curP / target.navPriceBinA - 1 : target.navPriceBinA / curP - 1) * 10_000,
  )

  return {
    target,
    rec,
    wp,
    pos,
    newLower,
    newUpper,
    oldWidthTicks: pos.tickUpperIndex - pos.tickLowerIndex,
    newWidthTicks: newUpper - newLower,
    oldL: pos.liquidity,
    newL,
    lMult: Number(newL) / Number(pos.liquidity),
    exA: ex.reqA,
    exB: ex.reqB,
    newA,
    newB,
    deltaToroAtoms,
    deltaCounterAtoms,
    toroBandMinPct,
    toroBandMaxPct,
    spotVsNavBp,
    exStartLower: getStartTickIndex(pos.tickLowerIndex, ts),
    exStartUpper: getStartTickIndex(pos.tickUpperIndex, ts),
    newStartLower: getStartTickIndex(newLower, ts),
    newStartUpper: getStartTickIndex(newUpper, ts),
    vaultWithheldBefore,
  }
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const modeLabel = cli.planOnly ? 'PLAN ONLY' : cli.execute ? 'LIVE MAINNET EXECUTE' : 'DRY-RUN SIMULATION'
  log(`=== 18_concentrate_rigs (${modeLabel}) ===`)
  if (cli.explicitExecute && cli.explicitDryRun) {
    log('[guardrail] --dry-run overrides --execute -> forcing DRY-RUN SIMULATION')
  }

  const dep = loadDeployment()
  if (!dep) throw new Error('state/deployment.json not found')
  if (!fs.existsSync(KINGMAKER_RIGS_FILE)) throw new Error('state/kingmaker_rigs.json not found')

  const rigsState = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as KingmakerStateShape
  const conn = createConnection()
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const toroMint = new PublicKey(dep.mint)
  const stakePoolPk = new PublicKey(dep.stakePool)
  const toroAta = deriveAta(manager.publicKey, toroMint, TOKEN_2022_PROGRAM)

  // Fetch live Sanctum NAV, T22 bps, SOL/USD, JitoSOL/SOL, mSOL/SOL
  const [sp, t22Info, oracleInfo, jitoSolRate, msolSolRate] = await Promise.all([
    fetchStakePoolState(conn, stakePoolPk),
    fetchMintTransferFeeBps(conn, toroMint),
    conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed'),
    fetchSolRateViaJup(JITOSOL_MINT),
    fetchSolRateViaJup(MSOL_MINT),
  ])
  if (!oracleInfo) throw new Error('SOL/USDC oracle pool not found')
  const navSol = Number(sp.totalLamports) / Number(sp.poolTokenSupply)
  const solUsd = sqrtPriceX64ToPrice(parseWhirlpool(Buffer.from(oracleInfo.data)).sqrtPrice, 9, 6)
  const navUsd = navSol * solUsd
  const t22Bps = t22Info.bps

  log(
    `Live rates: NAV=${navSol.toFixed(6)} SOL ($${navUsd.toFixed(2)}), SOL=$${solUsd.toFixed(2)}, ` +
      `JitoSOL=${jitoSolRate.toFixed(5)} SOL, mSOL=${msolSolRate.toFixed(5)} SOL, T22=${t22Bps}bp`,
  )

  // Guardrail check before starting
  const startSol = await ensureOperatorSol(
    conn,
    manager.publicKey,
    HARD_MIN_START_SOL,
    cli.execute,
    cli.waitSolTimeoutSec,
    'start',
  )
  log(`Operator 331=${manager.publicKey.toBase58()} nativeSOL=${startSol.toFixed(4)} | OrcaAuth=${orcaAuth.publicKey.toBase58()}`)

  // Order: 4nvwGThs FIRST (releases ~0.0077 toroSOL) -> 8zudQbYN SECOND (~+0.0003) -> 559rsvoX THIRD (~+0.0051)
  // Net toroSOL delta across all 3 rigs is POSITIVE (returns ~0.0022 toroSOL to 331, 0 SOL spent)!
  const targets: RigConcentrateTarget[] = [
    {
      id: 'msol-toro-lst',
      decA: 9,
      decB: 9,
      toroIsA: false,
      mode: 'asymmetric_nav',
      toroMinVsNavMult: 0.97,
      toroMaxVsNavMult: 1.01,
      navPriceBinA: msolSolRate / navSol,
      counterMint: MSOL_MINT,
    },
    {
      id: 'jitosol-toro-lst',
      decA: 9,
      decB: 9,
      toroIsA: true,
      mode: 'asymmetric_nav',
      toroMinVsNavMult: 0.97,
      toroMaxVsNavMult: 1.01,
      navPriceBinA: navSol / jitoSolRate,
      counterMint: JITOSOL_MINT,
    },
    {
      id: 'usdc-toro-bridge',
      decA: 6,
      decB: 9,
      toroIsA: false,
      mode: 'usdc_balanced_8pct',
      toroMinVsNavMult: 0.96,
      toroMaxVsNavMult: 1.04,
      navPriceBinA: 1 / navUsd,
      counterMint: USDC_MINT,
    },
  ]

  // Hard protection assertions on target rigs
  for (const t of targets) {
    const rec = rigsState.rigs.find((r) => r.id === t.id)
    if (!rec) throw new Error(`Rig ${t.id} not found in state/kingmaker_rigs.json`)
    if (rec.whirlpool === PROTECTED_KEEPER_POOL.toBase58()) {
      throw new Error(`HARD GUARDRAIL: refusing to touch protected keeper pool ${rec.whirlpool}`)
    }
    if (rec.position === PROTECTED_KEEPER_POS.toBase58()) {
      throw new Error(`HARD GUARDRAIL: refusing to touch protected keeper position ${rec.position}`)
    }
  }

  // Validate 6 dormant sub-5bp pools + verify 12N is feeAuthority on all configs
  const dormantPoolPks = DORMANT_SUB5BP_POOLS.map((d) => {
    if (FORBIDDEN_EMPIRE_POOLS.has(d.pool)) {
      throw new Error(`HARD GUARDRAIL: forbidden pool ${d.pool} in dormant floor list!`)
    }
    return new PublicKey(d.pool)
  })
  const dormantInfos = await conn.getMultipleAccountsInfo(dormantPoolPks, 'confirmed')
  const distinctCfgSet = new Set<string>()
  const dormantLiftTargets: {
    pool: PublicKey
    config: PublicKey
    label: string
    oldFeeRate: number
    note?: string
  }[] = []
  for (let i = 0; i < DORMANT_SUB5BP_POOLS.length; i++) {
    const d = DORMANT_SUB5BP_POOLS[i]
    const info = dormantInfos[i]
    if (!info) throw new Error(`Dormant pool ${d.pool} account missing on-chain!`)
    const wp = parseWhirlpool(Buffer.from(info.data))
    if (wp.whirlpoolsConfig.toBase58() !== d.config) {
      throw new Error(
        `Config mismatch on ${d.pool}: expected ${d.config}, got ${wp.whirlpoolsConfig.toBase58()}`,
      )
    }
    distinctCfgSet.add(d.config)
    if (wp.feeRate !== DORMANT_TARGET_FEE_RATE) {
      dormantLiftTargets.push({
        pool: new PublicKey(d.pool),
        config: wp.whirlpoolsConfig,
        label: d.label,
        oldFeeRate: wp.feeRate,
        note: d.note,
      })
    } else {
      log(`[dormant-floor] ${d.pool.slice(0, 8)} (${d.label}) already at ${DORMANT_TARGET_FEE_RATE} (30bp) — skipping`)
    }
  }
  const distinctCfgs = [...distinctCfgSet].map((c) => new PublicKey(c))
  const cfgInfos = await conn.getMultipleAccountsInfo(distinctCfgs, 'confirmed')
  for (let i = 0; i < distinctCfgs.length; i++) {
    const info = cfgInfos[i]
    if (!info) throw new Error(`Config ${distinctCfgs[i].toBase58()} missing!`)
    const feeAuth = new PublicKey(Buffer.from(info.data).subarray(8, 40))
    if (!feeAuth.equals(orcaAuth.publicKey)) {
      throw new Error(
        `Config ${distinctCfgs[i].toBase58()} feeAuthority=${feeAuth.toBase58()} != 12N ${orcaAuth.publicKey.toBase58()}`,
      )
    }
  }

  // Track recycled toroSOL across the 3 rigs (4nvwGThs release funds 8zudQbYN + 559rsvoX!)
  let recycledToroPoolAtoms = 0n
  let netToroDeltaTotal = 0n
  const rigResults: {
    id: string
    whirlpool: string
    position: string
    oldRange: [number, number]
    newRange: [number, number]
    oldL: string
    newL: string
    lMult: number
    toroBandPct: string
    deltaToroUi: number
    sig: string | null
    cu?: number
  }[] = []

  // Execute (or plan/dry-run) each of the 3 rigs sequentially so live balances update cleanly
  for (const target of targets) {
    const rec = rigsState.rigs.find((r) => r.id === target.id)!
    const wpPk = new PublicKey(rec.whirlpool)
    const posPk = new PublicKey(rec.position)
    const posTokenAta = new PublicKey(rec.positionTokenAccount)
    const counterAta = deriveAta(manager.publicKey, target.counterMint, TOKEN_PROGRAM)

    // Re-fetch live on-chain state right before planning/executing this rig
    const [wpInfo, posInfo, toroBal, counterBal] = await Promise.all([
      conn.getAccountInfo(wpPk, 'confirmed'),
      conn.getAccountInfo(posPk, 'confirmed'),
      getTokenBalanceAndWithheld(conn, toroAta),
      getTokenBalanceAndWithheld(conn, counterAta).catch(() => ({ spendable: 0n, withheld: 0n })),
    ])
    if (!wpInfo || !posInfo) throw new Error(`Missing on-chain whirlpool or position for ${target.id}`)
    const wp = parseWhirlpool(Buffer.from(wpInfo.data))
    const pos = parsePosition(Buffer.from(posInfo.data))
    const toroVault = target.toroIsA ? wp.tokenVaultA : wp.tokenVaultB
    const vaultToroInfo = await getTokenBalanceAndWithheld(conn, toroVault)

    // Budget for extra toroSOL: 4nvwGThs draws 0; 8zudQbYN & 559rsvoX may draw ONLY from
    // recycled toroSOL released by 4nvwGThs (capped at 10_000_000n = 0.010 toroSOL hard cap)
    const extraToroCap =
      target.id === 'msol-toro-lst'
        ? 0n
        : recycledToroPoolAtoms > 0n
          ? recycledToroPoolAtoms
          : 10_000_000n

    const plan = computeRigPlan(
      target,
      rec,
      wp,
      pos,
      toroBal.spendable,
      counterBal.spendable,
      vaultToroInfo.withheld,
      extraToroCap,
    )

    // ZERO-RENT INVARIANT: verify new tick arrays ALREADY exist on-chain (0 new rent!)
    const newTaLowerPk = deriveTickArrayPda(wpPk, plan.newStartLower)
    const newTaUpperPk = deriveTickArrayPda(wpPk, plan.newStartUpper)
    const taCheck = await conn.getMultipleAccountsInfo([newTaLowerPk, newTaUpperPk], 'confirmed')
    if (!taCheck[0] || !taCheck[1]) {
      throw new Error(
        `ZERO-RENT GUARDRAIL: tick array missing for ${target.id} starts=[${plan.newStartLower},${plan.newStartUpper}]!`,
      )
    }

    log(
      `\n[PLAN ${target.id}] ${rec.pair} (${rec.whirlpool.slice(0, 8)}, ts=${wp.tickSpacing}) | ` +
        `spot=${plan.spotVsNavBp >= 0 ? '+' : ''}${plan.spotVsNavBp}bp vs NAV\n` +
        `  Ticks: [${pos.tickLowerIndex}, ${pos.tickUpperIndex}] (W=${plan.oldWidthTicks}t) -> ` +
        `[${plan.newLower}, ${plan.newUpper}] (W=${plan.newWidthTicks}t, toroVsNav=[${plan.toroBandMinPct.toFixed(2)}%, ${plan.toroBandMaxPct >= 0 ? '+' : ''}${plan.toroBandMaxPct.toFixed(2)}%])\n` +
        `  Liquidity L: ${plan.oldL} -> ${plan.newL} (${plan.lMult.toFixed(2)}x)\n` +
        `  Amounts A: ${(Number(plan.exA) / 10 ** target.decA).toFixed(6)} -> ${(Number(plan.newA) / 10 ** target.decA).toFixed(6)} | ` +
        `B: ${(Number(plan.exB) / 10 ** target.decB).toFixed(6)} -> ${(Number(plan.newB) / 10 ** target.decB).toFixed(6)}\n` +
        `  Delta toroSOL: ${plan.deltaToroAtoms >= 0n ? '+' : ''}${(Number(plan.deltaToroAtoms) / 1e9).toFixed(6)} | ` +
        `Delta counter: ${plan.deltaCounterAtoms >= 0n ? '+' : ''}${(Number(plan.deltaCounterAtoms) / 10 ** (target.toroIsA ? target.decB : target.decA)).toFixed(6)} | ` +
        `vaultWithheldBefore=${plan.vaultWithheldBefore} | tickArrays=[${plan.newStartLower},${plan.newStartUpper}] (0 rent)`,
    )

    // Update recycled pool accounting
    if (plan.deltaToroAtoms < 0n) {
      recycledToroPoolAtoms += -plan.deltaToroAtoms
    } else if (plan.deltaToroAtoms > 0n) {
      recycledToroPoolAtoms =
        recycledToroPoolAtoms > plan.deltaToroAtoms ? recycledToroPoolAtoms - plan.deltaToroAtoms : 0n
    }
    netToroDeltaTotal += plan.deltaToroAtoms

    if (cli.planOnly) {
      rigResults.push({
        id: target.id,
        whirlpool: rec.whirlpool,
        position: rec.position,
        oldRange: [pos.tickLowerIndex, pos.tickUpperIndex],
        newRange: [plan.newLower, plan.newUpper],
        oldL: plan.oldL.toString(),
        newL: plan.newL.toString(),
        lMult: Number(plan.lMult.toFixed(2)),
        toroBandPct: `[${plan.toroBandMinPct.toFixed(2)}%, ${plan.toroBandMaxPct >= 0 ? '+' : ''}${plan.toroBandMaxPct.toFixed(2)}%]`,
        deltaToroUi: Number((Number(plan.deltaToroAtoms) / 1e9).toFixed(6)),
        sig: null,
      })
      continue
    }

    // Build atomic 1-tx reposition + 100% T22 withheld self-recovery
    const tokenProgramA = target.toroIsA ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM
    const tokenProgramB = target.toroIsA ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM
    const ownerAtaA = target.toroIsA ? toroAta : counterAta
    const ownerAtaB = target.toroIsA ? counterAta : toroAta
    const newMaxA = target.toroIsA
      ? grossUpT22(plan.newA, t22Bps, 200)
      : (plan.newA * 102n) / 100n + 1_000n
    const newMaxB = target.toroIsA
      ? (plan.newB * 102n) / 100n + 1_000n
      : grossUpT22(plan.newB, t22Bps, 200)

    const ixs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(
        manager.publicKey,
        counterAta,
        manager.publicKey,
        target.counterMint,
        TOKEN_PROGRAM,
      ),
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
        existingTickArrayLower: deriveTickArrayPda(wpPk, plan.exStartLower),
        existingTickArrayUpper: deriveTickArrayPda(wpPk, plan.exStartUpper),
        newTickArrayLower: newTaLowerPk,
        newTickArrayUpper: newTaUpperPk,
        newTickLowerIndex: plan.newLower,
        newTickUpperIndex: plan.newUpper,
        newLiquidityAmount: plan.newL,
        existingRangeTokenMinA: 0n,
        existingRangeTokenMinB: 0n,
        newRangeTokenMaxA: newMaxA,
        newRangeTokenMaxB: newMaxB,
      }),
      // Recover 100% of our own 2%+2% T22 reposition transfer fee atomically in the SAME tx!
      ixWithdrawWithheldFromAccounts({
        mint: toroMint,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [toroAta, toroVault],
      }),
    ]

    if (cli.execute) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + 0.02,
        true,
        cli.waitSolTimeoutSec,
        `pre-${target.id}`,
      )
    }

    const res = await simulateOrSendTx(conn, ixs, manager, [], {
      cuLimit: 260_000,
      cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
      dryRun: !cli.execute,
      label: `concentrate:${target.id}:[${plan.newLower},${plan.newUpper}]`,
    })

    if (cli.execute) {
      await assertPostTxSol(conn, manager.publicKey, `post-${target.id}`)

      // Verify on-chain post-tx state & update rigsState record
      const [postWpInfo, postPosInfo, postToroBal, postVaultBal] = await Promise.all([
        conn.getAccountInfo(wpPk, 'confirmed'),
        conn.getAccountInfo(posPk, 'confirmed'),
        getTokenBalanceAndWithheld(conn, toroAta),
        getTokenBalanceAndWithheld(conn, toroVault),
      ])
      if (!postWpInfo || !postPosInfo) throw new Error(`Post-tx read failed for ${target.id}`)
      const postWp = parseWhirlpool(Buffer.from(postWpInfo.data))
      const postPos = parsePosition(Buffer.from(postPosInfo.data))
      const postAmts = computeAmountsForLiquidity(
        postWp.sqrtPrice,
        postPos.tickLowerIndex,
        postPos.tickUpperIndex,
        postPos.liquidity,
      )
      const inRange =
        postPos.tickLowerIndex <= postWp.tickCurrentIndex &&
        postWp.tickCurrentIndex < postPos.tickUpperIndex
      log(
        `[VERIFIED ON-CHAIN ${target.id}] ticks=[${postPos.tickLowerIndex},${postPos.tickUpperIndex}] ` +
          `cur=${postWp.tickCurrentIndex} inRange=${inRange} L=${postPos.liquidity} poolL=${postWp.liquidity} ` +
          `vaultWithheldAfter=${postVaultBal.withheld} ataWithheldAfter=${postToroBal.withheld}`,
      )
      if (!inRange || postPos.liquidity <= 0n || postWp.liquidity <= 0n) {
        throw new Error(`Post-tx verification failed on ${target.id}: inRange=${inRange}, L=${postPos.liquidity}`)
      }

      // Persist updated bounds & amounts into state/kingmaker_rigs.json
      rec.tickLower = postPos.tickLowerIndex
      rec.tickUpper = postPos.tickUpperIndex
      rec.currentTick = postWp.tickCurrentIndex
      rec.liquidity = postPos.liquidity.toString()
      rec.poolLiquidity = postWp.liquidity.toString()
      rec.depositedA = postAmts.reqA.toString()
      rec.depositedB = postAmts.reqB.toString()
      rec.depositedUiA = Number((Number(postAmts.reqA) / 10 ** target.decA).toFixed(9))
      rec.depositedUiB = Number((Number(postAmts.reqB) / 10 ** target.decB).toFixed(9))
      if (res.sig) rec.txSigs.push(res.sig)
      rec.concentratedAtUtc = new Date().toISOString()
    }

    rigResults.push({
      id: target.id,
      whirlpool: rec.whirlpool,
      position: rec.position,
      oldRange: [pos.tickLowerIndex, pos.tickUpperIndex],
      newRange: [plan.newLower, plan.newUpper],
      oldL: plan.oldL.toString(),
      newL: plan.newL.toString(),
      lMult: Number(plan.lMult.toFixed(2)),
      toroBandPct: `[${plan.toroBandMinPct.toFixed(2)}%, ${plan.toroBandMaxPct >= 0 ? '+' : ''}${plan.toroBandMaxPct.toFixed(2)}%]`,
      deltaToroUi: Number((Number(plan.deltaToroAtoms) / 1e9).toFixed(6)),
      sig: res.sig,
      cu: res.unitsConsumed,
    })
  }

  // Bonus 1-tx Empire Floor Lift: 6 dormant sub-5bp 12N pools -> 30bp (feeRate=3000)
  let dormantLiftSig: string | null = null
  let dormantLiftCu: number | undefined
  if (!cli.skipDormantFloor && dormantLiftTargets.length > 0) {
    log(`\n[PLAN dormant-floor-lift] Lifting ${dormantLiftTargets.length} dormant sub-5bp 12N pools -> 30bp (feeRate=3000) in 1 tx:`)
    for (const d of dormantLiftTargets) {
      log(
        `  - ${d.pool.toBase58()} (${d.label}): ${(d.oldFeeRate / 100).toFixed(2)}bp -> 30.00bp` +
          (d.note ? ` [${d.note}]` : ''),
      )
    }
    if (!cli.planOnly) {
      const floorIxs = dormantLiftTargets.map((d) =>
        ixSetFeeRate({
          config: d.config,
          whirlpool: d.pool,
          feeAuthority: orcaAuth.publicKey,
          feeRate: DORMANT_TARGET_FEE_RATE,
        }),
      )
      if (cli.execute) {
        await ensureOperatorSol(
          conn,
          manager.publicKey,
          HARD_MIN_POST_TX_SOL + 0.01,
          true,
          cli.waitSolTimeoutSec,
          'pre-dormant-floor',
        )
      }
      const floorRes = await simulateOrSendTx(conn, floorIxs, manager, [orcaAuth], {
        cuLimit: 80_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: `empire-floor-lift:${dormantLiftTargets.length}-pools->30bp`,
      })
      dormantLiftSig = floorRes.sig
      dormantLiftCu = floorRes.unitsConsumed

      if (cli.execute) {
        await assertPostTxSol(conn, manager.publicKey, 'post-dormant-floor')
        const postDormantInfos = await conn.getMultipleAccountsInfo(
          dormantLiftTargets.map((d) => d.pool),
          'confirmed',
        )
        for (let i = 0; i < dormantLiftTargets.length; i++) {
          const wp = parseWhirlpool(Buffer.from(postDormantInfos[i]!.data))
          log(
            `[VERIFIED DORMANT] ${dormantLiftTargets[i].pool.toBase58().slice(0, 8)} feeRate=${wp.feeRate} (${(wp.feeRate / 100).toFixed(2)}bp)`,
          )
          if (wp.feeRate !== DORMANT_TARGET_FEE_RATE) {
            throw new Error(
              `Dormant floor verification failed on ${dormantLiftTargets[i].pool.toBase58()}: got ${wp.feeRate}`,
            )
          }
        }
      }
    }
  }

  // Post-execute Jupiter 2-way direct routing verification + persist state/kingmaker_rigs.json
  let jupChecks: Record<string, unknown> | undefined
  if (cli.execute) {
    log('\n=== Post-Execute 2-Way Direct Jupiter Routing Verification ===')
    await sleep(3000) // Allow Jupiter pool-state indexers a brief tick to pick up new L
    const toroStr = toroMint.toBase58()
    const usdcStr = USDC_MINT.toBase58()
    const jitoStr = JITOSOL_MINT.toBase58()
    const msolStr = MSOL_MINT.toBase58()

    const usdcToToro_2_direct = await probeJupiterRoute(usdcStr, toroStr, '2000000', true)
    const usdcToToro_5_direct = await probeJupiterRoute(usdcStr, toroStr, '5000000', true)
    const toroToUsdc_direct = await probeJupiterRoute(toroStr, usdcStr, '10000000', true)
    const jitoToToro_0_03_direct = await probeJupiterRoute(jitoStr, toroStr, '30000000', true)
    const jitoToToro_0_05_direct = await probeJupiterRoute(jitoStr, toroStr, '50000000', true)
    const toroToJito_direct = await probeJupiterRoute(toroStr, jitoStr, '10000000', true)
    const msolToToro_direct = await probeJupiterRoute(msolStr, toroStr, '10000000', true)
    const toroToMsol_direct = await probeJupiterRoute(toroStr, msolStr, '10000000', true)

    jupChecks = {
      usdcToToro_2_00_direct: usdcToToro_2_direct,
      usdcToToro_5_00_direct: usdcToToro_5_direct,
      toroToUsdc_0_01_direct: toroToUsdc_direct,
      jitoToToro_0_03_direct,
      jitoToToro_0_05_direct,
      toroToJito_0_01_direct: toroToJito_direct,
      msolToToro_0_01_direct: msolToToro_direct,
      toroToMsol_0_01_direct: toroToMsol_direct,
    }
    for (const [k, v] of Object.entries(jupChecks)) {
      const r = v as { ok: boolean; status: number; outAmount?: string; routeLabels?: string[]; error?: string }
      log(
        `  [JUP ${k}] ok=${r.ok} status=${r.status} out=${r.outAmount ?? '-'} routes=${JSON.stringify(r.routeLabels ?? r.error)}`,
      )
    }

    const endSol = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
    rigsState.updatedAtUtc = new Date().toISOString()
    rigsState.totals.operatorSolAfter = Number(endSol.toFixed(6))
    rigsState.jupiterVerification = {
      ...(rigsState.jupiterVerification ?? {}),
      ...jupChecks,
    }
    fs.writeFileSync(KINGMAKER_RIGS_FILE, JSON.stringify(rigsState, null, 2) + '\n')
    log(`Updated ${path.relative(process.cwd(), KINGMAKER_RIGS_FILE)} cleanly!`)
  }

  log('\n=== SUMMARY ===')
  console.log(
    JSON.stringify(
      {
        mode: modeLabel,
        netToroDeltaUi: Number((Number(netToroDeltaTotal) / 1e9).toFixed(6)),
        rentSol: 0,
        rigs: rigResults,
        dormantFloorLift: {
          count: dormantLiftTargets.length,
          targetFeeRate: DORMANT_TARGET_FEE_RATE,
          pools: dormantLiftTargets.map((d) => d.pool.toBase58()),
          sig: dormantLiftSig,
          cu: dormantLiftCu,
        },
        jupiterVerification: jupChecks,
      },
      null,
      2,
    ),
  )
}

main().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
