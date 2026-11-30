#!/usr/bin/env bun
/**
 * 22_side_rig_sol_recycle.ts — Wave 8.1 Closed-Loop Side-Rig SOL Recycler
 *
 * Closes the thermodynamic loop when side-rig cross-arbs accumulate quote tokens (USDC, JitoSOL)
 * while 3m5V1Ufe lpSOL runs thin and Keeper v2.59 cleanly pauses on totalSolAvail < 0.010 SOL.
 *
 * Zero-Rent, 0%-T22-Loss 5-Tx Sequence (keeping 331 >= 0.185 SOL at EVERY step!):
 *   1. Close 1 verified empty non-core SPL ATA 6Jrrws5T... (pSYRpDqr, #319) -> +0.001488 SOL
 *      immediately lifting 331 from ~0.1850 -> ~0.1865 SOL before any other tx runs.
 *   2. 559rsvoX (USDC/toroSOL, ts=64): atomic ixRepositionLiquidityV2 [23296,24128] -> [23168,24000]
 *      + in-tx ixWithdrawWithheldFromAccounts([toroAta, vaultB]) -> leaves >=$2.25 USDC + >=0.029 toroSOL
 *      in-range (L ~397M, 0 rent, 0% T22 loss), freeing ~$2.58 USDC.
 *   3. 8zudQbYN (toroSOL/JitoSOL, ts=8): atomic ixRepositionLiquidityV2 [-216,192] -> [-192,208]
 *      + in-tx ixWithdrawWithheldFromAccounts([toroAta, vaultA]) -> leaves >=0.0165 JitoSOL + >=0.033 toroSOL
 *      in-range (L ~2.51B >= 2.1B, 0 rent, 0% T22 loss), freeing ~0.0146 JitoSOL.
 *   4. Jupiter direct swap (onlyDirectRoutes=true, wrapAndUnwrapSol=true, prioFee=10_000):
 *      freed USDC (~$2.58) -> native SOL (~+0.0359 SOL).
 *   5. Jupiter direct swap (onlyDirectRoutes=true, wrapAndUnwrapSol=true, prioFee=10_000):
 *      freed JitoSOL (~0.0152) -> native SOL (~+0.0200 SOL).
 *   Total recycled into 331 native SOL: ~+0.057 SOL (0.1850 -> ~0.242 SOL), automatically enabling
 *   Keeper v2.59 (SOL_DEPLOY_FLOOR=0.185) to deploy into 3m5V1Ufe and re-ignite 16.5s Muleta waves!
 *
 * Hard Guardrails (fail-closed):
 *   - NEVER touches Holosol stake-pool SOL (8.4197 SOL) or Flagship 3m5V1Ufe / 88MWfACM.
 *   - NEVER closes core ATAs (USDC, USDT, JitoSOL, mSOL, INF, toroSOL).
 *   - Zero new tick arrays allowed (0 rent invariant).
 *   - Refuses to touch any vault with non-zero organic withheld before reposition.
 *   - Strictly preserves 331 >= 0.185 SOL after EVERY tx (pre-check + post-tx assert).
 *   - Simulates EVERY tx with sigVerify=true BEFORE live broadcast; --dry-run is default and
 *     ALWAYS overrides --execute.
 *
 * Usage:
 *   bun run src/22_side_rig_sol_recycle.ts --plan
 *   bun run src/22_side_rig_sol_recycle.ts --dry-run
 *   bun run src/22_side_rig_sol_recycle.ts --execute
 */

import fs from 'node:fs'
import path from 'node:path'
import { createCloseAccountInstruction } from '@solana/spl-token'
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
  ixRepositionLiquidityV2,
  parsePosition,
  parseWhirlpool,
  sqrtPriceX64ToPrice,
  tickIndexToSqrtPriceX64,
} from './whirlpool'

// ------------------------------------------------------------------- constants & hard guardrails
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const JITOSOL_MINT = new PublicKey('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn')
const EMPTY_NON_CORE_ATA = new PublicKey('6Jrrws5TmFTb4eCa63A4yNnaSCC62yvvHYspK3KW4SEd')
const EMPTY_NON_CORE_MINT = new PublicKey('pSYRpDqr847kB2nD5ZhjcPsHLV2ZpUxweXm1MwiSTcc')

const PROTECTED_KEEPER_POOL = new PublicKey('3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up')
const PROTECTED_KEEPER_POS = new PublicKey('88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB')

const HARD_MIN_POST_TX_SOL = 0.185 // Strict #321 floor (>= 0.185 SOL at all times!)
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.RECYCLE_PRIO_FEE ?? '10000')

// Target post-trim remaining quote depths (strictly >= #321 floors: >=$2.20 USDC / >=0.025 toro, >=0.016 Jito / >=0.030 toro, L>=2.1B)
const TARGET_REM_USDC_ATOMS = 2_250_000n // $2.25 USDC remaining in 559rsvoX
const TARGET_REM_JITO_ATOMS = 16_500_000n // 0.0165 JitoSOL remaining in 8zudQbYN
const MIN_REM_USDC_TORO_ATOMS = 25_000_000n // >= 0.025 toroSOL in 559rsvoX
const MIN_REM_JITO_TORO_ATOMS = 30_000_000n // >= 0.030 toroSOL in 8zudQbYN
const MIN_REM_JITO_L = 2_100_000_000n // >= 2.1B L in 8zudQbYN

const RIG_A_NEW_LOWER = 23168 // W=832t (13*64), same tickArray 22528 (0 rent), band ~[-546bp, +274bp] vs NAV
const RIG_A_NEW_UPPER = 24000
const RIG_D_NEW_LOWER = -192 // W=400t (50*8), same tickArrays [-704, 0] (0 rent), band ~[-338bp, +56bp] vs NAV
const RIG_D_NEW_UPPER = 208

interface RigEntry {
  id: string
  pair: string
  whirlpool: string
  position: string
  positionTokenAccount: string
  tickSpacing: number
  tickLower: number
  tickUpper: number
  currentTick: number
  liquidity: string
  poolLiquidity: string
  depositedA: string
  depositedB: string
  depositedUiA: number
  depositedUiB: number
  txSigs: string[]
  recycledAtUtc?: string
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
  return { planOnly, execute, explicitDryRun, explicitExecute }
}

function jupHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' }
  if (JUPITER_API_KEY) h['x-api-key'] = JUPITER_API_KEY
  return h
}

async function fetchJupWithRetry(url: string, init: RequestInit): Promise<Response> {
  let lastErr: Error | null = null
  let lastRes: Response | null = null
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(url, init)
      if (res.status !== 429 && res.status < 500) return res
      lastRes = res
    } catch (e) {
      lastErr = e as Error
    }
    await sleep(1100 * (attempt + 1))
  }
  if (lastRes) return lastRes
  throw lastErr ?? new Error(`Jupiter fetch failed: ${url}`)
}

async function fetchJupiterQuote(
  inputMint: string,
  outputMint: string,
  amountAtoms: string,
  slippageBps = 75,
  onlyDirectRoutes = true,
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

async function simulateOrSendJupiterSwap(
  conn: Connection,
  quoteResponse: Record<string, unknown>,
  payer: Keypair,
  dryRun: boolean,
  label: string,
  allowInsufficientInDryRun = false,
): Promise<{ sig: string | null; unitsConsumed?: number; txBytes: number; dryRunNote?: string }> {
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
  const rawTx = Buffer.from(vtx.serialize())

  const sim = await conn.simulateTransaction(vtx, { sigVerify: true, commitment: 'confirmed' })
  if (sim.value.err) {
    const logs = sim.value.logs ?? []
    const errStr = JSON.stringify(sim.value.err)
    const isInsufficient =
      logs.some((l) => /insufficient funds|0x1788/i.test(l)) || errStr.includes('"Custom":6024')
    if (dryRun && allowInsufficientInDryRun && isInsufficient) {
      log(
        `SIM BUILT [${label}] bytes=${rawTx.length} (expected InsufficientFunds in dry-run before prior trim tx broadcasts; full sigVerify=true runs right after trim in --execute)`,
      )
      return { sig: null, txBytes: rawTx.length, dryRunNote: 'expected_insufficient_before_trim' }
    }
    log(`SIM FAILED [${label}]: ${JSON.stringify(sim.value.err)}`)
    for (const l of logs) log(`  | ${l}`)
    throw new Error(`Simulation failed for ${label}: ${JSON.stringify(sim.value.err)}`)
  }
  log(`SIM OK [${label}] bytes=${rawTx.length} cu=${sim.value.unitsConsumed ?? '?'} (${dryRun ? 'DRY-RUN' : 'BROADCASTING'})`)
  if (dryRun) return { sig: null, unitsConsumed: sim.value.unitsConsumed ?? undefined, txBytes: rawTx.length }

  const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true })
  log(`SENT [${label}] ${sig}`)
  const conf = await confirmByPolling(conn, sig, swapJson.lastValidBlockHeight, 90_000, rawTx)
  if (conf.err) {
    throw new Error(`TX FAILED [${label}] ${sig}: ${JSON.stringify(conf.err)}`)
  }
  log(`CONFIRMED [${label}] ${sig}`)
  return { sig, unitsConsumed: sim.value.unitsConsumed ?? undefined, txBytes: rawTx.length }
}

function grossUpT22(net: bigint, t22Bps: number, slippageBps = 200): bigint {
  if (net <= 0n) return 0n
  const afterFee = t22Bps > 0 ? (net * 10_000n + BigInt(10_000 - t22Bps) - 1n) / BigInt(10_000 - t22Bps) : net
  return (afterFee * BigInt(10_000 + slippageBps)) / 10_000n + 50_000n
}

async function assertMinSol(conn: Connection, operator: PublicKey, label: string, minSol = HARD_MIN_POST_TX_SOL): Promise<number> {
  const sol = (await conn.getBalance(operator, 'confirmed')) / LAMPORTS_PER_SOL
  log(`[sol-check] ${label}: 331 native SOL=${sol.toFixed(6)} (floor=${minSol.toFixed(3)} SOL)`)
  if (sol < minSol) {
    throw new Error(`HARD GUARDRAIL BREACH [${label}]: 331 SOL=${sol.toFixed(6)} < ${minSol.toFixed(3)} SOL!`)
  }
  return sol
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const modeLabel = cli.planOnly ? 'PLAN ONLY' : cli.execute ? 'LIVE MAINNET EXECUTE' : 'DRY-RUN SIMULATION'
  log(`=== 22_side_rig_sol_recycle (${modeLabel}) ===`)
  if (cli.explicitExecute && cli.explicitDryRun) {
    log('[guardrail] --dry-run overrides --execute -> forcing DRY-RUN SIMULATION')
  }

  const dep = loadDeployment()
  if (!dep) throw new Error('state/deployment.json not found')
  if (!fs.existsSync(KINGMAKER_RIGS_FILE)) throw new Error('state/kingmaker_rigs.json not found')

  const rigsState = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as KingmakerStateShape
  const rigARec = rigsState.rigs.find((r) => r.id === 'usdc-toro-bridge')
  const rigDRec = rigsState.rigs.find((r) => r.id === 'jitosol-toro-lst')
  if (!rigARec || !rigDRec) throw new Error('Missing usdc-toro-bridge or jitosol-toro-lst in kingmaker_rigs.json')

  for (const r of [rigARec, rigDRec]) {
    if (r.whirlpool === PROTECTED_KEEPER_POOL.toBase58() || r.position === PROTECTED_KEEPER_POS.toBase58()) {
      throw new Error('HARD GUARDRAIL: refusing to touch protected flagship keeper pool/position!')
    }
  }

  const conn = createConnection()
  const manager = loadManagerKeypair()
  const toroMint = new PublicKey(dep.mint)
  const stakePoolPk = new PublicKey(dep.stakePool)
  const toroAta = deriveAta(manager.publicKey, toroMint, TOKEN_2022_PROGRAM)
  const usdcAta = deriveAta(manager.publicKey, USDC_MINT, TOKEN_PROGRAM)
  const jitoAta = deriveAta(manager.publicKey, JITOSOL_MINT, TOKEN_PROGRAM)

  const [sp, t22Info, oracleInfo, startSolLam, emptyAtaInfo] = await Promise.all([
    fetchStakePoolState(conn, stakePoolPk),
    fetchMintTransferFeeBps(conn, toroMint),
    conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed'),
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getParsedAccountInfo(EMPTY_NON_CORE_ATA, 'confirmed'),
  ])
  if (!oracleInfo) throw new Error('SOL/USDC oracle pool missing')
  const navSol = Number(sp.totalLamports) / Number(sp.poolTokenSupply)
  const solUsd = sqrtPriceX64ToPrice(parseWhirlpool(Buffer.from(oracleInfo.data)).sqrtPrice, 9, 6)
  const navUsd = navSol * solUsd
  const t22Bps = t22Info.bps
  const startSol = startSolLam / LAMPORTS_PER_SOL
  log(`Live: NAV=${navSol.toFixed(6)} SOL (+${((navSol - 1) * 100).toFixed(2)}%, $${navUsd.toFixed(2)}), SOL=$${solUsd.toFixed(2)}, 331=${startSol.toFixed(6)} SOL`)

  const summary: Record<string, unknown> = {
    mode: modeLabel,
    startSol: Number(startSol.toFixed(6)),
    txSigs: {} as Record<string, string | null>,
  }

  // =========================================================================
  // TX 1: Close 1 verified empty non-core SPL ATA 6Jrrws5T... (pSYRpDqr) -> +0.001488 SOL
  // =========================================================================
  let closedEmptyAta = false
  if (emptyAtaInfo.value) {
    const parsed = (emptyAtaInfo.value.data as { parsed?: { info?: { mint?: string; owner?: string; tokenAmount?: { amount?: string } } } })?.parsed?.info
    if (!parsed) throw new Error('Expected parsed SPL token account for EMPTY_NON_CORE_ATA')
    if (parsed.mint !== EMPTY_NON_CORE_MINT.toBase58()) {
      throw new Error(`GUARDRAIL: mint mismatch on 6Jrrws5T: expected ${EMPTY_NON_CORE_MINT.toBase58()}, got ${parsed.mint}`)
    }
    if (parsed.owner !== manager.publicKey.toBase58()) {
      throw new Error(`GUARDRAIL: owner mismatch on 6Jrrws5T: got ${parsed.owner}`)
    }
    if (parsed.tokenAmount?.amount !== '0') {
      throw new Error(`GUARDRAIL: 6Jrrws5T is NOT empty (amount=${parsed.tokenAmount?.amount})!`)
    }
    const reclaimSol = emptyAtaInfo.value.lamports / LAMPORTS_PER_SOL
    log(`\n[TX 1: close-empty-ata] ${EMPTY_NON_CORE_ATA.toBase58()} (mint=${EMPTY_NON_CORE_MINT.toBase58()}, bal=0) -> +${reclaimSol.toFixed(6)} SOL`)
    if (!cli.planOnly) {
      const res = await simulateOrSendTx(
        conn,
        [createCloseAccountInstruction(EMPTY_NON_CORE_ATA, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM)],
        manager,
        [],
        { cuLimit: 40_000, cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS, dryRun: !cli.execute, label: 'recycle:close-empty-ata' },
      )
      ;(summary.txSigs as Record<string, string | null>).closeEmptyAta = res.sig
      closedEmptyAta = true
      if (cli.execute) {
        await assertMinSol(conn, manager.publicKey, 'post-tx1-close-ata')
      }
    }
  } else {
    log(`[TX 1: close-empty-ata] ${EMPTY_NON_CORE_ATA.toBase58()} already closed — skipping`)
  }

  // =========================================================================
  // TX 2: 559rsvoX (USDC/toroSOL) atomic reposition [23296,24128] -> [23168,24000] + T22 recover
  // =========================================================================
  let plannedFreedUsdc = 0n
  {
    const wpPk = new PublicKey(rigARec.whirlpool)
    const posPk = new PublicKey(rigARec.position)
    const posTokenAta = new PublicKey(rigARec.positionTokenAccount)
    const [wpI, posI] = await conn.getMultipleAccountsInfo([wpPk, posPk], 'confirmed')
    if (!wpI || !posI) throw new Error('Missing 559rsvoX whirlpool or position')
    const wp = parseWhirlpool(Buffer.from(wpI.data))
    const pos = parsePosition(Buffer.from(posI.data))
    const vBal = await getTokenBalanceAndWithheld(conn, wp.tokenVaultB)
    if (vBal.withheld > 0n) {
      throw new Error(`GUARDRAIL: 559rsvoX vaultB has organic withheld=${vBal.withheld}; refusing to overwrite!`)
    }
    const ts = wp.tickSpacing // 64
    if (!(RIG_A_NEW_LOWER < wp.tickCurrentIndex && wp.tickCurrentIndex < RIG_A_NEW_UPPER)) {
      throw new Error(`559rsvoX target [${RIG_A_NEW_LOWER},${RIG_A_NEW_UPPER}] does not enclose cur=${wp.tickCurrentIndex}`)
    }
    const exStartLo = getStartTickIndex(pos.tickLowerIndex, ts)
    const exStartHi = getStartTickIndex(pos.tickUpperIndex, ts)
    const newStartLo = getStartTickIndex(RIG_A_NEW_LOWER, ts)
    const newStartHi = getStartTickIndex(RIG_A_NEW_UPPER, ts)
    const newTaLo = deriveTickArrayPda(wpPk, newStartLo)
    const newTaHi = deriveTickArrayPda(wpPk, newStartHi)
    const taCheck = await conn.getMultipleAccountsInfo([newTaLo, newTaHi], 'confirmed')
    if (!taCheck[0] || !taCheck[1]) throw new Error('ZERO-RENT GUARDRAIL: 559rsvoX tick array missing!')

    const ex = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    if (ex.reqA <= TARGET_REM_USDC_ATOMS + 500_000n) {
      throw new Error(`559rsvoX USDC too low to trim: have ${Number(ex.reqA) / 1e6}`)
    }
    const { liquidity: newL, reqA: newA, reqB: newB } = computeLiquidityForAmounts(
      wp.sqrtPrice,
      RIG_A_NEW_LOWER,
      RIG_A_NEW_UPPER,
      TARGET_REM_USDC_ATOMS,
      ex.reqB,
    )
    if (newB < MIN_REM_USDC_TORO_ATOMS || newA < 2_200_000n) {
      throw new Error(`559rsvoX post-trim floor breach: remUsdc=${Number(newA) / 1e6}, remToro=${Number(newB) / 1e9}`)
    }
    plannedFreedUsdc = ex.reqA - newA
    const lowP = sqrtPriceX64ToPrice(tickIndexToSqrtPriceX64(RIG_A_NEW_LOWER), 6, 9)
    const highP = sqrtPriceX64ToPrice(tickIndexToSqrtPriceX64(RIG_A_NEW_UPPER), 6, 9)
    const bandBp = [Math.round(((1 / navUsd) / highP - 1) * 10_000), Math.round(((1 / navUsd) / lowP - 1) * 10_000)]

    log(
      `\n[TX 2: trim-559rsvoX] USDC/toroSOL [${pos.tickLowerIndex},${pos.tickUpperIndex}] -> [${RIG_A_NEW_LOWER},${RIG_A_NEW_UPPER}] (cur=${wp.tickCurrentIndex}, band=${JSON.stringify(bandBp)}bp)\n` +
        `  L: ${pos.liquidity} -> ${newL} | USDC: ${(Number(ex.reqA) / 1e6).toFixed(4)} -> ${(Number(newA) / 1e6).toFixed(4)} (frees $${(Number(plannedFreedUsdc) / 1e6).toFixed(4)} USDC!)\n` +
        `  toroSOL: ${(Number(ex.reqB) / 1e9).toFixed(6)} -> ${(Number(newB) / 1e9).toFixed(6)} | 0 rent | 0% T22 loss`,
    )

    if (!cli.planOnly) {
      const ixs: TransactionInstruction[] = [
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
          tokenOwnerAccountA: usdcAta,
          tokenOwnerAccountB: toroAta,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          existingTickArrayLower: deriveTickArrayPda(wpPk, exStartLo),
          existingTickArrayUpper: deriveTickArrayPda(wpPk, exStartHi),
          newTickArrayLower: newTaLo,
          newTickArrayUpper: newTaHi,
          newTickLowerIndex: RIG_A_NEW_LOWER,
          newTickUpperIndex: RIG_A_NEW_UPPER,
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
      const res = await simulateOrSendTx(conn, ixs, manager, [], {
        cuLimit: 180_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: `recycle:trim-559rsvoX:[${RIG_A_NEW_LOWER},${RIG_A_NEW_UPPER}]`,
      })
      ;(summary.txSigs as Record<string, string | null>).trimUsdcRig = res.sig
      if (cli.execute) {
        await assertMinSol(conn, manager.publicKey, 'post-tx2-559rsvoX')
        const [pWpI, pPosI, pV] = await Promise.all([
          conn.getAccountInfo(wpPk, 'confirmed'),
          conn.getAccountInfo(posPk, 'confirmed'),
          getTokenBalanceAndWithheld(conn, wp.tokenVaultB),
        ])
        const pWp = parseWhirlpool(Buffer.from(pWpI!.data))
        const pPos = parsePosition(Buffer.from(pPosI!.data))
        const pAmts = computeAmountsForLiquidity(pWp.sqrtPrice, pPos.tickLowerIndex, pPos.tickUpperIndex, pPos.liquidity)
        const inRange = pPos.tickLowerIndex <= pWp.tickCurrentIndex && pWp.tickCurrentIndex < pPos.tickUpperIndex
        log(
          `[VERIFIED 559rsvoX] ticks=[${pPos.tickLowerIndex},${pWp.tickCurrentIndex},${pPos.tickUpperIndex}] inRange=${inRange} ` +
            `L=${pPos.liquidity} USDC=${(Number(pAmts.reqA) / 1e6).toFixed(4)} toro=${(Number(pAmts.reqB) / 1e9).toFixed(6)} vaultWithheldAfter=${pV.withheld}`,
        )
        if (!inRange || pPos.liquidity <= 0n) throw new Error('559rsvoX post-tx verification failed!')
        rigARec.tickLower = pPos.tickLowerIndex
        rigARec.tickUpper = pPos.tickUpperIndex
        rigARec.currentTick = pWp.tickCurrentIndex
        rigARec.liquidity = pPos.liquidity.toString()
        rigARec.poolLiquidity = pWp.liquidity.toString()
        rigARec.depositedA = pAmts.reqA.toString()
        rigARec.depositedB = pAmts.reqB.toString()
        rigARec.depositedUiA = Number((Number(pAmts.reqA) / 1e6).toFixed(6))
        rigARec.depositedUiB = Number((Number(pAmts.reqB) / 1e9).toFixed(9))
        if (res.sig) rigARec.txSigs.push(res.sig)
        rigARec.recycledAtUtc = new Date().toISOString()
      }
    }
  }

  // =========================================================================
  // TX 3: 8zudQbYN (toroSOL/JitoSOL) atomic reposition [-216,192] -> [-192,208] + T22 recover
  // =========================================================================
  let plannedFreedJito = 0n
  {
    const wpPk = new PublicKey(rigDRec.whirlpool)
    const posPk = new PublicKey(rigDRec.position)
    const posTokenAta = new PublicKey(rigDRec.positionTokenAccount)
    const [wpI, posI] = await conn.getMultipleAccountsInfo([wpPk, posPk], 'confirmed')
    if (!wpI || !posI) throw new Error('Missing 8zudQbYN whirlpool or position')
    const wp = parseWhirlpool(Buffer.from(wpI.data))
    const pos = parsePosition(Buffer.from(posI.data))
    const vBal = await getTokenBalanceAndWithheld(conn, wp.tokenVaultA)
    if (vBal.withheld > 0n) {
      throw new Error(`GUARDRAIL: 8zudQbYN vaultA has organic withheld=${vBal.withheld}; refusing to overwrite!`)
    }
    const ts = wp.tickSpacing // 8
    if (!(RIG_D_NEW_LOWER < wp.tickCurrentIndex && wp.tickCurrentIndex < RIG_D_NEW_UPPER)) {
      throw new Error(`8zudQbYN target [${RIG_D_NEW_LOWER},${RIG_D_NEW_UPPER}] does not enclose cur=${wp.tickCurrentIndex}`)
    }
    const exStartLo = getStartTickIndex(pos.tickLowerIndex, ts)
    const exStartHi = getStartTickIndex(pos.tickUpperIndex, ts)
    const newStartLo = getStartTickIndex(RIG_D_NEW_LOWER, ts)
    const newStartHi = getStartTickIndex(RIG_D_NEW_UPPER, ts)
    const newTaLo = deriveTickArrayPda(wpPk, newStartLo)
    const newTaHi = deriveTickArrayPda(wpPk, newStartHi)
    const taCheck = await conn.getMultipleAccountsInfo([newTaLo, newTaHi], 'confirmed')
    if (!taCheck[0] || !taCheck[1]) throw new Error('ZERO-RENT GUARDRAIL: 8zudQbYN tick array missing!')

    const ex = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    if (ex.reqB <= TARGET_REM_JITO_ATOMS + 3_000_000n) {
      throw new Error(`8zudQbYN JitoSOL too low to trim: have ${Number(ex.reqB) / 1e9}`)
    }
    const { liquidity: newL, reqA: newA, reqB: newB } = computeLiquidityForAmounts(
      wp.sqrtPrice,
      RIG_D_NEW_LOWER,
      RIG_D_NEW_UPPER,
      ex.reqA,
      TARGET_REM_JITO_ATOMS,
    )
    if (newL < MIN_REM_JITO_L || newA < MIN_REM_JITO_TORO_ATOMS || newB < 16_000_000n) {
      throw new Error(
        `8zudQbYN post-trim floor breach: L=${newL}, remToro=${Number(newA) / 1e9}, remJito=${Number(newB) / 1e9}`,
      )
    }
    plannedFreedJito = ex.reqB - newB

    log(
      `\n[TX 3: trim-8zudQbYN] toroSOL/JitoSOL [${pos.tickLowerIndex},${pos.tickUpperIndex}] -> [${RIG_D_NEW_LOWER},${RIG_D_NEW_UPPER}] (cur=${wp.tickCurrentIndex})\n` +
        `  L: ${pos.liquidity} -> ${newL} (>= 2.1B) | JitoSOL: ${(Number(ex.reqB) / 1e9).toFixed(6)} -> ${(Number(newB) / 1e9).toFixed(6)} (frees ${(Number(plannedFreedJito) / 1e9).toFixed(6)} JitoSOL!)\n` +
        `  toroSOL: ${(Number(ex.reqA) / 1e9).toFixed(6)} -> ${(Number(newA) / 1e9).toFixed(6)} | 0 rent | 0% T22 loss`,
    )

    if (!cli.planOnly) {
      const ixs: TransactionInstruction[] = [
        ixRepositionLiquidityV2({
          whirlpool: wpPk,
          tokenProgramA: TOKEN_2022_PROGRAM,
          tokenProgramB: TOKEN_PROGRAM,
          positionAuthority: manager.publicKey,
          funder: manager.publicKey,
          position: posPk,
          positionTokenAccount: posTokenAta,
          tokenMintA: wp.tokenMintA,
          tokenMintB: wp.tokenMintB,
          tokenOwnerAccountA: toroAta,
          tokenOwnerAccountB: jitoAta,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          existingTickArrayLower: deriveTickArrayPda(wpPk, exStartLo),
          existingTickArrayUpper: deriveTickArrayPda(wpPk, exStartHi),
          newTickArrayLower: newTaLo,
          newTickArrayUpper: newTaHi,
          newTickLowerIndex: RIG_D_NEW_LOWER,
          newTickUpperIndex: RIG_D_NEW_UPPER,
          newLiquidityAmount: newL,
          existingRangeTokenMinA: 0n,
          existingRangeTokenMinB: 0n,
          newRangeTokenMaxA: grossUpT22(newA, t22Bps, 200),
          newRangeTokenMaxB: (newB * 102n) / 100n + 1_000n,
        }),
        ixWithdrawWithheldFromAccounts({
          mint: toroMint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [toroAta, wp.tokenVaultA],
        }),
      ]
      const res = await simulateOrSendTx(conn, ixs, manager, [], {
        cuLimit: 180_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: `recycle:trim-8zudQbYN:[${RIG_D_NEW_LOWER},${RIG_D_NEW_UPPER}]`,
      })
      ;(summary.txSigs as Record<string, string | null>).trimJitoRig = res.sig
      if (cli.execute) {
        await assertMinSol(conn, manager.publicKey, 'post-tx3-8zudQbYN')
        const [pWpI, pPosI, pV] = await Promise.all([
          conn.getAccountInfo(wpPk, 'confirmed'),
          conn.getAccountInfo(posPk, 'confirmed'),
          getTokenBalanceAndWithheld(conn, wp.tokenVaultA),
        ])
        const pWp = parseWhirlpool(Buffer.from(pWpI!.data))
        const pPos = parsePosition(Buffer.from(pPosI!.data))
        const pAmts = computeAmountsForLiquidity(pWp.sqrtPrice, pPos.tickLowerIndex, pPos.tickUpperIndex, pPos.liquidity)
        const inRange = pPos.tickLowerIndex <= pWp.tickCurrentIndex && pWp.tickCurrentIndex < pPos.tickUpperIndex
        log(
          `[VERIFIED 8zudQbYN] ticks=[${pPos.tickLowerIndex},${pWp.tickCurrentIndex},${pPos.tickUpperIndex}] inRange=${inRange} ` +
            `L=${pPos.liquidity} toro=${(Number(pAmts.reqA) / 1e9).toFixed(6)} Jito=${(Number(pAmts.reqB) / 1e9).toFixed(6)} vaultWithheldAfter=${pV.withheld}`,
        )
        if (!inRange || pPos.liquidity <= 0n) throw new Error('8zudQbYN post-tx verification failed!')
        rigDRec.tickLower = pPos.tickLowerIndex
        rigDRec.tickUpper = pPos.tickUpperIndex
        rigDRec.currentTick = pWp.tickCurrentIndex
        rigDRec.liquidity = pPos.liquidity.toString()
        rigDRec.poolLiquidity = pWp.liquidity.toString()
        rigDRec.depositedA = pAmts.reqA.toString()
        rigDRec.depositedB = pAmts.reqB.toString()
        rigDRec.depositedUiA = Number((Number(pAmts.reqA) / 1e9).toFixed(9))
        rigDRec.depositedUiB = Number((Number(pAmts.reqB) / 1e9).toFixed(9))
        if (res.sig) rigDRec.txSigs.push(res.sig)
        rigDRec.recycledAtUtc = new Date().toISOString()
      }
    }
  }

  // =========================================================================
  // TX 4: Jupiter Direct Swap Freed USDC -> Native SOL (wrapAndUnwrapSol=true, 0 rent!)
  // =========================================================================
  const liveUsdcBal = (await getTokenBalanceAndWithheld(conn, usdcAta)).spendable
  const swapUsdcAtoms = cli.execute ? liveUsdcBal : plannedFreedUsdc
  if (swapUsdcAtoms > 100_000n) {
    const usdcQuote = await fetchJupiterQuote(USDC_MINT.toBase58(), WSOL_MINT.toBase58(), swapUsdcAtoms.toString(), 75, true)
    const outSol = Number(usdcQuote.outAmount) / 1e9
    const routeLbl = (usdcQuote.routePlan ?? []).map((r) => r.swapInfo?.label ?? '?').join(' -> ')
    log(`\n[TX 4: swap-usdc->sol] $${(Number(swapUsdcAtoms) / 1e6).toFixed(4)} USDC -> +${outSol.toFixed(6)} SOL via ${routeLbl} (direct)`)
    if (!cli.planOnly) {
      const res = await simulateOrSendJupiterSwap(conn, usdcQuote, manager, !cli.execute, 'recycle:usdc->sol', !cli.execute)
      ;(summary.txSigs as Record<string, string | null>).swapUsdcToSol = res.sig
      summary.usdcToSolOut = Number(outSol.toFixed(6))
      if (cli.execute) {
        await assertMinSol(conn, manager.publicKey, 'post-tx4-usdc->sol')
      }
    }
  }

  // =========================================================================
  // TX 5: Jupiter Direct Swap Freed JitoSOL -> Native SOL (wrapAndUnwrapSol=true, 0 rent!)
  // =========================================================================
  const liveJitoBal = (await getTokenBalanceAndWithheld(conn, jitoAta)).spendable
  const swapJitoAtoms = cli.execute ? liveJitoBal : plannedFreedJito + liveJitoBal
  if (swapJitoAtoms > 1_000_000n) {
    await sleep(400)
    const jitoQuote = await fetchJupiterQuote(JITOSOL_MINT.toBase58(), WSOL_MINT.toBase58(), swapJitoAtoms.toString(), 75, true)
    const outSol = Number(jitoQuote.outAmount) / 1e9
    const routeLbl = (jitoQuote.routePlan ?? []).map((r) => r.swapInfo?.label ?? '?').join(' -> ')
    log(`\n[TX 5: swap-jito->sol] ${(Number(swapJitoAtoms) / 1e9).toFixed(6)} JitoSOL -> +${outSol.toFixed(6)} SOL via ${routeLbl} (direct)`)
    if (!cli.planOnly) {
      // In dry-run, also prove real sigVerify=true on existing wallet JitoSOL dust (0.0005 JitoSOL) if available!
      if (!cli.execute && liveJitoBal >= 500_000n) {
        const probeQuote = await fetchJupiterQuote(JITOSOL_MINT.toBase58(), WSOL_MINT.toBase58(), '500000', 100, true)
        await simulateOrSendJupiterSwap(conn, probeQuote, manager, true, 'recycle:jito->sol-live-bal-probe', false)
      }
      const res = await simulateOrSendJupiterSwap(conn, jitoQuote, manager, !cli.execute, 'recycle:jito->sol', !cli.execute)
      ;(summary.txSigs as Record<string, string | null>).swapJitoToSol = res.sig
      summary.jitoToSolOut = Number(outSol.toFixed(6))
      if (cli.execute) {
        await assertMinSol(conn, manager.publicKey, 'post-tx5-jito->sol')
      }
    }
  }

  // =========================================================================
  // Post-Execute: Persist state/kingmaker_rigs.json + Verify 2-way Jupiter direct HTTP 200
  // =========================================================================
  if (cli.execute) {
    const endSolImmediate = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
    summary.endSolImmediate = Number(endSolImmediate.toFixed(6))
    log(`\n[RECYCLE COMPLETE] 331 native SOL: ${startSol.toFixed(6)} -> ${endSolImmediate.toFixed(6)} SOL (+${(endSolImmediate - startSol).toFixed(6)} SOL)!`)

    await sleep(3000)
    const toroStr = toroMint.toBase58()
    const usdcBuy = await probeJupiterRoute(USDC_MINT.toBase58(), toroStr, '1500000', true)
    await sleep(600)
    const usdcSell = await probeJupiterRoute(toroStr, USDC_MINT.toBase58(), '10000000', true)
    await sleep(600)
    const jitoBuy = await probeJupiterRoute(JITOSOL_MINT.toBase58(), toroStr, '10000000', true)
    await sleep(600)
    const jitoSell = await probeJupiterRoute(toroStr, JITOSOL_MINT.toBase58(), '10000000', true)

    const jupChecks = {
      usdcToToro_1_50_direct: usdcBuy,
      toroToUsdc_0_01_direct: usdcSell,
      jitoToToro_0_01_direct: jitoBuy,
      toroToJito_0_01_direct: jitoSell,
    }
    log(
      `[JUP 2-WAY POST-RECYCLE] USDC buy=${usdcBuy.status}(${JSON.stringify(usdcBuy.routeLabels)}) sell=${usdcSell.status}(${JSON.stringify(usdcSell.routeLabels)}) | ` +
        `Jito buy=${jitoBuy.status}(${JSON.stringify(jitoBuy.routeLabels)}) sell=${jitoSell.status}(${JSON.stringify(jitoSell.routeLabels)})`,
    )
    summary.jupiterVerification = jupChecks

    rigsState.updatedAtUtc = new Date().toISOString()
    rigsState.totals.operatorSolAfter = Number(endSolImmediate.toFixed(6))
    rigsState.jupiterVerification = {
      ...(rigsState.jupiterVerification ?? {}),
      ...jupChecks,
    }
    fs.writeFileSync(KINGMAKER_RIGS_FILE, JSON.stringify(rigsState, null, 2) + '\n')
    log(`Updated ${path.relative(process.cwd(), KINGMAKER_RIGS_FILE)} cleanly!`)
  }

  summary.closedEmptyAta = closedEmptyAta
  log('\n=== SUMMARY ===')
  console.log(JSON.stringify(summary, null, 2))
}

main().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
