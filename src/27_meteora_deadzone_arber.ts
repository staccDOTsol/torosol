#!/usr/bin/env bun
/**
 * 27_meteora_deadzone_arber.ts — Wave 12 Engine #3 (Deadzone v1.1): Atomic Solana Transaction v1 (<= 3,950 B)
 * Private 7.2bp Dead-Zone Self-Arb + Adversarial-Safe Meteora LockEscrow Claim Printer
 * + Atomic 1% (100 bps) SOL Proceeds Split -> Fy61NWqRs2NgMH1vPu6tY518PbBKh6JbN9ydav1QPFay.
 *
 * Exploits our owned Meteora DAMM v1 LockEscrow LP pools controlled by `89VB5Umv`:
 *   1. `8Pnv6wtWLc2ChUQpCvUUqHpJTJCbAdaufDfwzdA7bXNj` (USDC/SOL, $6.2k TVL, 25bp fee, 100.00% LP -> 80.00% fee absorption)
 *   2. `GMHYkP8imvLHb4BmH68rpoj8stbpJ7JXPEUaBeaAUUHJ` (USDT/SOL, $5.5k TVL, 25bp fee,  99.86% LP -> 79.89% fee absorption)
 *
 * Economic Edge:
 *   - External searchers face ~26-28 bp hurdle (25bp Meteora + 1-3bp Jupiter/Orca hedge).
 *   - We face ONLY ~6.5-7.2 bp hurdle (5.0bp Meteora protocol cut after atomic 20bp LockEscrow
 *     fee claim + 1.0-2.2bp Jupiter/Orca hedge), opening a private 9..27 bp uncontested dead-zone.
 *
 * IRON-LAW OPSEC & PROFIT GUARDRAILS (NEVER VIOLATE):
 *   1. Strictly fail-closed `DRY_RUN=1` default (`--dry-run` ALWAYS wins; live broadcast requires
 *      BOTH `DRY_RUN=0` AND `--execute` AND explicit `METEORA_OWNER_KEYPAIR` in-memory signer).
 *      ZERO state-file writes under `DRY_RUN=1`.
 *   2. Solana Transaction `v1` (`0x81`, <= 3,950 B, zero ALT required) via `lib_v1_atomic_claim.ts`.
 *   3. `feePayer === 331n` (`MANAGER_KEYPAIR`) ALWAYS — NEVER fund `89VB5Umv` with even 1 lamport.
 *   4. Meteora `LockEscrow::claim_fee` pays Token A & Token B DIRECTLY to `331n` ATAs; any temp
 *      `89VB5Umv` pass-through LP ATA is atomically closed back to `331n` in the SAME `v1` tx
 *      (`89VB5Umv` post-tx SOL delta === 0, LP ATA lamports === 0).
 *   5. Atomic 1% (100 bps) SOL proceeds split (`331n -> Fy61NW...`) appended at the end of every
 *      profitable `v1` tx (`1%` of realized net profit + claimed fees + pending `deadzone` ledger).
 *   6. HARD PRE-BROADCAST PROFIT GATE via `simulateTransaction` (`sigVerify: true`,
 *      `replaceRecentBlockhash: false`, `accounts: [331n, 89VB5Umv, ataStable, Fy61NW..., lpAta]`):
 *        - `err === null`
 *        - `marginalArbGrossLamports > 0` (swap leg itself must be strictly +EV — never lose money
 *          subsidized by pre-existing fees!)
 *        - `postSol331 - preSol331 >= +50_000 lamports` (+0.00005 SOL strictly net profitable AFTER tx fee & 1% split)
 *        - `postSol331 >= 0.25 SOL` AND working capital preserves `331n >= minMidSol` (default `0.25 SOL`)
 *        - `postSol89VB - preSol89VB === 0` AND all temp `89VB` LP ATAs closed (`lamports === 0`)
 *        - `postSolFy61 - preSolFy61 === expectedSplitLamports`
 *   7. NEVER prints, logs, or persists any private key material.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/27_meteora_deadzone_arber.ts --once
 *   DRY_RUN=1 bun run src/27_meteora_deadzone_arber.ts --once --pool usdc-sol --json
 *   DRY_RUN=1 bun run src/27_meteora_deadzone_arber.ts --loop --interval-ms 7000
 *   DRY_RUN=0 METEORA_OWNER_KEYPAIR=/path/to/owner.json bun run src/27_meteora_deadzone_arber.ts --execute --once
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  ATA_PROGRAM,
  JUPITER_API_KEY,
  JUPITER_URL,
  SOL_USDC_ORACLE_POOL,
  STATE_DIR,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
  loadManagerKeypair,
} from './config'
import { buildHeliusRebateRpcUrl, confirmByPolling, createConnection, log, sleep } from './tx'
import { recordNonToroFleetHarvest } from './lib_fleet_to_floor'
import {
  PROCEEDS_SPLIT_BPS,
  PROCEEDS_SPLIT_MIN_USD,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  buildAtomicProceedsSplitIx,
  computeProceedsSplitLamports,
  recordAtomicProceedsSplit,
  setProceedsSplitSolUsdPrice,
} from './lib_proceeds_split'
import {
  DEADZONE_TEMP_RENT_BUFFER_LAM,
  type VpCalibrationRatio,
  computeAdaptiveDeadzoneSizing,
  computeCalibratedPreClaimAmounts,
  computeSafePreClaimStableSweepAtoms,
  evaluateDeadzonePreSimFilter,
} from './lib/deadzone_math'
import {
  deriveAta,
  deriveOraclePda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixSwapV2,
  parseWhirlpool,
  sqrtPriceX64ToPrice,
} from './whirlpool'
import {
  LEAKED_OWNER_89VB,
  METEORA_DAMM_V1_PROGRAM,
  ResolvedMeteoraLockPool,
  SAFE_RECIPIENT_331,
  USDT_MINT,
  V1_MAX_TX_BYTES,
  V1_VERSION_PREFIX,
  buildV1Transaction,
  inspectV1TransactionWire,
  ixMeteoraClaimFeeDirect,
  ixMeteoraSwap,
  resolveMeteoraLockPools,
  simulateSignedV1SelfCheck,
  verifyV1Signature,
} from './lib_v1_atomic_claim'

// ------------------------------------------------------------------- constants & guardrails
const DEADZONE_VERSION = '1.2'
const DEADZONE_PROCEEDS_SOURCE = 'deadzone'
const DEADZONE_MAX_TX_BYTES = 3_950 // Stricter headroom inside 4,096 B Solana v1 wire limit
const POOL_BSDD_SOL_USDC = new PublicKey('BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ')
// Canonical Orca SOL/USDT 2bp pool for zero-bias USDT-SOL pre-filtering (#1133/#1145/#1165)
const SOL_USDT_ORACLE_POOL = new PublicKey('FwewVm8u6tFPGewAyHmWAqad9hmF7mvqxK4mJ7iNqqGC')
const REPEAT_SIM_COOLDOWN_MS = 30_000
const repeatSimCooldownMap = new Map<string, { spotKey: string; untilMs: number }>()
const vpCalibByPoolId = new Map<string, VpCalibrationRatio>()
const DISC_METEORA_CLAIM_FEE = Buffer.from('a9204f8988e84689', 'hex')
const MAX_SQRT_PRICE = 79226673515401279992447579055n
const MIN_SQRT_PRICE = 4295048016n
const DEGRAD_DENOM = 1_000_000_000_000n

// Hard profit & safety guardrails (per #414)
const HARD_MIN_PROFIT_LAMPORTS = 50_000n // +0.00005 SOL strictly net positive AFTER tx fee
const HARD_MIN_POST_SOL_LAMPORTS = 250_000_000n // Keep 331n >= 0.25 SOL strictly
const DEFAULT_MIN_SPREAD_BPS = 9.0 // Enter private dead-zone >= 9.0 bp (external bots need ~27-28 bp)
const DEADZONE_UPPER_BPS = 27.0
const DEFAULT_MIN_USD = 5.0
const DEFAULT_MAX_USD = 50.0
const DEFAULT_INTERVAL_MS = 7_000
const DEFAULT_PRIORITY_FEE_LAMPORTS = 5_000
const DEFAULT_CU_LIMIT = 450_000 // Live sims consume 255k..295k CU (+52% headroom, down from 800k)
const TEMP_ATA_RENT_BUFFER_LAMPORTS = DEADZONE_TEMP_RENT_BUFFER_LAM // WSOL + LP ATA temp rent + tx fee headroom

// ------------------------------------------------------------------- CLI parser
type PoolFilter = 'all' | 'usdc-sol' | 'usdt-sol'
type HedgeVenue = 'auto' | 'jupiter' | 'orca'

interface CliOpts {
  dryRun: boolean
  execute: boolean
  loop: boolean
  intervalMs: number
  pool: PoolFilter
  hedge: HedgeVenue
  minSpreadBps: number
  minUsd: number
  maxUsd: number
  overrideUsd: number | null
  minProfitLamports: bigint
  minMidSol: number
  priorityFeeLamports: number
  ownerKeypairPath: string | null
  json: boolean
}

function parseCli(argv: string[]): CliOpts {
  const hasFlag = (f: string) => argv.includes(f)
  const getOpt = (f: string) => {
    const i = argv.indexOf(f)
    return i >= 0 ? argv[i + 1] : undefined
  }

  // Strictly fail-closed: DRY_RUN=1 (default) OR --dry-run ALWAYS overrides --execute!
  const envDryRun = process.env.DRY_RUN !== '0'
  const dryRun = envDryRun || hasFlag('--dry-run') || !hasFlag('--execute')
  const execute = hasFlag('--execute') && !dryRun

  const loop = hasFlag('--loop') && !hasFlag('--once')
  const intervalMs = Number(getOpt('--interval-ms') ?? String(DEFAULT_INTERVAL_MS))
  if (!Number.isFinite(intervalMs) || intervalMs < 3_000 || intervalMs > 300_000) {
    throw new Error(`Invalid --interval-ms: ${intervalMs} (expected 3000..300000)`)
  }

  const poolRaw = (getOpt('--pool') ?? 'all').toLowerCase()
  if (poolRaw !== 'all' && poolRaw !== 'usdc-sol' && poolRaw !== 'usdt-sol') {
    throw new Error(`Invalid --pool: ${poolRaw} (expected all|usdc-sol|usdt-sol)`)
  }

  const hedgeRaw = (getOpt('--hedge') ?? 'auto').toLowerCase()
  if (hedgeRaw !== 'auto' && hedgeRaw !== 'jupiter' && hedgeRaw !== 'orca') {
    throw new Error(`Invalid --hedge: ${hedgeRaw} (expected auto|jupiter|orca)`)
  }

  const minSpreadBps = Number(getOpt('--min-spread-bps') ?? String(DEFAULT_MIN_SPREAD_BPS))
  if (!Number.isFinite(minSpreadBps) || minSpreadBps < 0) {
    throw new Error(`Invalid --min-spread-bps: ${minSpreadBps}`)
  }

  const minUsd = Number(getOpt('--min-usd') ?? String(DEFAULT_MIN_USD))
  const maxUsd = Number(getOpt('--max-usd') ?? String(DEFAULT_MAX_USD))
  if (!Number.isFinite(minUsd) || minUsd <= 0 || !Number.isFinite(maxUsd) || maxUsd < minUsd) {
    throw new Error(`Invalid --min-usd / --max-usd: ${minUsd}..${maxUsd}`)
  }

  const overrideUsdRaw = getOpt('--size-usd')
  let overrideUsd: number | null = null
  if (overrideUsdRaw !== undefined) {
    overrideUsd = Number(overrideUsdRaw)
    if (!Number.isFinite(overrideUsd) || overrideUsd <= 0 || overrideUsd > 200) {
      throw new Error(`Invalid --size-usd: ${overrideUsdRaw}`)
    }
  }

  const minProfitRaw = getOpt('--min-profit-lamports')
  let minProfitLamports = HARD_MIN_PROFIT_LAMPORTS
  if (minProfitRaw !== undefined) {
    if (!/^\d+$/.test(minProfitRaw)) throw new Error(`Invalid --min-profit-lamports: ${minProfitRaw}`)
    const parsed = BigInt(minProfitRaw)
    // Never allow weakening below HARD_MIN_PROFIT_LAMPORTS
    minProfitLamports = parsed > HARD_MIN_PROFIT_LAMPORTS ? parsed : HARD_MIN_PROFIT_LAMPORTS
  }

  const minMidSol = Number(getOpt('--min-mid-sol') ?? '0.25')
  if (!Number.isFinite(minMidSol) || minMidSol < 0.185) {
    throw new Error(`Invalid --min-mid-sol: ${minMidSol} (hard floor 0.185)`)
  }

  const priorityFeeLamports = Number(getOpt('--priority-fee-lamports') ?? String(DEFAULT_PRIORITY_FEE_LAMPORTS))
  if (!Number.isFinite(priorityFeeLamports) || priorityFeeLamports < 0 || priorityFeeLamports > 500_000) {
    throw new Error(`Invalid --priority-fee-lamports: ${priorityFeeLamports}`)
  }

  const ownerKeypairPath = getOpt('--owner-keypair') ?? process.env.METEORA_OWNER_KEYPAIR ?? null

  return {
    dryRun,
    execute,
    loop,
    intervalMs,
    pool: poolRaw,
    hedge: hedgeRaw,
    minSpreadBps,
    minUsd,
    maxUsd,
    overrideUsd,
    minProfitLamports,
    minMidSol,
    priorityFeeLamports,
    ownerKeypairPath,
    json: hasFlag('--json'),
  }
}

// ------------------------------------------------------------------- RPC & low-level helpers
async function rpcCallSingle<T = any>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const resp = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(25_000),
  })
  if (!resp.ok) throw new Error(`RPC HTTP ${resp.status}`)
  const json = (await resp.json()) as { result?: T; error?: { code?: number; message?: string } }
  if (json.error) throw new Error(json.error.message || `RPC error ${json.error.code}`)
  return json.result as T
}

async function rpcCall<T = any>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  try {
    return await rpcCallSingle<T>(rpcUrl, method, params)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const isTransient =
      msg.includes('RPC HTTP 429') ||
      msg.includes('RPC HTTP 5') ||
      msg.includes('fetch failed') ||
      msg.includes('TimeoutError') ||
      msg.includes('ECONNRESET')
    const backup = (process.env.BACKUP_RPC_URL ?? '').trim()
    if (isTransient && method !== 'sendTransaction') {
      await sleep(200)
      if (backup && backup !== rpcUrl) {
        try {
          return await rpcCallSingle<T>(backup, method, params)
        } catch {
          // Fall back to one retry on primary
        }
      }
      return await rpcCallSingle<T>(rpcUrl, method, params)
    }
    throw err
  }
}

function tryParseKeypairFromJson(parsed: unknown, expectedPubkey: PublicKey): Keypair | null {
  try {
    if (Array.isArray(parsed) && parsed.length === 64) {
      const kp = Keypair.fromSecretKey(Uint8Array.from(parsed as number[]))
      return kp.publicKey.equals(expectedPubkey) ? kp : null
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as { sol?: Record<string, { secret_b64?: string; file?: string }> }
      const targetStr = expectedPubkey.toBase58()
      const entry = obj.sol?.[targetStr] ?? (parsed as Record<string, { secret_b64?: string; file?: string }>)[targetStr]
      if (entry) {
        if (typeof entry.secret_b64 === 'string') {
          const bytes = Buffer.from(entry.secret_b64, 'base64')
          const kp =
            bytes.length === 64
              ? Keypair.fromSecretKey(bytes)
              : bytes.length === 32
                ? Keypair.fromSeed(bytes)
                : null
          if (kp && kp.publicKey.equals(expectedPubkey)) return kp
        }
        if (typeof entry.file === 'string' && fs.existsSync(entry.file)) {
          const raw = JSON.parse(fs.readFileSync(entry.file, 'utf-8')) as number[]
          if (Array.isArray(raw) && raw.length === 64) {
            const kp = Keypair.fromSecretKey(Uint8Array.from(raw))
            if (kp.publicKey.equals(expectedPubkey)) return kp
          }
        }
      }
    }
  } catch {
    return null
  }
  return null
}

/**
 * Resolve `89VB5Umv` signer strictly in-memory (NEVER prints path or secret bytes).
 * Checks explicit `--owner-keypair` / `METEORA_OWNER_KEYPAIR` first, then standard local
 * `CLAIMS_VAULT_DIR` (or `~/claims_run_2026-11-24`) vault JSONs.
 */
function loadOwnerKeypairInMemory(explicitPath: string | null, expectedPubkey: PublicKey): Keypair | null {
  const candidates: string[] = []
  if (explicitPath) {
    candidates.push(
      explicitPath.startsWith('~/') ? path.join(os.homedir(), explicitPath.slice(2)) : explicitPath,
    )
  }
  const vaultDir = process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')
  if (fs.existsSync(vaultDir)) {
    for (const name of [
      'meteora_vault.json',
      'gmail_vault.json',
      'local_vault.json',
      'local_p2_vault.json',
      'blindspot_vault.json',
      'gdrive_vault.json',
      'gdrive_ft_vault.json',
    ]) {
      candidates.push(path.join(vaultDir, name))
    }
  }
  for (const full of candidates) {
    if (!fs.existsSync(full)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf-8')) as unknown
      const kp = tryParseKeypairFromJson(parsed, expectedPubkey)
      if (kp) return kp
    } catch {
      /* continue */
    }
  }
  return null
}

function readSplBalance(b64: string | undefined): bigint {
  if (!b64) return 0n
  const buf = Buffer.from(b64, 'base64')
  return buf.length >= 72 ? buf.readBigUInt64LE(64) : 0n
}

function readMintSupply(b64: string | undefined): bigint {
  if (!b64) return 0n
  const buf = Buffer.from(b64, 'base64')
  return buf.length >= 44 ? buf.readBigUInt64LE(36) : 0n
}

function isqrt(n: bigint): bigint {
  if (n < 2n) return n
  let x = n
  let y = (x + 1n) >> 1n
  while (y < x) {
    x = y
    y = (x + n / x) >> 1n
  }
  return x
}

function ixCreateAtaIdempotent(
  payer: PublicKey,
  ata: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  })
}

function ixSyncNative(wsolAta: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [{ pubkey: wsolAta, isSigner: false, isWritable: true }],
    data: Buffer.from([17]),
  })
}

function ixCloseTokenAccount(
  account: PublicKey,
  destination: PublicKey,
  authority: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([9]),
  })
}

// ------------------------------------------------------------------- Meteora DAMM v1 live math
interface MeteoraPoolLiveState {
  poolInfo: ResolvedMeteoraLockPool
  tradeFeeNum: bigint
  tradeFeeDen: bigint
  protoFeeNum: bigint
  protoFeeDen: bigint
  tradeFeeBps: number
  protocolFeeBps: number
  lpAbsorptionPct: number
  effectiveMeteoraHurdleBps: number
  reserveStableAtoms: bigint
  reserveSolLamports: bigint
  reserveStableUi: number
  reserveSolUi: number
  tvlUsd: number
  spotStablePerSol: number
  poolLpSupply: bigint
  escrowLockedLp: bigint
  escrowLpPerTokenQ64: bigint
  rawCurVpQ64: bigint
  preClaimCalibrated: boolean
  preExistingClaimableLp: bigint
  preExistingClaimStableAtoms: bigint
  preExistingClaimSolLamports: bigint
  preExistingClaimUsd: number
  ownerLpAtaExists: boolean
}

function calcVaultUnlockedAmount(vaultBuf: Buffer, nowSec: bigint): bigint {
  const totalAmount = vaultBuf.readBigUInt64LE(11)
  // Exact Meteora Dynamic Vault LockedProfitTracker offset = 1203
  if (vaultBuf.length < 1227) return totalAmount
  const lastLocked = vaultBuf.readBigUInt64LE(1203)
  const lastReport = vaultBuf.readBigUInt64LE(1211)
  const degradation = vaultBuf.readBigUInt64LE(1219)
  const elapsed = nowSec > lastReport ? nowSec - lastReport : 0n
  const factor = elapsed * degradation
  const locked = factor >= DEGRAD_DENOM ? 0n : (lastLocked * (DEGRAD_DENOM - factor)) / DEGRAD_DENOM
  return totalAmount > locked ? totalAmount - locked : 0n
}

/** Exact Meteora DAMM v1 constant-product exact-in swap quote (A = stable, B = WSOL). */
function quoteMeteoraSwap(
  st: MeteoraPoolLiveState,
  direction: 'A_TO_B' | 'B_TO_A',
  inAmount: bigint,
): {
  outAmount: bigint
  totalFeeAtoms: bigint
  lpFeeAtoms: bigint
  protoFeeAtoms: bigint
  postReserveStable: bigint
  postReserveSol: bigint
  marginalClaimLpAtoms: bigint
  marginalRebateStableAtoms: bigint
  marginalRebateSolLamports: bigint
} {
  if (inAmount <= 0n) {
    return {
      outAmount: 0n,
      totalFeeAtoms: 0n,
      lpFeeAtoms: 0n,
      protoFeeAtoms: 0n,
      postReserveStable: st.reserveStableAtoms,
      postReserveSol: st.reserveSolLamports,
      marginalClaimLpAtoms: 0n,
      marginalRebateStableAtoms: 0n,
      marginalRebateSolLamports: 0n,
    }
  }
  const totalFeeAtoms = (inAmount * st.tradeFeeNum) / st.tradeFeeDen
  const protoFeeAtoms = (totalFeeAtoms * st.protoFeeNum) / st.protoFeeDen
  const lpFeeAtoms = totalFeeAtoms - protoFeeAtoms
  const netInAfterAllFees = inAmount - totalFeeAtoms

  const resIn = direction === 'A_TO_B' ? st.reserveStableAtoms : st.reserveSolLamports
  const resOut = direction === 'A_TO_B' ? st.reserveSolLamports : st.reserveStableAtoms
  const outAmount = (resOut * netInAfterAllFees) / (resIn + netInAfterAllFees)

  // LP fee remains inside pool reserves -> lifts virtual price d = sqrt(A*B) / lpSupply
  const postReserveStable =
    direction === 'A_TO_B'
      ? st.reserveStableAtoms + inAmount - protoFeeAtoms
      : st.reserveStableAtoms - outAmount
  const postReserveSol =
    direction === 'A_TO_B'
      ? st.reserveSolLamports - outAmount
      : st.reserveSolLamports + inAmount - protoFeeAtoms

  const dBefore = isqrt(st.reserveStableAtoms * st.reserveSolLamports)
  const dAfter = isqrt(postReserveStable * postReserveSol)
  const vpBefore = (dBefore << 64n) / st.poolLpSupply
  const vpAfter = (dAfter << 64n) / st.poolLpSupply

  const claimBefore =
    vpBefore > st.escrowLpPerTokenQ64
      ? st.escrowLockedLp - (st.escrowLockedLp * st.escrowLpPerTokenQ64) / vpBefore
      : 0n
  const claimAfter =
    vpAfter > st.escrowLpPerTokenQ64
      ? st.escrowLockedLp - (st.escrowLockedLp * st.escrowLpPerTokenQ64) / vpAfter
      : 0n
  const marginalClaimLpAtoms = claimAfter > claimBefore ? claimAfter - claimBefore : 0n
  const marginalRebateStableAtoms = (marginalClaimLpAtoms * postReserveStable) / st.poolLpSupply
  const marginalRebateSolLamports = (marginalClaimLpAtoms * postReserveSol) / st.poolLpSupply

  return {
    outAmount,
    totalFeeAtoms,
    lpFeeAtoms,
    protoFeeAtoms,
    postReserveStable,
    postReserveSol,
    marginalClaimLpAtoms,
    marginalRebateStableAtoms,
    marginalRebateSolLamports,
  }
}

async function fetchLiveMeteoraStates(
  rpcUrl: string,
  pools: ResolvedMeteoraLockPool[],
): Promise<{
  states: MeteoraPoolLiveState[]
  owner89SolLamports: bigint
  recipient331SolLamports: bigint
  recipient331UsdcAtoms: bigint
  recipient331UsdtAtoms: bigint
  orcaCanonData: Buffer
  orcaBsddData: Buffer
  orcaUsdtData: Buffer | null
}> {
  const nowSec = BigInt(Math.floor(Date.now() / 1000))
  const recipientUsdcAta = deriveAta(SAFE_RECIPIENT_331, USDC_MINT, TOKEN_PROGRAM)
  const recipientUsdtAta = deriveAta(SAFE_RECIPIENT_331, USDT_MINT, TOKEN_PROGRAM)

  const keyList: string[] = [
    LEAKED_OWNER_89VB.toBase58(),
    SAFE_RECIPIENT_331.toBase58(),
    recipientUsdcAta.toBase58(),
    recipientUsdtAta.toBase58(),
    SOL_USDC_ORACLE_POOL.toBase58(),
    POOL_BSDD_SOL_USDC.toBase58(),
    SOL_USDT_ORACLE_POOL.toBase58(),
  ]
  const poolOffsets: number[] = []
  for (const p of pools) {
    poolOffsets.push(keyList.length)
    keyList.push(
      p.pool.toBase58(),
      p.lockEscrow.toBase58(),
      p.lpMint.toBase58(),
      p.aVault.toBase58(),
      p.bVault.toBase58(),
      p.aVaultLp.toBase58(),
      p.bVaultLp.toBase58(),
      p.aVaultLpMint.toBase58(),
      p.bVaultLpMint.toBase58(),
      p.ownerSourceLpAta.toBase58(),
    )
  }

  const resp = await rpcCall<{ value: Array<{ lamports: number; data: [string, string] } | null> }>(
    rpcUrl,
    'getMultipleAccounts',
    [keyList, { encoding: 'base64', commitment: 'confirmed' }],
  )
  const accs = resp.value
  const owner89SolLamports = BigInt(accs[0]?.lamports ?? 0)
  const recipient331SolLamports = BigInt(accs[1]?.lamports ?? 0)
  const recipient331UsdcAtoms = readSplBalance(accs[2]?.data?.[0])
  const recipient331UsdtAtoms = readSplBalance(accs[3]?.data?.[0])
  const orcaCanonData = Buffer.from(accs[4]!.data[0], 'base64')
  const orcaBsddData = Buffer.from(accs[5]!.data[0], 'base64')
  const orcaUsdtData = accs[6]?.data?.[0] ? Buffer.from(accs[6].data[0], 'base64') : null

  const states: MeteoraPoolLiveState[] = []
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i]!
    const o = poolOffsets[i]!
    const poolBuf = Buffer.from(accs[o]!.data[0], 'base64')
    const escBuf = Buffer.from(accs[o + 1]!.data[0], 'base64')
    const poolLpSupply = readMintSupply(accs[o + 2]?.data?.[0])
    const vaBuf = Buffer.from(accs[o + 3]!.data[0], 'base64')
    const vbBuf = Buffer.from(accs[o + 4]!.data[0], 'base64')
    const aVaultLpBal = readSplBalance(accs[o + 5]?.data?.[0])
    const bVaultLpBal = readSplBalance(accs[o + 6]?.data?.[0])
    const vaLpSupply = readMintSupply(accs[o + 7]?.data?.[0])
    const vbLpSupply = readMintSupply(accs[o + 8]?.data?.[0])
    const ownerLpAtaExists = Boolean(accs[o + 9] && accs[o + 9]!.lamports > 0)

    const tradeFeeNum = poolBuf.readBigUInt64LE(330)
    const tradeFeeDen = poolBuf.readBigUInt64LE(338)
    const protoFeeNum = poolBuf.readBigUInt64LE(346)
    const protoFeeDen = poolBuf.readBigUInt64LE(354)

    const vaUnlocked = calcVaultUnlockedAmount(vaBuf, nowSec)
    const vbUnlocked = calcVaultUnlockedAmount(vbBuf, nowSec)
    const reserveStableAtoms = (aVaultLpBal * vaUnlocked) / vaLpSupply
    const reserveSolLamports = (bVaultLpBal * vbUnlocked) / vbLpSupply

    const reserveStableUi = Number(reserveStableAtoms) / 10 ** p.tokenADecimals
    const reserveSolUi = Number(reserveSolLamports) / 10 ** p.tokenBDecimals
    const spotStablePerSol = reserveStableUi / reserveSolUi
    const tvlUsd = reserveStableUi * 2

    const escrowLockedLp = escBuf.readBigUInt64LE(105)
    const escrowLpPerTokenQ64 = escBuf.readBigUInt64LE(113) + (escBuf.readBigUInt64LE(121) << 64n)
    const d = isqrt(reserveStableAtoms * reserveSolLamports)
    const rawCurVpQ64 = (d << 64n) / poolLpSupply
    const preClaim = computeCalibratedPreClaimAmounts({
      rawCurVpQ64,
      escrowLpPerTokenQ64,
      escrowLockedLp,
      reserveStableAtoms,
      reserveSolLamports,
      poolLpSupply,
      calib: vpCalibByPoolId.get(p.id),
    })
    const preClaimCalibrated = preClaim.calibrated
    const preExistingClaimableLp = preClaim.claimableLp
    const preExistingClaimStableAtoms = preClaim.claimStableAtoms
    const preExistingClaimSolLamports = preClaim.claimSolLamports
    const preExistingClaimUsd =
      Number(preExistingClaimStableAtoms) / 10 ** p.tokenADecimals +
      (Number(preExistingClaimSolLamports) / 1e9) * spotStablePerSol

    const lpShare = Number(escrowLockedLp) / Number(poolLpSupply)
    const tradeFeeBps = (Number(tradeFeeNum) / Number(tradeFeeDen)) * 10_000
    const protoFraction = Number(protoFeeNum) / Number(protoFeeDen)
    const protocolFeeBps = tradeFeeBps * protoFraction
    const lpAbsorptionPct = (1 - protoFraction) * lpShare * 100
    const effectiveMeteoraHurdleBps = tradeFeeBps * (1 - lpAbsorptionPct / 100)

    states.push({
      poolInfo: p,
      tradeFeeNum,
      tradeFeeDen,
      protoFeeNum,
      protoFeeDen,
      tradeFeeBps,
      protocolFeeBps,
      lpAbsorptionPct,
      effectiveMeteoraHurdleBps,
      reserveStableAtoms,
      reserveSolLamports,
      reserveStableUi,
      reserveSolUi,
      tvlUsd,
      spotStablePerSol,
      poolLpSupply,
      escrowLockedLp,
      escrowLpPerTokenQ64,
      rawCurVpQ64,
      preClaimCalibrated,
      preExistingClaimableLp,
      preExistingClaimStableAtoms,
      preExistingClaimSolLamports,
      preExistingClaimUsd,
      ownerLpAtaExists,
    })
  }

  return {
    states,
    owner89SolLamports,
    recipient331SolLamports,
    recipient331UsdcAtoms,
    recipient331UsdtAtoms,
    orcaCanonData,
    orcaBsddData,
    orcaUsdtData,
  }
}

// ------------------------------------------------------------------- Jupiter Quote & Swap Instructions
interface JupQuote {
  inputMint: string
  outputMint: string
  inAmount: string
  outAmount: string
  priceImpactPct: string
  routePlan?: Array<{ swapInfo?: { label?: string } }>
  [k: string]: unknown
}

function jupHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  if (JUPITER_API_KEY) h['x-api-key'] = JUPITER_API_KEY
  return h
}

let lastJupCallMs = 0
async function paceJup(minGapMs = 750) {
  const now = Date.now()
  const wait = lastJupCallMs + minGapMs - now
  if (wait > 0) await sleep(wait)
  lastJupCallMs = Date.now()
}

async function fetchJupQuote(
  inputMint: PublicKey,
  outputMint: PublicKey,
  amountAtoms: bigint,
  slippageBps = 15,
  onlyDirectRoutes = true,
): Promise<JupQuote> {
  const url =
    `${JUPITER_URL}/swap/v1/quote?inputMint=${inputMint.toBase58()}&outputMint=${outputMint.toBase58()}` +
    `&amount=${amountAtoms.toString()}&slippageBps=${slippageBps}` +
    (onlyDirectRoutes ? '&onlyDirectRoutes=true' : '&maxAccounts=28')
  for (let attempt = 1; attempt <= 5; attempt++) {
    await paceJup(750)
    const r = await fetch(url, { headers: jupHeaders(), signal: AbortSignal.timeout(12_000) })
    const j = (await r.json()) as JupQuote & { error?: string; code?: number }
    if (r.status === 429 || r.status >= 500) {
      if (attempt < 5) {
        await sleep(1_000 * attempt)
        continue
      }
    }
    if (!r.ok || !j.outAmount) {
      if (onlyDirectRoutes && r.status === 400) {
        return fetchJupQuote(inputMint, outputMint, amountAtoms, slippageBps, false)
      }
      throw new Error(`Jupiter quote HTTP ${r.status}: ${j.error ?? JSON.stringify(j)}`)
    }
    return j
  }
  throw new Error('Jupiter quote exhausted retries')
}

function decodeJupIx(raw: {
  programId: string
  accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>
  data: string
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(raw.programId),
    keys: raw.accounts.map((a) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: Boolean(a.isSigner),
      isWritable: Boolean(a.isWritable),
    })),
    data: Buffer.from(raw.data, 'base64'),
  })
}

async function fetchJupSwapIxs(
  quote: JupQuote,
  userPublicKey: PublicKey,
): Promise<TransactionInstruction[]> {
  for (let attempt = 1; attempt <= 5; attempt++) {
    await paceJup(800)
    const r = await fetch(`${JUPITER_URL}/swap/v1/swap-instructions`, {
      method: 'POST',
      headers: jupHeaders(),
      body: JSON.stringify({
        quoteResponse: quote,
        userPublicKey: userPublicKey.toBase58(),
        wrapAndUnwrapSol: false,
        useSharedAccounts: false,
        dynamicComputeUnitLimit: false,
        skipUserAccountsRpcCalls: true,
      }),
      signal: AbortSignal.timeout(12_000),
    })
    const j = (await r.json()) as {
      setupInstructions?: any[]
      swapInstruction?: any
      error?: string
    }
    if (r.status === 429 || r.status >= 500) {
      if (attempt < 5) {
        await sleep(1_100 * attempt)
        continue
      }
    }
    if (!r.ok || !j.swapInstruction) {
      throw new Error(`Jupiter swap-instructions HTTP ${r.status}: ${j.error ?? JSON.stringify(j)}`)
    }
    // Filter out ComputeBudget & ATA-create instructions (v1 embeds CU/priority in header; we manage ATAs explicitly)
    const out: TransactionInstruction[] = []
    for (const s of j.setupInstructions ?? []) {
      if (
        s.programId === 'ComputeBudget111111111111111111111111111111' ||
        s.programId === ATA_PROGRAM.toBase58()
      ) {
        continue
      }
      out.push(decodeJupIx(s))
    }
    out.push(decodeJupIx(j.swapInstruction))
    return out
  }
  throw new Error('Jupiter swap-instructions exhausted retries')
}

// ------------------------------------------------------------------- Pre-build OPSEC validator
function assertDeadzoneOpsecInvariants(args: {
  serializedTx: Uint8Array
  instructions: TransactionInstruction[]
  feePayer: PublicKey
  leakedOwner: PublicKey
  allowedRecipientAtas: Set<string>
  allowedSystemTransferDests: Set<string>
}) {
  const {
    serializedTx,
    instructions,
    feePayer,
    leakedOwner,
    allowedRecipientAtas,
    allowedSystemTransferDests,
  } = args
  if (serializedTx[0] !== V1_VERSION_PREFIX) {
    throw new Error('OPSEC VIOLATION: tx is not Solana Transaction v1 (0x81)')
  }
  if (serializedTx.length > DEADZONE_MAX_TX_BYTES || serializedTx.length > V1_MAX_TX_BYTES) {
    throw new Error(
      `OPSEC VIOLATION: v1 tx exceeds ${DEADZONE_MAX_TX_BYTES} B safety cap (${serializedTx.length} B)`,
    )
  }
  const wire = inspectV1TransactionWire(serializedTx)
  if (wire.feePayer !== feePayer.toBase58() || wire.feePayer === leakedOwner.toBase58()) {
    throw new Error(`OPSEC VIOLATION: feePayer ${wire.feePayer} !== 331n (must never be 89VB5Umv)`)
  }

  const createdLeakedAtas = new Set<string>()
  const closedToSafe = new Set<string>()
  for (const ix of instructions) {
    if (ix.programId.equals(SystemProgram.programId)) {
      for (const k of ix.keys) {
        if (k.pubkey.equals(leakedOwner)) {
          throw new Error('OPSEC VIOLATION: SystemProgram ix touches leaked 89VB5Umv!')
        }
      }
      if (ix.data.length >= 4 && ix.data.readUInt32LE(0) === 2) {
        const fromPk = ix.keys[0]?.pubkey
        const toPk = ix.keys[1]?.pubkey
        if (!fromPk || !fromPk.equals(feePayer)) {
          throw new Error(`OPSEC VIOLATION: SystemProgram.transfer sender !== 331n`)
        }
        if (!toPk || !allowedSystemTransferDests.has(toPk.toBase58())) {
          throw new Error(
            `OPSEC VIOLATION: SystemProgram.transfer destination ${toPk?.toBase58() ?? 'none'} not whitelisted!`,
          )
        }
      }
    }
    if (ix.programId.equals(ATA_PROGRAM)) {
      const ata = ix.keys[1]?.pubkey.toBase58() ?? ''
      const owner = ix.keys[2]?.pubkey
      if (owner && owner.equals(leakedOwner)) createdLeakedAtas.add(ata)
    }
    if (ix.programId.equals(TOKEN_PROGRAM) && ix.data.length === 1 && ix.data[0] === 9) {
      const closed = ix.keys[0]?.pubkey.toBase58() ?? ''
      const dest = ix.keys[1]?.pubkey
      if (dest && dest.equals(feePayer)) closedToSafe.add(closed)
    }
    if (
      ix.programId.equals(METEORA_DAMM_V1_PROGRAM) &&
      ix.data.subarray(0, 8).equals(DISC_METEORA_CLAIM_FEE)
    ) {
      const recA = ix.keys[15]?.pubkey.toBase58() ?? ''
      const recB = ix.keys[16]?.pubkey.toBase58() ?? ''
      if (!allowedRecipientAtas.has(recA) || !allowedRecipientAtas.has(recB)) {
        throw new Error(`OPSEC VIOLATION: Meteora claim_fee recipient ATA (${recA}, ${recB}) not owned by 331n!`)
      }
    }
  }
  for (const tempAta of createdLeakedAtas) {
    if (!closedToSafe.has(tempAta)) {
      throw new Error(`OPSEC VIOLATION: temp 89VB5Umv LP ATA ${tempAta} not closed atomically back to 331n!`)
    }
  }
}

// ------------------------------------------------------------------- Dead-zone evaluation & atomic v1 simulation
interface DeadzoneEvalReport {
  poolId: string
  poolLabel: string
  pair: string
  meteoraSpot: number
  jupBid: number
  jupAsk: number
  jupMid: number
  spreadBps: number
  absSpreadBps: number
  regime: 'DEAD_ZONE_PRIVATE' | 'EXTERNAL_RACE' | 'NO_TRADE'
  direction: 'BUY_SOL_ON_METEORA' | 'SELL_SOL_ON_METEORA'
  effectiveHurdleBps: number
  netSpreadBps: number
  exactOptimalUsd: number
  chosenTradeUsd: number
  chosenTradeSol: number
  marginalArbGrossLamports: bigint
  marginalArbGrossBps: number
  preExistingClaimUsd: number
  hedgeRoute: string
  simulation: {
    attempted: boolean
    sigVerifyUsed: boolean
    txVersion: 1
    txBytesLength: number
    exceedsLegacy1232: boolean
    numAddresses: number
    numInstructions: number
    unitsConsumed: number
    simErr: unknown
    pre331SolLamports: bigint
    post331SolLamports: bigint
    delta331SolLamports: bigint
    delta331StableUi: number
    delta89SolLamports: bigint
    temp89LpAtaClosed: boolean
    proceedsSplitRecipient: string
    proceedsSplitBps: number
    proceedsSplitPlannedLamports: bigint
    proceedsSplitActualDeltaLamports: bigint
    proceedsSplitPendingBeforeLamports: bigint
    proceedsSplitVerified: boolean
    concurrentBalanceMoved: boolean
    profitGatePassed: boolean
    midTx331GuardPassed: boolean
    allOpsecInvariantsPassed: boolean
    gateFailures: string[]
    txSignature: string | null
  } | null
}

async function evaluateAndSimulatePool(args: {
  rpcUrl: string
  opts: CliOpts
  st: MeteoraPoolLiveState
  owner89SolLamports: bigint
  recipient331SolLamports: bigint
  recipient331StableAtoms: bigint
  orcaCanonData: Buffer
  orcaBsddData: Buffer
  orcaUsdtData: Buffer | null
  mgrKeypair: Keypair
  owner89Keypair: Keypair | null
}): Promise<DeadzoneEvalReport> {
  const { rpcUrl, opts, st, mgrKeypair, owner89Keypair } = args
  const stableMint = st.poolInfo.tokenAMint
  const stableSym = st.poolInfo.tokenASymbol
  const probeSolLamports = 200_000_000n // 0.20 SOL reference quote
  const probeStableAtoms = 15_000_000n // $15 stable reference quote

  // Zero-API on-chain pre-filter in live --loop mode (avoids burning shared Jupiter quota when
  // either 331n is mid-keeper-wave or canonical Orca SOL/USDC or SOL/USDT confirms spread is below dead-zone!)
  const minMidLamports = BigInt(Math.round(opts.minMidSol * LAMPORTS_PER_SOL))
  let orcaRefPx = sqrtPriceX64ToPrice(parseWhirlpool(args.orcaCanonData).sqrtPrice, 9, 6)
  if (stableMint.equals(USDT_MINT) && args.orcaUsdtData) {
    const usdtWp = parseWhirlpool(args.orcaUsdtData)
    const rawUsdtPx = usdtWp.tokenMintA.equals(WSOL_MINT)
      ? sqrtPriceX64ToPrice(usdtWp.sqrtPrice, 9, 6)
      : 1 / sqrtPriceX64ToPrice(usdtWp.sqrtPrice, 6, 9)
    if (Number.isFinite(rawUsdtPx) && rawUsdtPx > 0) {
      orcaRefPx = rawUsdtPx
    }
  }
  const roughSpreadBps = (st.spotStablePerSol / orcaRefPx - 1) * 10_000
  const spotKey = st.spotStablePerSol.toFixed(4)
  if (opts.execute && opts.loop) {
    const cd = repeatSimCooldownMap.get(st.poolInfo.id)
    if (cd && cd.spotKey === spotKey && Date.now() < cd.untilMs) {
      return {
        poolId: st.poolInfo.id,
        poolLabel: st.poolInfo.label,
        pair: `${stableSym}/SOL`,
        meteoraSpot: st.spotStablePerSol,
        jupBid: orcaRefPx,
        jupAsk: orcaRefPx,
        jupMid: orcaRefPx,
        spreadBps: roughSpreadBps,
        absSpreadBps: Math.abs(roughSpreadBps),
        regime: 'NO_TRADE',
        direction: roughSpreadBps < 0 ? 'BUY_SOL_ON_METEORA' : 'SELL_SOL_ON_METEORA',
        effectiveHurdleBps: st.effectiveMeteoraHurdleBps + 0.5,
        netSpreadBps: Math.abs(roughSpreadBps) - (st.effectiveMeteoraHurdleBps + 0.5),
        exactOptimalUsd: 0,
        chosenTradeUsd: 0,
        chosenTradeSol: 0,
        marginalArbGrossLamports: 0n,
        marginalArbGrossBps: 0,
        preExistingClaimUsd: st.preExistingClaimUsd,
        hedgeRoute: 'skip:repeat_sim_cooldown',
        simulation: null,
      }
    }
  }
  const preSizing = computeAdaptiveDeadzoneSizing({
    live331Lamports: args.recipient331SolLamports,
    minMidLamports,
    tempRentBufferLamports: TEMP_ATA_RENT_BUFFER_LAMPORTS,
    exactOptimalUsd: opts.maxUsd,
    minUsd: opts.minUsd,
    maxUsd: opts.maxUsd,
    overrideUsd: opts.overrideUsd,
    jupMidUsdPerSol: orcaRefPx,
    execute: opts.execute,
  })

  if (preSizing.belowMinHeadroom) {
    return {
      poolId: st.poolInfo.id,
      poolLabel: st.poolInfo.label,
      pair: `${stableSym}/SOL`,
      meteoraSpot: st.spotStablePerSol,
      jupBid: orcaRefPx,
      jupAsk: orcaRefPx,
      jupMid: orcaRefPx,
      spreadBps: roughSpreadBps,
      absSpreadBps: Math.abs(roughSpreadBps),
      regime: 'NO_TRADE',
      direction: roughSpreadBps < 0 ? 'BUY_SOL_ON_METEORA' : 'SELL_SOL_ON_METEORA',
      effectiveHurdleBps: st.effectiveMeteoraHurdleBps + 0.5,
      netSpreadBps: Math.abs(roughSpreadBps) - (st.effectiveMeteoraHurdleBps + 0.5),
      exactOptimalUsd: 0,
      chosenTradeUsd: 0,
      chosenTradeSol: 0,
      marginalArbGrossLamports: 0n,
      marginalArbGrossBps: 0,
      preExistingClaimUsd: st.preExistingClaimUsd,
      hedgeRoute: 'skip:331_below_mid_guard',
      simulation: null,
    }
  }
  if (opts.execute && opts.loop && Math.abs(roughSpreadBps) < Math.max(5.0, opts.minSpreadBps - 3.5)) {
    return {
      poolId: st.poolInfo.id,
      poolLabel: st.poolInfo.label,
      pair: `${stableSym}/SOL`,
      meteoraSpot: st.spotStablePerSol,
      jupBid: orcaRefPx,
      jupAsk: orcaRefPx,
      jupMid: orcaRefPx,
      spreadBps: roughSpreadBps,
      absSpreadBps: Math.abs(roughSpreadBps),
      regime: 'NO_TRADE',
      direction: roughSpreadBps < 0 ? 'BUY_SOL_ON_METEORA' : 'SELL_SOL_ON_METEORA',
      effectiveHurdleBps: st.effectiveMeteoraHurdleBps + 0.5,
      netSpreadBps: Math.abs(roughSpreadBps) - (st.effectiveMeteoraHurdleBps + 0.5),
      exactOptimalUsd: 0,
      chosenTradeUsd: 0,
      chosenTradeSol: 0,
      marginalArbGrossLamports: 0n,
      marginalArbGrossBps: 0,
      preExistingClaimUsd: st.preExistingClaimUsd,
      hedgeRoute: 'skip:below_orca_prefilter',
      simulation: null,
    }
  }

  // Live two-way Jupiter reference quotes (paced sequentially to stay under Jupiter rate limits)
  const qSolToStable = await fetchJupQuote(WSOL_MINT, stableMint, probeSolLamports, 15, true)
  const qStableToSol = await fetchJupQuote(stableMint, WSOL_MINT, probeStableAtoms, 15, true)
  const jupBid = Number(qSolToStable.outAmount) / 1e6 / (Number(probeSolLamports) / 1e9)
  const jupAsk = (Number(probeStableAtoms) / 1e6) / (Number(qStableToSol.outAmount) / 1e9)
  const jupMid = (jupBid + jupAsk) / 2
  const jupHalfSpreadBps = Math.max(0.5, ((jupAsk - jupBid) / jupMid) * 5_000)

  const spreadBps = (st.spotStablePerSol / jupMid - 1) * 10_000
  const absSpreadBps = Math.abs(spreadBps)
  const direction: 'BUY_SOL_ON_METEORA' | 'SELL_SOL_ON_METEORA' =
    spreadBps < 0 ? 'BUY_SOL_ON_METEORA' : 'SELL_SOL_ON_METEORA'
  const regime: 'DEAD_ZONE_PRIVATE' | 'EXTERNAL_RACE' | 'NO_TRADE' =
    absSpreadBps < opts.minSpreadBps
      ? 'NO_TRADE'
      : absSpreadBps < DEADZONE_UPPER_BPS
        ? 'DEAD_ZONE_PRIVATE'
        : 'EXTERNAL_RACE'

  const effectiveHurdleBps = st.effectiveMeteoraHurdleBps + jupHalfSpreadBps
  const netSpreadBps = absSpreadBps - effectiveHurdleBps

  // Exact constant-product dead-zone optimum: dx* = X * (sqrt((1 + |spread|)/(1 + hurdle)) - 1)
  // (where 2 * dx* / X closes the pool spot exactly down to the private hurdle!)
  const exactOptimalUsd =
    netSpreadBps > 0
      ? Math.max(
          0,
          st.reserveStableUi *
            (Math.sqrt((1 + absSpreadBps / 10_000) / (1 + effectiveHurdleBps / 10_000)) - 1),
        )
      : 0

  // Adaptive 90% headroom sizing (keeps >= 0.255 SOL + 10% Keeper-race cushion mid-tx, never overshoots exactOptimalUsd!)
  const sizing = computeAdaptiveDeadzoneSizing({
    live331Lamports: args.recipient331SolLamports,
    minMidLamports,
    tempRentBufferLamports: TEMP_ATA_RENT_BUFFER_LAMPORTS,
    exactOptimalUsd,
    minUsd: opts.minUsd,
    maxUsd: opts.maxUsd,
    overrideUsd: opts.overrideUsd,
    jupMidUsdPerSol: jupMid,
    execute: opts.execute,
  })
  const chosenTradeUsd = sizing.chosenTradeUsd
  const chosenTradeSol = sizing.chosenTradeSol
  const chosenTradeLamports = sizing.chosenTradeLamports

  // Compute exact marginal arb P&L (strictly EXCLUDING pre-existing LockEscrow fees!) & reuse quote for swap-ixs
  let marginalArbGrossLamports = 0n
  let hedgeRouteLabel = 'none'
  let cachedBuyLeg1Quote: JupQuote | null = null
  if (regime !== 'NO_TRADE' && chosenTradeLamports > 0n) {
    if (direction === 'BUY_SOL_ON_METEORA') {
      cachedBuyLeg1Quote = await fetchJupQuote(WSOL_MINT, stableMint, chosenTradeLamports, 15, true)
      hedgeRouteLabel =
        (cachedBuyLeg1Quote.routePlan ?? []).map((r) => r.swapInfo?.label ?? '?').join('+') || 'Jupiter'
      const leg1Stable = BigInt(cachedBuyLeg1Quote.outAmount)
      const metQuote = quoteMeteoraSwap(st, 'A_TO_B', leg1Stable)
      const rebateInSolLamports =
        metQuote.marginalRebateSolLamports +
        BigInt(Math.floor((Number(metQuote.marginalRebateStableAtoms) / 1e6 / jupAsk) * 1e9))
      marginalArbGrossLamports = metQuote.outAmount + rebateInSolLamports - chosenTradeLamports
    } else {
      const metQuote = quoteMeteoraSwap(st, 'B_TO_A', chosenTradeLamports)
      const q2 = await fetchJupQuote(stableMint, WSOL_MINT, metQuote.outAmount, 15, true)
      hedgeRouteLabel = (q2.routePlan ?? []).map((r) => r.swapInfo?.label ?? '?').join('+') || 'Jupiter'
      const leg2SolOut = BigInt(q2.outAmount)
      const rebateInSolLamports =
        metQuote.marginalRebateSolLamports +
        BigInt(Math.floor((Number(metQuote.marginalRebateStableAtoms) / 1e6 / jupAsk) * 1e9))
      marginalArbGrossLamports = leg2SolOut + rebateInSolLamports - chosenTradeLamports
    }
  }
  const marginalArbGrossBps =
    chosenTradeLamports > 0n
      ? (Number(marginalArbGrossLamports) / Number(chosenTradeLamports)) * 10_000
      : 0

  // Pre-sim necessity filter: use actual realizable SOL (marginal arb + SOL pre-claim + actually-swept stable pre-claim)
  // against >= 75k lamports floor (50k profit + 25k fee/slippage) to eliminate >90% of wasted Jupiter swap-ix + RPC sims!
  const estPreClaimSolLamports = BigInt(Math.floor((st.preExistingClaimUsd / jupMid) * 1e9))
  const sweptPreClaimStableAtoms = computeSafePreClaimStableSweepAtoms(st.preExistingClaimStableAtoms, direction)
  const estTxFeePreSim = BigInt(5_000 * (owner89Keypair ? 2 : 1) + opts.priorityFeeLamports)
  const preSimFilter = evaluateDeadzonePreSimFilter({
    execute: opts.execute,
    loop: opts.loop,
    chosenTradeLamports,
    marginalArbGrossLamports,
    preExistingClaimSolLamports: st.preExistingClaimSolLamports,
    sweptPreClaimStableAtoms,
    jupMidUsdPerSol: jupMid,
    minProfitLamports: opts.minProfitLamports,
    estTxFeeLamports: estTxFeePreSim,
  })
  const skipSubFloorLiveLoop = preSimFilter.skip

  if (regime === 'NO_TRADE' || skipSubFloorLiveLoop) {
    return {
      poolId: st.poolInfo.id,
      poolLabel: st.poolInfo.label,
      pair: `${stableSym}/SOL`,
      meteoraSpot: st.spotStablePerSol,
      jupBid,
      jupAsk,
      jupMid,
      spreadBps,
      absSpreadBps,
      regime,
      direction,
      effectiveHurdleBps,
      netSpreadBps,
      exactOptimalUsd,
      chosenTradeUsd,
      chosenTradeSol,
      marginalArbGrossLamports,
      marginalArbGrossBps,
      preExistingClaimUsd: st.preExistingClaimUsd,
      hedgeRoute: hedgeRouteLabel,
      simulation: null,
    }
  }

  // ----------------------------------------------------------------- Build Atomic v1 3/4-Leg Tx
  const ataWsol = deriveAta(SAFE_RECIPIENT_331, WSOL_MINT, TOKEN_PROGRAM)
  const ataStable = deriveAta(SAFE_RECIPIENT_331, stableMint, TOKEN_PROGRAM)
  const allowedRecipientAtas = new Set([ataWsol.toBase58(), ataStable.toBase58()])
  const pOrcaCanon = parseWhirlpool(args.orcaCanonData)
  const pOrcaBsdd = parseWhirlpool(args.orcaBsddData)

  const instructions: TransactionInstruction[] = [
    ixCreateAtaIdempotent(SAFE_RECIPIENT_331, ataWsol, SAFE_RECIPIENT_331, WSOL_MINT),
    ixCreateAtaIdempotent(SAFE_RECIPIENT_331, ataStable, SAFE_RECIPIENT_331, stableMint),
    SystemProgram.transfer({
      fromPubkey: SAFE_RECIPIENT_331,
      toPubkey: ataWsol,
      lamports: Number(chosenTradeLamports),
    }),
    ixSyncNative(ataWsol),
  ]

  // Helper for direct Orca SOL/USDC swapV2 (used for USDC claim-sweep or fallback hedge)
  const buildOrcaUsdcToSolIx = (usdcAtomsIn: bigint, useBsdd = false): TransactionInstruction => {
    const poolPk = useBsdd ? POOL_BSDD_SOL_USDC : SOL_USDC_ORACLE_POOL
    const p = useBsdd ? pOrcaBsdd : pOrcaCanon
    const ta0 = deriveTickArrayPda(poolPk, getStartTickIndex(p.tickCurrentIndex, p.tickSpacing, 0))
    const ta1 = deriveTickArrayPda(poolPk, getStartTickIndex(p.tickCurrentIndex, p.tickSpacing, 1))
    return ixSwapV2({
      tokenProgramA: TOKEN_PROGRAM,
      tokenProgramB: TOKEN_PROGRAM,
      tokenAuthority: SAFE_RECIPIENT_331,
      whirlpool: poolPk,
      tokenMintA: WSOL_MINT,
      tokenMintB: USDC_MINT,
      tokenOwnerAccountA: ataWsol,
      tokenVaultA: p.tokenVaultA,
      tokenOwnerAccountB: ataStable,
      tokenVaultB: p.tokenVaultB,
      tickArray0: ta0,
      tickArray1: ta1,
      tickArray2: ta1,
      oracle: deriveOraclePda(poolPk),
      amount: usdcAtomsIn,
      otherAmountThreshold: 1n,
      sqrtPriceLimit: MAX_SQRT_PRICE,
      amountSpecifiedIsInput: true,
      aToB: false,
    })
  }

  const buildOrcaSolToUsdcIx = (solLamportsIn: bigint, useBsdd = false): TransactionInstruction => {
    const poolPk = useBsdd ? POOL_BSDD_SOL_USDC : SOL_USDC_ORACLE_POOL
    const p = useBsdd ? pOrcaBsdd : pOrcaCanon
    const ta0 = deriveTickArrayPda(poolPk, getStartTickIndex(p.tickCurrentIndex, p.tickSpacing, 0))
    const taPrev = deriveTickArrayPda(
      poolPk,
      getStartTickIndex(p.tickCurrentIndex, p.tickSpacing, useBsdd ? 0 : -1),
    )
    return ixSwapV2({
      tokenProgramA: TOKEN_PROGRAM,
      tokenProgramB: TOKEN_PROGRAM,
      tokenAuthority: SAFE_RECIPIENT_331,
      whirlpool: poolPk,
      tokenMintA: WSOL_MINT,
      tokenMintB: USDC_MINT,
      tokenOwnerAccountA: ataWsol,
      tokenVaultA: p.tokenVaultA,
      tokenOwnerAccountB: ataStable,
      tokenVaultB: p.tokenVaultB,
      tickArray0: ta0,
      tickArray1: taPrev,
      tickArray2: taPrev,
      oracle: deriveOraclePda(poolPk),
      amount: solLamportsIn,
      otherAmountThreshold: 1n,
      sqrtPriceLimit: MIN_SQRT_PRICE,
      amountSpecifiedIsInput: true,
      aToB: true,
    })
  }

  if (direction === 'BUY_SOL_ON_METEORA') {
    // Leg 1: Hedge SOL -> Stable (Jupiter BisonFi/Byreal/etc. or Orca fallback for USDC)
    let leg1StableAtoms: bigint
    if (opts.hedge === 'orca' && stableMint.equals(USDC_MINT)) {
      const orcaPx = sqrtPriceX64ToPrice(pOrcaCanon.sqrtPrice, 9, 6)
      leg1StableAtoms = BigInt(Math.floor((Number(chosenTradeLamports) / 1e9) * orcaPx * 0.9994 * 1e6))
      instructions.push(buildOrcaSolToUsdcIx(chosenTradeLamports, false))
      hedgeRouteLabel = 'Orca:Czfq3xZZ'
    } else {
      const q1 = cachedBuyLeg1Quote ?? (await fetchJupQuote(WSOL_MINT, stableMint, chosenTradeLamports, 15, true))
      hedgeRouteLabel = (q1.routePlan ?? []).map((r) => r.swapInfo?.label ?? '?').join('+') || 'Jupiter'
      const jupIxs1 = await fetchJupSwapIxs(q1, SAFE_RECIPIENT_331)
      instructions.push(...jupIxs1)
      // Conservative 5bp buffer so Meteora swap never underflows on tiny quote tick drift
      leg1StableAtoms = (BigInt(q1.outAmount) * 9995n) / 10000n
    }

    // Leg 2: Meteora DAMM v1 Stable -> WSOL (captures dead-zone spread + generates 20bp LockEscrow fee!)
    const metQuote = quoteMeteoraSwap(st, 'A_TO_B', leg1StableAtoms)
    instructions.push(
      ixMeteoraSwap({
        poolInfo: st.poolInfo,
        user: SAFE_RECIPIENT_331,
        direction: 'A_TO_B',
        userSourceToken: ataStable,
        userDestToken: ataWsol,
        inAmount: leg1StableAtoms,
        minOutAmount: (metQuote.outAmount * 995n) / 1000n,
      }),
    )

    // Leg 3: Atomic Meteora LockEscrow::claim_fee -> DIRECTLY to 331n ATAs (+ zero-rent LP ATA close!)
    if (!st.ownerLpAtaExists) {
      instructions.push(
        ixCreateAtaIdempotent(
          SAFE_RECIPIENT_331,
          st.poolInfo.ownerSourceLpAta,
          LEAKED_OWNER_89VB,
          st.poolInfo.lpMint,
        ),
      )
    }
    instructions.push(
      ixMeteoraClaimFeeDirect({
        poolInfo: st.poolInfo,
        recipientAToken: ataStable,
        recipientBToken: ataWsol,
      }),
      ixCloseTokenAccount(st.poolInfo.ownerSourceLpAta, SAFE_RECIPIENT_331, LEAKED_OWNER_89VB),
    )

    // Leg 4: Atomically convert claimed Stable -> WSOL (subtract $0.05 vault-rounding buffer so 331n's stable ATA is NEVER drawn down!)
    const rawClaimStable = st.preExistingClaimStableAtoms + metQuote.marginalRebateStableAtoms
    const estClaimStableAtoms =
      rawClaimStable > 50_000n ? ((rawClaimStable - 50_000n) * 950n) / 1000n : 0n
    if (estClaimStableAtoms >= 50_000n) {
      if (stableMint.equals(USDC_MINT)) {
        instructions.push(buildOrcaUsdcToSolIx(estClaimStableAtoms, false))
      } else {
        const qSweep = await fetchJupQuote(stableMint, WSOL_MINT, estClaimStableAtoms, 75, true)
        const sweepIxs = await fetchJupSwapIxs(qSweep, SAFE_RECIPIENT_331)
        instructions.push(...sweepIxs)
      }
    }
  } else {
    // SELL_SOL_ON_METEORA:
    // Leg 1: Meteora DAMM v1 WSOL -> Stable
    const metQuote = quoteMeteoraSwap(st, 'B_TO_A', chosenTradeLamports)
    instructions.push(
      ixMeteoraSwap({
        poolInfo: st.poolInfo,
        user: SAFE_RECIPIENT_331,
        direction: 'B_TO_A',
        userSourceToken: ataWsol,
        userDestToken: ataStable,
        inAmount: chosenTradeLamports,
        minOutAmount: (metQuote.outAmount * 995n) / 1000n,
      }),
    )

    // Leg 2: Atomic Meteora LockEscrow::claim_fee -> DIRECTLY to 331n ATAs (+ close temp LP ATA!)
    if (!st.ownerLpAtaExists) {
      instructions.push(
        ixCreateAtaIdempotent(
          SAFE_RECIPIENT_331,
          st.poolInfo.ownerSourceLpAta,
          LEAKED_OWNER_89VB,
          st.poolInfo.lpMint,
        ),
      )
    }
    instructions.push(
      ixMeteoraClaimFeeDirect({
        poolInfo: st.poolInfo,
        recipientAToken: ataStable,
        recipientBToken: ataWsol,
      }),
      ixCloseTokenAccount(st.poolInfo.ownerSourceLpAta, SAFE_RECIPIENT_331, LEAKED_OWNER_89VB),
    )

    // Leg 3: Single reverse hedge converting 99.98% of deterministic Leg 1 + 90% of our own swap's
    // deterministic stable rebate + safe pre-existing claimed stable ($0.01 cushion, 92% keep) -> WSOL (guarantees delta331Stable >= 0!)
    const safePreClaimStable = computeSafePreClaimStableSweepAtoms(st.preExistingClaimStableAtoms, 'SELL_SOL_ON_METEORA')
    const ownRebateStable = (metQuote.marginalRebateStableAtoms * 900n) / 1000n
    const totalStableToSell =
      (metQuote.outAmount * 9998n) / 10000n + ownRebateStable + safePreClaimStable
    if (opts.hedge === 'orca' && stableMint.equals(USDC_MINT)) {
      instructions.push(buildOrcaUsdcToSolIx(totalStableToSell, false))
      hedgeRouteLabel = 'Orca:Czfq3xZZ'
    } else {
      const q2 = await fetchJupQuote(stableMint, WSOL_MINT, totalStableToSell, 15, true)
      hedgeRouteLabel = (q2.routePlan ?? []).map((r) => r.swapInfo?.label ?? '?').join('+') || 'Jupiter'
      const jupIxs2 = await fetchJupSwapIxs(q2, SAFE_RECIPIENT_331)
      instructions.push(...jupIxs2)
    }
  }

  // Unwrap 100% WSOL + reclaim WSOL ATA rent straight into native SOL on 331n!
  instructions.push(ixCloseTokenAccount(ataWsol, SAFE_RECIPIENT_331, SAFE_RECIPIENT_331))

  // Atomic 1% (100 bps) SOL proceeds split (331n -> Fy61NW...) of realized profit + claimed fees + pending deadzone
  const estTxFeeLamports = BigInt(5_000 * (owner89Keypair ? 2 : 1) + opts.priorityFeeLamports)
  const estGrossProceedsLamports =
    (marginalArbGrossLamports > 0n ? marginalArbGrossLamports : 0n) + estPreClaimSolLamports
  const estNetProceedsLamports =
    estGrossProceedsLamports > estTxFeeLamports
      ? estGrossProceedsLamports - estTxFeeLamports
      : !opts.execute && estGrossProceedsLamports > 0n
        ? estGrossProceedsLamports
        : 0n
  const ownSplitLamports = computeProceedsSplitLamports(estNetProceedsLamports, PROCEEDS_SPLIT_BPS)
  const availAboveFloor =
    args.recipient331SolLamports + estNetProceedsLamports > HARD_MIN_POST_SOL_LAMPORTS
      ? args.recipient331SolLamports + estNetProceedsLamports - HARD_MIN_POST_SOL_LAMPORTS
      : 0n
  const halfProceedsCap = estNetProceedsLamports > 0n ? (estNetProceedsLamports * 50n) / 100n : 0n
  const profitHeadroomCap =
    estNetProceedsLamports > opts.minProfitLamports
      ? estNetProceedsLamports - opts.minProfitLamports > ownSplitLamports
        ? estNetProceedsLamports - opts.minProfitLamports
        : ownSplitLamports
      : halfProceedsCap
  let maxSplitSendLamports = availAboveFloor < halfProceedsCap ? availAboveFloor : halfProceedsCap
  if (profitHeadroomCap < maxSplitSendLamports) maxSplitSendLamports = profitHeadroomCap

  if (jupMid > 1) setProceedsSplitSolUsdPrice(jupMid, 'deadzone-mid')
  const splitPlan = buildAtomicProceedsSplitIx(SAFE_RECIPIENT_331, estNetProceedsLamports, {
    source: DEADZONE_PROCEEDS_SOURCE,
    bps: PROCEEDS_SPLIT_BPS,
    includePending: true,
    maxSendLamports: maxSplitSendLamports,
    solUsd: jupMid > 1 ? jupMid : undefined,
  })
  if (splitPlan.ix) {
    instructions.push(splitPlan.ix)
  }

  // Compile Solana Transaction v1 (<= 3,950 B safety cap inside 4,096 B v1 wire limit, zero ALT!)
  const bhResp = await rpcCall<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
    rpcUrl,
    'getLatestBlockhash',
    [{ commitment: 'confirmed' }],
  )
  const signers: Keypair[] = owner89Keypair ? [mgrKeypair, owner89Keypair] : [mgrKeypair]
  const compiled = buildV1Transaction({
    feePayer: SAFE_RECIPIENT_331,
    recentBlockhash: bhResp.value.blockhash,
    instructions,
    config: {
      priorityFeeLamports: opts.priorityFeeLamports,
      computeUnitLimit: DEFAULT_CU_LIMIT,
      loadedAccountsDataSizeLimit: 67_108_864,
    },
    signers,
  })

  // Enforce hard pre-build OPSEC invariants
  assertDeadzoneOpsecInvariants({
    serializedTx: compiled.serializedTx,
    instructions,
    feePayer: SAFE_RECIPIENT_331,
    leakedOwner: LEAKED_OWNER_89VB,
    allowedRecipientAtas,
    allowedSystemTransferDests: new Set([ataWsol.toBase58(), PROCEEDS_SPLIT_RECIPIENT_STR]),
  })
  const wire = inspectV1TransactionWire(compiled.serializedTx)

  // Verify local Ed25519 signature(s)
  const useSigVerify = Boolean(owner89Keypair)
  if (useSigVerify) {
    for (let i = 0; i < compiled.signerPubkeys.length; i++) {
      const ok = verifyV1Signature(
        compiled.messageBytes,
        compiled.signatures[i]!,
        new PublicKey(compiled.signerPubkeys[i]!),
      )
      if (!ok) throw new Error(`Local v1 Ed25519 signature verification failed for signer[${i}]`)
    }
  }

  // Bracket simulateTransaction tightly with fresh preBefore & preAfter balance snapshots to eliminate
  // any cross-slot race with concurrent Keeper / Fleet txs during Jupiter quote/swap-ix fetches!
  const bracketAddresses = [
    SAFE_RECIPIENT_331.toBase58(),
    LEAKED_OWNER_89VB.toBase58(),
    ataStable.toBase58(),
    PROCEEDS_SPLIT_RECIPIENT_STR,
  ]
  const inspectAddresses = [
    ...bracketAddresses,
    st.poolInfo.ownerSourceLpAta.toBase58(),
  ]
  const txBase64 = Buffer.from(compiled.serializedTx).toString('base64')

  const preBeforeResp = await rpcCall<{
    value: Array<{ lamports: number; data: [string, string] } | null>
  }>(rpcUrl, 'getMultipleAccounts', [bracketAddresses, { encoding: 'base64', commitment: 'confirmed' }])
  const preBefore331Sol = BigInt(preBeforeResp.value[0]?.lamports ?? 0)
  const preBefore89Sol = BigInt(preBeforeResp.value[1]?.lamports ?? 0)
  const preBeforeStableAtoms = readSplBalance(preBeforeResp.value[2]?.data?.[0])
  const preBeforeFy61Sol = BigInt(preBeforeResp.value[3]?.lamports ?? 0)

  const simResp = await rpcCall<{
    value: {
      err: unknown
      unitsConsumed?: number
      logs?: string[]
      accounts?: Array<{ lamports: number; owner: string; data: [string, string] } | null>
    }
  }>(rpcUrl, 'simulateTransaction', [
    txBase64,
    {
      encoding: 'base64',
      sigVerify: useSigVerify,
      replaceRecentBlockhash: !useSigVerify,
      commitment: 'confirmed',
      accounts: {
        encoding: 'base64',
        addresses: inspectAddresses,
      },
    },
  ])

  const preAfterResp = await rpcCall<{
    value: Array<{ lamports: number; data: [string, string] } | null>
  }>(rpcUrl, 'getMultipleAccounts', [bracketAddresses, { encoding: 'base64', commitment: 'confirmed' }])
  const preAfter331Sol = BigInt(preAfterResp.value[0]?.lamports ?? 0)
  const preAfter89Sol = BigInt(preAfterResp.value[1]?.lamports ?? 0)
  const preAfterStableAtoms = readSplBalance(preAfterResp.value[2]?.data?.[0])
  const preAfterFy61Sol = BigInt(preAfterResp.value[3]?.lamports ?? 0)

  const concurrentBalanceMoved =
    preBefore331Sol !== preAfter331Sol ||
    preBefore89Sol !== preAfter89Sol ||
    preBeforeStableAtoms !== preAfterStableAtoms ||
    preBeforeFy61Sol !== preAfterFy61Sol

  const sv = simResp.value
  const postAccs = sv.accounts ?? []
  const post331SolLamports = BigInt(postAccs[0]?.lamports ?? Number(preBefore331Sol))
  const post89SolLamports = BigInt(postAccs[1]?.lamports ?? Number(preBefore89Sol))
  const post331StableAtoms = postAccs[2] ? readSplBalance(postAccs[2]?.data?.[0]) : preBeforeStableAtoms
  const postFy61SolLamports = BigInt(postAccs[3]?.lamports ?? Number(preBeforeFy61Sol))
  const temp89LpAcc = postAccs[4]
  const temp89LpAtaClosed = !temp89LpAcc || Number(temp89LpAcc.lamports ?? 0) === 0

  const delta331SolLamports = post331SolLamports - preBefore331Sol
  const delta89SolLamports = post89SolLamports - preBefore89Sol
  const delta331StableUi = Number(post331StableAtoms - preBeforeStableAtoms) / 1e6
  const deltaFy61SolLamports = postFy61SolLamports - preBeforeFy61Sol

  const residualStableSolLamports =
    post331StableAtoms > preBeforeStableAtoms
      ? BigInt(Math.floor((Number(post331StableAtoms - preBeforeStableAtoms) / 1e6 / jupMid) * 1e9))
      : 0n
  const actualRealizedGrossLamports =
    (delta331SolLamports > 0n ? delta331SolLamports : 0n) +
    (deltaFy61SolLamports > 0n ? deltaFy61SolLamports : 0n) +
    residualStableSolLamports
  const actualSplitDueLamports = computeProceedsSplitLamports(
    actualRealizedGrossLamports,
    PROCEEDS_SPLIT_BPS,
  )
  const proceedsSplitVerified =
    splitPlan.sendLamports === 0n
      ? deltaFy61SolLamports === 0n
      : deltaFy61SolLamports === splitPlan.sendLamports

  const midTx331GuardPassed =
    preBefore331Sol >= minMidLamports + chosenTradeLamports + TEMP_ATA_RENT_BUFFER_LAMPORTS

  // Hard Pre-Broadcast Profit & OPSEC Gate (strictly synchronized with profitGatePassed!)
  const gateFailures: string[] = []
  if (sv.err !== null) gateFailures.push(`SIM_ERR: ${JSON.stringify(sv.err)}`)
  if (!postAccs[0] || !postAccs[1] || !postAccs[3]) gateFailures.push('SIM_POST_ACCOUNTS_MISSING')
  if (concurrentBalanceMoved) {
    gateFailures.push(
      `CONCURRENT_BALANCE_MOVED: 331(${preBefore331Sol}->${preAfter331Sol}) 89VB(${preBefore89Sol}->${preAfter89Sol}) ${stableSym}(${preBeforeStableAtoms}->${preAfterStableAtoms}) Fy61(${preBeforeFy61Sol}->${preAfterFy61Sol})`,
    )
  }
  if (wire.version !== 1) gateFailures.push('NOT_TX_V1')
  if (compiled.txBytesLength > DEADZONE_MAX_TX_BYTES) {
    gateFailures.push(`TX_OVER_3950B: ${compiled.txBytesLength}`)
  }
  if (delta89SolLamports !== 0n) gateFailures.push(`OWNER_89VB_SOL_DELTA_NONZERO: ${delta89SolLamports}`)
  if (!temp89LpAtaClosed) gateFailures.push('OWNER_89VB_LP_ATA_NOT_CLOSED')
  if (!proceedsSplitVerified) {
    gateFailures.push(
      `PROCEEDS_SPLIT_DELTA_MISMATCH: expected=${splitPlan.sendLamports} actual=${deltaFy61SolLamports}`,
    )
  }
  if (
    delta331SolLamports >= opts.minProfitLamports &&
    !splitPlan.deferredBelowMin &&
    actualSplitDueLamports >= splitPlan.minSendLamports &&
    splitPlan.sendLamports === 0n
  ) {
    gateFailures.push(`PROCEEDS_SPLIT_MISSING_IN_PROFITABLE_TX: due=${actualSplitDueLamports}`)
  }
  if (marginalArbGrossLamports <= 0n) {
    gateFailures.push(`MARGINAL_ARB_NOT_POSITIVE: ${marginalArbGrossLamports} lamports`)
  }
  if (post331StableAtoms < preBeforeStableAtoms) {
    gateFailures.push(
      `STABLE_ATA_DRAWDOWN: ${delta331StableUi.toFixed(6)} ${stableSym} (must be >= 0)`,
    )
  }
  if (delta331SolLamports < opts.minProfitLamports) {
    gateFailures.push(
      `NET_331_PROFIT_BELOW_FLOOR: ${delta331SolLamports} < ${opts.minProfitLamports} lamports`,
    )
  }
  if (post331SolLamports < HARD_MIN_POST_SOL_LAMPORTS) {
    gateFailures.push(
      `POST_331_SOL_BELOW_0_25: ${(Number(post331SolLamports) / 1e9).toFixed(6)} < 0.250000`,
    )
  }
  if (!midTx331GuardPassed) {
    gateFailures.push(
      `MID_TX_331_GUARD: need >= ${(Number(minMidLamports + chosenTradeLamports + TEMP_ATA_RENT_BUFFER_LAMPORTS) / 1e9).toFixed(4)} SOL (have ${(Number(preBefore331Sol) / 1e9).toFixed(4)} SOL)`,
    )
  }

  const allOpsecInvariantsPassed =
    wire.version === 1 &&
    compiled.txBytesLength <= DEADZONE_MAX_TX_BYTES &&
    wire.feePayer === SAFE_RECIPIENT_331.toBase58() &&
    !concurrentBalanceMoved &&
    delta89SolLamports === 0n &&
    temp89LpAtaClosed &&
    proceedsSplitVerified

  // Telemetry boolean strictly matches broadcast gate (all checks + zero gateFailures!)
  const profitGatePassed =
    gateFailures.length === 0 &&
    sv.err === null &&
    !concurrentBalanceMoved &&
    marginalArbGrossLamports > 0n &&
    post331StableAtoms >= preBeforeStableAtoms &&
    delta331SolLamports >= opts.minProfitLamports &&
    post331SolLamports >= HARD_MIN_POST_SOL_LAMPORTS &&
    midTx331GuardPassed &&
    allOpsecInvariantsPassed

  let txSignature: string | null = null
  if (opts.execute) {
    if (!useSigVerify) {
      throw new Error('REFUSING LIVE BROADCAST: sigVerify=true with owner signer is required!')
    }
    if (!profitGatePassed || gateFailures.length > 0) {
      if (sv.err !== null || delta331SolLamports < opts.minProfitLamports) {
        repeatSimCooldownMap.set(st.poolInfo.id, {
          spotKey,
          untilMs: Date.now() + REPEAT_SIM_COOLDOWN_MS,
        })
      }
      log(`  [ABORT LIVE ${st.poolInfo.id}] Gate refused broadcast: ${gateFailures.join(' | ')}`)
    } else {
      const sendEndpoint = buildHeliusRebateRpcUrl(rpcUrl) ?? rpcUrl
      let sentSig: string
      try {
        sentSig = await rpcCallSingle<string>(sendEndpoint, 'sendTransaction', [
          txBase64,
          { encoding: 'base64', skipPreflight: true, maxRetries: 2 },
        ])
      } catch (sendErr) {
        if (sendEndpoint !== rpcUrl) {
          sentSig = await rpcCallSingle<string>(rpcUrl, 'sendTransaction', [
            txBase64,
            { encoding: 'base64', skipPreflight: true, maxRetries: 2 },
          ])
        } else {
          throw sendErr
        }
      }
      log(`  [SENT LIVE v1 ${st.poolInfo.id}] sig=${sentSig} (waiting for confirmation...)`)
      const conn = createConnection()
      const conf = await confirmByPolling(
        conn,
        sentSig,
        bhResp.value.lastValidBlockHeight,
        60_000,
      )
      if (conf.err) {
        log(`  [FAILED ON-CHAIN ${st.poolInfo.id}] sig=${sentSig} err=${JSON.stringify(conf.err)}`)
      } else {
        repeatSimCooldownMap.delete(st.poolInfo.id)
        txSignature = sentSig
        const netSolUi = Number(delta331SolLamports) / LAMPORTS_PER_SOL
        const splitSolUi = Number(deltaFy61SolLamports) / LAMPORTS_PER_SOL
        log(
          `  [CONFIRMED LIVE v1 ${st.poolInfo.id}] sig=${sentSig} ` +
            `net331=+${netSolUi.toFixed(6)} SOL + ${delta331StableUi.toFixed(6)} ${stableSym} ` +
            `${deltaFy61SolLamports > 0n ? `split=${splitSolUi.toFixed(6)} SOL -> Fy61NW` : `split=accrued(+${(Number(actualSplitDueLamports) / 1e9).toFixed(6)} SOL < $${PROCEEDS_SPLIT_MIN_USD.toFixed(2)} min)`} (89VB=0)`,
        )
        try {
          recordAtomicProceedsSplit({
            source: DEADZONE_PROCEEDS_SOURCE,
            grossLamports: actualRealizedGrossLamports,
            splitLamports: actualSplitDueLamports,
            sentLamports: deltaFy61SolLamports,
            bps: PROCEEDS_SPLIT_BPS,
            signature: sentSig,
            label: `deadzone:${st.poolInfo.id}`,
            idempotencyKey: `deadzone:${sentSig}`,
            dryRun: opts.dryRun,
          })
        } catch (splitErr) {
          log(
            `  [warn] recordAtomicProceedsSplit failed: ${splitErr instanceof Error ? splitErr.message : String(splitErr)}`,
          )
        }
        try {
          if (netSolUi > 0) {
            recordNonToroFleetHarvest(netSolUi, `meteora-deadzone:${st.poolInfo.id}`, {
              txSig: sentSig,
            })
          }
        } catch (recErr) {
          log(`  [warn] recordNonToroFleetHarvest failed: ${recErr instanceof Error ? recErr.message : String(recErr)}`)
        }
      }
    }
  }

  return {
    poolId: st.poolInfo.id,
    poolLabel: st.poolInfo.label,
    pair: `${stableSym}/SOL`,
    meteoraSpot: st.spotStablePerSol,
    jupBid,
    jupAsk,
    jupMid,
    spreadBps,
    absSpreadBps,
    regime,
    direction,
    effectiveHurdleBps,
    netSpreadBps,
    exactOptimalUsd,
    chosenTradeUsd,
    chosenTradeSol,
    marginalArbGrossLamports,
    marginalArbGrossBps,
    preExistingClaimUsd: st.preExistingClaimUsd,
    hedgeRoute: hedgeRouteLabel,
    simulation: {
      attempted: true,
      sigVerifyUsed: useSigVerify,
      txVersion: 1,
      txBytesLength: compiled.txBytesLength,
      exceedsLegacy1232: compiled.exceedsLegacy1232,
      numAddresses: wire.numAddresses,
      numInstructions: wire.numInstructions,
      unitsConsumed: Number(sv.unitsConsumed ?? 0),
      simErr: sv.err ?? null,
      pre331SolLamports: preBefore331Sol,
      post331SolLamports,
      delta331SolLamports,
      delta331StableUi,
      delta89SolLamports,
      temp89LpAtaClosed,
      proceedsSplitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
      proceedsSplitBps: PROCEEDS_SPLIT_BPS,
      proceedsSplitPlannedLamports: splitPlan.sendLamports,
      proceedsSplitActualDeltaLamports: deltaFy61SolLamports,
      proceedsSplitPendingBeforeLamports: splitPlan.pendingBefore,
      proceedsSplitVerified,
      concurrentBalanceMoved,
      profitGatePassed,
      midTx331GuardPassed,
      allOpsecInvariantsPassed,
      gateFailures,
      txSignature,
    },
  }
}

// ------------------------------------------------------------------- Main Loop
async function runTick(
  rpcUrl: string,
  opts: CliOpts,
  pools: ResolvedMeteoraLockPool[],
  mgrKeypair: Keypair,
  owner89Keypair: Keypair | null,
) {
  const live = await fetchLiveMeteoraStates(rpcUrl, pools)
  log(
    `\n--- [Tick] 331n=${(Number(live.recipient331SolLamports) / 1e9).toFixed(6)} SOL ` +
      `(USDC=${(Number(live.recipient331UsdcAtoms) / 1e6).toFixed(4)}, USDT=${(Number(live.recipient331UsdtAtoms) / 1e6).toFixed(4)}) ` +
      `| 89VB=${(Number(live.owner89SolLamports) / 1e9).toFixed(6)} SOL ---`,
  )

  const reports: DeadzoneEvalReport[] = []
  let poolIdx = 0
  for (const st of live.states) {
    if (opts.pool !== 'all' && st.poolInfo.id !== opts.pool) continue
    // Refresh 331n SOL balance before subsequent pools so pool-2 sizing never races concurrent Keeper waves
    let fresh331SolLamports = live.recipient331SolLamports
    if (poolIdx > 0 && opts.execute) {
      try {
        const balResp = await rpcCall<{ value: number }>(rpcUrl, 'getBalance', [
          SAFE_RECIPIENT_331.toBase58(),
          { commitment: 'confirmed' },
        ])
        if (typeof balResp?.value === 'number' && Number.isFinite(balResp.value)) {
          fresh331SolLamports = BigInt(balResp.value)
        }
      } catch {
        // Keep tick-start balance if transient RPC error
      }
    }
    poolIdx += 1
    const stableAtoms = st.poolInfo.tokenAMint.equals(USDC_MINT)
      ? live.recipient331UsdcAtoms
      : live.recipient331UsdtAtoms

    const rep = await evaluateAndSimulatePool({
      rpcUrl,
      opts,
      st,
      owner89SolLamports: live.owner89SolLamports,
      recipient331SolLamports: fresh331SolLamports,
      recipient331StableAtoms: stableAtoms,
      orcaCanonData: live.orcaCanonData,
      orcaBsddData: live.orcaBsddData,
      orcaUsdtData: live.orcaUsdtData,
      mgrKeypair,
      owner89Keypair,
    })
    reports.push(rep)

    log(
      `  [${rep.poolId.toUpperCase()} ${rep.pair}] spot=${rep.meteoraSpot.toFixed(4)} vs jupMid=${rep.jupMid.toFixed(4)} ` +
        `| spread=${rep.spreadBps >= 0 ? '+' : ''}${rep.spreadBps.toFixed(2)}bp (${rep.regime}) ` +
        `| hurdle=${rep.effectiveHurdleBps.toFixed(2)}bp | net=${rep.netSpreadBps.toFixed(2)}bp ` +
        `| opt=$${rep.exactOptimalUsd.toFixed(2)} trade=$${rep.chosenTradeUsd.toFixed(2)} (${rep.chosenTradeSol.toFixed(4)} SOL) ` +
        `| margArb=${rep.marginalArbGrossLamports >= 0n ? '+' : ''}${rep.marginalArbGrossLamports} lam (${rep.marginalArbGrossBps.toFixed(2)}bp) ` +
        `| preClaim=$${rep.preExistingClaimUsd.toFixed(4)} | route=${rep.hedgeRoute}`,
    )

    if (rep.simulation) {
      const s = rep.simulation
      log(
        `    v1 SIM (sigVerify=${s.sigVerifyUsed}): bytes=${s.txBytesLength}B (<=3950=${s.txBytesLength <= DEADZONE_MAX_TX_BYTES}, >1232=${s.exceedsLegacy1232}) ` +
          `addrs=${s.numAddresses} ixs=${s.numInstructions} cu=${s.unitsConsumed} err=${JSON.stringify(s.simErr)}\n` +
          `    deltas: 331n=${s.delta331SolLamports >= 0n ? '+' : ''}${s.delta331SolLamports} lam ` +
          `(${(Number(s.delta331SolLamports) / 1e9).toFixed(6)} SOL) + ${s.delta331StableUi.toFixed(6)} ${st.poolInfo.tokenASymbol} ` +
          `| Fy61NW=+${s.proceedsSplitActualDeltaLamports} lam (plan=${s.proceedsSplitPlannedLamports}, verified=${s.proceedsSplitVerified}) ` +
          `| 89VB=${s.delta89SolLamports} lam (LP_ATA_CLOSED=${s.temp89LpAtaClosed})\n` +
          `    gates: opsec=${s.allOpsecInvariantsPassed} profitGate=${s.profitGatePassed} midTx331=${s.midTx331GuardPassed}` +
          (s.gateFailures.length ? ` | notes=[${s.gateFailures.join('; ')}]` : ' | ALL_GATES_GREEN'),
      )
    }
  }
  return reports
}

/**
 * Startup read-only `dual_claim` simulation calibrating Meteora's exact on-chain `lp_per_token`
 * virtual price (`trueVpQ64 / rawCurVpQ64`) for every pool (#1165/#1182).
 * Eliminates the constant phantom pre-claim offset (e.g. 16x inflated USDT-SOL preClaim) to
 * <10 LP accuracy with 0 broadcast and 0 state writes. Fails closed (preClaim=0) if sim errors.
 */
async function calibrateMeteoraVirtualPrices(
  rpcUrl: string,
  pools: ResolvedMeteoraLockPool[],
  mgrKeypair: Keypair,
): Promise<void> {
  if (pools.length === 0) return
  try {
    const preLive = await fetchLiveMeteoraStates(rpcUrl, pools)
    const ataWsol = deriveAta(SAFE_RECIPIENT_331, WSOL_MINT, TOKEN_PROGRAM)
    const bhResp = await rpcCall<{ value: { blockhash: string } }>(rpcUrl, 'getLatestBlockhash', [
      { commitment: 'confirmed' },
    ])

    const simSubset = async (subset: MeteoraPoolLiveState[]): Promise<boolean> => {
      const ixs: TransactionInstruction[] = [
        ixCreateAtaIdempotent(SAFE_RECIPIENT_331, ataWsol, SAFE_RECIPIENT_331, WSOL_MINT),
      ]
      const seenStable = new Set<string>()
      for (const st of subset) {
        const stableMint = st.poolInfo.tokenAMint
        const ataStable = deriveAta(SAFE_RECIPIENT_331, stableMint, TOKEN_PROGRAM)
        if (!seenStable.has(stableMint.toBase58())) {
          seenStable.add(stableMint.toBase58())
          ixs.push(ixCreateAtaIdempotent(SAFE_RECIPIENT_331, ataStable, SAFE_RECIPIENT_331, stableMint))
        }
        if (!st.ownerLpAtaExists) {
          ixs.push(
            ixCreateAtaIdempotent(
              SAFE_RECIPIENT_331,
              st.poolInfo.ownerSourceLpAta,
              LEAKED_OWNER_89VB,
              st.poolInfo.lpMint,
            ),
          )
        }
        ixs.push(
          ixMeteoraClaimFeeDirect({
            poolInfo: st.poolInfo,
            recipientAToken: ataStable,
            recipientBToken: ataWsol,
          }),
          ixCloseTokenAccount(st.poolInfo.ownerSourceLpAta, SAFE_RECIPIENT_331, LEAKED_OWNER_89VB),
        )
      }
      ixs.push(ixCloseTokenAccount(ataWsol, SAFE_RECIPIENT_331, SAFE_RECIPIENT_331))

      const compiled = buildV1Transaction({
        feePayer: SAFE_RECIPIENT_331,
        recentBlockhash: bhResp.value.blockhash,
        instructions: ixs,
        config: {
          priorityFeeLamports: 0,
          computeUnitLimit: 300_000,
          loadedAccountsDataSizeLimit: 67_108_864,
        },
        signers: [mgrKeypair],
      })
      const simResp = await rpcCall<{
        value: { err: unknown; accounts: Array<{ data: [string, string] } | null> | null }
      }>(rpcUrl, 'simulateTransaction', [
        Buffer.from(compiled.serializedTx).toString('base64'),
        {
          encoding: 'base64',
          sigVerify: false,
          replaceRecentBlockhash: true,
          commitment: 'confirmed',
          accounts: {
            encoding: 'base64',
            addresses: subset.map((s) => s.poolInfo.lockEscrow.toBase58()),
          },
        },
      ])
      if (simResp.value.err || !simResp.value.accounts) return false

      for (let i = 0; i < subset.length; i++) {
        const st = subset[i]!
        const postEsc = simResp.value.accounts[i]
        if (!postEsc?.data?.[0] || st.rawCurVpQ64 <= 0n) continue
        const postBuf = Buffer.from(postEsc.data[0], 'base64')
        if (postBuf.length < 129) continue
        const trueVpQ64 = postBuf.readBigUInt64LE(113) + (postBuf.readBigUInt64LE(121) << 64n)
        const scale = Number(trueVpQ64) / Number(st.rawCurVpQ64)
        if (trueVpQ64 > 0n && Number.isFinite(scale) && scale > 0.95 && scale < 1.05) {
          vpCalibByPoolId.set(st.poolInfo.id, { num: trueVpQ64, den: st.rawCurVpQ64 })
          const cal = computeCalibratedPreClaimAmounts({
            rawCurVpQ64: st.rawCurVpQ64,
            escrowLpPerTokenQ64: st.escrowLpPerTokenQ64,
            escrowLockedLp: st.escrowLockedLp,
            reserveStableAtoms: st.reserveStableAtoms,
            reserveSolLamports: st.reserveSolLamports,
            poolLpSupply: st.poolLpSupply,
            calib: { num: trueVpQ64, den: st.rawCurVpQ64 },
          })
          const realUsd =
            Number(cal.claimStableAtoms) / 10 ** st.poolInfo.tokenADecimals +
            (Number(cal.claimSolLamports) / 1e9) * st.spotStablePerSol
          log(
            `[vp-calib] ${st.poolInfo.id}: scale=${scale.toFixed(8)} realPreClaim=$${realUsd.toFixed(4)} ` +
              `(${cal.claimStableAtoms} ${st.poolInfo.tokenASymbol} + ${cal.claimSolLamports} lam)`,
          )
        }
      }
      return true
    }

    const dualOk = await simSubset(preLive.states)
    if (!dualOk) {
      for (const st of preLive.states) {
        await simSubset([st]).catch(() => false)
      }
    }
  } catch (e) {
    log(`[vp-calib] startup calibration skipped (fail-closed preClaim=0): ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function main() {
  const opts = parseCli(process.argv.slice(2))
  const rpcUrl = process.env.HELIUS_RPC_URL || process.env.RPC_URL || process.env.BACKUP_RPC_URL
  if (!rpcUrl) throw new Error('Set RPC_URL or HELIUS_RPC_URL in environment')

  const mgrKeypair = loadManagerKeypair()
  if (!mgrKeypair.publicKey.equals(SAFE_RECIPIENT_331)) {
    throw new Error('MANAGER_KEYPAIR does not match expected 331nEBz4... safe feePayer!')
  }

  // Resolve 89VB5Umv signer strictly in-memory when executing OR when explicitly requested (NEVER logged!)
  const wantsOwnerSigner = opts.execute || Boolean(opts.ownerKeypairPath) || process.argv.includes('--sign-sim')
  const owner89Keypair = wantsOwnerSigner
    ? loadOwnerKeypairInMemory(opts.ownerKeypairPath, LEAKED_OWNER_89VB)
    : null
  if (opts.execute && !owner89Keypair) {
    throw new Error(
      'REFUSING LIVE EXECUTION: 89VB5Umv owner signer not found in-memory (set METEORA_OWNER_KEYPAIR or CLAIMS_VAULT_DIR)',
    )
  }

  log(
    `=== 27_meteora_deadzone_arber v${DEADZONE_VERSION} (${opts.execute ? 'EXECUTE' : 'DRY-RUN'}) ` +
      `| pool=${opts.pool} | minSpread=${opts.minSpreadBps}bp | size=$${opts.minUsd}..$${opts.maxUsd} ` +
      `| minProfit=${opts.minProfitLamports} lam | minPost331=0.25 SOL | minMid331=${opts.minMidSol} SOL ` +
      `| split=${PROCEEDS_SPLIT_BPS}bps->${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)}.. ` +
      `| ownerSigner=${owner89Keypair ? 'LOADED_IN_MEM' : 'UNSIGNED_DRYRUN'} ===`,
  )

  // Always run live mainnet signed v1 (>1,232 B) sigVerify:true proof first on startup!
  const v1SigProof = await simulateSignedV1SelfCheck(rpcUrl)
  log(
    `[v1 sigVerify:true Mainnet Proof] ok=${v1SigProof.ok} bytes=${v1SigProof.txBytesLength}B ` +
      `(>1232=${v1SigProof.exceedsLegacy1232}) sigVerifiedLocally=${v1SigProof.sigVerifiedLocally} cu=${v1SigProof.unitsConsumed}`,
  )
  if (!v1SigProof.ok || !v1SigProof.exceedsLegacy1232) {
    throw new Error(`Signed v1 sigVerify:true proof failed: ${JSON.stringify(v1SigProof)}`)
  }

  const pools = await resolveMeteoraLockPools(rpcUrl, LEAKED_OWNER_89VB)
  await calibrateMeteoraVirtualPrices(rpcUrl, pools, mgrKeypair)
  const stateFile = path.join(STATE_DIR, 'meteora_deadzone_live_state.json')

  if (!opts.loop) {
    const reports = await runTick(rpcUrl, opts, pools, mgrKeypair, owner89Keypair)
    const serialized = JSON.stringify(
      {
        version: DEADZONE_VERSION,
        generatedAt: new Date().toISOString(),
        mode: opts.execute ? 'EXECUTE' : 'DRY-RUN',
        proceedsSplitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
        proceedsSplitBps: PROCEEDS_SPLIT_BPS,
        v1SigVerifyProof: v1SigProof,
        reports,
      },
      (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
      2,
    )
    // STRICT: ZERO state-file writes under DRY_RUN=1!
    if (opts.execute) {
      fs.mkdirSync(STATE_DIR, { recursive: true })
      const tmp = `${stateFile}.${process.pid}.tmp`
      fs.writeFileSync(tmp, serialized + '\n')
      fs.renameSync(tmp, stateFile)
    }
    if (opts.json) console.log(serialized)
    return
  }

  // Continuous dead-zone monitor loop (5-10s cadence, persistent telemetry in LIVE mode only)
  const stats = {
    version: DEADZONE_VERSION,
    startedAt: new Date().toISOString(),
    mode: opts.execute ? 'EXECUTE' : 'DRY-RUN',
    proceedsSplitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
    proceedsSplitBps: PROCEEDS_SPLIT_BPS,
    pid: process.pid,
    ticks: 0,
    deadzoneHits: 0,
    simsOk: 0,
    liveConfirmed: 0,
    totalNetProfitLamports: 0n,
    totalProceedsSplitLamports: 0n,
    recentConfirmedSigs: [] as string[],
    lastTickAt: '',
    lastReports: [] as DeadzoneEvalReport[],
  }
  const lastBroadcastMs = new Map<string, number>()
  const POOL_COOLDOWN_MS = 20_000

  log(`Starting continuous dead-zone monitor loop every ${opts.intervalMs}ms (pid=${process.pid})...`)
  while (true) {
    try {
      stats.ticks += 1
      stats.lastTickAt = new Date().toISOString()
      const eligiblePools = pools.filter((p) => {
        const last = lastBroadcastMs.get(p.id) ?? 0
        return Date.now() - last >= POOL_COOLDOWN_MS
      })
      if (eligiblePools.length > 0) {
        const reports = await runTick(rpcUrl, opts, eligiblePools, mgrKeypair, owner89Keypair)
        stats.lastReports = reports
        for (const r of reports) {
          if (r.regime !== 'NO_TRADE') stats.deadzoneHits += 1
          if (r.simulation?.simErr === null) stats.simsOk += 1
          if (r.simulation?.txSignature) {
            lastBroadcastMs.set(r.poolId, Date.now())
            stats.liveConfirmed += 1
            stats.totalNetProfitLamports += r.simulation.delta331SolLamports
            stats.totalProceedsSplitLamports += r.simulation.proceedsSplitActualDeltaLamports
            stats.recentConfirmedSigs.unshift(r.simulation.txSignature)
            if (stats.recentConfirmedSigs.length > 25) stats.recentConfirmedSigs.pop()
          }
        }
      }
      if (opts.execute) {
        fs.mkdirSync(STATE_DIR, { recursive: true })
        const tmp = `${stateFile}.${process.pid}.tmp`
        fs.writeFileSync(
          tmp,
          JSON.stringify(stats, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n',
        )
        fs.renameSync(tmp, stateFile)
      }
    } catch (e) {
      log(`[tick error] ${e instanceof Error ? e.message : String(e)}`)
    }
    await sleep(opts.intervalMs)
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
