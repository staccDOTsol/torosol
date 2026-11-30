#!/usr/bin/env bun
/**
 * lib_double_burn_bridge.ts — Wave 10 Beat #3: Hair-Trigger 4% Double-Burn Triangular Bridges
 *
 * Reusable module (exported `evaluateHairTriggerBridges`) + standalone CLI for internal
 * zero-net-fee tick-sculpting micro-swaps on our 5 non-SOL Kingmaker side rigs:
 *   - 559rsvoX (USDC / toroSOL)
 *   - Acke3PCD (USDT / toroSOL)
 *   - 8zudQbYN (toroSOL / JitoSOL)
 *   - 4nvwGThs (mSOL / toroSOL)
 *   - G4Az8rND (INF / toroSOL)
 *
 * Core Alpha:
 *   Because 331n + 12Nqk2jy own 100% of LP (75%), 100% of Orca protocol rake (25%), and 100%
 *   of the 2% Token-2022 transfer-fee authority across all 5 side rigs, internal tick-sculpting
 *   micro-swaps (ixSetFeeRate(flash 1-2bp) + ixSwapV2(toroSOL -> quote) +
 *   ixWithdrawWithheldFromAccounts([toroAta, toroVault])) cost 0.00% net Orca + T22 fees and
 *   0 rent (existing ATAs only!). Pushing a near-trigger rig +8bp past the external 4% double-burn
 *   clearing line immediately exposes a live +8bp triangular arb (Quote -> toroSOL [2% burn] ->
 *   SOL on Flagship 3m5V1Ufe [2% burn] -> Quote = 4% total burn in ONE external arb tx!).
 *
 * Hard Guardrails (fail-closed):
 *   - NEVER touches Holosol stake-pool SOL or Flagship 3m5V1Ufe / 88MWfACM.
 *   - Strictly requires: 10bp <= gapBps <= 120bp, inRange=true, flagshipLpSol >= 0.05 SOL,
 *     331 >= 0.24 SOL, per-rig cooldown >= 12m, vaultWithheld === 0n (never sweeps organic fees!),
 *     existing quote & toro ATAs only (0 rent!).
 *   - Caps sculpt notional <= $2.50 AND <= 0.035 SOL AND preserves >= 0.010 toroSOL wallet buffer.
 *   - Clamps targetSqrtPrice strictly inside [tickLower + margin, tickUpper - margin] so a sculpt
 *     can NEVER push a rig out of range.
 *   - Simulates EVERY tx with sigVerify=true BEFORE live broadcast; DRY_RUN=1 / --dry-run is
 *     default and ALWAYS overrides --execute.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/lib_double_burn_bridge.ts
 *   DRY_RUN=1 bun run src/lib_double_burn_bridge.ts --test-sim
 *   bun run src/lib_double_burn_bridge.ts --execute
 */

import fs from 'node:fs'
import path from 'node:path'
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, TransactionInstruction } from '@solana/web3.js'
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
  parseTokenBalanceAndWithheld,
  simulateOrSendTx,
  sleep,
} from './tx'
import {
  computeAmountsForLiquidity,
  deriveAta,
  deriveOraclePda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixSetFeeRate,
  ixSwapV2,
  parsePosition,
  parseWhirlpool,
  priceToSqrtPriceX64,
  Q64,
  sqrtPriceX64ToPrice,
  tickIndexToSqrtPriceX64,
} from './whirlpool'

// ------------------------------------------------------------------- constants & guardrails
export const DOUBLE_BURN_BRIDGE_STATE_FILE = path.join(STATE_DIR, 'double_burn_bridge_state.json')
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const PROTECTED_KEEPER_POOL = new PublicKey('3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up')
const PROTECTED_KEEPER_POS = new PublicKey('88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB')

const DEFAULT_MIN_SOL_331 = 0.24
const DEFAULT_MIN_FLAGSHIP_LP_SOL = 0.05
const DEFAULT_COOLDOWN_MS = 12 * 60_000 // 12 min per rig
const DEFAULT_MAX_NOTIONAL_USD = 2.5
const DEFAULT_MAX_NOTIONAL_SOL = 0.035
const DEFAULT_GAP_MIN_BPS = 10
const DEFAULT_GAP_MAX_BPS = 120
const DEFAULT_ARBER_EDGE_BPS = 8 // +8bp external arb profit clearing buffer
const DEFAULT_SCULPT_PAST_BPS = 8 // sculpt +8bp past clearingLineBps
const TORO_WALLET_CUSHION_ATOMS = 10_000_000n // keep >= 0.010 toroSOL in 331 for keeper
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.BRIDGE_PRIO_FEE ?? '8000')

interface SideBridgeSpec {
  id: 'usdc-toro-bridge' | 'usdt-toro-bridge' | 'jitosol-toro-lst' | 'msol-toro-lst' | 'inf-toro-lst'
  quoteSym: 'USDC' | 'USDT' | 'JitoSOL' | 'mSOL' | 'INF'
  quoteMint: string
  quoteDecimals: number
  extLegFeeBps: number // SOL <-> Quote external venue fee (Manifest/Phoenix/Sanctum)
  flashFeeRate: number // Orca feeRate (100 = 1bp, 200 = 2bp) flashed during sculpt
}

const SIDE_BRIDGE_SPECS: SideBridgeSpec[] = [
  {
    id: 'usdc-toro-bridge',
    quoteSym: 'USDC',
    quoteMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    quoteDecimals: 6,
    extLegFeeBps: 1.0,
    flashFeeRate: 200, // 2bp
  },
  {
    id: 'usdt-toro-bridge',
    quoteSym: 'USDT',
    quoteMint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    quoteDecimals: 6,
    extLegFeeBps: 1.0,
    flashFeeRate: 100, // 1bp
  },
  {
    id: 'jitosol-toro-lst',
    quoteSym: 'JitoSOL',
    quoteMint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
    quoteDecimals: 9,
    extLegFeeBps: 0.5,
    flashFeeRate: 200, // 2bp
  },
  {
    id: 'msol-toro-lst',
    quoteSym: 'mSOL',
    quoteMint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
    quoteDecimals: 9,
    extLegFeeBps: 1.0,
    flashFeeRate: 200, // 2bp
  },
  {
    id: 'inf-toro-lst',
    quoteSym: 'INF',
    quoteMint: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
    quoteDecimals: 9,
    extLegFeeBps: 0.64,
    flashFeeRate: 200, // 2bp
  },
]

interface KingmakerRigRecord {
  id: string
  pair: string
  config: string
  whirlpool: string
  position: string
  tokenSymbolA: string
  tokenSymbolB: string
}

export interface BridgeRigMetric {
  id: string
  pool: string
  pair: string
  quoteSym: string
  feeBp: number
  flashFeeBp: number
  inRange: boolean
  tickCurrent: number
  tickLower: number
  tickUpper: number
  liquidity: string
  rigToroSol: number
  spotVsNavBp: number
  crossBps: number
  otherLegFeeBps: number
  clearingLineBps: number
  gapBps: number
  eligible: boolean
  skipReason: string | null
  estSculptToro: number
  estSculptSolEq: number
  estSculptUsd: number
  sculptsExecuted: number
  doubleBurnsTriggered: number
  lastSculptTs: string | null
  lastSculptTick: number | null
  lastSculptSig: string | null
  simCu?: number
}

export interface DoubleBurnBridgeState {
  schemaVersion: string
  updatedAtUtc: string
  mode: 'dry-run' | 'live'
  navSol: number
  flagSpotSol: number
  flagFeeBp: number
  flagshipLpSol: number
  solUsd: number
  sol331: number
  toro331: number
  sculptsExecutedTotal: number
  doubleBurnsTriggeredTotal: number
  lastRunAction: string
  rigs: BridgeRigMetric[]
}

export interface EvaluateBridgeOptions {
  conn?: Connection
  manager?: Keypair
  orcaAuth?: Keypair
  dryRun?: boolean
  testSim?: boolean // ONLY honored when dryRun === true; simulates 1-tx sculpt even if all rigs outside 10..120bp
  testSimPool?: string // optional pool prefix or id for --test-sim
  maxSculptsPerCall?: number
  minSol331?: number
  minFlagshipLpSol?: number
  cooldownMs?: number
  maxNotionalUsd?: number
  maxNotionalSol?: number
  persistState?: boolean
}

// ------------------------------------------------------------------- helpers
function round(n: number, d = 2): number {
  const f = 10 ** d
  return Math.round(n * f) / f
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return a === 0n ? 0n : (a + b - 1n) / b
}

function jupHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' }
  if (JUPITER_API_KEY) h['x-api-key'] = JUPITER_API_KEY
  return h
}

async function fetchSolRateViaJup(mint: string, fallback: number): Promise<number> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const url =
        `${JUPITER_URL}/swap/v1/quote?inputMint=${mint}&outputMint=${WSOL_MINT.toBase58()}` +
        `&amount=1000000000&slippageBps=50`
      const res = await fetch(url, { headers: jupHeaders() })
      if (res.status === 429) {
        await sleep(900 * (attempt + 1))
        continue
      }
      if (!res.ok) return fallback
      const json = (await res.json()) as { outAmount?: string }
      const rate = Number(json.outAmount ?? 0) / 1e9
      if (Number.isFinite(rate) && rate > 0.5 && rate < 3.0) return rate
    } catch {
      await sleep(500 * (attempt + 1))
    }
  }
  return fallback
}

function loadPreviousState(): DoubleBurnBridgeState | null {
  try {
    if (!fs.existsSync(DOUBLE_BURN_BRIDGE_STATE_FILE)) return null
    return JSON.parse(fs.readFileSync(DOUBLE_BURN_BRIDGE_STATE_FILE, 'utf-8')) as DoubleBurnBridgeState
  } catch {
    return null
  }
}

/**
 * Exact multiplicative 4% double-burn clearing line for external triangular arbers:
 *   Leg 1: Quote -> toroSOL on Side Rig (t22Bps + flashFeeBp)
 *   Leg 2: toroSOL -> SOL on Flagship 3m5V1Ufe (t22Bps + flagFeeBp)
 *   Leg 3: SOL -> Quote on External Venue (extLegFeeBps)
 * Plus +arberEdgeBps (+8bp) so external Jito arbers see live positive net profit.
 */
export function computeDoubleBurnClearingLineBps(args: {
  t22Bps: number
  flashFeeBp: number
  flagFeeBp: number
  extLegFeeBps: number
  arberEdgeBps?: number
}): { otherLegFeeBps: number; clearingLineBps: number } {
  const t22 = args.t22Bps / 10_000
  const fFlash = args.flashFeeBp / 10_000
  const fFlag = args.flagFeeBp / 10_000
  const fExt = args.extLegFeeBps / 10_000
  const breakEvenRatio = 1 / ((1 - t22) * (1 - t22) * (1 - fFlash) * (1 - fFlag) * (1 - fExt))
  const breakEvenBps = (breakEvenRatio - 1) * 10_000
  const arberEdgeBps = args.arberEdgeBps ?? DEFAULT_ARBER_EDGE_BPS
  const clearingLineBps = round(breakEvenBps + arberEdgeBps, 2)
  const otherLegFeeBps = round(breakEvenBps - args.t22Bps, 2)
  return { otherLegFeeBps, clearingLineBps }
}

/**
 * Compute exact internal toroSOL input atoms + targetSqrtPrice needed to sculpt a side rig's
 * toroSOL spot DOWN to `targetCrossBps` (never pushing outside `[tickLower + margin, tickUpper - margin]`).
 */
function computeSculptSwap(args: {
  wp: ReturnType<typeof parseWhirlpool>
  pos: ReturnType<typeof parsePosition>
  toroIsA: boolean
  decA: number
  decB: number
  flagSpotSol: number
  quoteSolRate: number
  targetCrossBps: number
  t22Bps: number
  flashFeeRate: number
}): {
  aToB: boolean
  targetSqrtPrice: bigint
  inputToroAtoms: bigint
  clampedByRange: boolean
} {
  const { wp, pos, toroIsA, decA, decB, flagSpotSol, quoteSolRate, targetCrossBps, t22Bps, flashFeeRate } = args
  const marginTicks = Math.max(wp.tickSpacing, 16)
  const targetToroSol = flagSpotSol / (1 + targetCrossBps / 10_000)

  if (toroIsA) {
    // Direct orientation (8zudQbYN: mintA=toroSOL, mintB=JitoSOL):
    // Lower toroSOL price -> LOWER sqrtPrice -> aToB = true (sell toroSOL into pool)
    const targetPriceBinA = targetToroSol / quoteSolRate
    let targetSqrt = priceToSqrtPriceX64(targetPriceBinA, decA, decB)
    const minSafeSqrt = tickIndexToSqrtPriceX64(pos.tickLowerIndex + marginTicks)
    let clampedByRange = false
    if (targetSqrt < minSafeSqrt) {
      targetSqrt = minSafeSqrt
      clampedByRange = true
    }
    if (targetSqrt >= wp.sqrtPrice) {
      return { aToB: true, targetSqrtPrice: wp.sqrtPrice, inputToroAtoms: 0n, clampedByRange }
    }
    // netA = L * (S0 - S1) * Q64 / (S0 * S1)
    const netA = ceilDiv(wp.liquidity * (wp.sqrtPrice - targetSqrt) * Q64, wp.sqrtPrice * targetSqrt)
    // Gross up for flash Orca fee + T22 transfer fee + 1.5% headroom (sqrtPriceLimit prevents overshoot!)
    const withOrca = ceilDiv(netA * 1_000_000n, BigInt(1_000_000 - flashFeeRate))
    const withT22 = ceilDiv(withOrca * 10_000n, BigInt(10_000 - t22Bps))
    const inputToroAtoms = (withT22 * 1015n) / 1000n + 20_000n
    return { aToB: true, targetSqrtPrice: targetSqrt, inputToroAtoms, clampedByRange }
  } else {
    // Inverted orientation (559rsvoX, Acke3PCD, 4nvwGThs, G4Az8rND: mintA=Quote, mintB=toroSOL):
    // Lower toroSOL price -> HIGHER sqrtPrice -> aToB = false (sell toroSOL into pool)
    const targetPriceBinA = quoteSolRate / targetToroSol
    let targetSqrt = priceToSqrtPriceX64(targetPriceBinA, decA, decB)
    const maxSafeSqrt = tickIndexToSqrtPriceX64(pos.tickUpperIndex - marginTicks)
    let clampedByRange = false
    if (targetSqrt > maxSafeSqrt) {
      targetSqrt = maxSafeSqrt
      clampedByRange = true
    }
    if (targetSqrt <= wp.sqrtPrice) {
      return { aToB: false, targetSqrtPrice: wp.sqrtPrice, inputToroAtoms: 0n, clampedByRange }
    }
    // netB = L * (S1 - S0) / Q64
    const netB = ceilDiv(wp.liquidity * (targetSqrt - wp.sqrtPrice), Q64)
    const withOrca = ceilDiv(netB * 1_000_000n, BigInt(1_000_000 - flashFeeRate))
    const withT22 = ceilDiv(withOrca * 10_000n, BigInt(10_000 - t22Bps))
    const inputToroAtoms = (withT22 * 1015n) / 1000n + 20_000n
    return { aToB: false, targetSqrtPrice: targetSqrt, inputToroAtoms, clampedByRange }
  }
}

// ------------------------------------------------------------------- main exported engine
export async function evaluateHairTriggerBridges(
  opts: EvaluateBridgeOptions = {},
): Promise<DoubleBurnBridgeState> {
  const dryRun = opts.dryRun ?? true // Fail-closed default: DRY-RUN
  const testSim = Boolean(opts.testSim && dryRun) // NEVER allow --test-sim in live mode!
  const maxSculptsPerCall = opts.maxSculptsPerCall ?? 1
  const minSol331 = opts.minSol331 ?? DEFAULT_MIN_SOL_331
  const minFlagshipLpSol = opts.minFlagshipLpSol ?? DEFAULT_MIN_FLAGSHIP_LP_SOL
  const cooldownMs = opts.cooldownMs ?? DEFAULT_COOLDOWN_MS
  const maxNotionalUsd = opts.maxNotionalUsd ?? DEFAULT_MAX_NOTIONAL_USD
  const maxNotionalSol = opts.maxNotionalSol ?? DEFAULT_MAX_NOTIONAL_SOL
  const persistState = opts.persistState ?? true

  const dep = loadDeployment()
  if (!dep) throw new Error('state/deployment.json not found')
  if (!fs.existsSync(KINGMAKER_RIGS_FILE)) throw new Error('state/kingmaker_rigs.json not found')

  const rigsJson = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as { rigs: KingmakerRigRecord[] }
  const conn = opts.conn ?? createConnection()
  const manager = opts.manager ?? loadManagerKeypair()
  const orcaAuth = opts.orcaAuth ?? loadOrcaAuthKeypair()
  const toroMint = new PublicKey(dep.mint)
  const stakePoolPk = new PublicKey(dep.stakePool)
  const toroAta = deriveAta(manager.publicKey, toroMint, TOKEN_2022_PROGRAM)
  const prevState = loadPreviousState()

  // Batch core reads (Sanctum NAV, T22 bps, SOL/USDC oracle, Flagship 3m5V1Ufe, 331 SOL & toroSOL)
  const [sp, t22Info, oracleInfo, flagWpInfo, flagPosInfo, solLam, toroBal] = await Promise.all([
    fetchStakePoolState(conn, stakePoolPk),
    fetchMintTransferFeeBps(conn, toroMint),
    conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed'),
    conn.getAccountInfo(PROTECTED_KEEPER_POOL, 'confirmed'),
    conn.getAccountInfo(PROTECTED_KEEPER_POS, 'confirmed'),
    conn.getBalance(manager.publicKey, 'confirmed'),
    getTokenBalanceAndWithheld(conn, toroAta),
  ])
  if (!oracleInfo || !flagWpInfo || !flagPosInfo) {
    throw new Error('Missing SOL/USDC oracle or flagship 3m5V1Ufe state on-chain')
  }

  const navSol = Number(sp.totalLamports) / Number(sp.poolTokenSupply)
  const solUsd = sqrtPriceX64ToPrice(parseWhirlpool(Buffer.from(oracleInfo.data)).sqrtPrice, 9, 6)
  const flagWp = parseWhirlpool(Buffer.from(flagWpInfo.data))
  const flagPos = parsePosition(Buffer.from(flagPosInfo.data))
  const flagAmts = computeAmountsForLiquidity(
    flagWp.sqrtPrice,
    flagPos.tickLowerIndex,
    flagPos.tickUpperIndex,
    flagPos.liquidity,
  )
  const flagSpotSol = 1 / sqrtPriceX64ToPrice(flagWp.sqrtPrice, 9, 9)
  const flagFeeBp = flagWp.feeRate / 100
  const flagshipLpSol = Number(flagAmts.reqA) / 1e9
  const sol331 = solLam / LAMPORTS_PER_SOL
  const toro331 = Number(toroBal.spendable) / 1e9
  const t22Bps = t22Info.bps

  // Fetch live LST/SOL rates with safe fallback to last known reasonable rates
  const jitoRate = await fetchSolRateViaJup('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', 1.313)
  await sleep(200)
  const msolRate = await fetchSolRateViaJup('mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', 1.42)
  await sleep(200)
  const infRate = await fetchSolRateViaJup('5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm', 1.464)

  const quoteSolRates: Record<SideBridgeSpec['quoteSym'], number> = {
    USDC: 1 / solUsd,
    USDT: 1 / solUsd,
    JitoSOL: jitoRate,
    mSOL: msolRate,
    INF: infRate,
  }

  // Batch fetch all 5 side rigs' whirlpools, positions, existing quote ATAs, and toroVaults in 2 RPC calls!
  const matchedRigs = SIDE_BRIDGE_SPECS.map((spec) => {
    const rec = rigsJson.rigs.find((r) => r.id === spec.id)
    if (!rec) throw new Error(`Missing rig ${spec.id} in state/kingmaker_rigs.json`)
    if (rec.whirlpool === PROTECTED_KEEPER_POOL.toBase58() || rec.position === PROTECTED_KEEPER_POS.toBase58()) {
      throw new Error(`HARD GUARDRAIL: refusing to touch protected keeper pool/position!`)
    }
    return { spec, rec }
  })

  const wpPks = matchedRigs.map((m) => new PublicKey(m.rec.whirlpool))
  const posPks = matchedRigs.map((m) => new PublicKey(m.rec.position))
  const quoteAtaPks = matchedRigs.map((m) => deriveAta(manager.publicKey, new PublicKey(m.spec.quoteMint), TOKEN_PROGRAM))
  const [wpInfos, posInfos, quoteAtaInfos] = await Promise.all([
    conn.getMultipleAccountsInfo(wpPks, 'confirmed'),
    conn.getMultipleAccountsInfo(posPks, 'confirmed'),
    conn.getMultipleAccountsInfo(quoteAtaPks, 'confirmed'),
  ])

  const parsedWps = matchedRigs.map((m, i) => {
    const info = wpInfos[i]
    if (!info) throw new Error(`On-chain whirlpool missing for ${m.spec.id}`)
    return parseWhirlpool(Buffer.from(info.data))
  })
  const toroVaultPks = matchedRigs.map((m, i) =>
    m.rec.tokenSymbolA === 'toroSOL' ? parsedWps[i].tokenVaultA : parsedWps[i].tokenVaultB,
  )
  const toroVaultInfos = await conn.getMultipleAccountsInfo(toroVaultPks, 'confirmed')

  const nowMs = Date.now()
  let sculptsExecutedTotal = prevState?.sculptsExecutedTotal ?? 0
  let doubleBurnsTriggeredTotal = prevState?.doubleBurnsTriggeredTotal ?? 0
  let sculptsThisCall = 0
  let lastRunAction = 'scan_only'
  const rigMetrics: BridgeRigMetric[] = []

  // First pass: inspect all 5 rigs + detect any double-burn triggers since previous sculpt
  interface Candidate {
    idx: number
    spec: SideBridgeSpec
    rec: KingmakerRigRecord
    wp: ReturnType<typeof parseWhirlpool>
    pos: ReturnType<typeof parsePosition>
    toroIsA: boolean
    toroVault: PublicKey
    quoteAta: PublicKey
    metric: BridgeRigMetric
    sculpt: ReturnType<typeof computeSculptSwap>
  }
  const candidates: Candidate[] = []

  for (let i = 0; i < matchedRigs.length; i++) {
    const { spec, rec } = matchedRigs[i]
    const posInfo = posInfos[i]
    if (!posInfo) throw new Error(`On-chain position missing for ${spec.id}`)
    const wp = parsedWps[i]
    const pos = parsePosition(Buffer.from(posInfo.data))
    const toroIsA = rec.tokenSymbolA === 'toroSOL'
    const decA = toroIsA ? 9 : spec.quoteDecimals
    const decB = toroIsA ? spec.quoteDecimals : 9
    const toroVault = toroVaultPks[i]
    const vaultToro = parseTokenBalanceAndWithheld(toroVaultInfos[i] ? Buffer.from(toroVaultInfos[i]!.data) : null)
    const quoteAtaExists = Boolean(quoteAtaInfos[i])

    const quoteSolRate = quoteSolRates[spec.quoteSym]
    const spotBinA = sqrtPriceX64ToPrice(wp.sqrtPrice, decA, decB)
    const rigToroSol = toroIsA ? spotBinA * quoteSolRate : quoteSolRate / spotBinA
    const spotVsNavBp = round((rigToroSol / navSol - 1) * 10_000, 1)
    const crossBps = round((flagSpotSol / rigToroSol - 1) * 10_000, 1)
    const flashFeeBp = spec.flashFeeRate / 100
    const { otherLegFeeBps, clearingLineBps } = computeDoubleBurnClearingLineBps({
      t22Bps,
      flashFeeBp,
      flagFeeBp,
      extLegFeeBps: spec.extLegFeeBps,
      arberEdgeBps: DEFAULT_ARBER_EDGE_BPS,
    })
    const gapBps = round(clearingLineBps - crossBps, 1)
    const inRange =
      pos.liquidity > 0n &&
      wp.liquidity > 0n &&
      pos.tickLowerIndex <= wp.tickCurrentIndex &&
      wp.tickCurrentIndex < pos.tickUpperIndex

    const prevRig = prevState?.rigs.find((r) => r.id === spec.id)
    let rigSculpts = prevRig?.sculptsExecuted ?? 0
    let rigDoubleBurns = prevRig?.doubleBurnsTriggered ?? 0
    let lastSculptTs = prevRig?.lastSculptTs ?? null
    let lastSculptTick = prevRig?.lastSculptTick ?? null
    let lastSculptSig = prevRig?.lastSculptSig ?? null

    // Detect if a previous sculpt triggered an external double-burn arb (tick snapped back >= 6 ticks in buy-toro direction or vault received withheld!)
    if (lastSculptTs && lastSculptTick !== null) {
      const elapsedSinceSculpt = nowMs - Date.parse(lastSculptTs)
      const externalBuySnappedBack = toroIsA
        ? wp.tickCurrentIndex >= lastSculptTick + 6
        : wp.tickCurrentIndex <= lastSculptTick - 6
      if (elapsedSinceSculpt > 0 && elapsedSinceSculpt <= 20 * 60_000 && (externalBuySnappedBack || vaultToro.withheld > 0n)) {
        rigDoubleBurns += 1
        doubleBurnsTriggeredTotal += 1
        lastSculptTick = null // mark counted once
        log(
          `[double-burn-detected] ${spec.id} (${rec.whirlpool.slice(0, 8)}): external arb snapped tick -> ${wp.tickCurrentIndex} (vaultWh=${vaultToro.withheld})!`,
        )
      }
    }

    // Compute exact sculpt swap to land +8bp past clearingLineBps
    const sculpt = computeSculptSwap({
      wp,
      pos,
      toroIsA,
      decA,
      decB,
      flagSpotSol,
      quoteSolRate,
      targetCrossBps: clearingLineBps + DEFAULT_SCULPT_PAST_BPS,
      t22Bps,
      flashFeeRate: spec.flashFeeRate,
    })
    const estSculptToro = Number(sculpt.inputToroAtoms) / 1e9
    const estSculptSolEq = estSculptToro * navSol
    const estSculptUsd = estSculptSolEq * solUsd

    // Evaluate all hard eligibility guardrails
    let skipReason: string | null = null
    const inCooldown = lastSculptTs ? nowMs - Date.parse(lastSculptTs) < cooldownMs : false
    const maxSpendableToro =
      toroBal.spendable > TORO_WALLET_CUSHION_ATOMS ? toroBal.spendable - TORO_WALLET_CUSHION_ATOMS : 0n

    if (!inRange) skipReason = 'out_of_range'
    else if (!quoteAtaExists) skipReason = 'quote_ata_missing_zero_rent_guard'
    else if (vaultToro.withheld > 0n) skipReason = 'vault_has_organic_withheld'
    else if (flagshipLpSol < minFlagshipLpSol) skipReason = `flagship_lp_sol_${flagshipLpSol.toFixed(3)}<${minFlagshipLpSol}`
    else if (sol331 < minSol331) skipReason = `sol331_${sol331.toFixed(3)}<${minSol331}`
    else if (inCooldown) skipReason = 'cooldown_active'
    else if (gapBps < DEFAULT_GAP_MIN_BPS) skipReason = `gap_${gapBps}bp<${DEFAULT_GAP_MIN_BPS}bp_already_past_line`
    else if (gapBps > DEFAULT_GAP_MAX_BPS) skipReason = `gap_${gapBps}bp>${DEFAULT_GAP_MAX_BPS}bp_too_far`
    else if (sculpt.inputToroAtoms <= 0n) skipReason = 'zero_sculpt_atoms'
    else if (sculpt.clampedByRange) skipReason = 'would_hit_range_edge'
    else if (estSculptUsd > maxNotionalUsd || estSculptSolEq > maxNotionalSol) {
      skipReason = `notional_${estSculptSolEq.toFixed(4)}SOL/$${estSculptUsd.toFixed(2)}_exceeds_cap`
    } else if (sculpt.inputToroAtoms > maxSpendableToro) {
      skipReason = `toro331_available_${(Number(maxSpendableToro) / 1e9).toFixed(5)}<need_${estSculptToro.toFixed(5)}`
    }

    const metric: BridgeRigMetric = {
      id: spec.id,
      pool: rec.whirlpool,
      pair: rec.pair,
      quoteSym: spec.quoteSym,
      feeBp: round(wp.feeRate / 100, 2),
      flashFeeBp,
      inRange,
      tickCurrent: wp.tickCurrentIndex,
      tickLower: pos.tickLowerIndex,
      tickUpper: pos.tickUpperIndex,
      liquidity: pos.liquidity.toString(),
      rigToroSol: round(rigToroSol, 6),
      spotVsNavBp,
      crossBps,
      otherLegFeeBps,
      clearingLineBps,
      gapBps,
      eligible: skipReason === null,
      skipReason,
      estSculptToro: round(estSculptToro, 6),
      estSculptSolEq: round(estSculptSolEq, 5),
      estSculptUsd: round(estSculptUsd, 3),
      sculptsExecuted: rigSculpts,
      doubleBurnsTriggered: rigDoubleBurns,
      lastSculptTs,
      lastSculptTick,
      lastSculptSig,
    }
    rigMetrics.push(metric)
    candidates.push({
      idx: i,
      spec,
      rec,
      wp,
      pos,
      toroIsA,
      toroVault,
      quoteAta: quoteAtaPks[i],
      metric,
      sculpt,
    })
  }

  // Sort eligible candidates by smallest positive gapBps (cheapest, highest-ROI hair-trigger first!)
  const eligibleCandidates = candidates
    .filter((c) => c.metric.eligible)
    .sort((a, b) => a.metric.gapBps - b.metric.gapBps)

  // Helper to build & simulate/broadcast the atomic 1-tx hair-trigger sculpt
  const runSculptTx = async (
    c: Candidate,
    amountAtoms: bigint,
    targetSqrtPrice: bigint,
    aToB: boolean,
    labelSuffix: string,
    isLiveBroadcast: boolean,
  ) => {
    const wpPk = new PublicKey(c.rec.whirlpool)
    const cfgPk = new PublicKey(c.rec.config)
    const ts = c.wp.tickSpacing
    const dir = aToB ? -1 : 1
    const tokenProgramA = c.toroIsA ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM
    const tokenProgramB = c.toroIsA ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM
    const ownerAtaA = c.toroIsA ? toroAta : c.quoteAta
    const ownerAtaB = c.toroIsA ? c.quoteAta : toroAta

    const ixs: TransactionInstruction[] = []
    if (c.wp.feeRate !== c.spec.flashFeeRate) {
      ixs.push(
        ixSetFeeRate({
          config: cfgPk,
          whirlpool: wpPk,
          feeAuthority: orcaAuth.publicKey,
          feeRate: c.spec.flashFeeRate,
        }),
      )
    }
    ixs.push(
      ixSwapV2({
        tokenProgramA,
        tokenProgramB,
        tokenAuthority: manager.publicKey,
        whirlpool: wpPk,
        tokenMintA: c.wp.tokenMintA,
        tokenMintB: c.wp.tokenMintB,
        tokenOwnerAccountA: ownerAtaA,
        tokenVaultA: c.wp.tokenVaultA,
        tokenOwnerAccountB: ownerAtaB,
        tokenVaultB: c.wp.tokenVaultB,
        tickArray0: deriveTickArrayPda(wpPk, getStartTickIndex(c.wp.tickCurrentIndex, ts, 0)),
        tickArray1: deriveTickArrayPda(wpPk, getStartTickIndex(c.wp.tickCurrentIndex, ts, dir)),
        tickArray2: deriveTickArrayPda(wpPk, getStartTickIndex(c.wp.tickCurrentIndex, ts, dir * 2)),
        oracle: deriveOraclePda(wpPk),
        amount: amountAtoms,
        otherAmountThreshold: 0n,
        sqrtPriceLimit: targetSqrtPrice,
        amountSpecifiedIsInput: true,
        aToB,
      }),
      // Zero-net-T22-loss: recover 100% of our own 2% swap fee atomically in the SAME tx!
      ixWithdrawWithheldFromAccounts({
        mint: toroMint,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [toroAta, c.toroVault],
      }),
    )

    const extraSigners = c.wp.feeRate !== c.spec.flashFeeRate ? [orcaAuth] : []
    return simulateOrSendTx(conn, ixs, manager, extraSigners, {
      cuLimit: 180_000,
      cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
      dryRun: !isLiveBroadcast,
      label: `bridge:${c.spec.id}:${labelSuffix}`,
    })
  }

  // Execute (or dry-run simulate) up to maxSculptsPerCall eligible candidates
  for (const c of eligibleCandidates) {
    if (sculptsThisCall >= maxSculptsPerCall) break
    log(
      `[bridge-trigger] ${c.spec.id} (${c.rec.whirlpool.slice(0, 8)}): cross=${c.metric.crossBps}bp vs line=${c.metric.clearingLineBps}bp ` +
        `(gap=${c.metric.gapBps}bp) -> flash ${c.metric.feeBp}->${c.metric.flashFeeBp}bp + swap ${c.metric.estSculptToro} toroSOL ` +
        `($${c.metric.estSculptUsd.toFixed(2)}, ${c.metric.estSculptSolEq.toFixed(4)} SOL) + T22 self-recover`,
    )
    const res = await runSculptTx(
      c,
      c.sculpt.inputToroAtoms,
      c.sculpt.targetSqrtPrice,
      c.sculpt.aToB,
      `sculpt-${c.metric.gapBps}bp`,
      !dryRun,
    )
    c.metric.simCu = res.unitsConsumed
    sculptsThisCall += 1
    if (!dryRun && res.sig) {
      // Re-verify post-tx balance guardrail & live tick
      const postSol = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
      if (postSol < minSol331 - 0.005) {
        throw new Error(`POST-TX GUARDRAIL BREACH: 331 SOL=${postSol.toFixed(5)} < ${(minSol331 - 0.005).toFixed(3)}`)
      }
      const postWpInfo = await conn.getAccountInfo(new PublicKey(c.rec.whirlpool), 'confirmed')
      const postTick = postWpInfo ? parseWhirlpool(Buffer.from(postWpInfo.data)).tickCurrentIndex : c.wp.tickCurrentIndex
      c.metric.tickCurrent = postTick
      c.metric.feeBp = c.metric.flashFeeBp
      c.metric.sculptsExecuted += 1
      c.metric.lastSculptTs = new Date().toISOString()
      c.metric.lastSculptTick = postTick
      c.metric.lastSculptSig = res.sig
      sculptsExecutedTotal += 1
      lastRunAction = `sculpted:${c.spec.id}:${res.sig.slice(0, 8)}`
    } else {
      lastRunAction = `dry_run_sim_ok:${c.spec.id}:cu=${res.unitsConsumed ?? '?'}`
    }
  }

  // Optional --test-sim (strictly DRY-RUN ONLY) to prove 1-tx ixSetFeeRate + ixSwapV2 + ixWithdrawWithheld
  // builds & simulates err=null on mainnet even if no rig happened to sit inside [10..120bp]
  if (testSim && (sculptsThisCall === 0 || Boolean(opts.testSimPool))) {
    const pick =
      (opts.testSimPool
        ? candidates.find(
            (c) =>
              c.spec.id === opts.testSimPool ||
              c.rec.whirlpool.startsWith(opts.testSimPool!) ||
              c.spec.quoteSym.toLowerCase() === opts.testSimPool!.toLowerCase(),
          )
        : undefined) ??
      candidates.find((c) => c.metric.inRange && c.spec.id === 'usdc-toro-bridge') ??
      candidates.find((c) => c.metric.inRange)
    if (pick) {
      // Tiny 0.001 toroSOL test swap strictly inside active tick bounds
      const testAmount = 1_000_000n
      const margin = Math.max(pick.wp.tickSpacing, 16)
      const aToB = pick.toroIsA
      const limitTick = aToB
        ? Math.max(pick.pos.tickLowerIndex + margin, pick.wp.tickCurrentIndex - 40)
        : Math.min(pick.pos.tickUpperIndex - margin, pick.wp.tickCurrentIndex + 40)
      const limitSqrt = tickIndexToSqrtPriceX64(limitTick)
      log(`[bridge-test-sim] Proving 1-tx ixSetFeeRate + ixSwapV2 + ixWithdrawWithheld on ${pick.spec.id} (${pick.rec.whirlpool.slice(0, 8)}, DRY-RUN ONLY)...`)
      const res = await runSculptTx(pick, testAmount, limitSqrt, aToB, 'test-sim', false)
      pick.metric.simCu = res.unitsConsumed
      lastRunAction = `test_sim_ok:${pick.spec.id}:cu=${res.unitsConsumed ?? '?'}`
    }
  }

  const state: DoubleBurnBridgeState = {
    schemaVersion: '1.0.0',
    updatedAtUtc: new Date().toISOString(),
    mode: dryRun && prevState?.mode === 'live' ? 'live' : dryRun ? 'dry-run' : 'live',
    navSol: round(navSol, 6),
    flagSpotSol: round(flagSpotSol, 6),
    flagFeeBp: round(flagFeeBp, 2),
    flagshipLpSol: round(flagshipLpSol, 5),
    solUsd: round(solUsd, 3),
    sol331: round(sol331, 5),
    toro331: round(toro331, 6),
    sculptsExecutedTotal,
    doubleBurnsTriggeredTotal,
    lastRunAction,
    rigs: rigMetrics,
  }

  if (persistState) {
    fs.mkdirSync(STATE_DIR, { recursive: true })
    fs.writeFileSync(DOUBLE_BURN_BRIDGE_STATE_FILE, JSON.stringify(state, null, 2) + '\n')
  }
  return state
}

// ------------------------------------------------------------------- CLI entrypoint
async function main() {
  const argv = process.argv.slice(2)
  const envDry = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true'
  const explicitDry = argv.includes('--dry-run')
  const explicitExec = argv.includes('--execute')
  const testSim = argv.includes('--test-sim')
  const testSimPoolArg = argv.find((a) => a.startsWith('--test-sim-pool='))?.slice('--test-sim-pool='.length)
  // DRY_RUN=1 / --dry-run / --test-sim ALWAYS override --execute! Default is dry-run!
  const dryRun = !(explicitExec && !explicitDry && !envDry && !testSim)

  log(`=== lib_double_burn_bridge (${dryRun ? 'DRY-RUN SIMULATION' : 'LIVE MAINNET EXECUTE'}) ===`)
  if (explicitExec && dryRun) {
    log('[guardrail] DRY_RUN / --dry-run / --test-sim overrides --execute -> forcing DRY-RUN')
  }

  const state = await evaluateHairTriggerBridges({
    dryRun,
    testSim,
    testSimPool: testSimPoolArg,
    persistState: true,
  })

  for (const r of state.rigs) {
    log(
      `  ${r.id.padEnd(18)} ${r.pool.slice(0, 8)} fee=${String(r.feeBp).padStart(4)}bp->${r.flashFeeBp}bp ` +
        `spot=${r.spotVsNavBp >= 0 ? '+' : ''}${r.spotVsNavBp}bp cross=${r.crossBps}bp line=${r.clearingLineBps}bp ` +
        `gap=${r.gapBps}bp inRange=${r.inRange} est=$${r.estSculptUsd.toFixed(2)} ` +
        `${r.eligible ? 'ELIGIBLE' : `SKIP(${r.skipReason})`}` +
        (r.simCu ? ` [SIM cu=${r.simCu}]` : ''),
    )
  }
  console.log(JSON.stringify(state, null, 2))
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('FATAL:', err)
    process.exit(1)
  })
}
