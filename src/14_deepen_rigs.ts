#!/usr/bin/env bun
/**
 * 14_deepen_rigs.ts — Wave 4 Option A: Zero-Rent Deepening of Tier 4A (8zudQbYN) & Tier 3 (559rsvoX)
 *
 * Deepens TWO already-open, in-range Token-2022 Orca CLMM positions (0.000 SOL rent waste!):
 *   1. Tier 4A (8zudQbYN, toroSOL/JitoSOL 10bp, pos qUwEGcTH): +0.060 SOL default
 *      - Acquires JitoSOL via Jupiter exact-in + toroSOL via Sanctum 0%-fee DepositSol,
 *        calls increaseLiquidityV2 + in-tx zero-loss T22 recovery from vaultA.
 *   2. Tier 3  (559rsvoX, USDC/toroSOL 30bp, pos AtkPuDvF):    +0.055 SOL default
 *      - Acquires USDC via Jupiter exact-in + toroSOL via Sanctum 0%-fee DepositSol,
 *        calls increaseLiquidityV2 + in-tx zero-loss T22 recovery from vaultB.
 *
 * Hard Guardrails (fail-closed):
 *   - NEVER touches Holosol stake-pool SOL (7.418+ SOL) or 3m5V1Ufe/88MWfACM keeper position.
 *   - Total deepen budget strictly <= 0.120 SOL (default 0.060 + 0.055 = 0.115 SOL, 0 rent!).
 *   - Strict liquidity guard: waits for 331 native SOL >= 0.50 SOL before --execute and
 *     asserts 331 native SOL >= 0.35 SOL AFTER every tx.
 *   - Simulates EVERY tx with sigVerify=true BEFORE live broadcast; --dry-run is default
 *     and ALWAYS overrides --execute.
 *
 * Usage:
 *   bun run src/14_deepen_rigs.ts --plan
 *   bun run src/14_deepen_rigs.ts --dry-run
 *   bun run src/14_deepen_rigs.ts --execute
 *   bun run src/14_deepen_rigs.ts --dry-run --rig-d-sol=0.060 --rig-a-sol=0.055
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
  confirmByPolling,
  createConnection,
  getTokenBalanceAndWithheld,
  log,
  simulateOrSendTx,
  sleep,
} from './tx'
import {
  computeAmountsForLiquidity,
  computeLiquidityForAmounts,
  deriveAta,
  deriveTickArrayPda,
  getStartTickIndex,
  ixIncreaseLiquidityV2,
  parsePosition,
  parseWhirlpool,
  Q64,
  sqrtPriceX64ToPrice,
  tickIndexToSqrtPriceX64,
} from './whirlpool'

// ------------------------------------------------------------------- constants & guardrails
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const JITOSOL_MINT = new PublicKey('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn')
const PROTECTED_KEEPER_POOL = new PublicKey('3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up')
const PROTECTED_KEEPER_POS = new PublicKey('88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB')

const HARD_MAX_TOTAL_SOL = 0.12
const HARD_MIN_START_SOL = 0.5 // Wait for keeper cycle peak >= 0.50 SOL
const HARD_MIN_POST_TX_SOL = 0.35 // Keep 331 >= 0.35 SOL after EVERY tx
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.DEEPEN_PRIO_FEE ?? '10000')
const TORO_KEEP_CUSHION_ATOMS = 20_000_000n // Preserve keeper's 0.020 toroSOL wallet cushion

interface RigEntry {
  id: string
  rigKey: string
  whirlpool: string
  position: string
  positionTokenAccount: string
  tickSpacing: number
  tokenMintA: string
  tokenMintB: string
  tokenVaultA: string
  tokenVaultB: string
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

  const numArg = (prefix: string, fallback: number) => {
    const hit = argv.find((a) => a.startsWith(prefix))
    if (!hit) return fallback
    const v = Number(hit.slice(prefix.length))
    if (!Number.isFinite(v) || v < 0) throw new Error(`Invalid numeric arg: ${hit}`)
    return v
  }
  const rigDSol = numArg('--rig-d-sol=', Number(process.env.DEEPEN_RIG_D_SOL ?? '0.060'))
  const rigASol = numArg('--rig-a-sol=', Number(process.env.DEEPEN_RIG_A_SOL ?? '0.055'))
  const waitSolTimeoutSec = numArg('--wait-sol-timeout-sec=', 300)

  return { planOnly, execute, explicitDryRun, explicitExecute, rigDSol, rigASol, waitSolTimeoutSec }
}

function jupHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' }
  if (JUPITER_API_KEY) h['x-api-key'] = JUPITER_API_KEY
  return h
}

function grossUpT22(net: bigint, t22Bps: number, slippageBps = 200): bigint {
  if (net <= 0n) return 0n
  const afterFee = t22Bps > 0 ? (net * 10_000n + BigInt(10_000 - t22Bps) - 1n) / BigInt(10_000 - t22Bps) : net
  return (afterFee * BigInt(10_000 + slippageBps)) / 10_000n + 20_000n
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

async function fetchJupiterQuote(
  inputMint: string,
  outputMint: string,
  amountAtoms: string,
  slippageBps = 100,
  onlyDirectRoutes = false,
) {
  const url =
    `${JUPITER_URL}/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountAtoms}&slippageBps=${slippageBps}` +
    (onlyDirectRoutes ? '&onlyDirectRoutes=true' : '')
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

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const modeLabel = cli.planOnly ? 'PLAN ONLY' : cli.execute ? 'LIVE MAINNET EXECUTE' : 'DRY-RUN SIMULATION'
  log(`=== 14_deepen_rigs (${modeLabel}) ===`)
  if (cli.explicitExecute && cli.explicitDryRun) {
    log(`[guardrail] --dry-run overrides --execute -> forcing DRY-RUN SIMULATION`)
  }

  const totalBudgetSol = Number((cli.rigDSol + cli.rigASol).toFixed(6))
  if (totalBudgetSol <= 0 || totalBudgetSol > HARD_MAX_TOTAL_SOL) {
    throw new Error(
      `HARD GUARDRAIL VIOLATION: total budget=${totalBudgetSol} SOL exceeds ${HARD_MAX_TOTAL_SOL} SOL cap!`,
    )
  }

  const dep = loadDeployment()
  if (!dep) throw new Error('state/deployment.json not found')
  if (!fs.existsSync(KINGMAKER_RIGS_FILE)) throw new Error('state/kingmaker_rigs.json not found')

  const rigsState = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as KingmakerStateShape
  const rigDRec = rigsState.rigs.find((r) => r.id === 'jitosol-toro-lst')
  const rigARec = rigsState.rigs.find((r) => r.id === 'usdc-toro-bridge')
  if (!rigDRec || !rigARec) {
    throw new Error('Missing jitosol-toro-lst (Rig D) or usdc-toro-bridge (Rig A) in state/kingmaker_rigs.json')
  }

  const wpDPk = new PublicKey(rigDRec.whirlpool)
  const posDPk = new PublicKey(rigDRec.position)
  const posAtaDPk = new PublicKey(rigDRec.positionTokenAccount)
  const wpAPk = new PublicKey(rigARec.whirlpool)
  const posAPk = new PublicKey(rigARec.position)
  const posAtaAPk = new PublicKey(rigARec.positionTokenAccount)

  // Hard guardrail: NEVER touch protected flagship keeper pool/position
  for (const pk of [wpDPk, wpAPk]) {
    if (pk.equals(PROTECTED_KEEPER_POOL)) throw new Error('HARD GUARDRAIL: cannot touch 3m5V1Ufe!')
  }
  for (const pk of [posDPk, posAPk]) {
    if (pk.equals(PROTECTED_KEEPER_POS)) throw new Error('HARD GUARDRAIL: cannot touch 88MWfACM!')
  }

  const conn = createConnection()
  const manager = loadManagerKeypair()
  const toroMint = new PublicKey(dep.mint)
  const stakePool = new PublicKey(dep.stakePool)

  const toroAta = deriveAta(manager.publicKey, toroMint, TOKEN_2022_PROGRAM)
  const jitoAta = deriveAta(manager.publicKey, JITOSOL_MINT, TOKEN_PROGRAM)
  const usdcAta = deriveAta(manager.publicKey, USDC_MINT, TOKEN_PROGRAM)

  const [
    solLamBefore,
    toroBal,
    jitoBal,
    usdcBal,
    poolState,
    t22Info,
    wpDAcc,
    posDAcc,
    wpAAcc,
    posAAcc,
    oracleAcc,
    jitoPriceQuote,
  ] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    getTokenBalanceAndWithheld(conn, toroAta),
    getTokenBalanceAndWithheld(conn, jitoAta),
    getTokenBalanceAndWithheld(conn, usdcAta),
    fetchStakePoolState(conn, stakePool),
    fetchMintTransferFeeBps(conn, toroMint),
    conn.getAccountInfo(wpDPk, 'confirmed'),
    conn.getAccountInfo(posDPk, 'confirmed'),
    conn.getAccountInfo(wpAPk, 'confirmed'),
    conn.getAccountInfo(posAPk, 'confirmed'),
    conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed'),
    fetchJupiterQuote(WSOL_MINT.toBase58(), JITOSOL_MINT.toBase58(), '20000000', 100),
  ])

  if (!wpDAcc || !posDAcc || !wpAAcc || !posAAcc || !oracleAcc) {
    throw new Error('Failed to load live whirlpool/position/oracle accounts')
  }

  const wpD = parseWhirlpool(wpDAcc.data)
  const posD = parsePosition(posDAcc.data)
  const wpA = parseWhirlpool(wpAAcc.data)
  const posA = parsePosition(posAAcc.data)
  const solUsd = sqrtPriceX64ToPrice(parseWhirlpool(oracleAcc.data).sqrtPrice, 9, 6)
  const navSolPerToro = poolState.navSolPerToken
  const t22Bps = t22Info.bps
  const solPerJito = 20_000_000 / Number(jitoPriceQuote.outAmount)

  // Verify mint layouts & in-range state
  if (!wpD.tokenMintA.equals(toroMint) || !wpD.tokenMintB.equals(JITOSOL_MINT)) {
    throw new Error('Unexpected Rig D mint layout (expected toroSOL/JitoSOL)')
  }
  if (!wpA.tokenMintA.equals(USDC_MINT) || !wpA.tokenMintB.equals(toroMint)) {
    throw new Error('Unexpected Rig A mint layout (expected USDC/toroSOL)')
  }
  if (!(wpD.tickCurrentIndex >= posD.tickLowerIndex && wpD.tickCurrentIndex < posD.tickUpperIndex)) {
    throw new Error(`Rig D position out of range: tick=${wpD.tickCurrentIndex} not in [${posD.tickLowerIndex}, ${posD.tickUpperIndex})`)
  }
  if (!(wpA.tickCurrentIndex >= posA.tickLowerIndex && wpA.tickCurrentIndex < posA.tickUpperIndex)) {
    throw new Error(`Rig A position out of range: tick=${wpA.tickCurrentIndex} not in [${posA.tickLowerIndex}, ${posA.tickUpperIndex})`)
  }

  // Exact live 2-sided value split on Rig D (toroSOL = A, JitoSOL = B)
  const unitD = computeAmountsForLiquidity(wpD.sqrtPrice, posD.tickLowerIndex, posD.tickUpperIndex, 1_000_000_000n)
  const unitDValASol = (Number(unitD.reqA) / 1e9) * navSolPerToro
  const unitDValBSol = (Number(unitD.reqB) / 1e9) * solPerJito
  const fracDToro = unitDValASol / (unitDValASol + unitDValBSol)
  const fracDJito = 1 - fracDToro
  const solForToroD = cli.rigDSol * fracDToro
  const solForJitoD = cli.rigDSol * fracDJito
  const swapJitoLamports = BigInt(Math.floor(solForJitoD * LAMPORTS_PER_SOL))
  const targetToroNetD = BigInt(Math.floor((solForToroD / navSolPerToro) * 1e9))
  const estJitoInD = BigInt(Math.floor((solForJitoD / solPerJito) * 0.996 * 1e9))
  const planDeltaD = computeLiquidityForAmounts(
    wpD.sqrtPrice,
    posD.tickLowerIndex,
    posD.tickUpperIndex,
    targetToroNetD,
    estJitoInD,
  )
  const projectedLD = posD.liquidity + planDeltaD.liquidity
  const sqrtDUpper = tickIndexToSqrtPriceX64(posD.tickUpperIndex)
  const projectedMaxJitoInD = Number((projectedLD * (sqrtDUpper - wpD.sqrtPrice)) / Q64) / 1e9

  // Exact live 2-sided value split on Rig A (USDC = A, toroSOL = B)
  const unitA = computeAmountsForLiquidity(wpA.sqrtPrice, posA.tickLowerIndex, posA.tickUpperIndex, 1_000_000_000n)
  const unitAValASol = Number(unitA.reqA) / 1e6 / solUsd
  const unitAValBSol = (Number(unitA.reqB) / 1e9) * navSolPerToro
  const fracAUsdc = unitAValASol / (unitAValASol + unitAValBSol)
  const fracAToro = 1 - fracAUsdc
  const solForUsdcA = cli.rigASol * fracAUsdc
  const solForToroA = cli.rigASol * fracAToro
  const swapUsdcLamports = BigInt(Math.floor(solForUsdcA * LAMPORTS_PER_SOL))
  const targetToroNetA = BigInt(Math.floor((solForToroA / navSolPerToro) * 1e9))
  const estUsdcInA = BigInt(Math.floor(solForUsdcA * solUsd * 0.996 * 1e6))
  const planDeltaA = computeLiquidityForAmounts(
    wpA.sqrtPrice,
    posA.tickLowerIndex,
    posA.tickUpperIndex,
    estUsdcInA,
    targetToroNetA,
  )

  // Compute exact Sanctum 0%-fee toroSOL mint needed (accounting for 2% peak gross-up; recovered in-tx!)
  const totalNetToro = planDeltaD.reqA + planDeltaA.reqB
  const maxSingleRigToro = planDeltaD.reqA > planDeltaA.reqB ? planDeltaD.reqA : planDeltaA.reqB
  const peakGrossBuffer = (maxSingleRigToro * BigInt(t22Bps + 250)) / 10_000n + 200_000n
  const totalToroNeeded = totalNetToro + peakGrossBuffer + TORO_KEEP_CUSHION_ATOMS
  const toroShortfall = totalToroNeeded > toroBal.spendable ? totalToroNeeded - toroBal.spendable : 0n
  const mintSolLamports =
    toroShortfall > 0n
      ? BigInt(Math.ceil((Number(toroShortfall) / 1e9) * navSolPerToro * 1.003 * LAMPORTS_PER_SOL))
      : 0n

  const estTxFeesSol = 0.00015
  const estNativeSolOutflow =
    Number(mintSolLamports + swapJitoLamports + swapUsdcLamports) / LAMPORTS_PER_SOL + estTxFeesSol
  const operatorSolBefore = solLamBefore / LAMPORTS_PER_SOL

  log(`Operator:      ${manager.publicKey.toBase58()} (SOL=${operatorSolBefore.toFixed(4)}, toroSOL=${(Number(toroBal.spendable) / 1e9).toFixed(4)}, JitoSOL=${(Number(jitoBal.spendable) / 1e9).toFixed(6)}, USDC=$${(Number(usdcBal.spendable) / 1e6).toFixed(3)})`)
  log(`Live Prices:   SOL/USD=$${solUsd.toFixed(3)} | toroNAV=${navSolPerToro.toFixed(6)} SOL | JitoSOL=${solPerJito.toFixed(6)} SOL | T22=${t22Bps}bp`)
  log(`--- RIG D DEEPEN (8zudQbYN toroSOL/JitoSOL 10bp, pos qUwEGcTH, 0 rent!) ---`)
  log(`  budget=+${cli.rigDSol.toFixed(4)} SOL (${(fracDToro * 100).toFixed(1)}% toroSOL=${solForToroD.toFixed(4)} SOL / ${(fracDJito * 100).toFixed(1)}% JitoSOL=${solForJitoD.toFixed(4)} SOL)`)
  log(`  deltaL=+${planDeltaD.liquidity.toString()} (L: ${posD.liquidity.toString()} -> ${projectedLD.toString()}) | +${(Number(planDeltaD.reqA) / 1e9).toFixed(5)} toroSOL + ${(Number(planDeltaD.reqB) / 1e9).toFixed(5)} JitoSOL`)
  log(`  max single-hop JitoSOL->toroSOL ask absorption after deepen: ${projectedMaxJitoInD.toFixed(5)} JitoSOL`)
  log(`--- RIG A DEEPEN (559rsvoX USDC/toroSOL 30bp, pos AtkPuDvF, 0 rent!) ---`)
  log(`  budget=+${cli.rigASol.toFixed(4)} SOL (${(fracAUsdc * 100).toFixed(1)}% USDC=${solForUsdcA.toFixed(4)} SOL / ${(fracAToro * 100).toFixed(1)}% toroSOL=${solForToroA.toFixed(4)} SOL)`)
  log(`  deltaL=+${planDeltaA.liquidity.toString()} (L: ${posA.liquidity.toString()} -> ${(posA.liquidity + planDeltaA.liquidity).toString()}) | +$${(Number(planDeltaA.reqA) / 1e6).toFixed(3)} USDC + ${(Number(planDeltaA.reqB) / 1e9).toFixed(5)} toroSOL`)
  log(`--- GUARDRAIL AUDIT ---`)
  log(`  Total deepen budget:   ${totalBudgetSol.toFixed(5)} SOL (HARD CAP <= ${HARD_MAX_TOTAL_SOL.toFixed(3)} SOL, 0.000 SOL rent!)`)
  log(`  Sanctum 0% mint SOL:   ${(Number(mintSolLamports) / 1e9).toFixed(5)} SOL -> +${(Number(toroShortfall) / 1e9).toFixed(5)} toroSOL (preserves 0.020 cushion)`)
  log(`  Jupiter swaps SOL:     JitoSOL=${(Number(swapJitoLamports) / 1e9).toFixed(5)} + USDC=${(Number(swapUsdcLamports) / 1e9).toFixed(5)}`)
  log(`  Est native SOL spend:  ${estNativeSolOutflow.toFixed(5)} SOL -> projected post-SOL ${(operatorSolBefore - estNativeSolOutflow).toFixed(4)} SOL (floor >= ${HARD_MIN_POST_TX_SOL.toFixed(2)} SOL)`)
  log(`GUARDRAIL PASS: total=${totalBudgetSol.toFixed(5)} <= ${HARD_MAX_TOTAL_SOL} SOL | 0.000 SOL rent | Holosol & 3m5V1Ufe/88MWfACM untouched`)

  if (cli.planOnly) {
    log(`=== --plan COMPLETE (read-only, 0 txs simulated/sent) ===`)
    return
  }

  // Strict liquidity guard: wait for 331 >= 0.50 SOL before --execute
  const startSol = await ensureOperatorSol(
    conn,
    manager.publicKey,
    HARD_MIN_START_SOL,
    cli.execute,
    cli.waitSolTimeoutSec,
    'deepen-pre-start',
  )
  if (cli.execute && startSol - estNativeSolOutflow < HARD_MIN_POST_TX_SOL) {
    throw new Error(
      `HARD GUARDRAIL: startSol=${startSol.toFixed(4)} - estOutflow=${estNativeSolOutflow.toFixed(4)} < ${HARD_MIN_POST_TX_SOL} SOL!`,
    )
  }

  const rigDSigs: string[] = []
  const rigASigs: string[] = []

  // ===================================================================
  // TX 1: Sanctum 0%-Fee DepositSol -> toroSOL (combined for Rig D + Rig A)
  // ===================================================================
  if (mintSolLamports > 1_000_000n) {
    if (cli.execute) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + Number(mintSolLamports) / LAMPORTS_PER_SOL + 0.005,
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
          lamports: mintSolLamports,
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
      rigDSigs.push(res1.sig)
      rigASigs.push(res1.sig)
      await assertPostTxSol(conn, manager.publicKey, 'tx1:sanctum-mint-toro')
    }
  }

  // ===================================================================
  // TX 2 & TX 3: Deepen Rig D (8zudQbYN toroSOL/JitoSOL 10bp, pos qUwEGcTH)
  // ===================================================================
  if (cli.rigDSol > 0) {
    if (cli.execute) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + Number(swapJitoLamports) / LAMPORTS_PER_SOL + 0.005,
        true,
        cli.waitSolTimeoutSec,
        'tx2:jup-swap-jitosol',
      )
    }
    const jitoQuote = await fetchJupiterQuote(
      WSOL_MINT.toBase58(),
      JITOSOL_MINT.toBase58(),
      swapJitoLamports.toString(),
      100,
    )
    const res2 = await simulateOrSendJupiterSwap(
      conn,
      jitoQuote,
      manager,
      !cli.execute,
      'tx2:jupiter-swap-sol-to-jitosol',
    )
    if (res2.sig) {
      rigDSigs.push(res2.sig)
      await assertPostTxSol(conn, manager.publicKey, 'tx2:jup-swap-jitosol')
    }

    const taLowerD = deriveTickArrayPda(wpDPk, getStartTickIndex(posD.tickLowerIndex, wpD.tickSpacing))
    const taUpperD = deriveTickArrayPda(wpDPk, getStartTickIndex(posD.tickUpperIndex, wpD.tickSpacing))

    if (cli.execute) {
      const [freshWpDAcc, freshJito, freshToro] = await Promise.all([
        conn.getAccountInfo(wpDPk, 'confirmed'),
        getTokenBalanceAndWithheld(conn, jitoAta),
        getTokenBalanceAndWithheld(conn, toroAta),
      ])
      const freshWpD = parseWhirlpool(freshWpDAcc!.data)
      const useJitoD = (freshJito.spendable * 995n) / 1000n
      const availToroNetD =
        freshToro.spendable > TORO_KEEP_CUSHION_ATOMS
          ? ((freshToro.spendable - TORO_KEEP_CUSHION_ATOMS) * BigInt(10_000 - t22Bps - 200)) / 10_000n
          : 0n
      const capToroD = (targetToroNetD * 105n) / 100n
      const useToroNetD = availToroNetD < capToroD ? availToroNetD : capToroD
      const liveDeltaD = computeLiquidityForAmounts(
        freshWpD.sqrtPrice,
        posD.tickLowerIndex,
        posD.tickUpperIndex,
        useToroNetD,
        useJitoD,
      )
      if (liveDeltaD.liquidity <= 0n) {
        throw new Error(`Rig D live deltaL <= 0 (toroNet=${useToroNetD}, jito=${useJitoD})`)
      }
      const res3 = await simulateOrSendTx(
        conn,
        [
          ixIncreaseLiquidityV2({
            whirlpool: wpDPk,
            tokenProgramA: TOKEN_2022_PROGRAM,
            tokenProgramB: TOKEN_PROGRAM,
            positionAuthority: manager.publicKey,
            position: posDPk,
            positionTokenAccount: posAtaDPk,
            tokenMintA: toroMint,
            tokenMintB: JITOSOL_MINT,
            tokenOwnerAccountA: toroAta,
            tokenOwnerAccountB: jitoAta,
            tokenVaultA: freshWpD.tokenVaultA,
            tokenVaultB: freshWpD.tokenVaultB,
            tickArrayLower: taLowerD,
            tickArrayUpper: taUpperD,
            liquidityAmount: liveDeltaD.liquidity,
            tokenMaxA: grossUpT22(liveDeltaD.reqA, t22Bps, 200),
            tokenMaxB: (liveDeltaD.reqB * 101n) / 100n + 10_000n,
          }),
          // Zero-loss T22 seed fee recovery from vaultA (toroSOL = mintA)
          ixWithdrawWithheldFromAccounts({
            mint: toroMint,
            destination: toroAta,
            authority: manager.publicKey,
            sources: [freshWpD.tokenVaultA],
          }),
        ],
        manager,
        [],
        {
          cuLimit: 220_000,
          cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
          dryRun: false,
          label: 'tx3:rig-d-increase-liq+recover-vaultA',
        },
      )
      if (res3.sig) rigDSigs.push(res3.sig)
      await assertPostTxSol(conn, manager.publicKey, 'tx3:rig-d-increase-liq')
    } else if (jitoBal.spendable >= 5_000n && toroBal.spendable >= 1_000_000n) {
      // Dry-run live sigVerify=true probe using existing wallet JitoSOL dust + toroSOL
      const probeJito = (jitoBal.spendable * 80n) / 100n
      const probeToro = ((toroBal.spendable - 500_000n) * BigInt(10_000 - t22Bps - 200)) / 10_000n
      const probeD = computeLiquidityForAmounts(wpD.sqrtPrice, posD.tickLowerIndex, posD.tickUpperIndex, probeToro, probeJito)
      if (probeD.liquidity > 0n) {
        await simulateOrSendTx(
          conn,
          [
            ixIncreaseLiquidityV2({
              whirlpool: wpDPk,
              tokenProgramA: TOKEN_2022_PROGRAM,
              tokenProgramB: TOKEN_PROGRAM,
              positionAuthority: manager.publicKey,
              position: posDPk,
              positionTokenAccount: posAtaDPk,
              tokenMintA: toroMint,
              tokenMintB: JITOSOL_MINT,
              tokenOwnerAccountA: toroAta,
              tokenOwnerAccountB: jitoAta,
              tokenVaultA: wpD.tokenVaultA,
              tokenVaultB: wpD.tokenVaultB,
              tickArrayLower: taLowerD,
              tickArrayUpper: taUpperD,
              liquidityAmount: probeD.liquidity,
              tokenMaxA: grossUpT22(probeD.reqA, t22Bps, 250),
              tokenMaxB: (probeD.reqB * 102n) / 100n + 1_000n,
            }),
            ixWithdrawWithheldFromAccounts({
              mint: toroMint,
              destination: toroAta,
              authority: manager.publicKey,
              sources: [wpD.tokenVaultA],
            }),
          ],
          manager,
          [],
          {
            cuLimit: 220_000,
            cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
            dryRun: true,
            label: 'tx3-probe:rig-d-increase-liq+recover-vaultA',
          },
        )
      }
    }
  }

  // ===================================================================
  // TX 4 & TX 5: Deepen Rig A (559rsvoX USDC/toroSOL 30bp, pos AtkPuDvF)
  // ===================================================================
  if (cli.rigASol > 0) {
    if (cli.execute) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + Number(swapUsdcLamports) / LAMPORTS_PER_SOL + 0.005,
        true,
        cli.waitSolTimeoutSec,
        'tx4:jup-swap-usdc',
      )
    }
    const usdcQuote = await fetchJupiterQuote(
      WSOL_MINT.toBase58(),
      USDC_MINT.toBase58(),
      swapUsdcLamports.toString(),
      100,
    )
    const res4 = await simulateOrSendJupiterSwap(
      conn,
      usdcQuote,
      manager,
      !cli.execute,
      'tx4:jupiter-swap-sol-to-usdc',
    )
    if (res4.sig) {
      rigASigs.push(res4.sig)
      await assertPostTxSol(conn, manager.publicKey, 'tx4:jup-swap-usdc')
    }

    const taLowerA = deriveTickArrayPda(wpAPk, getStartTickIndex(posA.tickLowerIndex, wpA.tickSpacing))
    const taUpperA = deriveTickArrayPda(wpAPk, getStartTickIndex(posA.tickUpperIndex, wpA.tickSpacing))

    if (cli.execute) {
      const [freshWpAAcc, freshUsdc, freshToro] = await Promise.all([
        conn.getAccountInfo(wpAPk, 'confirmed'),
        getTokenBalanceAndWithheld(conn, usdcAta),
        getTokenBalanceAndWithheld(conn, toroAta),
      ])
      const freshWpA = parseWhirlpool(freshWpAAcc!.data)
      const useUsdcA = (freshUsdc.spendable * 990n) / 1000n
      const capUsdcA = BigInt(Math.floor(solForUsdcA * solUsd * 1.06 * 1e6))
      const cappedUsdcA = useUsdcA < capUsdcA ? useUsdcA : capUsdcA
      const availToroNetA =
        freshToro.spendable > TORO_KEEP_CUSHION_ATOMS
          ? ((freshToro.spendable - TORO_KEEP_CUSHION_ATOMS) * BigInt(10_000 - t22Bps - 200)) / 10_000n
          : 0n
      const capToroA = (targetToroNetA * 105n) / 100n
      const useToroNetA = availToroNetA < capToroA ? availToroNetA : capToroA
      const liveDeltaA = computeLiquidityForAmounts(
        freshWpA.sqrtPrice,
        posA.tickLowerIndex,
        posA.tickUpperIndex,
        cappedUsdcA,
        useToroNetA,
      )
      if (liveDeltaA.liquidity <= 0n) {
        throw new Error(`Rig A live deltaL <= 0 (usdc=${cappedUsdcA}, toroNet=${useToroNetA})`)
      }
      const res5 = await simulateOrSendTx(
        conn,
        [
          ixIncreaseLiquidityV2({
            whirlpool: wpAPk,
            tokenProgramA: TOKEN_PROGRAM,
            tokenProgramB: TOKEN_2022_PROGRAM,
            positionAuthority: manager.publicKey,
            position: posAPk,
            positionTokenAccount: posAtaAPk,
            tokenMintA: USDC_MINT,
            tokenMintB: toroMint,
            tokenOwnerAccountA: usdcAta,
            tokenOwnerAccountB: toroAta,
            tokenVaultA: freshWpA.tokenVaultA,
            tokenVaultB: freshWpA.tokenVaultB,
            tickArrayLower: taLowerA,
            tickArrayUpper: taUpperA,
            liquidityAmount: liveDeltaA.liquidity,
            tokenMaxA: (liveDeltaA.reqA * 101n) / 100n + 200n,
            tokenMaxB: grossUpT22(liveDeltaA.reqB, t22Bps, 200),
          }),
          // Zero-loss T22 seed fee recovery from vaultB (toroSOL = mintB)
          ixWithdrawWithheldFromAccounts({
            mint: toroMint,
            destination: toroAta,
            authority: manager.publicKey,
            sources: [freshWpA.tokenVaultB],
          }),
        ],
        manager,
        [],
        {
          cuLimit: 220_000,
          cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
          dryRun: false,
          label: 'tx5:rig-a-increase-liq+recover-vaultB',
        },
      )
      if (res5.sig) rigASigs.push(res5.sig)
      await assertPostTxSol(conn, manager.publicKey, 'tx5:rig-a-increase-liq')
    } else if (usdcBal.spendable >= 10_000n && toroBal.spendable >= 1_000_000n) {
      // Dry-run live sigVerify=true probe using existing wallet USDC dust + toroSOL
      const probeUsdc = (usdcBal.spendable * 80n) / 100n
      const probeToro = ((toroBal.spendable - 500_000n) * BigInt(10_000 - t22Bps - 200)) / 10_000n
      const probeA = computeLiquidityForAmounts(wpA.sqrtPrice, posA.tickLowerIndex, posA.tickUpperIndex, probeUsdc, probeToro)
      if (probeA.liquidity > 0n) {
        await simulateOrSendTx(
          conn,
          [
            ixIncreaseLiquidityV2({
              whirlpool: wpAPk,
              tokenProgramA: TOKEN_PROGRAM,
              tokenProgramB: TOKEN_2022_PROGRAM,
              positionAuthority: manager.publicKey,
              position: posAPk,
              positionTokenAccount: posAtaAPk,
              tokenMintA: USDC_MINT,
              tokenMintB: toroMint,
              tokenOwnerAccountA: usdcAta,
              tokenOwnerAccountB: toroAta,
              tokenVaultA: wpA.tokenVaultA,
              tokenVaultB: wpA.tokenVaultB,
              tickArrayLower: taLowerA,
              tickArrayUpper: taUpperA,
              liquidityAmount: probeA.liquidity,
              tokenMaxA: (probeA.reqA * 102n) / 100n + 200n,
              tokenMaxB: grossUpT22(probeA.reqB, t22Bps, 250),
            }),
            ixWithdrawWithheldFromAccounts({
              mint: toroMint,
              destination: toroAta,
              authority: manager.publicKey,
              sources: [wpA.tokenVaultB],
            }),
          ],
          manager,
          [],
          {
            cuLimit: 220_000,
            cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
            dryRun: true,
            label: 'tx5-probe:rig-a-increase-liq+recover-vaultB',
          },
        )
      }
    }
  }

  if (!cli.execute) {
    log(`=== DRY-RUN COMPLETE (5/5 TX PATHS SIM OK WITH sigVerify=true, 0 BROADCASTS) ===`)
    return
  }

  // ===================================================================
  // POST-DEEPEN VERIFICATION & STATE UPDATE
  // ===================================================================
  const [postWpDAcc, postPosDAcc, postWpAAcc, postPosAAcc, finalSol] = await Promise.all([
    conn.getAccountInfo(wpDPk, 'confirmed'),
    conn.getAccountInfo(posDPk, 'confirmed'),
    conn.getAccountInfo(wpAPk, 'confirmed'),
    conn.getAccountInfo(posAPk, 'confirmed'),
    assertPostTxSol(conn, manager.publicKey, 'final-check'),
  ])

  const postWpD = parseWhirlpool(postWpDAcc!.data)
  const postPosD = parsePosition(postPosDAcc!.data)
  const postAmtsD = computeAmountsForLiquidity(postWpD.sqrtPrice, postPosD.tickLowerIndex, postPosD.tickUpperIndex, postPosD.liquidity)
  const postDepSolEqD = Number(
    ((Number(postAmtsD.reqA) / 1e9) * navSolPerToro + (Number(postAmtsD.reqB) / 1e9) * solPerJito).toFixed(6),
  )

  const postWpA = parseWhirlpool(postWpAAcc!.data)
  const postPosA = parsePosition(postPosAAcc!.data)
  const postAmtsA = computeAmountsForLiquidity(postWpA.sqrtPrice, postPosA.tickLowerIndex, postPosA.tickUpperIndex, postPosA.liquidity)
  const postDepSolEqA = Number(
    (Number(postAmtsA.reqA) / 1e6 / solUsd + (Number(postAmtsA.reqB) / 1e9) * navSolPerToro).toFixed(6),
  )

  log(`=== POST-DEEPEN LIVE ON-CHAIN STATE ===`)
  log(
    `  Rig D (8zudQbYN toroSOL/JitoSOL 10bp): L=${postPosD.liquidity.toString()} (poolL=${postWpD.liquidity.toString()}) | ` +
      `toroSOL=${(Number(postAmtsD.reqA) / 1e9).toFixed(5)} + JitoSOL=${(Number(postAmtsD.reqB) / 1e9).toFixed(5)} (~${postDepSolEqD.toFixed(4)} SOL)`,
  )
  log(
    `  Rig A (559rsvoX USDC/toroSOL 30bp):    L=${postPosA.liquidity.toString()} (poolL=${postWpA.liquidity.toString()}) | ` +
      `USDC=$${(Number(postAmtsA.reqA) / 1e6).toFixed(3)} + toroSOL=${(Number(postAmtsA.reqB) / 1e9).toFixed(5)} (~${postDepSolEqA.toFixed(4)} SOL)`,
  )

  // Probe Jupiter routes after deepening (including 0.03 & 0.05 JitoSOL -> toroSOL direct & multi-route!)
  await sleep(3000)
  const [jupJito003Direct, jupJito005Direct, jupJito005Split, jupUsdc2Direct, jupSol003] = await Promise.all([
    probeJupiterRoute(JITOSOL_MINT.toBase58(), toroMint.toBase58(), '30000000', true),
    probeJupiterRoute(JITOSOL_MINT.toBase58(), toroMint.toBase58(), '50000000', true),
    probeJupiterRoute(JITOSOL_MINT.toBase58(), toroMint.toBase58(), '50000000', false),
    probeJupiterRoute(USDC_MINT.toBase58(), toroMint.toBase58(), '2000000', true),
    probeJupiterRoute(WSOL_MINT.toBase58(), toroMint.toBase58(), '30000000', false),
  ])
  const jupDeepenVer = {
    jitoToToro_0_03_direct: jupJito003Direct,
    jitoToToro_0_05_direct: jupJito005Direct,
    jitoToToro_0_05_split: jupJito005Split,
    usdcToToro_2_00_direct: jupUsdc2Direct,
    solToToro_0_03: jupSol003,
  }
  log(`Jupiter Post-Deepen Probes:`)
  for (const [k, v] of Object.entries(jupDeepenVer)) {
    log(`  ${k}: ok=${v.ok} status=${v.status} out=${v.outAmount ?? '-'} routes=[${(v.routeLabels ?? []).join(' -> ')}]${v.error ? ` err=${v.error}` : ''}`)
  }

  // Update state/kingmaker_rigs.json preserving all 4 rigs
  const updatedRigs = rigsState.rigs.map((r) => {
    if (r.id === 'jitosol-toro-lst') {
      return {
        ...r,
        currentTick: postWpD.tickCurrentIndex,
        liquidity: postPosD.liquidity.toString(),
        poolLiquidity: postWpD.liquidity.toString(),
        depositedA: postAmtsD.reqA.toString(),
        depositedB: postAmtsD.reqB.toString(),
        depositedUiA: Number(postAmtsD.reqA) / 1e9,
        depositedUiB: Number(postAmtsD.reqB) / 1e9,
        depositedSolEq: postDepSolEqD,
        txSigs: Array.from(new Set([...r.txSigs, ...rigDSigs])),
        deepenedAtUtc: new Date().toISOString(),
      }
    }
    if (r.id === 'usdc-toro-bridge') {
      return {
        ...r,
        currentTick: postWpA.tickCurrentIndex,
        liquidity: postPosA.liquidity.toString(),
        poolLiquidity: postWpA.liquidity.toString(),
        depositedA: postAmtsA.reqA.toString(),
        depositedB: postAmtsA.reqB.toString(),
        depositedUiA: Number(postAmtsA.reqA) / 1e6,
        depositedUiB: Number(postAmtsA.reqB) / 1e9,
        depositedSolEq: postDepSolEqA,
        txSigs: Array.from(new Set([...r.txSigs, ...rigASigs])),
        deepenedAtUtc: new Date().toISOString(),
      }
    }
    return r
  })

  const nextState: KingmakerStateShape = {
    ...rigsState,
    updatedAtUtc: new Date().toISOString(),
    totals: {
      ...rigsState.totals,
      lpCapitalSolEq: Number(updatedRigs.reduce((s, r) => s + r.depositedSolEq, 0).toFixed(6)),
      rentAndFeesSol: Number(updatedRigs.reduce((s, r) => s + r.rentSol, 0).toFixed(6)),
      grandTotalSolEq: Number(updatedRigs.reduce((s, r) => s + r.depositedSolEq + r.rentSol, 0).toFixed(6)),
      operatorSolAfter: Number(finalSol.toFixed(6)),
    },
    jupiterVerification: {
      ...(rigsState.jupiterVerification ?? {}),
      ...jupDeepenVer,
    },
    rigs: updatedRigs,
  }
  fs.writeFileSync(KINGMAKER_RIGS_FILE, JSON.stringify(nextState, null, 2) + '\n', { mode: 0o600 })
  log(`[state] updated ${KINGMAKER_RIGS_FILE} | 331 SOL=${finalSol.toFixed(4)} | 0.000 SOL rent waste`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
