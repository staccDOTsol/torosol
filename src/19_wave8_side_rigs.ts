#!/usr/bin/env bun
/**
 * 19_wave8_side_rigs.ts — Wave 8: Full 7-Side-Rig Audit + Zero-Rent, 0%-T22-Loss Reposition
 *                         of G4Az8rND (INF/toroSOL -> asymmetric [-3.0%, +1.0%])
 *                         & 6hJBEo9z (SOL/toroSOL 600bp FOMO shield -> 2.7x tight [+0.15%, +5.4%])
 *
 * Wave 8 (#286) Actions:
 *   1. Full on-chain audit of ALL 7 non-flagship toroSOL side rigs (559rsvoX, ENoKoKnK,
 *      6hJBEo9z, 8zudQbYN, 4nvwGThs, Acke3PCD, G4Az8rND) + Flagship 3m5V1Ufe (read-only):
 *      live ticks, % to discount/premium edge vs NAV, L, TVL/100bp, inRange, vaultWithheld,
 *      and 2-way direct Jupiter routing.
 *   2. CRITICAL FIX — Rig G (G4Az8rND, INF/toroSOL, ts=8, 15bp, mintB=toroSOL INVERTED):
 *      Atomically repositions [848, 1216] (W=368t, goes OOR at -264bp, started ±1.8%) ->
 *      asymmetric [-3.0%, +1.0%] around live NAV ([848, 1256], W=408t, stays in-range straight
 *      across -215bp Double-Burn & -260bp Sanctum redeem on 0.00-0.64bp INF hop!).
 *      Uses ixRepositionLiquidityV2 + in-tx ixWithdrawWithheldFromAccounts([toroAta, vaultB])
 *      = 0 rent (same tick array 704), 0% T22 loss, 100% INF deployed, returns ~0.0038 toroSOL!
 *   3. FOMO SHIELD CONCENTRATION — Rig C (6hJBEo9z, SOL/toroSOL, ts=64, 600bp, INVERTED):
 *      Atomically tightens overly-wide [-4288, -2880] (W=1408t, 65% dead capital in +5.4%..+15.3%)
 *      -> [-3392, -2880] (W=512t, [+0.15%, +5.42%] vs NAV), lifting L ~2.70x (323M -> ~872M) and
 *      depth density $0.13 -> $0.35/100bp at 0 rent (same tick array -5632), 0% T22 loss, and
 *      ~0.00006 SOL WSOL delta (auto-closed in-tx)!
 *   4. Leaves already-optimal rigs untouched (559rsvoX, 8zudQbYN, 4nvwGThs, Acke3PCD, ENoKoKnK)
 *      — zero unnecessary churn, zero organic withheld disturbance (ENoKoKnK organic withheld
 *      preserved for Keeper v2.58 burn!).
 *
 * Hard Guardrails (fail-closed):
 *   - NEVER touches Holosol stake-pool SOL (8.42+ SOL) or Flagship 3m5V1Ufe / 88MWfACM.
 *   - Zero new tick arrays allowed (0 rent invariant).
 *   - Refuses to touch any vault with non-zero organic withheld before reposition.
 *   - Waits for 331 native SOL >= 0.22 SOL (keeper idle window) before --execute and asserts
 *     331 >= 0.18 SOL strictly after EVERY tx.
 *   - Simulates EVERY tx with sigVerify=true BEFORE live broadcast; --dry-run is default and
 *     ALWAYS overrides --execute.
 *
 * Usage:
 *   bun run src/19_wave8_side_rigs.ts --audit
 *   bun run src/19_wave8_side_rigs.ts --plan
 *   bun run src/19_wave8_side_rigs.ts --dry-run
 *   bun run src/19_wave8_side_rigs.ts --execute
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
} from '@solana/spl-token'
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  loadDeployment,
  loadManagerKeypair,
  SOL_USDC_ORACLE_POOL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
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
  parsePosition,
  parseWhirlpool,
  priceToTickIndex,
  sqrtPriceX64ToPrice,
  tickIndexToSqrtPriceX64,
} from './whirlpool'

// ------------------------------------------------------------------- constants & hard guardrails
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const INF_MINT = new PublicKey('5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm')
const JITOSOL_MINT = new PublicKey('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn')
const MSOL_MINT = new PublicKey('mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So')
const USDC_MINT_PK = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const USDT_MINT_PK = new PublicKey('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB')

const PROTECTED_KEEPER_POOL = new PublicKey('3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up')
const PROTECTED_KEEPER_POS = new PublicKey('88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB')

const HARD_MIN_START_SOL = 0.22 // Catch keeper idle window (wsolAta closed & ample SOL cushion)
const HARD_MIN_POST_TX_SOL = 0.18 // Hard floor per #286
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.WAVE8_PRIO_FEE ?? '10000')
const FOMO_TARGET_WIDTH_TICKS = 512 // 8 * 64 = ~5.1% FOMO ask shield above tickUpper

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
  const auditOnly = argv.includes('--audit')
  const planOnly = argv.includes('--plan')
  const explicitDryRun = argv.includes('--dry-run')
  const explicitExecute = argv.includes('--execute')
  // --dry-run ALWAYS overrides --execute; default is dry-run
  const execute = explicitExecute && !explicitDryRun && !planOnly && !auditOnly
  const skipFomo = argv.includes('--skip-fomo')

  const numArg = (prefix: string, fallback: number) => {
    const hit = argv.find((a) => a.startsWith(prefix))
    if (!hit) return fallback
    const v = Number(hit.slice(prefix.length))
    if (!Number.isFinite(v) || v < 0) throw new Error(`Invalid numeric arg: ${hit}`)
    return v
  }
  const waitSolTimeoutSec = numArg('--wait-sol-timeout-sec=', 180)

  return { auditOnly, planOnly, execute, explicitDryRun, explicitExecute, skipFomo, waitSolTimeoutSec }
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
    if (res.status !== 429) return res
    lastRes = res
    await sleep(1100 * (attempt + 1))
  }
  return lastRes!
}

async function fetchSolRateViaJup(mint: PublicKey): Promise<number> {
  if (mint.equals(WSOL_MINT)) return 1.0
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
  onlyDirectRoutes = true,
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
      `[guardrail-wait] ${label}: operator native SOL=${sol.toFixed(4)} < ${minSol.toFixed(2)} SOL — waiting 2s (${elapsed.toFixed(0)}s/${timeoutSec}s)...`,
    )
    await sleep(2000)
  }
}

async function assertPostTxSol(conn: Connection, operator: PublicKey, label: string): Promise<number> {
  const sol = (await conn.getBalance(operator, 'confirmed')) / LAMPORTS_PER_SOL
  log(`[post-tx balance] ${label}: operator native SOL=${sol.toFixed(4)} (hard floor=${HARD_MIN_POST_TX_SOL.toFixed(2)} SOL)`)
  if (sol < HARD_MIN_POST_TX_SOL) {
    throw new Error(
      `HARD GUARDRAIL BREACH after ${label}: operator native SOL=${sol.toFixed(4)} < ${HARD_MIN_POST_TX_SOL} SOL! Halting immediately.`,
    )
  }
  return sol
}

interface RigAuditRow {
  id: string
  whirlpool: string
  pair: string
  feeBps: number
  inRange: boolean
  tickLower: number
  tickCurrent: number
  tickUpper: number
  widthTicks: number
  spotVsNavBp: number
  toroMinVsNavBp: number
  toroMaxVsNavBp: number
  distToDiscountEdgeBp: number
  distToPremiumEdgeBp: number
  liquidity: string
  tvlUsd: number
  usdPer100bp: number
  vaultWithheldToro: number
  action: string
}

async function auditAllRigs(
  conn: Connection,
  rigsState: KingmakerStateShape,
  navSol: number,
  solUsd: number,
  symToSolRate: Record<string, number>,
): Promise<RigAuditRow[]> {
  const symDec: Record<string, number> = {
    SOL: 9,
    USDC: 6,
    USDT: 6,
    JitoSOL: 9,
    mSOL: 9,
    INF: 9,
    toroSOL: 9,
  }
  const wpInfos = await conn.getMultipleAccountsInfo(
    rigsState.rigs.map((r) => new PublicKey(r.whirlpool)),
    'confirmed',
  )
  const posInfos = await conn.getMultipleAccountsInfo(
    rigsState.rigs.map((r) => new PublicKey(r.position)),
    'confirmed',
  )
  const rows: RigAuditRow[] = []

  for (let i = 0; i < rigsState.rigs.length; i++) {
    const r = rigsState.rigs[i]
    const wp = parseWhirlpool(Buffer.from(wpInfos[i]!.data))
    const pos = parsePosition(Buffer.from(posInfos[i]!.data))
    const decA = symDec[r.tokenSymbolA] ?? 9
    const decB = symDec[r.tokenSymbolB] ?? 9
    const toroIsA = r.tokenSymbolA === 'toroSOL'
    const counterSym = toroIsA ? r.tokenSymbolB : r.tokenSymbolA
    const counterSolRate = symToSolRate[counterSym]
    const navPriceBinA = toroIsA ? navSol / counterSolRate : counterSolRate / navSol

    const curP = sqrtPriceX64ToPrice(wp.sqrtPrice, decA, decB)
    const lowP = sqrtPriceX64ToPrice(tickIndexToSqrtPriceX64(pos.tickLowerIndex), decA, decB)
    const highP = sqrtPriceX64ToPrice(tickIndexToSqrtPriceX64(pos.tickUpperIndex), decA, decB)
    const spotVsNavBp = Math.round((toroIsA ? curP / navPriceBinA - 1 : navPriceBinA / curP - 1) * 10_000)
    const toroMinVsNavBp = Math.round((toroIsA ? lowP / navPriceBinA - 1 : navPriceBinA / highP - 1) * 10_000)
    const toroMaxVsNavBp = Math.round((toroIsA ? highP / navPriceBinA - 1 : navPriceBinA / lowP - 1) * 10_000)

    const amts = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const uiA = Number(amts.reqA) / 10 ** decA
    const uiB = Number(amts.reqB) / 10 ** decB
    const tvlUsd = (uiA * symToSolRate[r.tokenSymbolA] + uiB * symToSolRate[r.tokenSymbolB]) * solUsd
    const widthTicks = pos.tickUpperIndex - pos.tickLowerIndex
    const usdPer100bp = widthTicks > 0 ? tvlUsd / (widthTicks / 100) : 0
    const inRange = pos.tickLowerIndex <= wp.tickCurrentIndex && wp.tickCurrentIndex < pos.tickUpperIndex
    const toroVault = toroIsA ? wp.tokenVaultA : wp.tokenVaultB
    const vBal = await getTokenBalanceAndWithheld(conn, toroVault)

    let action = 'KEEP (already optimal)'
    if (r.id === 'inf-toro-lst' && toroMinVsNavBp > -290) {
      action = 'REPOSITION -> asymmetric [-3.0%, +1.0%] vs NAV'
    } else if (r.id === 'sol-toro-fomo-rig' && widthTicks > FOMO_TARGET_WIDTH_TICKS + 128) {
      action = `TIGHTEN FOMO shield W=${widthTicks}t -> ${FOMO_TARGET_WIDTH_TICKS}t (~2.7x L)`
    }

    rows.push({
      id: r.id,
      whirlpool: r.whirlpool,
      pair: r.pair,
      feeBps: wp.feeRate / 100,
      inRange,
      tickLower: pos.tickLowerIndex,
      tickCurrent: wp.tickCurrentIndex,
      tickUpper: pos.tickUpperIndex,
      widthTicks,
      spotVsNavBp,
      toroMinVsNavBp,
      toroMaxVsNavBp,
      distToDiscountEdgeBp: spotVsNavBp - toroMinVsNavBp,
      distToPremiumEdgeBp: toroMaxVsNavBp - spotVsNavBp,
      liquidity: pos.liquidity.toString(),
      tvlUsd: Number(tvlUsd.toFixed(2)),
      usdPer100bp: Number(usdPer100bp.toFixed(2)),
      vaultWithheldToro: Number((Number(vBal.withheld) / 1e9).toFixed(7)),
      action,
    })
  }
  return rows
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const modeLabel = cli.auditOnly
    ? 'AUDIT ONLY'
    : cli.planOnly
      ? 'PLAN ONLY'
      : cli.execute
        ? 'LIVE MAINNET EXECUTE'
        : 'DRY-RUN SIMULATION'
  log(`=== 19_wave8_side_rigs (${modeLabel}) ===`)
  if (cli.explicitExecute && cli.explicitDryRun) {
    log('[guardrail] --dry-run overrides --execute -> forcing DRY-RUN SIMULATION')
  }

  const dep = loadDeployment()
  if (!dep) throw new Error('state/deployment.json not found')
  if (!fs.existsSync(KINGMAKER_RIGS_FILE)) throw new Error('state/kingmaker_rigs.json not found')

  const rigsState = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as KingmakerStateShape
  const conn = createConnection()
  const manager = loadManagerKeypair()
  const toroMint = new PublicKey(dep.mint)
  const stakePoolPk = new PublicKey(dep.stakePool)
  const toroAta = deriveAta(manager.publicKey, toroMint, TOKEN_2022_PROGRAM)
  const wsolAta = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)

  // Live Sanctum NAV, T22 bps, SOL/USD, LST rates (sequential/paced for Jupiter 429 safety)
  const [sp, t22Info, oracleInfo, flagWpInfo, flagPosInfo] = await Promise.all([
    fetchStakePoolState(conn, stakePoolPk),
    fetchMintTransferFeeBps(conn, toroMint),
    conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed'),
    conn.getAccountInfo(PROTECTED_KEEPER_POOL, 'confirmed'),
    conn.getAccountInfo(PROTECTED_KEEPER_POS, 'confirmed'),
  ])
  if (!oracleInfo || !flagWpInfo || !flagPosInfo) throw new Error('Missing oracle or flagship pool state')
  const jitoSolRate = await fetchSolRateViaJup(JITOSOL_MINT)
  await sleep(300)
  const msolSolRate = await fetchSolRateViaJup(MSOL_MINT)
  await sleep(300)
  const infSolRate = await fetchSolRateViaJup(INF_MINT)

  const navSol = Number(sp.totalLamports) / Number(sp.poolTokenSupply)
  const solUsd = sqrtPriceX64ToPrice(parseWhirlpool(Buffer.from(oracleInfo.data)).sqrtPrice, 9, 6)
  const t22Bps = t22Info.bps
  const flagWp = parseWhirlpool(Buffer.from(flagWpInfo.data))
  const flagPos = parsePosition(Buffer.from(flagPosInfo.data))
  const flagInRange =
    flagPos.tickLowerIndex <= flagWp.tickCurrentIndex && flagWp.tickCurrentIndex < flagPos.tickUpperIndex

  const symToSolRate: Record<string, number> = {
    SOL: 1.0,
    USDC: 1 / solUsd,
    USDT: 1 / solUsd,
    JitoSOL: jitoSolRate,
    mSOL: msolSolRate,
    INF: infSolRate,
    toroSOL: navSol,
  }

  log(
    `Live: NAV=${navSol.toFixed(6)} SOL (+${((navSol - 1) * 100).toFixed(2)}%, $${(navSol * solUsd).toFixed(2)}), ` +
      `SOL=$${solUsd.toFixed(2)}, INF=${infSolRate.toFixed(5)} SOL, Jito=${jitoSolRate.toFixed(5)}, mSOL=${msolSolRate.toFixed(5)}, T22=${t22Bps}bp`,
  )
  log(
    `Flagship 3m5V1Ufe (PROTECTED, READ-ONLY): ticks=[${flagPos.tickLowerIndex},${flagWp.tickCurrentIndex},${flagPos.tickUpperIndex}] ` +
      `inRange=${flagInRange} L=${flagPos.liquidity}`,
  )

  const preAudit = await auditAllRigs(conn, rigsState, navSol, solUsd, symToSolRate)
  log('\n=== PRE-WAVE-8 AUDIT OF ALL 7 SIDE RIGS ===')
  for (const row of preAudit) {
    log(
      `  ${row.id.padEnd(18)} ${row.whirlpool.slice(0, 8)} ${row.pair.padEnd(17)} ` +
        `ticks=[${row.tickLower},${row.tickCurrent},${row.tickUpper}] W=${row.widthTicks}t ` +
        `spot=${row.spotVsNavBp >= 0 ? '+' : ''}${row.spotVsNavBp}bp ` +
        `band=[${row.toroMinVsNavBp},${row.toroMaxVsNavBp >= 0 ? '+' : ''}${row.toroMaxVsNavBp}]bp ` +
        `inRange=${row.inRange} L=${row.liquidity} $${row.usdPer100bp}/100bp wh=${row.vaultWithheldToro} -> ${row.action}`,
    )
  }

  if (cli.auditOnly) {
    console.log(JSON.stringify({ mode: modeLabel, navSol, flagshipInRange: flagInRange, preAudit }, null, 2))
    return
  }

  const startSol = await ensureOperatorSol(
    conn,
    manager.publicKey,
    HARD_MIN_START_SOL,
    cli.execute,
    cli.waitSolTimeoutSec,
    'start',
  )
  log(`Operator 331=${manager.publicKey.toBase58()} nativeSOL=${startSol.toFixed(4)}`)

  const actionsExecuted: Record<string, unknown>[] = []

  // =========================================================================
  // ACTION 1: G4Az8rND (INF/toroSOL, ts=8, 15bp, mintA=INF, mintB=toroSOL INVERTED)
  // Reposition to asymmetric [-3.0%, +1.0%] around live NAV (0 rent, 0% T22 loss!)
  // =========================================================================
  {
    const rec = rigsState.rigs.find((r) => r.id === 'inf-toro-lst')
    if (!rec) throw new Error('inf-toro-lst not found in state/kingmaker_rigs.json')
    const wpPk = new PublicKey(rec.whirlpool)
    const posPk = new PublicKey(rec.position)
    const posTokenAta = new PublicKey(rec.positionTokenAccount)
    if (wpPk.equals(PROTECTED_KEEPER_POOL) || posPk.equals(PROTECTED_KEEPER_POS)) {
      throw new Error('HARD GUARDRAIL: refusing to touch protected keeper pool/position!')
    }

    const infAta = deriveAta(manager.publicKey, INF_MINT, TOKEN_PROGRAM)
    const [wpInfo, posInfo] = await conn.getMultipleAccountsInfo([wpPk, posPk], 'confirmed')
    if (!wpInfo || !posInfo) throw new Error('Missing G4Az8rND whirlpool or position on-chain')
    const wp = parseWhirlpool(Buffer.from(wpInfo.data))
    const pos = parsePosition(Buffer.from(posInfo.data))
    const ts = wp.tickSpacing // 8
    const vaultBInfo = await getTokenBalanceAndWithheld(conn, wp.tokenVaultB)
    if (vaultBInfo.withheld > 0n) {
      throw new Error(
        `GUARDRAIL: G4Az8rND vaultB already has organic withheld=${vaultBInfo.withheld}; refusing to sweep organic fee!`,
      )
    }

    // INVERTED: price B/A = toroSOL per INF = infSolRate / toroSolPrice
    // toro +1.0% vs NAV -> lower tick; toro -3.0% vs NAV -> upper tick
    const navPriceBinA = infSolRate / navSol
    const newLower = alignTickFloor(priceToTickIndex(navPriceBinA / 1.01, 9, 9), ts)
    const newUpper = alignTickCeil(priceToTickIndex(navPriceBinA / 0.97, 9, 9), ts)
    if (!(newLower < wp.tickCurrentIndex && wp.tickCurrentIndex < newUpper)) {
      throw new Error(`G4Az8rND computed [${newLower},${newUpper}] does not enclose cur=${wp.tickCurrentIndex}!`)
    }

    const exStartLo = getStartTickIndex(pos.tickLowerIndex, ts)
    const exStartHi = getStartTickIndex(pos.tickUpperIndex, ts)
    const newStartLo = getStartTickIndex(newLower, ts)
    const newStartHi = getStartTickIndex(newUpper, ts)
    const newTaLo = deriveTickArrayPda(wpPk, newStartLo)
    const newTaHi = deriveTickArrayPda(wpPk, newStartHi)
    const taCheck = await conn.getMultipleAccountsInfo([newTaLo, newTaHi], 'confirmed')
    if (!taCheck[0] || !taCheck[1]) {
      throw new Error(`ZERO-RENT GUARDRAIL: G4Az8rND tick array missing for starts=[${newStartLo},${newStartHi}]!`)
    }

    const ex = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const availInf = ex.reqA > 50n ? ex.reqA - 50n : ex.reqA
    const availToro = ex.reqB // strictly <= existing toroSOL (draws ZERO wallet toroSOL!)
    const { liquidity: newL, reqA: newA, reqB: newB } = computeLiquidityForAmounts(
      wp.sqrtPrice,
      newLower,
      newUpper,
      availInf,
      availToro,
    )
    if (newL <= 0n) throw new Error('G4Az8rND computed newL <= 0')

    const lowP = sqrtPriceX64ToPrice(tickIndexToSqrtPriceX64(newLower), 9, 9)
    const highP = sqrtPriceX64ToPrice(tickIndexToSqrtPriceX64(newUpper), 9, 9)
    const toroMinBp = Math.round((navPriceBinA / highP - 1) * 10_000)
    const toroMaxBp = Math.round((navPriceBinA / lowP - 1) * 10_000)

    log(
      `\n[PLAN 1: inf-toro-lst] G4Az8rND (INF/toroSOL, ts=${ts})\n` +
        `  Ticks: [${pos.tickLowerIndex}, ${pos.tickUpperIndex}] (W=${pos.tickUpperIndex - pos.tickLowerIndex}t) -> ` +
        `[${newLower}, ${newUpper}] (W=${newUpper - newLower}t, cur=${wp.tickCurrentIndex}, toroVsNav=[${toroMinBp}bp, +${toroMaxBp}bp])\n` +
        `  L: ${pos.liquidity} -> ${newL} (${(Number(newL) / Number(pos.liquidity)).toFixed(2)}x)\n` +
        `  INF: ${(Number(ex.reqA) / 1e9).toFixed(6)} -> ${(Number(newA) / 1e9).toFixed(6)} | ` +
        `toroSOL: ${(Number(ex.reqB) / 1e9).toFixed(6)} -> ${(Number(newB) / 1e9).toFixed(6)} ` +
        `(returns +${(Number(ex.reqB - newB) / 1e9).toFixed(6)} toroSOL to 331!)\n` +
        `  tickArrays=[${newStartLo},${newStartHi}] (0 rent) | vaultWithheldBefore=${vaultBInfo.withheld}`,
    )

    if (!cli.planOnly) {
      const ixs: TransactionInstruction[] = [
        createAssociatedTokenAccountIdempotentInstruction(
          manager.publicKey,
          infAta,
          manager.publicKey,
          INF_MINT,
          TOKEN_PROGRAM,
        ),
        ixRepositionLiquidityV2({
          whirlpool: wpPk,
          tokenProgramA: TOKEN_PROGRAM,
          tokenProgramB: TOKEN_2022_PROGRAM,
          positionAuthority: manager.publicKey,
          funder: manager.publicKey,
          position: posPk,
          positionTokenAccount: posTokenAta,
          tokenMintA: wp.tokenMintA,
          tokenMintB: wp.tokenMintB,
          tokenOwnerAccountA: infAta,
          tokenOwnerAccountB: toroAta,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          existingTickArrayLower: deriveTickArrayPda(wpPk, exStartLo),
          existingTickArrayUpper: deriveTickArrayPda(wpPk, exStartHi),
          newTickArrayLower: newTaLo,
          newTickArrayUpper: newTaHi,
          newTickLowerIndex: newLower,
          newTickUpperIndex: newUpper,
          newLiquidityAmount: newL,
          existingRangeTokenMinA: 0n,
          existingRangeTokenMinB: 0n,
          newRangeTokenMaxA: (newA * 102n) / 100n + 1_000n,
          newRangeTokenMaxB: grossUpT22(newB, t22Bps, 200),
        }),
        ixWithdrawWithheldFromAccounts({
          mint: toroMint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [toroAta, wp.tokenVaultB],
        }),
      ]

      if (cli.execute) {
        await ensureOperatorSol(conn, manager.publicKey, HARD_MIN_START_SOL, true, cli.waitSolTimeoutSec, 'pre-inf')
      }
      const res = await simulateOrSendTx(conn, ixs, manager, [], {
        cuLimit: 180_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: `wave8:inf-toro-lst:[${newLower},${newUpper}]`,
      })

      if (cli.execute) {
        await assertPostTxSol(conn, manager.publicKey, 'post-inf')
        const [pWpI, pPosI, pAtaBal, pVaultBal] = await Promise.all([
          conn.getAccountInfo(wpPk, 'confirmed'),
          conn.getAccountInfo(posPk, 'confirmed'),
          getTokenBalanceAndWithheld(conn, toroAta),
          getTokenBalanceAndWithheld(conn, wp.tokenVaultB),
        ])
        const pWp = parseWhirlpool(Buffer.from(pWpI!.data))
        const pPos = parsePosition(Buffer.from(pPosI!.data))
        const pAmts = computeAmountsForLiquidity(pWp.sqrtPrice, pPos.tickLowerIndex, pPos.tickUpperIndex, pPos.liquidity)
        const inRange = pPos.tickLowerIndex <= pWp.tickCurrentIndex && pWp.tickCurrentIndex < pPos.tickUpperIndex
        log(
          `[VERIFIED G4Az8rND] ticks=[${pPos.tickLowerIndex},${pWp.tickCurrentIndex},${pPos.tickUpperIndex}] ` +
            `inRange=${inRange} L=${pPos.liquidity} poolL=${pWp.liquidity} ` +
            `vaultWithheldAfter=${pVaultBal.withheld} ataWithheldAfter=${pAtaBal.withheld}`,
        )
        if (!inRange || pPos.liquidity <= 0n || pWp.liquidity <= 0n) {
          throw new Error(`Post-tx check failed on G4Az8rND!`)
        }
        rec.tickLower = pPos.tickLowerIndex
        rec.tickUpper = pPos.tickUpperIndex
        rec.currentTick = pWp.tickCurrentIndex
        rec.liquidity = pPos.liquidity.toString()
        rec.poolLiquidity = pWp.liquidity.toString()
        rec.depositedA = pAmts.reqA.toString()
        rec.depositedB = pAmts.reqB.toString()
        rec.depositedUiA = Number((Number(pAmts.reqA) / 1e9).toFixed(9))
        rec.depositedUiB = Number((Number(pAmts.reqB) / 1e9).toFixed(9))
        if (res.sig) rec.txSigs.push(res.sig)
        rec.concentratedAtUtc = new Date().toISOString()
      }

      actionsExecuted.push({
        id: 'inf-toro-lst',
        whirlpool: rec.whirlpool,
        position: rec.position,
        oldRange: [pos.tickLowerIndex, pos.tickUpperIndex],
        newRange: [newLower, newUpper],
        toroVsNavBp: [toroMinBp, toroMaxBp],
        oldL: pos.liquidity.toString(),
        newL: newL.toString(),
        deltaToroUi: Number((Number(newB - ex.reqB) / 1e9).toFixed(6)),
        rentSol: 0,
        sig: res.sig,
        cu: res.unitsConsumed,
      })
    }
  }

  // =========================================================================
  // ACTION 2: 6hJBEo9z (SOL/toroSOL, ts=64, 600bp FOMO Shield, mintA=WSOL, mintB=toroSOL INVERTED)
  // Tighten overly-wide [-4288, -2880] (W=1408t) -> [-3392, -2880] (W=512t, ~2.70x L!)
  // =========================================================================
  if (!cli.skipFomo) {
    const rec = rigsState.rigs.find((r) => r.id === 'sol-toro-fomo-rig')
    if (!rec) throw new Error('sol-toro-fomo-rig not found in state/kingmaker_rigs.json')
    const wpPk = new PublicKey(rec.whirlpool)
    const posPk = new PublicKey(rec.position)
    const posTokenAta = new PublicKey(rec.positionTokenAccount)
    if (wpPk.equals(PROTECTED_KEEPER_POOL) || posPk.equals(PROTECTED_KEEPER_POS)) {
      throw new Error('HARD GUARDRAIL: refusing to touch protected keeper pool/position!')
    }

    const [wpInfo, posInfo] = await conn.getMultipleAccountsInfo([wpPk, posPk], 'confirmed')
    if (!wpInfo || !posInfo) throw new Error('Missing 6hJBEo9z whirlpool or position on-chain')
    const wp = parseWhirlpool(Buffer.from(wpInfo.data))
    const pos = parsePosition(Buffer.from(posInfo.data))
    const ts = wp.tickSpacing // 64
    const vaultBInfo = await getTokenBalanceAndWithheld(conn, wp.tokenVaultB)
    if (vaultBInfo.withheld > 0n) {
      throw new Error(
        `GUARDRAIL: 6hJBEo9z vaultB already has organic withheld=${vaultBInfo.withheld}; refusing to sweep organic fee!`,
      )
    }

    // Keep tickUpper = pos.tickUpperIndex (-2880, right above cur=-2882 so it remains ~99.5% ask toroSOL)
    // Tighten tickLower from -4288 (+15.3% dead zone) -> tickUpper - 512 (-3392, +5.4% active FOMO zone!)
    const newUpper = pos.tickUpperIndex
    const newLower = newUpper - FOMO_TARGET_WIDTH_TICKS
    if (!(newLower < wp.tickCurrentIndex && wp.tickCurrentIndex < newUpper)) {
      throw new Error(`6hJBEo9z computed [${newLower},${newUpper}] does not enclose cur=${wp.tickCurrentIndex}!`)
    }

    const exStartLo = getStartTickIndex(pos.tickLowerIndex, ts)
    const exStartHi = getStartTickIndex(pos.tickUpperIndex, ts)
    const newStartLo = getStartTickIndex(newLower, ts)
    const newStartHi = getStartTickIndex(newUpper, ts)
    const newTaLo = deriveTickArrayPda(wpPk, newStartLo)
    const newTaHi = deriveTickArrayPda(wpPk, newStartHi)
    const taCheck = await conn.getMultipleAccountsInfo([newTaLo, newTaHi], 'confirmed')
    if (!taCheck[0] || !taCheck[1]) {
      throw new Error(`ZERO-RENT GUARDRAIL: 6hJBEo9z tick array missing for starts=[${newStartLo},${newStartHi}]!`)
    }

    const ex = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    // Allow tiny WSOL top-up (<= 0.001 SOL) so 100% of existing 0.019 toroSOL stays deployed!
    const maxSolForFomo = 1_000_000n // 0.001 SOL hard cap
    const { liquidity: newL, reqA: newA, reqB: newB } = computeLiquidityForAmounts(
      wp.sqrtPrice,
      newLower,
      newUpper,
      maxSolForFomo,
      ex.reqB > 50n ? ex.reqB - 50n : ex.reqB,
    )
    if (newL <= pos.liquidity) {
      throw new Error(`6hJBEo9z newL=${newL} <= oldL=${pos.liquidity}`)
    }

    const navPriceBinA = 1 / navSol
    const lowP = sqrtPriceX64ToPrice(tickIndexToSqrtPriceX64(newLower), 9, 9)
    const highP = sqrtPriceX64ToPrice(tickIndexToSqrtPriceX64(newUpper), 9, 9)
    const toroMinBp = Math.round((navPriceBinA / highP - 1) * 10_000)
    const toroMaxBp = Math.round((navPriceBinA / lowP - 1) * 10_000)
    const extraSolLamports = newA > ex.reqA ? newA - ex.reqA : 0n
    const wrapLamports = newA + 100_000n // wrap ~0.0002 SOL, unused balance + ATA rent refunded by closeAccount in-tx!

    log(
      `\n[PLAN 2: sol-toro-fomo-rig] 6hJBEo9z (SOL/toroSOL, ts=${ts}, 600bp FOMO Shield)\n` +
        `  Ticks: [${pos.tickLowerIndex}, ${pos.tickUpperIndex}] (W=${pos.tickUpperIndex - pos.tickLowerIndex}t) -> ` +
        `[${newLower}, ${newUpper}] (W=${newUpper - newLower}t, cur=${wp.tickCurrentIndex}, toroVsNav=[+${toroMinBp}bp, +${toroMaxBp}bp])\n` +
        `  L: ${pos.liquidity} -> ${newL} (${(Number(newL) / Number(pos.liquidity)).toFixed(2)}x)\n` +
        `  SOL: ${(Number(ex.reqA) / 1e9).toFixed(6)} -> ${(Number(newA) / 1e9).toFixed(6)} (+${(Number(extraSolLamports) / 1e9).toFixed(6)} SOL) | ` +
        `toroSOL: ${(Number(ex.reqB) / 1e9).toFixed(6)} -> ${(Number(newB) / 1e9).toFixed(6)}\n` +
        `  tickArrays=[${newStartLo},${newStartHi}] (0 rent) | vaultWithheldBefore=${vaultBInfo.withheld}`,
    )

    if (!cli.planOnly) {
      if (cli.execute) {
        await ensureOperatorSol(conn, manager.publicKey, HARD_MIN_START_SOL, true, cli.waitSolTimeoutSec, 'pre-fomo')
      }
      // Check whether wsolAta already exists AFTER waiting for keeper idle window so closeAccount refunds 100% rent!
      const wsolPreInfo = await conn.getAccountInfo(wsolAta, 'confirmed')
      const ixs: TransactionInstruction[] = [
        createAssociatedTokenAccountIdempotentInstruction(
          manager.publicKey,
          wsolAta,
          manager.publicKey,
          WSOL_MINT,
          TOKEN_PROGRAM,
        ),
        SystemProgram.transfer({
          fromPubkey: manager.publicKey,
          toPubkey: wsolAta,
          lamports: wrapLamports,
        }),
        createSyncNativeInstruction(wsolAta, TOKEN_PROGRAM),
        ixRepositionLiquidityV2({
          whirlpool: wpPk,
          tokenProgramA: TOKEN_PROGRAM,
          tokenProgramB: TOKEN_2022_PROGRAM,
          positionAuthority: manager.publicKey,
          funder: manager.publicKey,
          position: posPk,
          positionTokenAccount: posTokenAta,
          tokenMintA: wp.tokenMintA,
          tokenMintB: wp.tokenMintB,
          tokenOwnerAccountA: wsolAta,
          tokenOwnerAccountB: toroAta,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          existingTickArrayLower: deriveTickArrayPda(wpPk, exStartLo),
          existingTickArrayUpper: deriveTickArrayPda(wpPk, exStartHi),
          newTickArrayLower: newTaLo,
          newTickArrayUpper: newTaHi,
          newTickLowerIndex: newLower,
          newTickUpperIndex: newUpper,
          newLiquidityAmount: newL,
          existingRangeTokenMinA: 0n,
          existingRangeTokenMinB: 0n,
          newRangeTokenMaxA: (newA * 105n) / 100n + 20_000n,
          newRangeTokenMaxB: grossUpT22(newB, t22Bps, 200),
        }),
        ixWithdrawWithheldFromAccounts({
          mint: toroMint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [toroAta, wp.tokenVaultB],
        }),
        // Close WSOL ATA to immediately refund ATA rent + unused lamports back to 331 native SOL!
        ...(wsolPreInfo
          ? []
          : [createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM)]),
      ]

      const res = await simulateOrSendTx(conn, ixs, manager, [], {
        cuLimit: 180_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: `wave8:sol-toro-fomo-rig:[${newLower},${newUpper}]`,
      })

      if (cli.execute) {
        await assertPostTxSol(conn, manager.publicKey, 'post-fomo')
        const [pWpI, pPosI, pAtaBal, pVaultBal] = await Promise.all([
          conn.getAccountInfo(wpPk, 'confirmed'),
          conn.getAccountInfo(posPk, 'confirmed'),
          getTokenBalanceAndWithheld(conn, toroAta),
          getTokenBalanceAndWithheld(conn, wp.tokenVaultB),
        ])
        const pWp = parseWhirlpool(Buffer.from(pWpI!.data))
        const pPos = parsePosition(Buffer.from(pPosI!.data))
        const pAmts = computeAmountsForLiquidity(pWp.sqrtPrice, pPos.tickLowerIndex, pPos.tickUpperIndex, pPos.liquidity)
        const inRange = pPos.tickLowerIndex <= pWp.tickCurrentIndex && pWp.tickCurrentIndex < pPos.tickUpperIndex
        log(
          `[VERIFIED 6hJBEo9z] ticks=[${pPos.tickLowerIndex},${pWp.tickCurrentIndex},${pPos.tickUpperIndex}] ` +
            `inRange=${inRange} L=${pPos.liquidity} poolL=${pWp.liquidity} ` +
            `vaultWithheldAfter=${pVaultBal.withheld} ataWithheldAfter=${pAtaBal.withheld}`,
        )
        if (!inRange || pPos.liquidity <= 0n || pWp.liquidity <= 0n) {
          throw new Error(`Post-tx check failed on 6hJBEo9z!`)
        }
        rec.tickLower = pPos.tickLowerIndex
        rec.tickUpper = pPos.tickUpperIndex
        rec.currentTick = pWp.tickCurrentIndex
        rec.liquidity = pPos.liquidity.toString()
        rec.poolLiquidity = pWp.liquidity.toString()
        rec.depositedA = pAmts.reqA.toString()
        rec.depositedB = pAmts.reqB.toString()
        rec.depositedUiA = Number((Number(pAmts.reqA) / 1e9).toFixed(9))
        rec.depositedUiB = Number((Number(pAmts.reqB) / 1e9).toFixed(9))
        if (res.sig) rec.txSigs.push(res.sig)
        rec.concentratedAtUtc = new Date().toISOString()
      }

      actionsExecuted.push({
        id: 'sol-toro-fomo-rig',
        whirlpool: rec.whirlpool,
        position: rec.position,
        oldRange: [pos.tickLowerIndex, pos.tickUpperIndex],
        newRange: [newLower, newUpper],
        toroVsNavBp: [toroMinBp, toroMaxBp],
        oldL: pos.liquidity.toString(),
        newL: newL.toString(),
        lMult: Number((Number(newL) / Number(pos.liquidity)).toFixed(2)),
        extraSolUi: Number((Number(extraSolLamports) / 1e9).toFixed(6)),
        rentSol: 0,
        sig: res.sig,
        cu: res.unitsConsumed,
      })
    }
  }

  // Post-execute verification across ALL 8 rigs + paced 2-way Jupiter direct quotes
  let postAudit: RigAuditRow[] | undefined
  let jupChecks: Record<string, unknown> | undefined
  if (cli.execute) {
    log('\n=== POST-EXECUTE VERIFICATION (ALL 8 RIGS + 2-WAY JUPITER DIRECT) ===')
    await sleep(3000)
    postAudit = await auditAllRigs(conn, rigsState, navSol, solUsd, symToSolRate)
    for (const row of postAudit) {
      log(
        `  [POST ${row.id.padEnd(18)}] ticks=[${row.tickLower},${row.tickCurrent},${row.tickUpper}] ` +
          `inRange=${row.inRange} L=${row.liquidity} band=[${row.toroMinVsNavBp},${row.toroMaxVsNavBp >= 0 ? '+' : ''}${row.toroMaxVsNavBp}]bp $${row.usdPer100bp}/100bp`,
      )
      if (!row.inRange || BigInt(row.liquidity) <= 0n) {
        throw new Error(`POST-VERIFY FAILED: ${row.id} inRange=${row.inRange}, L=${row.liquidity}`)
      }
    }

    const toroStr = toroMint.toBase58()
    const pairs: [string, string, string, string][] = [
      ['sol', WSOL_MINT.toBase58(), '10000000', '10000000'],
      ['usdc', USDC_MINT_PK.toBase58(), '2000000', '10000000'],
      ['usdt', USDT_MINT_PK.toBase58(), '1000000', '10000000'],
      ['jito', JITOSOL_MINT.toBase58(), '10000000', '10000000'],
      ['msol', MSOL_MINT.toBase58(), '10000000', '10000000'],
      ['inf', INF_MINT.toBase58(), '10000000', '10000000'],
    ]
    jupChecks = {}
    for (const [key, mintStr, buyAmt, sellAmt] of pairs) {
      const buy = await probeJupiterRoute(mintStr, toroStr, buyAmt, true)
      await sleep(700)
      const sell = await probeJupiterRoute(toroStr, mintStr, sellAmt, true)
      await sleep(700)
      jupChecks[`${key}ToToro_direct`] = buy
      jupChecks[`toroTo${key[0].toUpperCase()}${key.slice(1)}_direct`] = sell
      log(
        `  [JUP ${key}] buy=${buy.status}(${JSON.stringify(buy.routeLabels ?? buy.error)}) | ` +
          `sell=${sell.status}(${JSON.stringify(sell.routeLabels ?? sell.error)})`,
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
        navSol: Number(navSol.toFixed(6)),
        flagshipProtected: { pool: PROTECTED_KEEPER_POOL.toBase58(), inRange: flagInRange, L: flagPos.liquidity.toString() },
        actionsExecuted,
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
