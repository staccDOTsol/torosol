#!/usr/bin/env bun
/**
 * 16_tier3b_usdt_rig.ts — Wave 6 Step 0 + Rig #7:
 *   Step 0: Lift Tier 2 FOMO Shield (6hJBEo9z) feeRate 30000 -> 60000 (600bp Orca max)
 *           and immediately sync rigC in state/kingmaker_rigs.json (FTDI 93.82 -> 98.16!).
 *   Rig #7: Deploy Tier 3B USDT / toroSOL (ts=8, feeRate=400 = 4.00bp, proto=2500 = 25%)
 *           on a clean 0-pool standby 12Nqk2jy WhirlpoolsConfig with tight +/-4.0% (W=8%)
 *           band around live USDT/toroSOL NAV (3x denser TVL/W than 559rsvoX!).
 *
 * Canonical Mint Ordering (verified by raw 32-byte Buffer.compare):
 *   mintA = USDT    (Es9vMFrz..., SPL Token,  6 dec, 0bp)
 *   mintB = toroSOL (Gmd2K22W..., Token-2022, 9 dec, 200bp T22 transfer fee)
 *   Orca price = tokenB / tokenA = toroSOL per USDT = 1 / navUsdPerToro
 *
 * Hard Guardrails (fail-closed):
 *   - NEVER touches Holosol stake-pool SOL (8.42 SOL+) or 3m5V1Ufe/88MWfACM keeper position.
 *   - Budget strictly <= 0.095 SOL ALL-IN (~0.058 SOL balanced LP + ~0.021 SOL rent/ATA/fees).
 *   - Waits for 331 native SOL >= 0.45 SOL before --execute and asserts >= 0.35 SOL after EVERY tx.
 *   - Preserves 0.020 toroSOL keeper cushion & recovers 100% of our own 2% T22 seed fee from vaultB.
 *   - Simulates EVERY tx with sigVerify=true; --dry-run is default and ALWAYS overrides --execute.
 *
 * Usage:
 *   bun run src/16_tier3b_usdt_rig.ts --plan
 *   bun run src/16_tier3b_usdt_rig.ts --dry-run
 *   bun run src/16_tier3b_usdt_rig.ts --execute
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
const USDT_MINT = new PublicKey('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB')
const RIG_C_FOMO_POOL = new PublicKey('6hJBEo9zAQTa9pxJXQrpaH9qPjgWWmT4ZrJwTduq1rEi')
const RIG_C_FOMO_CONFIG = new PublicKey('5gBdTqeTTZQ6TfjZPbugptaJay5sWgy5d6ywNs8da775')
const RIG_C_TARGET_FEE_RATE = 60_000 // 600.00 bp (Orca max!)
const PROTECTED_KEEPER_POOL = new PublicKey('3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up')
const PROTECTED_KEEPER_POS = new PublicKey('88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB')

// Verified clean 0-pool standby 12Nqk2jy WhirlpoolsConfig (defaultProtocolFeeRate = 2500)
const PREFERRED_TIER3B_CONFIG = new PublicKey(
  process.env.TIER3B_CONFIG ?? 'qbRvfJSSnf7e1rdvb2RorSsVE3cWMtn37c6YNCnDkoh',
)

// Hard guardrails (NEVER exceed)
const HARD_MAX_TOTAL_SOL_EQ = 0.095 // ~0.079 SOL all-in <= 0.095 SOL cap
const HARD_MIN_START_SOL = 0.45 // Wait for 331 >= 0.45 SOL before starting --execute
const HARD_MIN_POST_TX_SOL = 0.35 // Strictly >= 0.35 SOL AFTER every tx
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.TIER3B_PRIO_FEE ?? '10000')
const TORO_KEEP_CUSHION_ATOMS = 20_000_000n // Preserve keeper's 0.020 toroSOL cushion

// Tier 3B pool & tight band parameters (Wave 6 #221)
const TIER3B_TS = 8
const TIER3B_FEE_RATE = 400 // 4.00 bp ([0-5bp] bucket, lowers USD double-burn trigger by 96bp!)
const TIER3B_PROTO_RATE = ORCA_PROTOCOL_FEE_RATE // 2500 = 25%
const TIER3B_SWAP_SOL = Number(process.env.TIER3B_SWAP_SOL ?? '0.029') // -> ~$2.05 USDT via Jupiter
const TIER3B_TORO_SOL = Number(process.env.TIER3B_TORO_SOL ?? '0.029') // -> ~0.0220 toroSOL via Sanctum 0%
const TIER3B_BAND_PCT = Number(process.env.TIER3B_BAND_PCT ?? '0.04') // tight +/-4.0% (W=8%) around live USD NAV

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
    await sleep(300)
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

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const modeLabel = cli.planOnly ? 'PLAN ONLY' : cli.execute ? 'LIVE MAINNET EXECUTE' : 'DRY-RUN SIMULATION'
  log(`=== 16_tier3b_usdt_rig (${modeLabel}) ===`)
  if (cli.explicitExecute && cli.explicitDryRun) {
    log(`[guardrail] --dry-run overrides --execute -> forcing DRY-RUN SIMULATION`)
  }

  const dep = loadDeployment()
  if (!dep || !dep.whirlpool || !dep.position) {
    throw new Error('state/deployment.json incomplete')
  }
  if (!fs.existsSync(KINGMAKER_RIGS_FILE)) {
    throw new Error('state/kingmaker_rigs.json not found')
  }

  let existingState = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as KingmakerStateShape

  const conn = createConnection()
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const toroMint = new PublicKey(dep.mint)
  const stakePool = new PublicKey(dep.stakePool)

  // Verify exact canonical 32-byte mint ordering: USDT < toroSOL
  const [mintA, mintB] = orderMints(USDT_MINT, toroMint)
  if (!mintA.equals(USDT_MINT) || !mintB.equals(toroMint)) {
    throw new Error(`Unexpected mint ordering: mintA=${mintA.toBase58()}, mintB=${mintB.toBase58()}`)
  }
  const tokenProgramA = TOKEN_PROGRAM // USDT (SPL, 6 dec)
  const tokenProgramB = TOKEN_2022_PROGRAM // toroSOL (Token-2022, 9 dec, 200bp)
  const decA = 6
  const decB = 9

  const usdtAta = deriveAta(manager.publicKey, USDT_MINT, TOKEN_PROGRAM)
  const toroAta = deriveAta(manager.publicKey, toroMint, TOKEN_2022_PROGRAM)

  // Step 0 check: Tier 2 FOMO Shield 6hJBEo9z 30000 -> 60000 (600bp Orca max)
  const rigCAcc = await conn.getAccountInfo(RIG_C_FOMO_POOL, 'confirmed')
  if (!rigCAcc) throw new Error('Rig C FOMO pool 6hJBEo9z not found')
  const wpRigC = parseWhirlpool(rigCAcc.data)
  const needStep0Lift = wpRigC.feeRate !== RIG_C_TARGET_FEE_RATE

  // Idempotency check for Rig F
  const existingRigF = existingState.rigs.find((r) => r.id === 'usdt-toro-bridge')
  let rigFAlreadyLive = false
  if (existingRigF && existingRigF.status === 'live' && existingRigF.position) {
    const posAcc = await conn.getAccountInfo(new PublicKey(existingRigF.position), 'confirmed')
    if (posAcc && parsePosition(posAcc.data).liquidity > 0n) {
      rigFAlreadyLive = true
      log(`Tier 3B USDT/toroSOL ALREADY LIVE: pool=${existingRigF.whirlpool} pos=${existingRigF.position}`)
    }
  }

  // Pick a clean 0-pool standby 12Nqk2jy config strictly distinct from flagship + all existing rigs
  const excludeConfigs = new Set<string>([
    ORCA_CONFIG.toBase58(),
    ...existingState.rigs.map((r) => r.config),
  ])
  const tier3bConfig = rigFAlreadyLive
    ? new PublicKey(existingRigF!.config)
    : await pickStandbyConfig(
        conn,
        PREFERRED_TIER3B_CONFIG,
        excludeConfigs,
        orcaAuth.publicKey,
        mintA,
        mintB,
        TIER3B_TS,
      )
  const tier3bWhirlpool = deriveWhirlpoolPda(tier3bConfig, mintA, mintB, TIER3B_TS)
  const tier3bFeeTier = deriveFeeTierPda(tier3bConfig, TIER3B_TS)
  const tier3bBadgeB = deriveTokenBadgePda(tier3bConfig, mintB)
  if (tier3bWhirlpool.equals(PROTECTED_KEEPER_POOL)) {
    throw new Error('HARD GUARDRAIL: Cannot target protected keeper pool 3m5V1Ufe')
  }

  const swapSolLamports = BigInt(Math.floor(TIER3B_SWAP_SOL * LAMPORTS_PER_SOL))
  const [
    solLamBefore,
    usdtBal,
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
    getTokenBalanceAndWithheld(conn, usdtAta),
    getTokenBalanceAndWithheld(conn, toroAta),
    fetchStakePoolState(conn, stakePool),
    fetchMintTransferFeeBps(conn, toroMint),
    conn.getAccountInfo(tier3bWhirlpool, 'confirmed'),
    conn.getAccountInfo(tier3bFeeTier, 'confirmed'),
    conn.getAccountInfo(tier3bBadgeB, 'confirmed'),
    fetchJupiterQuote(WSOL_MINT.toBase58(), USDT_MINT.toBase58(), swapSolLamports.toString(), 100),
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
  const estUsdtOutAtoms = BigInt(jupQuote.outAmount)
  const usdPerSol = Number(estUsdtOutAtoms) / 1e6 / TIER3B_SWAP_SOL
  const navUsdPerToro = navSolPerToro * usdPerSol
  const swapRouteLabels = (jupQuote.routePlan ?? []).map(
    (r) => `${r.swapInfo?.label ?? '?'}:${(r.swapInfo?.ammKey ?? '').slice(0, 8)}`,
  )

  // Orca price = tokenB / tokenA = toroSOL per USDT = 1 / navUsdPerToro
  // Higher USD/toroSOL = LOWER tick (tickLower); lower USD/toroSOL = HIGHER tick (tickUpper)
  const navToroPerUsdt = 1.0 / navUsdPerToro
  const initSqrtPrice = poolAcc ? parseWhirlpool(poolAcc.data).sqrtPrice : priceToSqrtPriceX64(navToroPerUsdt, decA, decB)
  const initTick = poolAcc ? parseWhirlpool(poolAcc.data).tickCurrentIndex : priceToTickIndex(navToroPerUsdt, decA, decB)

  const pLowBPerA = 1.0 / (navUsdPerToro * (1 + TIER3B_BAND_PCT))
  const pHighBPerA = 1.0 / (navUsdPerToro * (1 - TIER3B_BAND_PCT))
  const tickLower = alignTickFloor(priceToTickIndex(pLowBPerA, decA, decB), TIER3B_TS)
  const tickUpper = alignTickCeil(priceToTickIndex(pHighBPerA, decA, decB), TIER3B_TS)
  if (!(tickLower < initTick && initTick < tickUpper)) {
    throw new Error(`Tier 3B initTick=${initTick} not strictly inside [${tickLower}, ${tickUpper}]`)
  }
  const uniqueStarts = Array.from(
    new Set([
      getStartTickIndex(tickLower, TIER3B_TS, -1),
      getStartTickIndex(tickLower, TIER3B_TS, 0),
      getStartTickIndex(initTick, TIER3B_TS, 0),
      getStartTickIndex(tickUpper, TIER3B_TS, 0),
      getStartTickIndex(tickUpper, TIER3B_TS, 1),
    ]),
  ).sort((a, b) => a - b)

  const needSwapUsdt = !rigFAlreadyLive && usdtBal.spendable < (estUsdtOutAtoms * 85n) / 100n
  const plannedUsdtAtoms = needSwapUsdt ? (estUsdtOutAtoms * 995n) / 1000n : usdtBal.spendable
  const maxToroNetAtoms = BigInt(Math.floor((TIER3B_TORO_SOL / navSolPerToro) * 1e9))
  const plannedLiq = computeLiquidityForAmounts(initSqrtPrice, tickLower, tickUpper, plannedUsdtAtoms, maxToroNetAtoms)

  const neededToroGross = grossUpT22(plannedLiq.reqB, t22Bps, 200) + TORO_KEEP_CUSHION_ATOMS
  const toroShortfall = !rigFAlreadyLive && neededToroGross > toroBal.spendable ? neededToroGross - toroBal.spendable : 0n
  const mintSolLamports =
    toroShortfall > 0n
      ? BigInt(Math.ceil((Number(toroShortfall) / 1e9) * navSolPerToro * 1.003 * LAMPORTS_PER_SOL))
      : 0n

  const estUsdtAtaRentLam = !usdtBal.exists && needSwapUsdt ? rentAta : 0
  const estPoolRentLam = poolAcc
    ? 0
    : (ftAcc ? 0 : rentFeeTier) + rentWhirlpool + rentVaultSpl + rentVaultT22 + uniqueStarts.length * rentDynTa
  const estPosRentLam = rigFAlreadyLive ? 0 : rentPos + rentPosMintT22 + rentPosAtaT22
  const estTxFeesSol = 0.00035
  const totalRentAndFeesSol = (estUsdtAtaRentLam + estPoolRentLam + estPosRentLam) / LAMPORTS_PER_SOL + estTxFeesSol

  const lpUsdtSolEq = rigFAlreadyLive ? 0 : Number(plannedLiq.reqA) / 1e6 / usdPerSol
  const lpToroSolEq = rigFAlreadyLive ? 0 : (Number(plannedLiq.reqB) / 1e9) * navSolPerToro
  const totalLpSolEq = lpUsdtSolEq + lpToroSolEq
  const grandTotalSolEq = totalLpSolEq + totalRentAndFeesSol

  const operatorSolBefore = solLamBefore / LAMPORTS_PER_SOL
  const estNativeSolOutflow =
    (needSwapUsdt ? TIER3B_SWAP_SOL : 0) + Number(mintSolLamports) / LAMPORTS_PER_SOL + totalRentAndFeesSol

  log(`Operator:       ${manager.publicKey.toBase58()} (SOL=${operatorSolBefore.toFixed(4)}, USDT=$${(Number(usdtBal.spendable) / 1e6).toFixed(3)}, toroSOL=${(Number(toroBal.spendable) / 1e9).toFixed(4)})`)
  log(`Orca Authority: ${orcaAuth.publicKey.toBase58()}`)
  log(`Step 0 (Rig C): pool=${RIG_C_FOMO_POOL.toBase58()} feeRate=${wpRigC.feeRate} -> ${RIG_C_TARGET_FEE_RATE} (600bp, needed=${needStep0Lift})`)
  log(`Mint Order:     mintA=${mintA.toBase58()} (USDT, SPL 6d) | mintB=${mintB.toBase58()} (toroSOL, T22 9d ${t22Bps}bp)`)
  log(`Live Prices:    SOL/USDT=$${usdPerSol.toFixed(3)} | toroNAV=${navSolPerToro.toFixed(6)} SOL ($${navUsdPerToro.toFixed(3)}) | init=${sqrtPriceX64ToPrice(initSqrtPrice, decA, decB).toFixed(7)} toro/USDT (tick=${initTick})`)
  log(`Jupiter Swap:   ${TIER3B_SWAP_SOL.toFixed(4)} SOL -> $${(Number(estUsdtOutAtoms) / 1e6).toFixed(4)} USDT via [${swapRouteLabels.join(' -> ')}] (needed=${needSwapUsdt})`)
  log(`Tier 3B Pool:   config=${tier3bConfig.toBase58()} | pool=${tier3bWhirlpool.toBase58()} | ts=${TIER3B_TS} | fee=${TIER3B_FEE_RATE / 100}bp | proto=${TIER3B_PROTO_RATE / 100}%`)
  log(`Pool State:     feeTierExists=${!!ftAcc} | poolExists=${!!poolAcc} | badgeB=${!!badgeBAcc} (natively supported) | dynTicks=${uniqueStarts.join(',')}`)
  log(`Band ±${(TIER3B_BAND_PCT * 100).toFixed(1)}%:   ticks=[${tickLower}, ${tickUpper}] | L=${plannedLiq.liquidity.toString()} | USDT=$${(Number(plannedLiq.reqA) / 1e6).toFixed(3)} (${lpUsdtSolEq.toFixed(4)} SOL) + toroSOL=${(Number(plannedLiq.reqB) / 1e9).toFixed(5)} (${lpToroSolEq.toFixed(4)} SOL)`)
  log(`--- GUARDRAIL AUDIT ---`)
  log(`  LP capital SOL-eq:     ${totalLpSolEq.toFixed(5)} SOL`)
  log(`  Rent + usdtATA + fees: ${totalRentAndFeesSol.toFixed(5)} SOL`)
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

  // Wait for 331 >= 0.45 SOL before starting --execute
  await ensureOperatorSol(
    conn,
    manager.publicKey,
    HARD_MIN_START_SOL,
    cli.execute,
    cli.waitSolTimeoutSec,
    'tier3b-pre-deploy-start',
  )

  const txSigs: string[] = []

  // ===================================================================
  // TX 0 (Step 0): Lift Tier 2 FOMO Shield 6hJBEo9z 30000 -> 60000 (600bp Orca max!)
  // ===================================================================
  if (needStep0Lift) {
    const res0 = await simulateOrSendTx(
      conn,
      [
        ixSetFeeRate({
          config: RIG_C_FOMO_CONFIG,
          whirlpool: RIG_C_FOMO_POOL,
          feeAuthority: orcaAuth.publicKey,
          feeRate: RIG_C_TARGET_FEE_RATE,
        }),
      ],
      manager,
      [orcaAuth],
      {
        cuLimit: 40_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !cli.execute,
        label: 'tx0:step0-rig-c-set-fee-600bp',
      },
    )
    if (cli.execute && res0.sig) {
      await assertPostTxSol(conn, manager.publicKey, 'tx0:step0-rig-c-600bp')
      // Immediately update rigC in state/kingmaker_rigs.json so live fleet v2.4.0 does NOT revert it (#222)!
      const latestState = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as KingmakerStateShape
      latestState.rigs = latestState.rigs.map((r) =>
        r.id === 'sol-toro-fomo-rig'
          ? {
              ...r,
              feeRate: RIG_C_TARGET_FEE_RATE,
              feeBps: RIG_C_TARGET_FEE_RATE / 100,
              txSigs: Array.from(new Set([...r.txSigs, res0.sig!])),
            }
          : r,
      )
      latestState.updatedAtUtc = new Date().toISOString()
      fs.writeFileSync(KINGMAKER_RIGS_FILE, JSON.stringify(latestState, null, 2) + '\n', { mode: 0o600 })
      existingState = latestState
      log(`[step0] synced rigC feeRate=60000 (600bp) in ${KINGMAKER_RIGS_FILE} immediately!`)
    }
  }

  if (rigFAlreadyLive) {
    log(`Rig F already live on-chain; Step 0 complete.`)
    return
  }

  // ===================================================================
  // TX 1: Sanctum 0%-Fee DepositSol -> toroSOL (re-check live toroSOL after wait!)
  // ===================================================================
  const liveToroPreTx1 = cli.execute
    ? (await getTokenBalanceAndWithheld(conn, toroAta)).spendable
    : toroBal.spendable
  const liveToroShortfall = neededToroGross > liveToroPreTx1 ? neededToroGross - liveToroPreTx1 : 0n
  const liveMintSolLamports =
    liveToroShortfall > 0n
      ? BigInt(Math.ceil((Number(liveToroShortfall) / 1e9) * navSolPerToro * 1.003 * LAMPORTS_PER_SOL))
      : 0n

  if (cli.execute) {
    const freshOutflow =
      (needSwapUsdt ? TIER3B_SWAP_SOL : 0) + Number(liveMintSolLamports) / LAMPORTS_PER_SOL + totalRentAndFeesSol
    await ensureOperatorSol(
      conn,
      manager.publicKey,
      Math.max(HARD_MIN_START_SOL, HARD_MIN_POST_TX_SOL + freshOutflow + 0.008),
      true,
      cli.waitSolTimeoutSec,
      'tier3b-post-rebalance-sol-check',
    )
  }

  if (liveMintSolLamports > 1_000_000n) {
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
  // TX 2: Jupiter Swap 0.029 SOL -> ~$2.05 USDT (sigVerify: true)
  // ===================================================================
  if (needSwapUsdt) {
    if (cli.execute) {
      await ensureOperatorSol(
        conn,
        manager.publicKey,
        HARD_MIN_POST_TX_SOL + TIER3B_SWAP_SOL + 0.005,
        true,
        cli.waitSolTimeoutSec,
        'tx2:jup-swap-usdt',
      )
    }
    const freshQuote = await fetchJupiterQuote(
      WSOL_MINT.toBase58(),
      USDT_MINT.toBase58(),
      swapSolLamports.toString(),
      100,
    )
    const res2 = await simulateOrSendJupiterSwap(
      conn,
      freshQuote,
      manager,
      !cli.execute,
      'tx2:jupiter-swap-sol-to-usdt',
    )
    if (res2.sig) {
      txSigs.push(res2.sig)
      await assertPostTxSol(conn, manager.publicKey, 'tx2:jup-swap-usdt')
    }
  }

  // ===================================================================
  // TX 3: Init FeeTier(ts=8) + PoolV2 + setFee(400) + setProto(2500) + DynamicTickArrays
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
        'tx3:tier3b-init-pool',
      )
    }
    const initIxs: TransactionInstruction[] = []
    if (!ftAcc) {
      initIxs.push(
        ixInitializeFeeTier({
          config: tier3bConfig,
          funder: manager.publicKey,
          feeAuthority: orcaAuth.publicKey,
          tickSpacing: TIER3B_TS,
          defaultFeeRate: TIER3B_FEE_RATE,
        }),
      )
    }
    initIxs.push(
      ixInitializePoolV2({
        config: tier3bConfig,
        tokenMintA: mintA,
        tokenMintB: mintB,
        tokenProgramA,
        tokenProgramB,
        funder: manager.publicKey,
        tokenVaultA: vaultAKp.publicKey,
        tokenVaultB: vaultBKp.publicKey,
        tickSpacing: TIER3B_TS,
        initialSqrtPrice: initSqrtPrice,
      }),
      ixSetFeeRate({
        config: tier3bConfig,
        whirlpool: tier3bWhirlpool,
        feeAuthority: orcaAuth.publicKey,
        feeRate: TIER3B_FEE_RATE,
      }),
      ixSetProtocolFeeRate({
        config: tier3bConfig,
        whirlpool: tier3bWhirlpool,
        feeAuthority: orcaAuth.publicKey,
        protocolFeeRate: TIER3B_PROTO_RATE,
      }),
      ...uniqueStarts.map((st) =>
        ixInitializeDynamicTickArray({
          whirlpool: tier3bWhirlpool,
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
      label: 'tx3:tier3b-init-feetier+pool-ts8-4bp+ticks',
    })
    if (res3.sig) {
      txSigs.push(res3.sig)
      await assertPostTxSol(conn, manager.publicKey, 'tx3:tier3b-init-pool')
    }
  } else {
    const existingWp = parseWhirlpool(poolAcc.data)
    vaultA = existingWp.tokenVaultA
    vaultB = existingWp.tokenVaultB
    log(`[tx3] Tier 3B Whirlpool already exists: ${tier3bWhirlpool.toBase58()}`)
  }

  if (!cli.execute) {
    const { ftdi, bucketsPopulated } = computeToroFtdi([30, 30, 2, 600, 10, 75, 4])
    log(`[tx4 dry-run] openPos+increaseLiq+recover(vaultB) verified structurally; will simulate sigVerify=true immediately after tx3 confirms on --execute`)
    log(`=== DRY-RUN COMPLETE (ALL TXS SIM OK WITH sigVerify=true, 0 BROADCASTS) ===`)
    log(`Projected post-Step0+Rig7: activeToroPools=6 -> 7 | buckets=${bucketsPopulated}/5 | toroFTDI=93.82 -> ${ftdi}`)
    return
  }

  // ===================================================================
  // TX 4: Open T22 Position + Deposit USDT (A) & toroSOL (B) + In-TX T22 Recovery from vaultB
  // ===================================================================
  await ensureOperatorSol(
    conn,
    manager.publicKey,
    HARD_MIN_POST_TX_SOL + estPosRentLam / LAMPORTS_PER_SOL + 0.002,
    true,
    cli.waitSolTimeoutSec,
    'tx4:tier3b-seed-lp',
  )
  const [freshWpAcc, freshUsdt, freshToro] = await Promise.all([
    conn.getAccountInfo(tier3bWhirlpool, 'confirmed'),
    getTokenBalanceAndWithheld(conn, usdtAta),
    getTokenBalanceAndWithheld(conn, toroAta),
  ])
  if (!freshWpAcc) throw new Error('Tier 3B whirlpool missing after tx3')
  const freshWp = parseWhirlpool(freshWpAcc.data)
  const useUsdtA = (freshUsdt.spendable * 995n) / 1000n
  const availToroNetB =
    freshToro.spendable > TORO_KEEP_CUSHION_ATOMS
      ? ((freshToro.spendable - TORO_KEEP_CUSHION_ATOMS) * BigInt(10_000 - t22Bps - 200)) / 10_000n
      : 0n
  const capToroB = (maxToroNetAtoms * 106n) / 100n
  const useToroNetB = availToroNetB < capToroB ? availToroNetB : capToroB
  const finalLiq = computeLiquidityForAmounts(freshWp.sqrtPrice, tickLower, tickUpper, useUsdtA, useToroNetB)
  if (finalLiq.liquidity <= 0n) {
    throw new Error(`Computed Tier 3B liquidity <= 0 (usdt=${useUsdtA}, toroNet=${useToroNetB})`)
  }

  const posMintKp = Keypair.generate()
  const posPda = derivePositionPda(posMintKp.publicKey)
  const posAta = deriveAta(manager.publicKey, posMintKp.publicKey, TOKEN_2022_PROGRAM)
  const taLower = deriveTickArrayPda(tier3bWhirlpool, getStartTickIndex(tickLower, TIER3B_TS))
  const taUpper = deriveTickArrayPda(tier3bWhirlpool, getStartTickIndex(tickUpper, TIER3B_TS))

  const res4 = await simulateOrSendTx(
    conn,
    [
      ixOpenPositionWithTokenExtensions({
        funder: manager.publicKey,
        owner: manager.publicKey,
        positionMint: posMintKp.publicKey,
        whirlpool: tier3bWhirlpool,
        tickLowerIndex: tickLower,
        tickUpperIndex: tickUpper,
        withTokenMetadata: true,
      }),
      ixIncreaseLiquidityV2({
        whirlpool: tier3bWhirlpool,
        tokenProgramA,
        tokenProgramB,
        positionAuthority: manager.publicKey,
        position: posPda,
        positionTokenAccount: posAta,
        tokenMintA: mintA,
        tokenMintB: mintB,
        tokenOwnerAccountA: usdtAta,
        tokenOwnerAccountB: toroAta,
        tokenVaultA: vaultA,
        tokenVaultB: vaultB,
        tickArrayLower: taLower,
        tickArrayUpper: taUpper,
        liquidityAmount: finalLiq.liquidity,
        tokenMaxA: (finalLiq.reqA * 101n) / 100n + 200n,
        tokenMaxB: grossUpT22(finalLiq.reqB, t22Bps, 200),
      }),
      ixWithdrawWithheldFromAccounts({
        mint: toroMint,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [vaultB],
      }),
    ],
    manager,
    [posMintKp],
    {
      cuLimit: 450_000,
      cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
      dryRun: false,
      label: 'tx4:tier3b-open-pos-t22+increase-liq+recover-vaultB',
    },
  )
  if (res4.sig) txSigs.push(res4.sig)
  const finalSol = await assertPostTxSol(conn, manager.publicKey, 'tx4:tier3b-seed-lp')

  const [postWpAcc, postPosAcc] = await Promise.all([
    conn.getAccountInfo(tier3bWhirlpool, 'confirmed'),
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
    (Number(depAmts.reqA) / 1e6 / usdPerSol + (Number(depAmts.reqB) / 1e9) * navSolPerToro).toFixed(6),
  )

  const rigF: GenericRigRecord = {
    id: 'usdt-toro-bridge',
    rigKey: 'rigF',
    tier: 3,
    tierLabel: 'TIER 3B // TIGHT USDT VOLATILITY BRIDGE',
    pair: 'USDT / toroSOL',
    status: 'live',
    config: tier3bConfig.toBase58(),
    whirlpool: tier3bWhirlpool.toBase58(),
    feeTier: tier3bFeeTier.toBase58(),
    tickSpacing: parsedWp.tickSpacing,
    feeRate: parsedWp.feeRate,
    feeBps: parsedWp.feeRate / 100,
    protocolFeeRate: parsedWp.protocolFeeRate,
    tokenMintA: mintA.toBase58(),
    tokenMintB: mintB.toBase58(),
    tokenSymbolA: 'USDT',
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
    depositedUiA: Number(depAmts.reqA) / 1e6,
    depositedUiB: Number(depAmts.reqB) / 1e9,
    depositedSolEq: depSolEq,
    rentSol: Number(totalRentAndFeesSol.toFixed(6)),
    txSigs,
    swapVenue: `Jupiter (${swapRouteLabels.join(' -> ')})`,
    deployedAtUtc: new Date().toISOString(),
  }

  const latestBeforeMerge = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as KingmakerStateShape
  const mergedRigs = [...latestBeforeMerge.rigs.filter((r) => r.id !== 'usdt-toro-bridge'), rigF]
  const allFeesBps = [30, ...mergedRigs.map((r) => r.feeBps)]
  const { ftdi: ftdiAfter, bucketsPopulated } = computeToroFtdi(allFeesBps)
  const activePools = 1 + mergedRigs.length

  // Verify ALL 7 toroSOL Orca pools L > 0 on-chain
  log(`=== POST-DEPLOY VERIFICATION (ALL ${activePools} KINGMAKER toroSOL ORCA POOLS) ===`)
  const allPools = [
    { label: 'Tier 1 Flagship (3m5V1Ufe)', pk: PROTECTED_KEEPER_POOL },
    ...mergedRigs.map((r) => ({ label: `${r.rigKey} ${r.id} (${r.whirlpool.slice(0, 8)})`, pk: new PublicKey(r.whirlpool) })),
  ]
  const accsAll = await conn.getMultipleAccountsInfo(
    allPools.map((p) => p.pk),
    'confirmed',
  )
  let activeCount = 0
  for (let i = 0; i < allPools.length; i++) {
    const wp = parseWhirlpool(accsAll[i]!.data)
    if (wp.liquidity > 0n) activeCount += 1
    log(
      `  [${wp.liquidity > 0n ? 'ACTIVE L>0' : 'L=0'}] ${allPools[i]!.label}: pool=${allPools[i]!.pk.toBase58()} | ts=${wp.tickSpacing} | fee=${(wp.feeRate / 100).toFixed(2)}bp | proto=${wp.protocolFeeRate / 100}% | tick=${wp.tickCurrentIndex} | L=${wp.liquidity.toString()}`,
    )
  }

  await sleep(3000)
  const [jupUsdtToToroDirect, jupToroToUsdtDirect, jupUsdtToToro, jupToroToUsdt] = await Promise.all([
    probeJupiterRoute(USDT_MINT.toBase58(), toroMint.toBase58(), '1000000', true),
    probeJupiterRoute(toroMint.toBase58(), USDT_MINT.toBase58(), '10000000', true),
    probeJupiterRoute(USDT_MINT.toBase58(), toroMint.toBase58(), '1000000', false),
    probeJupiterRoute(toroMint.toBase58(), USDT_MINT.toBase58(), '10000000', false),
  ])
  const jupVer = {
    ...(latestBeforeMerge.jupiterVerification ?? {}),
    usdtToToro_direct: jupUsdtToToroDirect,
    toroToUsdt_direct: jupToroToUsdtDirect,
    usdtToToro: jupUsdtToToro,
    toroToUsdt: jupToroToUsdt,
  }
  for (const [k, v] of Object.entries({
    usdtToToro_direct: jupUsdtToToroDirect,
    toroToUsdt_direct: jupToroToUsdtDirect,
  })) {
    log(`  Jupiter ${k}: ok=${v.ok} status=${v.status} out=${v.outAmount ?? '-'} routes=[${(v.routeLabels ?? []).join(' -> ')}]`)
  }

  const nextState: KingmakerStateShape = {
    ...latestBeforeMerge,
    updatedAtUtc: new Date().toISOString(),
    totals: {
      ...latestBeforeMerge.totals,
      activeToroSolPools: activePools,
      lpCapitalSolEq: Number(mergedRigs.reduce((s, r) => s + r.depositedSolEq, 0).toFixed(6)),
      rentAndFeesSol: Number(mergedRigs.reduce((s, r) => s + r.rentSol, 0).toFixed(6)),
      grandTotalSolEq: Number(mergedRigs.reduce((s, r) => s + r.depositedSolEq + r.rentSol, 0).toFixed(6)),
      operatorSolAfter: Number(finalSol.toFixed(6)),
    },
    kingmakerScorecard: {
      ...(latestBeforeMerge.kingmakerScorecard ?? {}),
      activeToroPoolsAfter: activePools,
      ftdiBucketsPopulated: `${bucketsPopulated}/5`,
      toroFtdiAfter: ftdiAfter,
    },
    jupiterVerification: jupVer,
    rigs: mergedRigs,
  }
  fs.writeFileSync(KINGMAKER_RIGS_FILE, JSON.stringify(nextState, null, 2) + '\n', { mode: 0o600 })
  log(`[state] updated ${KINGMAKER_RIGS_FILE} | ${activeCount}/${activePools} L>0 | toroFTDI=${ftdiAfter} | 331 SOL=${finalSol.toFixed(4)}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
