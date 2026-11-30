#!/usr/bin/env bun
/**
 * 26_empire_fee_harvester_v1.ts — Wave 12 Engine #2 (v1.1.0): Adversarial-Safe Multi-Venue Empire Fee Harvester
 * + Atomic 1% (100 bps) SOL Proceeds Split -> Fy61NWqRs2NgMH1vPu6tY518PbBKh6JbN9ydav1QPFay.
 *
 * Harvests verified unclaimed SOL / WSOL / USDC / USDT protocol & creator fees across Stacc's empire
 * (Pump.fun, PumpSwap AMM, Pump Fee Sharing `pfeeUxB6`, Raydium LaunchLab owned platforms, and
 * Meteora DAMM v1 `LockEscrow` via `lib_v1_atomic_claim.ts`) under IRON-LAW OPSEC INVARIANTS:
 *
 *   1. Solana Transaction `v1` (`0x81`, <= 3,950 B safety cap inside 4,096 B, zero ALT) via `buildV1Transaction()`.
 *   2. `MANAGER_KEYPAIR` (`331n`) is ALWAYS `feePayer` AND atomically the final fee recipient:
 *        - 0 native SOL ever funded onto any vault/signer key.
 *        - Every non-331n signer ends the exact same atomic tx with `nativeSolDelta === 0`
 *          and `wsolTokenDelta === 0` (and any temporary ATA closed straight back to `331n`).
 *        - Atomic 1% (100 bps) SOL proceeds split (`331n -> Fy61NW...`) appended directly inside
 *          every profitable `v1` harvest tx (`deltaFy61 === plannedSplit`, `89VB5Umv` delta === 0).
 *        - Pre-broadcast `simulateTransaction` with `sigVerify: true` + post-sim account assertions
 *          strictly requires `err === null`, `allHardInvariantsPassed === true`, and net `+EV` gain on `331n`.
 *
 * 70/30 Dual-Mandate Profit Allocation (on confirmed live harvests only, after 1% Fy61NW split):
 *   - 70% stays directly in `331n` for pure compounding SOL/stablecoin equity growth.
 *   - 30% credits via `recordNonToroFleetHarvest(...)` into Beat #5 `toroSOL` Burn-to-NAV.
 *
 * Strict OPSEC & Fail-Closed CLI:
 *   - Default mode is DRY-RUN (`DRY_RUN=1` or `--dry-run` ALWAYS overrides `--execute`).
 *   - STRICT: ZERO state-file writes under `DRY_RUN=1`.
 *   - NEVER prints, logs, or writes private key material, secrets, or local home paths.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/26_empire_fee_harvester_v1.ts
 *   bun run src/26_empire_fee_harvester_v1.ts --dry-run
 *   bun run src/26_empire_fee_harvester_v1.ts --execute [--lanes=lane1,lane2]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createInitializeAccount3Instruction,
  createTransferCheckedInstruction,
} from '@solana/spl-token'
import {
  ATA_PROGRAM,
  RPC_URL,
  STATE_DIR,
  TOKEN_PROGRAM,
  WSOL_MINT,
  loadManagerKeypair,
} from './config'
import { confirmByPolling, createConnection, log, sleep } from './tx'
import { deriveAta } from './whirlpool'
import {
  LEAKED_OWNER_89VB,
  ResolvedMeteoraLockPool,
  SAFE_RECIPIENT_331,
  USDC_MINT,
  USDT_MINT,
  V1_MAX_TX_BYTES,
  buildV1Transaction,
  inspectV1TransactionWire,
  ixMeteoraClaimFeeDirect,
  resolveMeteoraLockPools,
  verifyV1Signature,
} from './lib_v1_atomic_claim'
import {
  FLEET_TO_FLOOR_STATE_FILE,
  loadFleetToFloorState,
  recordNonToroFleetHarvest,
} from './lib_fleet_to_floor'
import {
  PROCEEDS_SPLIT_BPS,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  buildAtomicProceedsSplitIx,
  computeProceedsSplitLamports,
  recordAtomicProceedsSplit,
} from './lib_proceeds_split'

// ------------------------------------------------------------------- constants & program IDs
export const HARVESTER_V1_VERSION = '1.1.0'
export const HARVESTER_PROCEEDS_SOURCE = 'harvester'
export const HARVESTER_MAX_TX_BYTES = 3_950 // Stricter safety cap inside 4,096 B v1 wire limit
export const EMPIRE_SCAN_FILE = path.join(STATE_DIR, 'empire_3000key_lp_scan.json')
export const HARVESTER_STATE_FILE = path.join(STATE_DIR, 'empire_fee_harvester_v1_state.json')

export const PUMP_PROGRAM = new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P')
export const PUMPSWAP_PROGRAM = new PublicKey('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA')
export const PFEE_PROGRAM = new PublicKey('pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ')
export const LAUNCHLAB_PROGRAM = new PublicKey('LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj')

export const PUMP_GLOBAL = new PublicKey('4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf')

// Bit-exact Anchor discriminators fetched directly from live mainnet on-chain IDLs / txs
const DISC_PUMP_COLLECT_CREATOR_FEE = Buffer.from([20, 22, 86, 123, 198, 28, 219, 132])
const DISC_PUMP_DISTRIBUTE_CREATOR_FEES = Buffer.from([165, 114, 103, 0, 121, 206, 247, 81])
const DISC_PUMP_SWEEP_CREATOR_FEE = Buffer.from('20f6bf3408c949ba', 'hex')
const DISC_PSWAP_COLLECT_COIN_CREATOR_FEE = Buffer.from([160, 57, 89, 42, 181, 139, 43, 66])
const DISC_PSWAP_TRANSFER_TO_PUMP = Buffer.from([139, 52, 134, 85, 228, 229, 108, 241])
const DISC_LAUNCHLAB_CLAIM_PLATFORM_FEE = Buffer.from([156, 39, 208, 135, 76, 237, 61, 72])
const DISC_LAUNCHLAB_CLAIM_PLATFORM_FEE_VAULT = Buffer.from([117, 241, 198, 168, 248, 218, 80, 29])

const [PUMP_EVENT_AUTH] = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], PUMP_PROGRAM)
const [PSWAP_EVENT_AUTH] = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], PUMPSWAP_PROGRAM)
const [LAUNCHLAB_POOL_AUTH] = PublicKey.findProgramAddressSync([Buffer.from('vault_auth_seed')], LAUNCHLAB_PROGRAM)
const [LAUNCHLAB_PLAT_FEE_AUTH] = PublicKey.findProgramAddressSync(
  [Buffer.from('platform_fee_vault_auth_seed')],
  LAUNCHLAB_PROGRAM,
)

const U64_MAX = 0xffff_ffff_ffff_ffffn

// Hard economic & OPSEC guardrails
export const MIN_SOL_DRY_RUN_GUARD = 0.185
export const MIN_SOL_LIVE_GUARD = 0.205
export const MIN_LANE_VALUE_USD = 0.25
export const MIN_GAS_ROI_MULTIPLE = 40
export const DEFAULT_V1_PRIO_FEE_LAMPORTS = 3_000
export const DEFAULT_SOL_WAIT_TIMEOUT_MS = 60_000

// 70/30 dual-mandate profit split
export const KEEP_IN_331_PCT = 70
export const BURN_TO_NAV_PCT = 30

// Verified owned target registry (cross-checked against state/empire_3000key_lp_scan.json + live RPC)
interface SharingTargetSpec {
  symbol: string
  sharingConfig: string
  mint: string
  shareholder: string
}

const OWNED_SHARING_TARGETS: SharingTargetSpec[] = [
  // Lane 1: D3e5jvhg bundle ($8.90)
  {
    symbol: '7pG1dv',
    sharingConfig: 'NojwYNwUDsGcwzYSZhuJUzEMRw1fC5SNKWJmRFhcLBD',
    mint: '7pG1dvdqmUpZmT6EnvUWnmnsDsi3vWTwGaEVjmvopump',
    shareholder: 'D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE',
  },
  {
    symbol: '9CvF3E',
    sharingConfig: 'AVqw6Fk7Hs66hcV9NQ678BnvW4Thhy8kTvMuhvrtaXeN',
    mint: '9CvF3E7taJMPoyK47GzYcYgFMtTRcvDtzaTxtyyMpump',
    shareholder: 'D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE',
  },
  {
    symbol: '4KeDk4',
    sharingConfig: 'FVexzAGwz28E5227yAP1kx2bEDyCYBV6aFgC8dPwRGSk',
    mint: '4KeDk4Hn75GGLfogdV4ww9aiVz1Y5MNH1UNuQKj9hvPw',
    shareholder: 'D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE',
  },
  // Lane 2: 58AgxZtx (TOKEN / EVULoN, $1.12)
  {
    symbol: 'TOKEN',
    sharingConfig: '2CKFDEiKThacKbWbGxHr9bubCN9dFB2RHZ6BUzaoT9Jc',
    mint: 'EVULoNF4DeMBN4dGiZiDfpiiTfNZgoCvXWWgaV3epump',
    shareholder: '58AgxZtxYkAzgcGktVyajR7zYi9k4kJmaG94XvwpSasK',
  },
  // Lane 3: Direct 331n (Et3Ur6, $0.97)
  {
    symbol: 'Et3Ur6',
    sharingConfig: 'eHGBfEBeazqxQJDZ8LwM9ePV9Caz7PoykDTDLWPZxoE',
    mint: 'Et3Ur6vNLprtTsVdfg6dixkALHhH771PLK2U4PKmpump',
    shareholder: '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth',
  },
  // Lane 6: Adversarial-safe 89VB5Umv (3Ffw6K, $0.77)
  {
    symbol: '3Ffw6K',
    sharingConfig: '4kmPD87WYSsdWD3hq2q9T6kdg1HMv9z2JdFTvwRp93L9',
    mint: '3Ffw6K38U2dJAjua7X9ioECMS1DTNmczhQA4jKyqpump',
    shareholder: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
  },
]

const DIRECT_CREATOR_WALLETS = {
  direct331: '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth',
  hjrLiqeng: 'HJRraDa75GDMx7CPy5PT93CHhLDhkpafm3wwHNtZtUXu',
  wzBuckingham: 'WzMaL78srutrF6CsxEkWuhMaDF5HZA6jNRaEPengqpb',
} as const

// Owned Raydium LaunchLab pools/vaults where feeWallet === 89VB5Umv
const OWNED_LAUNCHLAB_POOLS = [
  {
    symbol: '3gaZhe',
    pool: 'ACn2EEMh2tv844kbKf6eVGqUD4dAnyh9UAyMJ7rk3cc5',
    platformConfig: 'BiX4iSdHw2ACXaVeoAg74cu4Xhv8NH6XRSszSBw1J81R',
    feeWallet: LEAKED_OWNER_89VB.toBase58(),
  },
  {
    symbol: '7r7g7s',
    pool: '4pAN6cX9C8E85PYWbwjxK7JxjwsDLvGpWrg5EnBBEiHi',
    platformConfig: 'BiX4iSdHw2ACXaVeoAg74cu4Xhv8NH6XRSszSBw1J81R',
    feeWallet: LEAKED_OWNER_89VB.toBase58(),
  },
] as const

const OWNED_LAUNCHLAB_VAULTS = [
  {
    symbol: 'AgeDM6TJ-vault',
    platformConfig: 'AgeDM6TJtWssYCj8XMEPFdQQHfgoHUBeJ59LBhcUbVWT',
    feeWallet: LEAKED_OWNER_89VB.toBase58(),
  },
] as const

// ------------------------------------------------------------------- types
export interface OpsecLaneAssertions {
  txVersionIs1: boolean
  within4KbLimit: boolean
  within3950Limit: boolean
  feePayerIs331: boolean
  allSignaturesVerifiedLocally: boolean
  sigVerifyOnChain: boolean
  vaultSignerSolDeltaZero: boolean
  vaultSignerWsolDeltaZero: boolean
  tempAtasClosed: boolean
  proceedsSplitVerified: boolean
  recipient331StrictlyProfitable: boolean
  recipient331AboveFloor: boolean
  gasRoiMeetsFloor: boolean
  allPassed: boolean
  failures: string[]
}

export interface HarvestLaneResult {
  laneId: string
  venue: string
  signerShort: string
  isLeakedSigner: boolean
  status: 'simulated_pass' | 'confirmed_live' | 'skipped' | 'failed'
  reason: string
  itemsIncluded: string[]
  txVersion: 1 | 0
  txBytes: number
  cu: number
  estTxFeeLamports: number
  gasRoiMultiple: number
  grossSolExpected: number
  net331SolDelta: number
  net331UsdcDelta: number
  net331UsdtDelta: number
  netTotalUsd: number
  proceedsSplitRecipient: string
  proceedsSplitBps: number
  proceedsSplitPlannedLamports: number
  proceedsSplitActualLamports: number
  proceedsSplitSol: number
  vaultSignerSolDeltaLamports: number
  vaultSignerWsolDeltaAtoms: string
  assertions: OpsecLaneAssertions
  sig: string | null
}

export interface AuditedSkipEntry {
  venue: string
  target: string
  estUsd: number
  reason: string
}

export interface EmpireHarvesterReport {
  version: string
  updatedAt: string
  dryRun: boolean
  slot: number
  solUsd: number
  feePayer: string
  proceedsSplit: {
    recipient: string
    bps: number
    source: string
  }
  profitSplit: {
    keepIn331Pct: number
    burnToNavPct: number
    fleetToFloorRatePct: number
  }
  totals: {
    lanesEvaluated: number
    lanesPassedSim: number
    lanesConfirmedLive: number
    lanesSkipped: number
    lanesFailed: number
    projectedOrRealized331SolDelta: number
    projectedOrRealized331UsdcDelta: number
    projectedOrRealized331UsdtDelta: number
    projectedOrRealizedTotalUsd: number
    projectedOrRealizedProceedsSplitSol: number
    keepIn331Sol: number
    creditBurnToNavSol: number
    fleetToFloorCredited: boolean
  }
  lanes: HarvestLaneResult[]
  auditedSkips: AuditedSkipEntry[]
}

// ------------------------------------------------------------------- helpers
function round(v: number, dp = 6): number {
  if (!Number.isFinite(v)) return 0
  const m = 10 ** dp
  return Math.round(v * m) / m
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', { mode: 0o644 })
  fs.renameSync(tmpPath, filePath)
}

async function rpcCall<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  if (!res.ok) throw new Error(`RPC HTTP ${res.status} on ${method}`)
  const json = (await res.json()) as { result?: T; error?: { code?: number; message?: string } }
  if (json.error) {
    throw new Error(`RPC ${method} error (${json.error.code ?? '?'}): ${json.error.message ?? JSON.stringify(json.error)}`)
  }
  return json.result as T
}

function readSplBalanceB64(b64: string | undefined): bigint {
  if (!b64) return 0n
  const buf = Buffer.from(b64, 'base64')
  return buf.length >= 72 ? buf.readBigUInt64LE(64) : 0n
}

function readSplBalanceBuf(buf: Buffer | null | undefined): bigint {
  if (!buf || buf.length < 72) return 0n
  return buf.readBigUInt64LE(64)
}

function loadSolUsdFromScan(): number {
  try {
    if (fs.existsSync(EMPIRE_SCAN_FILE)) {
      const scan = JSON.parse(fs.readFileSync(EMPIRE_SCAN_FILE, 'utf8')) as { solUsd?: number }
      if (typeof scan.solUsd === 'number' && Number.isFinite(scan.solUsd) && scan.solUsd > 1) {
        return scan.solUsd
      }
    }
  } catch {
    /* fallback */
  }
  return 70.89
}

// ------------------------------------------------------------------- zero-leak in-memory signer vault loader
class InMemoryVaultResolver {
  private readonly cache = new Map<string, Keypair>()
  private readonly loaded = new Set<string>()
  private readonly vaultDir: string
  private readonly vaultCache = new Map<string, Record<string, { secret_b64?: string; file?: string }>>()

  constructor(manager: Keypair) {
    this.cache.set(manager.publicKey.toBase58(), manager)
    this.vaultDir =
      process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')
  }

  resolve(pubkeyStr: string): Keypair | null {
    const hit = this.cache.get(pubkeyStr)
    if (hit) return hit
    if (this.loaded.has(pubkeyStr)) return null
    this.loaded.add(pubkeyStr)

    if (!fs.existsSync(this.vaultDir)) return null
    const vaultFiles = [
      'gmail_vault.json',
      'local_vault.json',
      'local_p2_vault.json',
      'blindspot_vault.json',
      'gdrive_vault.json',
      'gdrive_ft_vault.json',
    ]
    for (const vf of vaultFiles) {
      const full = path.join(this.vaultDir, vf)
      if (!fs.existsSync(full)) continue
      let solMap = this.vaultCache.get(vf)
      if (!solMap) {
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as {
            sol?: Record<string, { secret_b64?: string; file?: string }>
          }
          solMap = parsed.sol ?? {}
          this.vaultCache.set(vf, solMap)
        } catch {
          solMap = {}
          this.vaultCache.set(vf, solMap)
        }
      }
      const entry = solMap[pubkeyStr]
      if (!entry) continue
      let kp: Keypair | null = null
      try {
        if (typeof entry.secret_b64 === 'string') {
          const bytes = Buffer.from(entry.secret_b64, 'base64')
          if (bytes.length === 64) kp = Keypair.fromSecretKey(bytes)
          else if (bytes.length === 32) kp = Keypair.fromSeed(bytes)
        } else if (typeof entry.file === 'string' && fs.existsSync(entry.file)) {
          const raw = JSON.parse(fs.readFileSync(entry.file, 'utf8')) as number[]
          if (Array.isArray(raw) && raw.length === 64) {
            kp = Keypair.fromSecretKey(Uint8Array.from(raw))
          }
        }
      } catch {
        kp = null
      }
      if (kp && kp.publicKey.toBase58() === pubkeyStr) {
        this.cache.set(pubkeyStr, kp)
        return kp
      }
    }
    return null
  }
}

// ------------------------------------------------------------------- instruction builders
function derivePumpCreatorVault(creator: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('creator-vault'), creator.toBuffer()], PUMP_PROGRAM)[0]
}

function derivePumpBondingCurve(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('bonding-curve'), mint.toBuffer()], PUMP_PROGRAM)[0]
}

function derivePswapCreatorVaultAuth(coinCreator: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('creator_vault'), coinCreator.toBuffer()], PUMPSWAP_PROGRAM)[0]
}

function ixPumpCollectCreatorFee(creator: PublicKey): TransactionInstruction {
  const creatorVault = derivePumpCreatorVault(creator)
  return new TransactionInstruction({
    programId: PUMP_PROGRAM,
    keys: [
      { pubkey: creator, isSigner: false, isWritable: true },
      { pubkey: creatorVault, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: PUMP_EVENT_AUTH, isSigner: false, isWritable: false },
      { pubkey: PUMP_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: DISC_PUMP_COLLECT_CREATOR_FEE,
  })
}

function ixPswapTransferCreatorFeesToPump(coinCreator: PublicKey): TransactionInstruction {
  const vaultAuth = derivePswapCreatorVaultAuth(coinCreator)
  const vaultAta = deriveAta(vaultAuth, WSOL_MINT, TOKEN_PROGRAM)
  const pumpVault = derivePumpCreatorVault(coinCreator)
  return new TransactionInstruction({
    programId: PUMPSWAP_PROGRAM,
    keys: [
      { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: coinCreator, isSigner: false, isWritable: false },
      { pubkey: vaultAuth, isSigner: false, isWritable: true },
      { pubkey: vaultAta, isSigner: false, isWritable: true },
      { pubkey: pumpVault, isSigner: false, isWritable: true },
      { pubkey: PSWAP_EVENT_AUTH, isSigner: false, isWritable: false },
      { pubkey: PUMPSWAP_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: DISC_PSWAP_TRANSFER_TO_PUMP,
  })
}

function ixPumpSweepCreatorFee(args: {
  payer: PublicKey
  mint: PublicKey
  sharingConfig: PublicKey
}): TransactionInstruction {
  const bondingCurve = derivePumpBondingCurve(args.mint)
  const bcWsol = deriveAta(bondingCurve, WSOL_MINT, TOKEN_PROGRAM)
  const creatorVault = derivePumpCreatorVault(args.sharingConfig)
  const cvWsol = deriveAta(creatorVault, WSOL_MINT, TOKEN_PROGRAM)
  return new TransactionInstruction({
    programId: PUMP_PROGRAM,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: true },
      { pubkey: PUMP_GLOBAL, isSigner: false, isWritable: false },
      { pubkey: args.mint, isSigner: false, isWritable: false },
      { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: bondingCurve, isSigner: false, isWritable: true },
      { pubkey: bcWsol, isSigner: false, isWritable: true },
      { pubkey: creatorVault, isSigner: false, isWritable: true },
      { pubkey: cvWsol, isSigner: false, isWritable: true },
      { pubkey: PUMP_EVENT_AUTH, isSigner: false, isWritable: false },
      { pubkey: PUMP_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: DISC_PUMP_SWEEP_CREATOR_FEE,
  })
}

function ixPumpDistributeCreatorFees(args: {
  mint: PublicKey
  sharingConfig: PublicKey
  shareholders: PublicKey[]
}): TransactionInstruction {
  const bondingCurve = derivePumpBondingCurve(args.mint)
  const creatorVault = derivePumpCreatorVault(args.sharingConfig)
  return new TransactionInstruction({
    programId: PUMP_PROGRAM,
    keys: [
      { pubkey: args.mint, isSigner: false, isWritable: false },
      { pubkey: bondingCurve, isSigner: false, isWritable: false },
      { pubkey: args.sharingConfig, isSigner: false, isWritable: false },
      { pubkey: creatorVault, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: PUMP_EVENT_AUTH, isSigner: false, isWritable: false },
      { pubkey: PUMP_PROGRAM, isSigner: false, isWritable: false },
      ...args.shareholders.map((sh) => ({ pubkey: sh, isSigner: false, isWritable: true })),
    ],
    data: DISC_PUMP_DISTRIBUTE_CREATOR_FEES,
  })
}

function ixPswapCollectCoinCreatorFee(args: {
  coinCreator: PublicKey
  coinCreatorWsolAta: PublicKey
}): TransactionInstruction {
  const vaultAuth = derivePswapCreatorVaultAuth(args.coinCreator)
  const vaultAta = deriveAta(vaultAuth, WSOL_MINT, TOKEN_PROGRAM)
  return new TransactionInstruction({
    programId: PUMPSWAP_PROGRAM,
    keys: [
      { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: args.coinCreator, isSigner: false, isWritable: false },
      { pubkey: vaultAuth, isSigner: false, isWritable: false },
      { pubkey: vaultAta, isSigner: false, isWritable: true },
      { pubkey: args.coinCreatorWsolAta, isSigner: false, isWritable: true },
      { pubkey: PSWAP_EVENT_AUTH, isSigner: false, isWritable: false },
      { pubkey: PUMPSWAP_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: DISC_PSWAP_COLLECT_COIN_CREATOR_FEE,
  })
}

function ixLaunchLabClaimPlatformFee(args: {
  platformFeeWallet: PublicKey
  poolState: PublicKey
  platformConfig: PublicKey
  quoteVault: PublicKey
  recipientWsolAta: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: LAUNCHLAB_PROGRAM,
    keys: [
      { pubkey: args.platformFeeWallet, isSigner: true, isWritable: true },
      { pubkey: LAUNCHLAB_POOL_AUTH, isSigner: false, isWritable: false },
      { pubkey: args.poolState, isSigner: false, isWritable: true },
      { pubkey: args.platformConfig, isSigner: false, isWritable: false },
      { pubkey: args.quoteVault, isSigner: false, isWritable: true },
      { pubkey: args.recipientWsolAta, isSigner: false, isWritable: true },
      { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: DISC_LAUNCHLAB_CLAIM_PLATFORM_FEE,
  })
}

function ixLaunchLabClaimPlatformFeeFromVault(args: {
  platformFeeWallet: PublicKey
  platformConfig: PublicKey
  platformFeeVault: PublicKey
  recipientWsolAta: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: LAUNCHLAB_PROGRAM,
    keys: [
      { pubkey: args.platformFeeWallet, isSigner: true, isWritable: true },
      { pubkey: LAUNCHLAB_PLAT_FEE_AUTH, isSigner: false, isWritable: false },
      { pubkey: args.platformConfig, isSigner: false, isWritable: false },
      { pubkey: args.platformFeeVault, isSigner: false, isWritable: true },
      { pubkey: args.recipientWsolAta, isSigner: false, isWritable: true },
      { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: DISC_LAUNCHLAB_CLAIM_PLATFORM_FEE_VAULT,
  })
}

// ------------------------------------------------------------------- universal v1 simulate / send + OPSEC assertion engine
async function waitFor331LiveSolGuard(
  conn: Connection,
  payer: PublicKey,
  minSol: number,
  timeoutMs = DEFAULT_SOL_WAIT_TIMEOUT_MS,
): Promise<number> {
  const start = Date.now()
  while (true) {
    const bal = (await conn.getBalance(payer, 'confirmed')) / LAMPORTS_PER_SOL
    if (bal >= minSol) return bal
    if (Date.now() - start >= timeoutMs) return bal
    log(`[sol-guard] 331n=${bal.toFixed(4)} SOL < ${minSol.toFixed(3)} SOL — waiting 4s for keeper cycle...`)
    await sleep(4_000)
  }
}

const METEORA_DEGRAD_DENOM = 1_000_000_000_000n

function isqrtBigInt(n: bigint): bigint {
  if (n < 2n) return n
  let x = n
  let y = (x + 1n) >> 1n
  while (y < x) {
    x = y
    y = (x + n / x) >> 1n
  }
  return x
}

function readMintSupplyBuf(buf: Buffer | null | undefined): bigint {
  if (!buf || buf.length < 44) return 0n
  return buf.readBigUInt64LE(36)
}

function calcMeteoraVaultUnlocked(vaultBuf: Buffer, nowSec: bigint): bigint {
  const totalAmount = vaultBuf.readBigUInt64LE(11)
  if (vaultBuf.length < 1227) return totalAmount
  const lastLocked = vaultBuf.readBigUInt64LE(1203)
  const lastReport = vaultBuf.readBigUInt64LE(1211)
  const degradation = vaultBuf.readBigUInt64LE(1219)
  const elapsed = nowSec > lastReport ? nowSec - lastReport : 0n
  const factor = elapsed * degradation
  const locked =
    factor >= METEORA_DEGRAD_DENOM
      ? 0n
      : (lastLocked * (METEORA_DEGRAD_DENOM - factor)) / METEORA_DEGRAD_DENOM
  return totalAmount > locked ? totalAmount - locked : 0n
}

async function estimateMeteoraLockPoolsClaimable(
  conn: Connection,
  pools: ResolvedMeteoraLockPool[],
  solUsd: number,
): Promise<{
  totalStableUsd: number
  totalSolLamports: bigint
  totalGrossSolEquiv: number
  totalUsd: number
}> {
  const keys: PublicKey[] = []
  for (const p of pools) {
    keys.push(
      p.lockEscrow,
      p.lpMint,
      p.aVault,
      p.bVault,
      p.aVaultLp,
      p.bVaultLp,
      p.aVaultLpMint,
      p.bVaultLpMint,
    )
  }
  const infos = await conn.getMultipleAccountsInfo(keys, 'confirmed')
  const nowSec = BigInt(Math.floor(Date.now() / 1000))
  let totalStableUsd = 0
  let totalSolLamports = 0n

  for (let i = 0; i < pools.length; i++) {
    const p = pools[i]!
    const o = i * 8
    const escBuf = infos[o]?.data
    const lpSupply = readMintSupplyBuf(infos[o + 1]?.data)
    const vaBuf = infos[o + 2]?.data
    const vbBuf = infos[o + 3]?.data
    const aVaultLpBal = readSplBalanceBuf(infos[o + 4]?.data)
    const bVaultLpBal = readSplBalanceBuf(infos[o + 5]?.data)
    const vaLpSupply = readMintSupplyBuf(infos[o + 6]?.data)
    const vbLpSupply = readMintSupplyBuf(infos[o + 7]?.data)
    if (!escBuf || escBuf.length < 129 || !vaBuf || !vbBuf || lpSupply === 0n || vaLpSupply === 0n || vbLpSupply === 0n) {
      continue
    }
    const vaUnlocked = calcMeteoraVaultUnlocked(vaBuf, nowSec)
    const vbUnlocked = calcMeteoraVaultUnlocked(vbBuf, nowSec)
    const resA = (aVaultLpBal * vaUnlocked) / vaLpSupply
    const resB = (bVaultLpBal * vbUnlocked) / vbLpSupply
    const escrowLockedLp = escBuf.readBigUInt64LE(105)
    const escrowLpPerTokenQ64 = escBuf.readBigUInt64LE(113) + (escBuf.readBigUInt64LE(121) << 64n)
    const curVpQ64 = (isqrtBigInt(resA * resB) << 64n) / lpSupply
    const claimLp =
      curVpQ64 > escrowLpPerTokenQ64
        ? escrowLockedLp - (escrowLockedLp * escrowLpPerTokenQ64) / curVpQ64
        : 0n
    const claimStableAtoms = (claimLp * resA) / lpSupply
    const claimSolLamports = (claimLp * resB) / lpSupply
    totalStableUsd += Number(claimStableAtoms) / 10 ** p.tokenADecimals
    totalSolLamports += claimSolLamports
  }

  const solUi = Number(totalSolLamports) / LAMPORTS_PER_SOL
  const totalUsd = solUi * solUsd + totalStableUsd
  const totalGrossSolEquiv = solUsd > 0 ? totalUsd / solUsd : solUi
  return { totalStableUsd, totalSolLamports, totalGrossSolEquiv, totalUsd }
}

interface ExecuteV1LaneArgs {
  conn: Connection
  laneId: string
  venue: string
  itemsIncluded: string[]
  manager: Keypair
  extraSigners: Keypair[]
  vaultSignerPubkey: PublicKey | null
  isLeakedSigner: boolean
  instructions: TransactionInstruction[]
  tempAtasMustClose: PublicKey[]
  grossSolExpected: number
  expectedNativeSolLamports?: bigint
  minLaneValueUsd?: number
  solUsd: number
  computeUnitLimit: number
  priorityFeeLamports?: number
  dryRun: boolean
  checkUsdcUsdt?: boolean
}

async function simulateAndMaybeBroadcastV1Lane(args: ExecuteV1LaneArgs): Promise<HarvestLaneResult> {
  const {
    conn,
    laneId,
    venue,
    itemsIncluded,
    manager,
    extraSigners,
    vaultSignerPubkey,
    isLeakedSigner,
    instructions,
    tempAtasMustClose,
    grossSolExpected,
    expectedNativeSolLamports,
    solUsd,
    computeUnitLimit,
    dryRun,
  } = args
  const priorityFeeLamports = args.priorityFeeLamports ?? DEFAULT_V1_PRIO_FEE_LAMPORTS
  const minLaneValueUsd = dryRun
    ? (args.minLaneValueUsd ?? MIN_LANE_VALUE_USD)
    : Math.max(MIN_LANE_VALUE_USD, args.minLaneValueUsd ?? MIN_LANE_VALUE_USD)
  const payerPk = manager.publicKey
  const signerShort = vaultSignerPubkey ? vaultSignerPubkey.toBase58().slice(0, 8) : '331nEBz4'

  if (!dryRun) {
    const solNow = await waitFor331LiveSolGuard(conn, payerPk, MIN_SOL_LIVE_GUARD)
    if (solNow < MIN_SOL_LIVE_GUARD) {
      return buildSkippedLane(
        laneId,
        venue,
        signerShort,
        isLeakedSigner,
        itemsIncluded,
        `331n native SOL ${solNow.toFixed(4)} < live floor ${MIN_SOL_LIVE_GUARD.toFixed(3)} SOL`,
      )
    }
  }

  // Compute & append atomic 1% (100 bps) SOL proceeds split (331n -> Fy61NW...) inside the same v1 tx!
  const estGrossLamports = BigInt(Math.max(0, Math.round(grossSolExpected * LAMPORTS_PER_SOL)))
  const estFeeLamportsPre = BigInt(5_000 * (1 + extraSigners.length) + priorityFeeLamports)
  const estNetForSplitLamports =
    estGrossLamports > estFeeLamportsPre
      ? estGrossLamports - estFeeLamportsPre
      : dryRun && estGrossLamports > 0n
        ? estGrossLamports
        : 0n
  const nativeNetEstLamports =
    expectedNativeSolLamports !== undefined
      ? expectedNativeSolLamports > estFeeLamportsPre
        ? expectedNativeSolLamports - estFeeLamportsPre
        : 0n
      : estNetForSplitLamports
  const maxSplitByGross = estNetForSplitLamports > 0n ? (estNetForSplitLamports * 50n) / 100n : 0n
  const ownSplitLamports = computeProceedsSplitLamports(estNetForSplitLamports, PROCEEDS_SPLIT_BPS)
  const maxSplitByNative =
    nativeNetEstLamports > 0n
      ? (nativeNetEstLamports * 50n) / 100n
      : dryRun
        ? ownSplitLamports
        : 0n
  const maxSplitSendLamports =
    maxSplitByNative < maxSplitByGross ? maxSplitByNative : maxSplitByGross

  const splitPlan = buildAtomicProceedsSplitIx(payerPk, estNetForSplitLamports, {
    source: HARVESTER_PROCEEDS_SOURCE,
    bps: PROCEEDS_SPLIT_BPS,
    includePending: true,
    maxSendLamports: maxSplitSendLamports,
    solUsd: solUsd > 1 ? solUsd : undefined,
  })
  const finalInstructions = splitPlan.ix ? [...instructions, splitPlan.ix] : [...instructions]

  // Assemble deterministic post-sim inspection addresses
  const usdcAta331 = deriveAta(payerPk, USDC_MINT, TOKEN_PROGRAM)
  const usdtAta331 = deriveAta(payerPk, USDT_MINT, TOKEN_PROGRAM)
  const vaultWsolAta = vaultSignerPubkey ? deriveAta(vaultSignerPubkey, WSOL_MINT, TOKEN_PROGRAM) : null

  const inspectList: string[] = [payerPk.toBase58(), PROCEEDS_SPLIT_RECIPIENT_STR]
  const idxFy61 = 1
  const idxVaultSol = vaultSignerPubkey ? inspectList.push(vaultSignerPubkey.toBase58()) - 1 : -1
  const idxVaultWsol = vaultWsolAta ? inspectList.push(vaultWsolAta.toBase58()) - 1 : -1
  const idxUsdc331 = args.checkUsdcUsdt ? inspectList.push(usdcAta331.toBase58()) - 1 : -1
  const idxUsdt331 = args.checkUsdcUsdt ? inspectList.push(usdtAta331.toBase58()) - 1 : -1
  const tempAtaIndices: number[] = []
  for (const ta of tempAtasMustClose) {
    const s = ta.toBase58()
    let idx = inspectList.indexOf(s)
    if (idx < 0) idx = inspectList.push(s) - 1
    tempAtaIndices.push(idx)
  }

  // Bracketed pre-before / simulateTransaction / pre-after race guard (up to 2 attempts if concurrent Keeper wave moves 331n mid-sim!)
  let pre331Sol = 0
  let preFy61Sol = 0
  let preVaultSol = 0
  let preVaultWsol = 0n
  let preUsdc331 = 0n
  let preUsdt331 = 0n
  let bhResp!: { value: { blockhash: string; lastValidBlockHeight: number } }
  let compiled!: ReturnType<typeof buildV1Transaction>
  let wire!: ReturnType<typeof inspectV1TransactionWire>
  let allSigsLocalOk = false
  let txBase64 = ''
  let simVal!: {
    err: unknown
    unitsConsumed?: number
    logs?: string[]
    accounts?: Array<{ lamports: number; data: [string, string] } | null>
  }
  let concurrentBalanceMoved = false

  // Pre-build hard OPSEC check: NEVER allow SystemProgram touches on 89VB5Umv, NEVER fund any vault key,
  // and whitelist SystemProgram.transfer from 331n strictly to PROCEEDS_SPLIT_RECIPIENT!
  for (const ix of finalInstructions) {
    if (!ix.programId.equals(SystemProgram.programId)) continue
    for (const k of ix.keys) {
      if (k.pubkey.equals(LEAKED_OWNER_89VB)) {
        throw new Error(`OPSEC VIOLATION [${laneId}]: SystemProgram ix references leaked 89VB5Umv!`)
      }
    }
    if (ix.data.length >= 4 && ix.data.readUInt32LE(0) === 2) {
      const src = ix.keys[0]?.pubkey
      const dest = ix.keys[1]?.pubkey
      if (vaultSignerPubkey && dest && dest.equals(vaultSignerPubkey)) {
        throw new Error(`OPSEC VIOLATION [${laneId}]: SystemProgram.transfer targets vault key ${signerShort}`)
      }
      if (src && src.equals(payerPk) && (!dest || dest.toBase58() !== PROCEEDS_SPLIT_RECIPIENT_STR)) {
        throw new Error(
          `OPSEC VIOLATION [${laneId}]: SystemProgram.transfer from 331n targets non-whitelisted dest ${dest?.toBase58() ?? 'none'}`,
        )
      }
    }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const [preBeforeResp, bh] = await Promise.all([
      rpcCall<{ value: Array<{ lamports: number; data: [string, string] } | null> }>('getMultipleAccounts', [
        inspectList,
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
      rpcCall<{ value: { blockhash: string; lastValidBlockHeight: number } }>('getLatestBlockhash', [
        { commitment: 'confirmed' },
      ]),
    ])
    bhResp = bh
    pre331Sol = Number(preBeforeResp.value[0]?.lamports ?? 0)
    preFy61Sol = Number(preBeforeResp.value[idxFy61]?.lamports ?? 0)
    preVaultSol = idxVaultSol >= 0 ? Number(preBeforeResp.value[idxVaultSol]?.lamports ?? 0) : 0
    preVaultWsol =
      idxVaultWsol >= 0 ? readSplBalanceB64(preBeforeResp.value[idxVaultWsol]?.data?.[0]) : 0n
    preUsdc331 = idxUsdc331 >= 0 ? readSplBalanceB64(preBeforeResp.value[idxUsdc331]?.data?.[0]) : 0n
    preUsdt331 = idxUsdt331 >= 0 ? readSplBalanceB64(preBeforeResp.value[idxUsdt331]?.data?.[0]) : 0n

    // Compile & sign Solana Transaction v1 (`0x81`, <= 3,950 B safety cap)
    const signers = [manager, ...extraSigners]
    compiled = buildV1Transaction({
      feePayer: payerPk,
      recentBlockhash: bhResp.value.blockhash,
      instructions: finalInstructions,
      config: {
        priorityFeeLamports,
        computeUnitLimit,
        loadedAccountsDataSizeLimit: 67_108_864,
      },
      signers,
    })
    wire = inspectV1TransactionWire(compiled.serializedTx)

    // Local Ed25519 signature verification before even calling RPC!
    allSigsLocalOk = compiled.signatures.length === compiled.numRequiredSignatures
    for (let i = 0; i < compiled.signerPubkeys.length && allSigsLocalOk; i++) {
      const pk = new PublicKey(compiled.signerPubkeys[i]!)
      if (!verifyV1Signature(compiled.messageBytes, compiled.signatures[i]!, pk)) {
        allSigsLocalOk = false
      }
    }

    txBase64 = Buffer.from(compiled.serializedTx).toString('base64')
    const simResp = await rpcCall<{
      value: {
        err: unknown
        unitsConsumed?: number
        logs?: string[]
        accounts?: Array<{ lamports: number; data: [string, string] } | null>
      }
    }>('simulateTransaction', [
      txBase64,
      {
        encoding: 'base64',
        sigVerify: true,
        replaceRecentBlockhash: false,
        commitment: 'confirmed',
        accounts: {
          encoding: 'base64',
          addresses: inspectList,
        },
      },
    ])
    simVal = simResp.value

    // Immediately verify pre-balances did NOT change concurrently during simulation!
    const preAfterResp = await rpcCall<{ value: Array<{ lamports: number; data: [string, string] } | null> }>(
      'getMultipleAccounts',
      [inspectList, { encoding: 'base64', commitment: 'confirmed' }],
    )
    const afterCheck331 = Number(preAfterResp.value[0]?.lamports ?? 0)
    const afterCheckFy61 = Number(preAfterResp.value[idxFy61]?.lamports ?? 0)
    const afterCheckVault = idxVaultSol >= 0 ? Number(preAfterResp.value[idxVaultSol]?.lamports ?? 0) : 0
    const afterCheckVaultWsol =
      idxVaultWsol >= 0 ? readSplBalanceB64(preAfterResp.value[idxVaultWsol]?.data?.[0]) : 0n
    const afterCheckUsdc = idxUsdc331 >= 0 ? readSplBalanceB64(preAfterResp.value[idxUsdc331]?.data?.[0]) : 0n
    const afterCheckUsdt = idxUsdt331 >= 0 ? readSplBalanceB64(preAfterResp.value[idxUsdt331]?.data?.[0]) : 0n

    concurrentBalanceMoved =
      afterCheck331 !== pre331Sol ||
      afterCheckFy61 !== preFy61Sol ||
      afterCheckVault !== preVaultSol ||
      afterCheckVaultWsol !== preVaultWsol ||
      afterCheckUsdc !== preUsdc331 ||
      afterCheckUsdt !== preUsdt331

    if (!concurrentBalanceMoved) break
    if (attempt === 0) {
      log(`[${laneId}] concurrent balance move detected during sim — retrying cleanly...`)
      await sleep(750)
    }
  }
  const postAccs = simVal.accounts ?? []
  const post331Sol = Number(postAccs[0]?.lamports ?? pre331Sol)
  const postFy61Sol = Number(postAccs[idxFy61]?.lamports ?? preFy61Sol)
  const postVaultSol = idxVaultSol >= 0 ? Number(postAccs[idxVaultSol]?.lamports ?? preVaultSol) : 0
  const postVaultWsol =
    idxVaultWsol >= 0 ? readSplBalanceB64(postAccs[idxVaultWsol]?.data?.[0]) : 0n
  const postUsdc331 = idxUsdc331 >= 0 ? readSplBalanceB64(postAccs[idxUsdc331]?.data?.[0]) : preUsdc331
  const postUsdt331 = idxUsdt331 >= 0 ? readSplBalanceB64(postAccs[idxUsdt331]?.data?.[0]) : preUsdt331

  const delta331Lamports = post331Sol - pre331Sol
  const delta331Sol = delta331Lamports / LAMPORTS_PER_SOL
  const deltaFy61Lamports = postFy61Sol - preFy61Sol
  const deltaFy61Sol = deltaFy61Lamports / LAMPORTS_PER_SOL
  const deltaUsdc = Number(postUsdc331 - preUsdc331) / 1e6
  const deltaUsdt = Number(postUsdt331 - preUsdt331) / 1e6
  const netTotalUsd = delta331Sol * solUsd + deltaUsdc + deltaUsdt
  const vaultSolDelta = postVaultSol - preVaultSol
  const vaultWsolDelta = postVaultWsol - preVaultWsol

  const estTxFeeLamports = 5_000 * compiled.numRequiredSignatures + priorityFeeLamports
  const realizedStableSolLamports = BigInt(
    Math.max(0, Math.floor(((Math.max(0, deltaUsdc) + Math.max(0, deltaUsdt)) / solUsd) * LAMPORTS_PER_SOL)),
  )
  const actualRealizedGrossLamports =
    BigInt(Math.max(0, delta331Lamports)) +
    BigInt(Math.max(0, deltaFy61Lamports)) +
    realizedStableSolLamports
  const actualSplitDueLamports = computeProceedsSplitLamports(
    actualRealizedGrossLamports,
    PROCEEDS_SPLIT_BPS,
  )
  const proceedsSplitVerified =
    splitPlan.sendLamports === 0n
      ? deltaFy61Lamports === 0
      : BigInt(deltaFy61Lamports) === splitPlan.sendLamports

  const grossEquivLamports =
    Math.max(0, delta331Lamports + deltaFy61Lamports + estTxFeeLamports) +
    Number(realizedStableSolLamports)
  const gasRoiMultiple = grossEquivLamports / Math.max(1, estTxFeeLamports)

  const tempAtasClosed = tempAtaIndices.every((idx) => {
    const a = postAccs[idx]
    return a === null || a === undefined || a.lamports === 0
  })

  const floorGuard = dryRun ? MIN_SOL_DRY_RUN_GUARD : MIN_SOL_LIVE_GUARD
  const failures: string[] = []
  if (concurrentBalanceMoved) failures.push('CONCURRENT_BALANCE_MOVED during simulation bracket')
  if (wire.version !== 1) failures.push('txVersion !== 1')
  if (compiled.txBytesLength > V1_MAX_TX_BYTES) failures.push(`txBytes ${compiled.txBytesLength} > ${V1_MAX_TX_BYTES}`)
  if (compiled.txBytesLength > HARVESTER_MAX_TX_BYTES) {
    failures.push(`txBytes ${compiled.txBytesLength} > ${HARVESTER_MAX_TX_BYTES}`)
  }
  if (wire.feePayer !== payerPk.toBase58()) failures.push('feePayer !== 331n')
  if (!allSigsLocalOk) failures.push('local Ed25519 signature verification failed')
  if (simVal.err !== null) failures.push(`RPC sigVerify sim failed: ${JSON.stringify(simVal.err)}`)
  if (!postAccs[0] || !postAccs[idxFy61]) failures.push('post-sim 331n or Fy61NW account missing')
  if (vaultSignerPubkey && vaultSolDelta !== 0) {
    failures.push(`vault ${signerShort} native SOL delta !== 0 (${vaultSolDelta})`)
  }
  if (vaultSignerPubkey && vaultWsolDelta !== 0n) {
    failures.push(`vault ${signerShort} WSOL delta !== 0 (${vaultWsolDelta.toString()})`)
  }
  if (!tempAtasClosed) failures.push('temp ATA(s) not closed back to 331n post-tx')
  if (!proceedsSplitVerified) {
    failures.push(
      `Fy61NW split delta mismatch: expected=${splitPlan.sendLamports} actual=${deltaFy61Lamports}`,
    )
  }
  if (
    !dryRun &&
    !splitPlan.deferredBelowMin &&
    actualSplitDueLamports >= splitPlan.minSendLamports &&
    splitPlan.sendLamports === 0n
  ) {
    failures.push(`Fy61NW split missing on profitable live harvest (due=${actualSplitDueLamports})`)
  }
  if (delta331Lamports <= 0 || netTotalUsd < minLaneValueUsd * 0.5) {
    failures.push(`331n not strictly profitable (deltaSol=${delta331Sol.toFixed(6)}, usd=${netTotalUsd.toFixed(4)})`)
  }
  if (post331Sol / LAMPORTS_PER_SOL < floorGuard) {
    failures.push(`331n post-tx ${(post331Sol / LAMPORTS_PER_SOL).toFixed(4)} < ${floorGuard} SOL`)
  }
  if (gasRoiMultiple < MIN_GAS_ROI_MULTIPLE) {
    failures.push(`gasRoi ${gasRoiMultiple.toFixed(1)}x < ${MIN_GAS_ROI_MULTIPLE}x`)
  }

  const assertions: OpsecLaneAssertions = {
    txVersionIs1: wire.version === 1,
    within4KbLimit: compiled.txBytesLength <= V1_MAX_TX_BYTES,
    within3950Limit: compiled.txBytesLength <= HARVESTER_MAX_TX_BYTES,
    feePayerIs331: wire.feePayer === payerPk.toBase58(),
    allSignaturesVerifiedLocally: allSigsLocalOk,
    sigVerifyOnChain: simVal.err === null,
    vaultSignerSolDeltaZero: !vaultSignerPubkey || vaultSolDelta === 0,
    vaultSignerWsolDeltaZero: !vaultSignerPubkey || vaultWsolDelta === 0n,
    tempAtasClosed,
    proceedsSplitVerified,
    recipient331StrictlyProfitable: delta331Lamports > 0 && netTotalUsd >= minLaneValueUsd * 0.5,
    recipient331AboveFloor: post331Sol / LAMPORTS_PER_SOL >= floorGuard,
    gasRoiMeetsFloor: gasRoiMultiple >= MIN_GAS_ROI_MULTIPLE,
    allPassed: failures.length === 0,
    failures,
  }

  const cu = Number(simVal.unitsConsumed ?? 0)
  if (!assertions.allPassed) {
    log(`[${laneId}] SIM/OPSEC FAILED: ${failures.join('; ')}`)
    for (const l of (simVal.logs ?? []).slice(-10)) log(`  | ${l}`)
    return {
      laneId,
      venue,
      signerShort,
      isLeakedSigner,
      status: 'failed',
      reason: failures.join('; '),
      itemsIncluded,
      txVersion: 1,
      txBytes: compiled.txBytesLength,
      cu,
      estTxFeeLamports,
      gasRoiMultiple: round(gasRoiMultiple, 1),
      grossSolExpected: round(grossSolExpected, 6),
      net331SolDelta: round(delta331Sol, 6),
      net331UsdcDelta: round(deltaUsdc, 6),
      net331UsdtDelta: round(deltaUsdt, 6),
      netTotalUsd: round(netTotalUsd, 4),
      proceedsSplitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
      proceedsSplitBps: PROCEEDS_SPLIT_BPS,
      proceedsSplitPlannedLamports: Number(splitPlan.sendLamports),
      proceedsSplitActualLamports: deltaFy61Lamports,
      proceedsSplitSol: round(deltaFy61Sol, 9),
      vaultSignerSolDeltaLamports: vaultSolDelta,
      vaultSignerWsolDeltaAtoms: vaultWsolDelta.toString(),
      assertions,
      sig: null,
    }
  }

  log(
    `[${laneId}] v1 SIM OK (sigVerify=true, ${dryRun ? 'DRY-RUN' : 'BROADCASTING'}) ` +
      `bytes=${compiled.txBytesLength} cu=${cu} 331n=+${delta331Sol.toFixed(6)} SOL` +
      `${deltaUsdc > 0 ? ` +${deltaUsdc.toFixed(4)} USDC` : ''}` +
      `${deltaUsdt > 0 ? ` +${deltaUsdt.toFixed(4)} USDT` : ''} ` +
      `(+$${netTotalUsd.toFixed(2)}, ${gasRoiMultiple.toFixed(0)}x ROI) ` +
      `split=+${deltaFy61Sol.toFixed(6)} SOL (${deltaFy61Lamports} lam -> Fy61NW) ` +
      `vaultDelta=${vaultSolDelta}/${vaultWsolDelta}`,
  )

  if (dryRun) {
    return {
      laneId,
      venue,
      signerShort,
      isLeakedSigner,
      status: 'simulated_pass',
      reason: `v1 SIM OK (sigVerify=true): +${delta331Sol.toFixed(6)} SOL${deltaUsdc > 0 ? ` +${deltaUsdc.toFixed(4)} USDC` : ''}${deltaUsdt > 0 ? ` +${deltaUsdt.toFixed(4)} USDT` : ''}, split=+${deltaFy61Sol.toFixed(6)} SOL -> Fy61NW, vaultDelta=0`,
      itemsIncluded,
      txVersion: 1,
      txBytes: compiled.txBytesLength,
      cu,
      estTxFeeLamports,
      gasRoiMultiple: round(gasRoiMultiple, 1),
      grossSolExpected: round(grossSolExpected, 6),
      net331SolDelta: round(delta331Sol, 6),
      net331UsdcDelta: round(deltaUsdc, 6),
      net331UsdtDelta: round(deltaUsdt, 6),
      netTotalUsd: round(netTotalUsd, 4),
      proceedsSplitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
      proceedsSplitBps: PROCEEDS_SPLIT_BPS,
      proceedsSplitPlannedLamports: Number(splitPlan.sendLamports),
      proceedsSplitActualLamports: deltaFy61Lamports,
      proceedsSplitSol: round(deltaFy61Sol, 9),
      vaultSignerSolDeltaLamports: vaultSolDelta,
      vaultSignerWsolDeltaAtoms: vaultWsolDelta.toString(),
      assertions,
      sig: null,
    }
  }

  // LIVE BROADCAST of bit-exact simulated Solana Transaction v1
  const sig = await rpcCall<string>('sendTransaction', [
    txBase64,
    { encoding: 'base64', skipPreflight: true, maxRetries: 0 },
  ])
  log(`[${laneId}] SENT v1 tx ${sig}`)
  const conf = await confirmByPolling(
    conn,
    sig,
    bhResp.value.lastValidBlockHeight,
    90_000,
    Buffer.from(compiled.serializedTx),
  )
  if (conf.err) {
    const errMsg = `TX FAILED (${sig}): ${JSON.stringify(conf.err)}`
    log(`[${laneId}] ${errMsg}`)
    return {
      laneId,
      venue,
      signerShort,
      isLeakedSigner,
      status: 'failed',
      reason: errMsg,
      itemsIncluded,
      txVersion: 1,
      txBytes: compiled.txBytesLength,
      cu,
      estTxFeeLamports,
      gasRoiMultiple: round(gasRoiMultiple, 1),
      grossSolExpected: round(grossSolExpected, 6),
      net331SolDelta: 0,
      net331UsdcDelta: 0,
      net331UsdtDelta: 0,
      netTotalUsd: 0,
      proceedsSplitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
      proceedsSplitBps: PROCEEDS_SPLIT_BPS,
      proceedsSplitPlannedLamports: Number(splitPlan.sendLamports),
      proceedsSplitActualLamports: 0,
      proceedsSplitSol: 0,
      vaultSignerSolDeltaLamports: 0,
      vaultSignerWsolDeltaAtoms: '0',
      assertions,
      sig,
    }
  }

  // Record confirmed atomic 1% SOL proceeds split ledger (STRICT: live confirmed only!)
  try {
    recordAtomicProceedsSplit({
      source: HARVESTER_PROCEEDS_SOURCE,
      grossLamports: actualRealizedGrossLamports,
      splitLamports: actualSplitDueLamports,
      sentLamports: BigInt(Math.max(0, deltaFy61Lamports)),
      bps: PROCEEDS_SPLIT_BPS,
      signature: sig,
      label: `harvester:${laneId}`,
      idempotencyKey: `harvester:${sig}`,
      dryRun,
    })
  } catch (splitErr) {
    log(`[${laneId}] [warn] recordAtomicProceedsSplit failed: ${splitErr instanceof Error ? splitErr.message : String(splitErr)}`)
  }

  log(
    `[${laneId}] CONFIRMED ${sig} (+$${netTotalUsd.toFixed(2)} -> 331n | split=${deltaFy61Sol.toFixed(6)} SOL -> Fy61NW)`,
  )
  return {
    laneId,
    venue,
    signerShort,
    isLeakedSigner,
    status: 'confirmed_live',
    reason: `CONFIRMED ${sig}: +${delta331Sol.toFixed(6)} SOL${deltaUsdc > 0 ? ` +${deltaUsdc.toFixed(4)} USDC` : ''}${deltaUsdt > 0 ? ` +${deltaUsdt.toFixed(4)} USDT` : ''} | split=${deltaFy61Sol.toFixed(6)} SOL -> Fy61NW`,
    itemsIncluded,
    txVersion: 1,
    txBytes: compiled.txBytesLength,
    cu,
    estTxFeeLamports,
    gasRoiMultiple: round(gasRoiMultiple, 1),
    grossSolExpected: round(grossSolExpected, 6),
    net331SolDelta: round(delta331Sol, 6),
    net331UsdcDelta: round(deltaUsdc, 6),
    net331UsdtDelta: round(deltaUsdt, 6),
    netTotalUsd: round(netTotalUsd, 4),
    proceedsSplitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
    proceedsSplitBps: PROCEEDS_SPLIT_BPS,
    proceedsSplitPlannedLamports: Number(splitPlan.sendLamports),
    proceedsSplitActualLamports: deltaFy61Lamports,
    proceedsSplitSol: round(deltaFy61Sol, 9),
    vaultSignerSolDeltaLamports: vaultSolDelta,
    vaultSignerWsolDeltaAtoms: vaultWsolDelta.toString(),
    assertions,
    sig,
  }
}

function buildSkippedLane(
  laneId: string,
  venue: string,
  signerShort: string,
  isLeakedSigner: boolean,
  itemsIncluded: string[],
  reason: string,
): HarvestLaneResult {
  return {
    laneId,
    venue,
    signerShort,
    isLeakedSigner,
    status: 'skipped',
    reason,
    itemsIncluded,
    txVersion: 1,
    txBytes: 0,
    cu: 0,
    estTxFeeLamports: 0,
    gasRoiMultiple: 0,
    grossSolExpected: 0,
    net331SolDelta: 0,
    net331UsdcDelta: 0,
    net331UsdtDelta: 0,
    netTotalUsd: 0,
    proceedsSplitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
    proceedsSplitBps: PROCEEDS_SPLIT_BPS,
    proceedsSplitPlannedLamports: 0,
    proceedsSplitActualLamports: 0,
    proceedsSplitSol: 0,
    vaultSignerSolDeltaLamports: 0,
    vaultSignerWsolDeltaAtoms: '0',
    assertions: {
      txVersionIs1: true,
      within4KbLimit: true,
      within3950Limit: true,
      feePayerIs331: true,
      allSignaturesVerifiedLocally: true,
      sigVerifyOnChain: true,
      vaultSignerSolDeltaZero: true,
      vaultSignerWsolDeltaZero: true,
      tempAtasClosed: true,
      proceedsSplitVerified: true,
      recipient331StrictlyProfitable: false,
      recipient331AboveFloor: true,
      gasRoiMeetsFloor: false,
      allPassed: false,
      failures: [reason],
    },
    sig: null,
  }
}

// ------------------------------------------------------------------- on-chain OPSEC hijack detector
interface SignerOpsecStatus {
  isHijackedNonce: boolean
  nonceAuthority: string | null
  wsolAtaExists: boolean
  wsolAtaTokenOwner: string | null
  isWsolAtaReowned: boolean
}

async function inspectSignerOpsec(conn: Connection, signer: PublicKey): Promise<SignerOpsecStatus> {
  const wsolAta = deriveAta(signer, WSOL_MINT, TOKEN_PROGRAM)
  const [sysAcc, ataAcc] = await conn.getMultipleAccountsInfo([signer, wsolAta], 'confirmed')

  let isHijackedNonce = false
  let nonceAuthority: string | null = null
  if (sysAcc && sysAcc.owner.equals(SystemProgram.programId) && sysAcc.data.length === 80) {
    nonceAuthority = new PublicKey(sysAcc.data.subarray(8, 40)).toBase58()
    isHijackedNonce = nonceAuthority !== signer.toBase58()
  }

  let wsolAtaTokenOwner: string | null = null
  let isWsolAtaReowned = false
  if (ataAcc && ataAcc.data.length >= 64) {
    wsolAtaTokenOwner = new PublicKey(ataAcc.data.subarray(32, 64)).toBase58()
    isWsolAtaReowned = wsolAtaTokenOwner !== signer.toBase58()
  }

  return {
    isHijackedNonce,
    nonceAuthority,
    wsolAtaExists: Boolean(ataAcc),
    wsolAtaTokenOwner,
    isWsolAtaReowned,
  }
}

// ------------------------------------------------------------------- on-chain live balance discovery for each lane
async function buildSharingBundleInstructions(args: {
  conn: Connection
  targets: SharingTargetSpec[]
  shareholder: PublicKey
  recipient331: PublicKey
  rentMin0: number
}): Promise<{ ixs: TransactionInstruction[]; expectedLamports: bigint; included: string[] }> {
  const { conn, targets, shareholder, recipient331, rentMin0 } = args
  const addrs: PublicKey[] = []
  for (const t of targets) {
    const sc = new PublicKey(t.sharingConfig)
    const mint = new PublicKey(t.mint)
    const bc = derivePumpBondingCurve(mint)
    const pumpVault = derivePumpCreatorVault(sc)
    const pswapAuth = derivePswapCreatorVaultAuth(sc)
    const pswapAta = deriveAta(pswapAuth, WSOL_MINT, TOKEN_PROGRAM)
    addrs.push(bc, pumpVault, pswapAta)
  }
  const infos = await conn.getMultipleAccountsInfo(addrs, 'confirmed')

  const ixs: TransactionInstruction[] = []
  let totalExpected = 0n
  const included: string[] = []

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i]!
    const sc = new PublicKey(t.sharingConfig)
    const mint = new PublicKey(t.mint)
    const bcInfo = infos[i * 3]
    const pumpInfo = infos[i * 3 + 1]
    const pswapInfo = infos[i * 3 + 2]

    // Unswept bonding-curve creator_fee lives at offset 125 (u64le) in updated Pump.fun BondingCurve state
    const unsweptBcFee =
      bcInfo && bcInfo.data.length >= 133 && bcInfo.data[48] === 0
        ? bcInfo.data.readBigUInt64LE(125)
        : 0n
    const pumpClaimable = BigInt(Math.max(0, (pumpInfo?.lamports ?? 0) - rentMin0))
    const pswapWsol = readSplBalanceBuf(pswapInfo?.data)
    const itemTotal = unsweptBcFee + pumpClaimable + pswapWsol
    if (itemTotal < 100_000n) continue // skip dust < 0.0001 SOL

    if (unsweptBcFee > 0n) {
      ixs.push(ixPumpSweepCreatorFee({ payer: recipient331, mint, sharingConfig: sc }))
    }
    if (pswapWsol > 0n) {
      ixs.push(ixPswapTransferCreatorFeesToPump(sc))
    }
    ixs.push(
      ixPumpDistributeCreatorFees({
        mint,
        sharingConfig: sc,
        shareholders: [shareholder],
      }),
    )
    totalExpected += itemTotal
    included.push(`${t.symbol}(${(Number(itemTotal) / 1e9).toFixed(6)} SOL)`)
  }

  if (totalExpected > 0n && !shareholder.equals(recipient331)) {
    ixs.push(
      SystemProgram.transfer({
        fromPubkey: shareholder,
        toPubkey: recipient331,
        lamports: totalExpected,
      }),
    )
  }

  return { ixs, expectedLamports: totalExpected, included }
}

// ------------------------------------------------------------------- main orchestrator
export function parseHarvesterCli(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): { dryRun: boolean; laneFilter: Set<string> | null; minLaneValueUsd: number } {
  const hasExecute = argv.includes('--execute')
  const flagDry = argv.includes('--dry-run')
  const envDry = env.DRY_RUN === '1' || env.DRY_RUN === 'true'
  // DRY_RUN=1 and --dry-run ALWAYS override --execute
  const dryRun = envDry || flagDry || !hasExecute

  let laneFilter: Set<string> | null = null
  let minLaneValueUsd = MIN_LANE_VALUE_USD
  for (const a of argv) {
    if (a.startsWith('--lanes=')) {
      const vals = a
        .slice('--lanes='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      if (vals.length > 0) laneFilter = new Set(vals)
    } else if (a.startsWith('--min-usd=')) {
      const parsed = Number(a.slice('--min-usd='.length))
      if (Number.isFinite(parsed) && parsed >= 0) {
        // Never allow weakening below MIN_LANE_VALUE_USD in live mode!
        minLaneValueUsd = dryRun ? parsed : Math.max(MIN_LANE_VALUE_USD, parsed)
      }
    }
  }
  return { dryRun, laneFilter, minLaneValueUsd }
}

export async function runEmpireFeeHarvesterV1(opts: {
  dryRun?: boolean
  laneFilter?: Set<string> | null
  minLaneValueUsd?: number
} = {}): Promise<EmpireHarvesterReport> {
  const dryRun = opts.dryRun ?? true
  const laneFilter = opts.laneFilter ?? null
  const minLaneValueUsd = dryRun
    ? (opts.minLaneValueUsd ?? MIN_LANE_VALUE_USD)
    : Math.max(MIN_LANE_VALUE_USD, opts.minLaneValueUsd ?? MIN_LANE_VALUE_USD)
  const conn = createConnection()
  const manager = loadManagerKeypair()
  if (!manager.publicKey.equals(SAFE_RECIPIENT_331)) {
    throw new Error('MANAGER_KEYPAIR does not match expected 331nEBz4...')
  }
  const vaultResolver = new InMemoryVaultResolver(manager)
  const solUsd = loadSolUsdFromScan()
  const [slot, rentMin0, rentMin165] = await Promise.all([
    conn.getSlot('confirmed'),
    conn.getMinimumBalanceForRentExemption(0, 'confirmed'),
    conn.getMinimumBalanceForRentExemption(165, 'confirmed'),
  ])

  const payerPk = manager.publicKey
  const wsolAta331 = deriveAta(payerPk, WSOL_MINT, TOKEN_PROGRAM)
  const wsol331Acc = await conn.getAccountInfo(wsolAta331, 'confirmed')
  const wsol331PreExists = Boolean(wsol331Acc)
  const wantLane = (id: string) => !laneFilter || laneFilter.has(id)

  const results: HarvestLaneResult[] = []

  // =========================================================================
  // LANE 1: Pump Fee Sharing — D3e5jvhg bundle (7pG1dv + 9CvF3E + 4KeDk4)
  // =========================================================================
  if (wantLane('lane1-pump-sharing-D3e5jvhg')) {
    const shPk = new PublicKey('D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE')
    const shKp = vaultResolver.resolve(shPk.toBase58())
    if (!shKp) {
      results.push(
        buildSkippedLane(
          'lane1-pump-sharing-D3e5jvhg',
          'pump_sharing',
          'D3e5jvhg',
          false,
          [],
          'Signer key not available in local vault',
        ),
      )
    } else {
      const built = await buildSharingBundleInstructions({
        conn,
        targets: OWNED_SHARING_TARGETS.filter((t) => t.shareholder === shPk.toBase58()),
        shareholder: shPk,
        recipient331: payerPk,
        rentMin0,
      })
      const grossSol = Number(built.expectedLamports) / LAMPORTS_PER_SOL
      if (grossSol * solUsd < minLaneValueUsd) {
        results.push(
          buildSkippedLane(
            'lane1-pump-sharing-D3e5jvhg',
            'pump_sharing',
            'D3e5jvhg',
            false,
            built.included,
            `Unclaimed $${(grossSol * solUsd).toFixed(4)} < min $${minLaneValueUsd.toFixed(2)}`,
          ),
        )
      } else {
        results.push(
          await simulateAndMaybeBroadcastV1Lane({
            conn,
            laneId: 'lane1-pump-sharing-D3e5jvhg',
            venue: 'pump_sharing',
            itemsIncluded: built.included,
            manager,
            extraSigners: [shKp],
            vaultSignerPubkey: shPk,
            isLeakedSigner: false,
            instructions: built.ixs,
            tempAtasMustClose: [],
            grossSolExpected: grossSol,
            minLaneValueUsd,
            solUsd,
            computeUnitLimit: 260_000,
            dryRun,
          }),
        )
      }
    }
  }

  // =========================================================================
  // LANE 2: Pump Fee Sharing — 58AgxZtx (TOKEN / EVULoN)
  // =========================================================================
  if (wantLane('lane2-pump-sharing-58AgxZtx')) {
    const shPk = new PublicKey('58AgxZtxYkAzgcGktVyajR7zYi9k4kJmaG94XvwpSasK')
    const shKp = vaultResolver.resolve(shPk.toBase58())
    if (!shKp) {
      results.push(
        buildSkippedLane(
          'lane2-pump-sharing-58AgxZtx',
          'pump_sharing',
          '58AgxZtx',
          false,
          [],
          'Signer key not available in local vault',
        ),
      )
    } else {
      const built = await buildSharingBundleInstructions({
        conn,
        targets: OWNED_SHARING_TARGETS.filter((t) => t.shareholder === shPk.toBase58()),
        shareholder: shPk,
        recipient331: payerPk,
        rentMin0,
      })
      const grossSol = Number(built.expectedLamports) / LAMPORTS_PER_SOL
      if (grossSol * solUsd < minLaneValueUsd) {
        results.push(
          buildSkippedLane(
            'lane2-pump-sharing-58AgxZtx',
            'pump_sharing',
            '58AgxZtx',
            false,
            built.included,
            `Unclaimed $${(grossSol * solUsd).toFixed(4)} < min $${minLaneValueUsd.toFixed(2)}`,
          ),
        )
      } else {
        results.push(
          await simulateAndMaybeBroadcastV1Lane({
            conn,
            laneId: 'lane2-pump-sharing-58AgxZtx',
            venue: 'pump_sharing',
            itemsIncluded: built.included,
            manager,
            extraSigners: [shKp],
            vaultSignerPubkey: shPk,
            isLeakedSigner: false,
            instructions: built.ixs,
            tempAtasMustClose: [],
            grossSolExpected: grossSol,
            minLaneValueUsd,
            solUsd,
            computeUnitLimit: 150_000,
            dryRun,
          }),
        )
      }
    }
  }

  // =========================================================================
  // LANE 3: Direct 331n ONLY (Et3Ur6 Pump Sharing + 331n PumpSwap Creator WSOL)
  // =========================================================================
  if (wantLane('lane3-pump-direct-331n')) {
    const built = await buildSharingBundleInstructions({
      conn,
      targets: OWNED_SHARING_TARGETS.filter((t) => t.shareholder === payerPk.toBase58()),
      shareholder: payerPk,
      recipient331: payerPk,
      rentMin0,
    })
    const pswapAuth331 = derivePswapCreatorVaultAuth(payerPk)
    const pswapVaultAta331 = deriveAta(pswapAuth331, WSOL_MINT, TOKEN_PROGRAM)
    const pswap331Info = await conn.getAccountInfo(pswapVaultAta331, 'confirmed')
    const pswap331Wsol = readSplBalanceBuf(pswap331Info?.data)

    const ixs = [...built.ixs]
    const included = [...built.included]
    let totalLamports = built.expectedLamports
    const tempAtas: PublicKey[] = []

    if (pswap331Wsol >= 100_000n) {
      if (!wsol331PreExists) {
        ixs.push(createAssociatedTokenAccountIdempotentInstruction(payerPk, wsolAta331, payerPk, WSOL_MINT, TOKEN_PROGRAM, ATA_PROGRAM))
      }
      ixs.push(
        ixPswapCollectCoinCreatorFee({
          coinCreator: payerPk,
          coinCreatorWsolAta: wsolAta331,
        }),
      )
      if (!wsol331PreExists) {
        ixs.push(createCloseAccountInstruction(wsolAta331, payerPk, payerPk, [], TOKEN_PROGRAM))
        tempAtas.push(wsolAta331)
      }
      totalLamports += pswap331Wsol
      included.push(`331n-pswap(${(Number(pswap331Wsol) / 1e9).toFixed(6)} SOL)`)
    }

    const grossSol = Number(totalLamports) / LAMPORTS_PER_SOL
    if (grossSol * solUsd < minLaneValueUsd) {
      results.push(
        buildSkippedLane(
          'lane3-pump-direct-331n',
          'pump_direct_331',
          '331nEBz4',
          false,
          included,
          `Unclaimed $${(grossSol * solUsd).toFixed(4)} < min $${minLaneValueUsd.toFixed(2)}`,
        ),
      )
    } else {
      results.push(
        await simulateAndMaybeBroadcastV1Lane({
          conn,
          laneId: 'lane3-pump-direct-331n',
          venue: 'pump_direct_331',
          itemsIncluded: included,
          manager,
          extraSigners: [],
          vaultSignerPubkey: null,
          isLeakedSigner: false,
          instructions: ixs,
          tempAtasMustClose: tempAtas,
          grossSolExpected: grossSol,
          minLaneValueUsd,
          solUsd,
          computeUnitLimit: 220_000,
          dryRun,
        }),
      )
    }
  }

  // =========================================================================
  // LANE 4: Direct PumpSwap Creator — HJRraDa7 (LIQENG)
  // =========================================================================
  if (wantLane('lane4-pswap-HJRraDa7')) {
    const hjrPk = new PublicKey(DIRECT_CREATOR_WALLETS.hjrLiqeng)
    const hjrKp = vaultResolver.resolve(hjrPk.toBase58())
    if (!hjrKp) {
      results.push(
        buildSkippedLane('lane4-pswap-HJRraDa7', 'pumpswap_creator', 'HJRraDa7', false, [], 'Signer key missing'),
      )
    } else {
      const pswapAuth = derivePswapCreatorVaultAuth(hjrPk)
      const pswapVaultAta = deriveAta(pswapAuth, WSOL_MINT, TOKEN_PROGRAM)
      const hjrWsolAta = deriveAta(hjrPk, WSOL_MINT, TOKEN_PROGRAM)
      const [vaultInfo, hjrWsolInfo] = await conn.getMultipleAccountsInfo([pswapVaultAta, hjrWsolAta], 'confirmed')
      const claimWsol = readSplBalanceBuf(vaultInfo?.data)
      const grossSol = Number(claimWsol) / LAMPORTS_PER_SOL
      if (grossSol * solUsd < minLaneValueUsd) {
        results.push(
          buildSkippedLane(
            'lane4-pswap-HJRraDa7',
            'pumpswap_creator',
            'HJRraDa7',
            false,
            [`HJR-pswap(${grossSol.toFixed(6)} SOL)`],
            `Unclaimed $${(grossSol * solUsd).toFixed(4)} < min $${minLaneValueUsd.toFixed(2)}`,
          ),
        )
      } else {
        const ixs: TransactionInstruction[] = []
        const tempAtas: PublicKey[] = []
        if (!hjrWsolInfo) {
          // Open temp WSOL ATA paid by 331n -> collect -> close straight into 331n (0 rent stranded, 0 balance on HJR!)
          ixs.push(
            createAssociatedTokenAccountIdempotentInstruction(payerPk, hjrWsolAta, hjrPk, WSOL_MINT, TOKEN_PROGRAM, ATA_PROGRAM),
            ixPswapCollectCoinCreatorFee({ coinCreator: hjrPk, coinCreatorWsolAta: hjrWsolAta }),
            createCloseAccountInstruction(hjrWsolAta, payerPk, hjrPk, [], TOKEN_PROGRAM),
          )
          tempAtas.push(hjrWsolAta)
        } else {
          // Pre-existing WSOL ATA: transfer ONLY exact claimed WSOL -> 331n WSOL ATA -> unwrap
          if (!wsol331PreExists) {
            ixs.push(createAssociatedTokenAccountIdempotentInstruction(payerPk, wsolAta331, payerPk, WSOL_MINT, TOKEN_PROGRAM, ATA_PROGRAM))
            tempAtas.push(wsolAta331)
          }
          ixs.push(
            ixPswapCollectCoinCreatorFee({ coinCreator: hjrPk, coinCreatorWsolAta: hjrWsolAta }),
            createTransferCheckedInstruction(hjrWsolAta, WSOL_MINT, wsolAta331, hjrPk, claimWsol, 9, [], TOKEN_PROGRAM),
          )
          if (!wsol331PreExists) {
            ixs.push(createCloseAccountInstruction(wsolAta331, payerPk, payerPk, [], TOKEN_PROGRAM))
          }
        }
        results.push(
          await simulateAndMaybeBroadcastV1Lane({
            conn,
            laneId: 'lane4-pswap-HJRraDa7',
            venue: 'pumpswap_creator',
            itemsIncluded: [`HJRraDa7-pswap(${grossSol.toFixed(6)} SOL)`],
            manager,
            extraSigners: [hjrKp],
            vaultSignerPubkey: hjrPk,
            isLeakedSigner: false,
            instructions: ixs,
            tempAtasMustClose: tempAtas,
            grossSolExpected: grossSol,
            minLaneValueUsd,
            solUsd,
            computeUnitLimit: 120_000,
            dryRun,
          }),
        )
      }
    }
  }

  // =========================================================================
  // LANE 5: Direct Pump.fun + PumpSwap Creator — WzMaL78s (BUCKINGHAM)
  // =========================================================================
  if (wantLane('lane5-pump-pswap-WzMaL78s')) {
    const wzPk = new PublicKey(DIRECT_CREATOR_WALLETS.wzBuckingham)
    const wzKp = vaultResolver.resolve(wzPk.toBase58())
    if (!wzKp) {
      results.push(
        buildSkippedLane('lane5-pump-pswap-WzMaL78s', 'pump_and_pswap_creator', 'WzMaL78s', false, [], 'Signer key missing'),
      )
    } else {
      const pumpVault = derivePumpCreatorVault(wzPk)
      const pswapAuth = derivePswapCreatorVaultAuth(wzPk)
      const pswapVaultAta = deriveAta(pswapAuth, WSOL_MINT, TOKEN_PROGRAM)
      const wzWsolAta = deriveAta(wzPk, WSOL_MINT, TOKEN_PROGRAM)
      const [pumpInfo, pswapInfo, wzOpsec] = await Promise.all([
        conn.getAccountInfo(pumpVault, 'confirmed'),
        conn.getAccountInfo(pswapVaultAta, 'confirmed'),
        inspectSignerOpsec(conn, wzPk),
      ])
      const pumpClaim = !wzOpsec.isHijackedNonce
        ? BigInt(Math.max(0, (pumpInfo?.lamports ?? 0) - rentMin0))
        : 0n
      const pswapClaim = readSplBalanceBuf(pswapInfo?.data)
      const totalLamports = pumpClaim + pswapClaim
      const grossSol = Number(totalLamports) / LAMPORTS_PER_SOL
      const included: string[] = []
      if (pumpClaim >= 100_000n) included.push(`WzMaL-pump(${(Number(pumpClaim) / 1e9).toFixed(6)} SOL)`)
      if (pswapClaim >= 100_000n) included.push(`WzMaL-pswap(${(Number(pswapClaim) / 1e9).toFixed(6)} SOL)`)

      if (grossSol * solUsd < minLaneValueUsd) {
        results.push(
          buildSkippedLane(
            'lane5-pump-pswap-WzMaL78s',
            'pump_and_pswap_creator',
            'WzMaL78s',
            false,
            included,
            `Unclaimed $${(grossSol * solUsd).toFixed(4)} < min $${minLaneValueUsd.toFixed(2)}`,
          ),
        )
      } else {
        const ixs: TransactionInstruction[] = []
        const tempAtas: PublicKey[] = []
        if (pumpClaim >= 100_000n) {
          ixs.push(
            ixPumpCollectCreatorFee(wzPk),
            SystemProgram.transfer({
              fromPubkey: wzPk,
              toPubkey: payerPk,
              lamports: pumpClaim,
            }),
          )
        }
        if (pswapClaim >= 100_000n) {
          if (!wzOpsec.wsolAtaExists) {
            ixs.push(
              createAssociatedTokenAccountIdempotentInstruction(payerPk, wzWsolAta, wzPk, WSOL_MINT, TOKEN_PROGRAM, ATA_PROGRAM),
              ixPswapCollectCoinCreatorFee({ coinCreator: wzPk, coinCreatorWsolAta: wzWsolAta }),
              createCloseAccountInstruction(wzWsolAta, payerPk, wzPk, [], TOKEN_PROGRAM),
            )
            tempAtas.push(wzWsolAta)
          } else if (wzOpsec.isWsolAtaReowned) {
            // Canonical WSOL ATA has a different tokenOwner -> bypass safely via ephemeral createAccountWithSeed WSOL account!
            // Paid by 331n, owned by WzMaL for 1 instruction, immediately closed back to 331n (0 rent stranded, 0 balance left)!
            const ephemSeed = 'pswap_wsol_v1'
            const ephemWsol = await PublicKey.createWithSeed(wzPk, ephemSeed, TOKEN_PROGRAM)
            ixs.push(
              SystemProgram.createAccountWithSeed({
                fromPubkey: payerPk,
                basePubkey: wzPk,
                seed: ephemSeed,
                newAccountPubkey: ephemWsol,
                lamports: rentMin165,
                space: 165,
                programId: TOKEN_PROGRAM,
              }),
              createInitializeAccount3Instruction(ephemWsol, WSOL_MINT, wzPk, TOKEN_PROGRAM),
              ixPswapCollectCoinCreatorFee({ coinCreator: wzPk, coinCreatorWsolAta: ephemWsol }),
              createCloseAccountInstruction(ephemWsol, payerPk, wzPk, [], TOKEN_PROGRAM),
            )
            tempAtas.push(ephemWsol)
          } else {
            // Preserve pre-existing WzMaL WSOL balance untouched (delta === 0!)
            if (!wsol331PreExists) {
              ixs.push(createAssociatedTokenAccountIdempotentInstruction(payerPk, wsolAta331, payerPk, WSOL_MINT, TOKEN_PROGRAM, ATA_PROGRAM))
              tempAtas.push(wsolAta331)
            }
            ixs.push(
              ixPswapCollectCoinCreatorFee({ coinCreator: wzPk, coinCreatorWsolAta: wzWsolAta }),
              createTransferCheckedInstruction(wzWsolAta, WSOL_MINT, wsolAta331, wzPk, pswapClaim, 9, [], TOKEN_PROGRAM),
            )
            if (!wsol331PreExists) {
              ixs.push(createCloseAccountInstruction(wsolAta331, payerPk, payerPk, [], TOKEN_PROGRAM))
            }
          }
        }
        results.push(
          await simulateAndMaybeBroadcastV1Lane({
            conn,
            laneId: 'lane5-pump-pswap-WzMaL78s',
            venue: 'pump_and_pswap_creator',
            itemsIncluded: included,
            manager,
            extraSigners: [wzKp],
            vaultSignerPubkey: wzPk,
            isLeakedSigner: false,
            instructions: ixs,
            tempAtasMustClose: tempAtas,
            grossSolExpected: grossSol,
            minLaneValueUsd,
            solUsd,
            computeUnitLimit: 180_000,
            dryRun,
          }),
        )
      }
    }
  }

  // =========================================================================
  // LANE 6: Adversarial-Safe 89VB5Umv Check (3Ffw6K Pump Sharing + LaunchLab BiX4iSdH & AgeDM6TJ)
  // Live OPSEC hijack guard: blocks any native-SOL claim into hijacked nonce account or WSOL claim into re-owned ATA!
  // =========================================================================
  const dynamicOpsecSkips: AuditedSkipEntry[] = []
  if (wantLane('lane6-89VB5Umv-pump-launchlab-v1')) {
    const kp89 = vaultResolver.resolve(LEAKED_OWNER_89VB.toBase58())
    const opsec89 = await inspectSignerOpsec(conn, LEAKED_OWNER_89VB)
    if (!kp89) {
      results.push(
        buildSkippedLane(
          'lane6-89VB5Umv-pump-launchlab-v1',
          'pump_sharing_plus_launchlab',
          '89VB5Umv',
          true,
          [],
          '89VB5Umv signer not available in local vault',
        ),
      )
    } else {
      const ixs: TransactionInstruction[] = []
      const included: string[] = []
      let expectedLamports = 0n

      if (opsec89.isHijackedNonce) {
        dynamicOpsecSkips.push({
          venue: 'pump_sharing',
          target: '3Ffw6K (4kmPD87W, 0.0108 SOL -> 89VB5Umv)',
          estUsd: round(0.01081 * solUsd, 2),
          reason: `OPSEC HARD-BLOCKED: 89VB5Umv is a hijacked durable nonce account controlled by ${opsec89.nonceAuthority?.slice(0, 8)}... — distributing native SOL would gift funds to attacker!`,
        })
      } else {
        const sharingBuilt = await buildSharingBundleInstructions({
          conn,
          targets: OWNED_SHARING_TARGETS.filter((t) => t.shareholder === LEAKED_OWNER_89VB.toBase58()),
          shareholder: LEAKED_OWNER_89VB,
          recipient331: payerPk,
          rentMin0,
        })
        ixs.push(...sharingBuilt.ixs)
        included.push(...sharingBuilt.included)
        expectedLamports += sharingBuilt.expectedLamports
      }

      const tempAtas: PublicKey[] = []
      if (opsec89.isWsolAtaReowned) {
        dynamicOpsecSkips.push({
          venue: 'raydium_launchlab_platform',
          target: 'BiX4iSdH (ACn2EEMh + 4pAN6cX9) & AgeDM6TJ (0.0083 SOL -> 89VB5Umv WSOL ATA)',
          estUsd: round(0.00828 * solUsd, 2),
          reason: `OPSEC HARD-BLOCKED: 89VB5Umv canonical WSOL ATA is re-owned by ${opsec89.wsolAtaTokenOwner?.slice(0, 8)}... — LaunchLab forces recipient=canonical ATA, which would gift funds to attacker!`,
        })
      } else {
        const wsolAta89 = deriveAta(LEAKED_OWNER_89VB, WSOL_MINT, TOKEN_PROGRAM)
        const llPoolPks = OWNED_LAUNCHLAB_POOLS.map((p) => new PublicKey(p.pool))
        const llVaultPks = OWNED_LAUNCHLAB_VAULTS.map(
          (v) => PublicKey.findProgramAddressSync([new PublicKey(v.platformConfig).toBuffer(), WSOL_MINT.toBuffer()], LAUNCHLAB_PROGRAM)[0],
        )
        const llInfos = await conn.getMultipleAccountsInfo([...llPoolPks, ...llVaultPks], 'confirmed')
        let launchLabWsolTotal = 0n

        for (let i = 0; i < OWNED_LAUNCHLAB_POOLS.length; i++) {
          const spec = OWNED_LAUNCHLAB_POOLS[i]!
          const info = llInfos[i]
          if (!info || info.data.length < 365) continue
          const platformFee = info.data.readBigUInt64LE(85)
          const quoteVault = new PublicKey(info.data.subarray(301, 333))
          if (platformFee >= 100_000n) {
            ixs.push(
              ixLaunchLabClaimPlatformFee({
                platformFeeWallet: LEAKED_OWNER_89VB,
                poolState: new PublicKey(spec.pool),
                platformConfig: new PublicKey(spec.platformConfig),
                quoteVault,
                recipientWsolAta: wsolAta89,
              }),
            )
            launchLabWsolTotal += platformFee
            included.push(`LaunchLab-${spec.symbol}(${(Number(platformFee) / 1e9).toFixed(6)} SOL)`)
          }
        }
        for (let i = 0; i < OWNED_LAUNCHLAB_VAULTS.length; i++) {
          const spec = OWNED_LAUNCHLAB_VAULTS[i]!
          const info = llInfos[OWNED_LAUNCHLAB_POOLS.length + i]
          const vaultAmt = readSplBalanceBuf(info?.data)
          if (vaultAmt >= 100_000n) {
            ixs.push(
              ixLaunchLabClaimPlatformFeeFromVault({
                platformFeeWallet: LEAKED_OWNER_89VB,
                platformConfig: new PublicKey(spec.platformConfig),
                platformFeeVault: llVaultPks[i]!,
                recipientWsolAta: wsolAta89,
              }),
            )
            launchLabWsolTotal += vaultAmt
            included.push(`LaunchLab-${spec.symbol}(${(Number(vaultAmt) / 1e9).toFixed(6)} SOL)`)
          }
        }
        if (launchLabWsolTotal > 0n) {
          if (!opsec89.wsolAtaExists) {
            ixs.unshift(
              createAssociatedTokenAccountIdempotentInstruction(payerPk, wsolAta89, LEAKED_OWNER_89VB, WSOL_MINT, TOKEN_PROGRAM, ATA_PROGRAM),
            )
            ixs.push(createCloseAccountInstruction(wsolAta89, payerPk, LEAKED_OWNER_89VB, [], TOKEN_PROGRAM))
            tempAtas.push(wsolAta89)
          } else {
            if (!wsol331PreExists) {
              ixs.push(createAssociatedTokenAccountIdempotentInstruction(payerPk, wsolAta331, payerPk, WSOL_MINT, TOKEN_PROGRAM, ATA_PROGRAM))
              tempAtas.push(wsolAta331)
            }
            ixs.push(
              createTransferCheckedInstruction(wsolAta89, WSOL_MINT, wsolAta331, LEAKED_OWNER_89VB, launchLabWsolTotal, 9, [], TOKEN_PROGRAM),
            )
            if (!wsol331PreExists) {
              ixs.push(createCloseAccountInstruction(wsolAta331, payerPk, payerPk, [], TOKEN_PROGRAM))
            }
          }
          expectedLamports += launchLabWsolTotal
        }
      }

      const grossSol = Number(expectedLamports) / LAMPORTS_PER_SOL
      if (ixs.length === 0 || grossSol * solUsd < minLaneValueUsd) {
        const blockReason =
          opsec89.isHijackedNonce && opsec89.isWsolAtaReowned
            ? `OPSEC HARD-BLOCKED: 89VB5Umv nonce (${opsec89.nonceAuthority?.slice(0, 8)}...) AND canonical WSOL ATA (${opsec89.wsolAtaTokenOwner?.slice(0, 8)}...) are attacker-hijacked — 0 funds sent to trap!`
            : `Unclaimed $${(grossSol * solUsd).toFixed(4)} < min $${minLaneValueUsd.toFixed(2)}`
        log(`[lane6-89VB5Umv-pump-launchlab-v1] SKIPPED: ${blockReason}`)
        results.push(
          buildSkippedLane(
            'lane6-89VB5Umv-pump-launchlab-v1',
            'pump_sharing_plus_launchlab',
            '89VB5Umv',
            true,
            included,
            blockReason,
          ),
        )
      } else {
        results.push(
          await simulateAndMaybeBroadcastV1Lane({
            conn,
            laneId: 'lane6-89VB5Umv-pump-launchlab-v1',
            venue: 'pump_sharing_plus_launchlab',
            itemsIncluded: included,
            manager,
            extraSigners: [kp89],
            vaultSignerPubkey: LEAKED_OWNER_89VB,
            isLeakedSigner: true,
            instructions: ixs,
            tempAtasMustClose: tempAtas,
            grossSolExpected: grossSol,
            minLaneValueUsd,
            solUsd,
            computeUnitLimit: 320_000,
            priorityFeeLamports: 5_000,
            dryRun,
          }),
        )
      }
    }
  }

  // =========================================================================
  // LANE 7: Adversarial-Safe 89VB5Umv Meteora DAMM v1 Dual-Pool via lib_v1_atomic_claim.ts!
  // =========================================================================
  if (wantLane('lane7-89VB5Umv-meteora-damm1-v1')) {
    const kp89 = vaultResolver.resolve(LEAKED_OWNER_89VB.toBase58())
    if (!kp89) {
      results.push(
        buildSkippedLane(
          'lane7-89VB5Umv-meteora-damm1-v1',
          'meteora_damm1_lock',
          '89VB5Umv',
          true,
          [],
          '89VB5Umv signer not available in local vault',
        ),
      )
    } else {
      const pools = await resolveMeteoraLockPools(RPC_URL, LEAKED_OWNER_89VB)
      const usdcPool = pools.find((p) => p.id === 'usdc-sol')!
      const usdtPool = pools.find((p) => p.id === 'usdt-sol')!
      const estClaim = await estimateMeteoraLockPoolsClaimable(conn, [usdcPool, usdtPool], solUsd)
      if (estClaim.totalUsd < minLaneValueUsd) {
        results.push(
          buildSkippedLane(
            'lane7-89VB5Umv-meteora-damm1-v1',
            'meteora_damm1_lock',
            '89VB5Umv',
            true,
            ['8Pnv6wtW(USDC/SOL)', 'GMHYkP8i(USDT/SOL)'],
            `Unclaimed $${estClaim.totalUsd.toFixed(4)} (${(Number(estClaim.totalSolLamports) / 1e9).toFixed(6)} SOL + $${estClaim.totalStableUsd.toFixed(4)} stables) < min $${minLaneValueUsd.toFixed(2)}`,
          ),
        )
      } else {
        const usdcAta331 = deriveAta(payerPk, USDC_MINT, TOKEN_PROGRAM)
        const usdtAta331 = deriveAta(payerPk, USDT_MINT, TOKEN_PROGRAM)
        const [usdc331Info, usdt331Info, lpUsdcInfo, lpUsdtInfo] = await conn.getMultipleAccountsInfo(
          [usdcAta331, usdtAta331, usdcPool.ownerSourceLpAta, usdtPool.ownerSourceLpAta],
          'confirmed',
        )

        const ixs: TransactionInstruction[] = []
        const tempAtas: PublicKey[] = []
        if (!usdc331Info) {
          ixs.push(createAssociatedTokenAccountIdempotentInstruction(payerPk, usdcAta331, payerPk, USDC_MINT, TOKEN_PROGRAM, ATA_PROGRAM))
        }
        if (!usdt331Info) {
          ixs.push(createAssociatedTokenAccountIdempotentInstruction(payerPk, usdtAta331, payerPk, USDT_MINT, TOKEN_PROGRAM, ATA_PROGRAM))
        }
        if (!wsol331PreExists) {
          ixs.push(createAssociatedTokenAccountIdempotentInstruction(payerPk, wsolAta331, payerPk, WSOL_MINT, TOKEN_PROGRAM, ATA_PROGRAM))
          tempAtas.push(wsolAta331)
        }
        if (!lpUsdcInfo) {
          ixs.push(
            createAssociatedTokenAccountIdempotentInstruction(
              payerPk,
              usdcPool.ownerSourceLpAta,
              LEAKED_OWNER_89VB,
              usdcPool.lpMint,
              TOKEN_PROGRAM,
              ATA_PROGRAM,
            ),
          )
        }
        ixs.push(
          ixMeteoraClaimFeeDirect({
            poolInfo: usdcPool,
            recipientAToken: usdcAta331,
            recipientBToken: wsolAta331,
            maxAmount: U64_MAX,
          }),
          createCloseAccountInstruction(usdcPool.ownerSourceLpAta, payerPk, LEAKED_OWNER_89VB, [], TOKEN_PROGRAM),
        )
        tempAtas.push(usdcPool.ownerSourceLpAta)

        if (!lpUsdtInfo) {
          ixs.push(
            createAssociatedTokenAccountIdempotentInstruction(
              payerPk,
              usdtPool.ownerSourceLpAta,
              LEAKED_OWNER_89VB,
              usdtPool.lpMint,
              TOKEN_PROGRAM,
              ATA_PROGRAM,
            ),
          )
        }
        ixs.push(
          ixMeteoraClaimFeeDirect({
            poolInfo: usdtPool,
            recipientAToken: usdtAta331,
            recipientBToken: wsolAta331,
            maxAmount: U64_MAX,
          }),
          createCloseAccountInstruction(usdtPool.ownerSourceLpAta, payerPk, LEAKED_OWNER_89VB, [], TOKEN_PROGRAM),
        )
        tempAtas.push(usdtPool.ownerSourceLpAta)

        if (!wsol331PreExists) {
          ixs.push(createCloseAccountInstruction(wsolAta331, payerPk, payerPk, [], TOKEN_PROGRAM))
        }

        results.push(
          await simulateAndMaybeBroadcastV1Lane({
            conn,
            laneId: 'lane7-89VB5Umv-meteora-damm1-v1',
            venue: 'meteora_damm1_lock',
            itemsIncluded: ['8Pnv6wtW(USDC/SOL)', 'GMHYkP8i(USDT/SOL)'],
            manager,
            extraSigners: [kp89],
            vaultSignerPubkey: LEAKED_OWNER_89VB,
            isLeakedSigner: true,
            instructions: ixs,
            tempAtasMustClose: tempAtas,
            grossSolExpected: estClaim.totalGrossSolEquiv,
            expectedNativeSolLamports: estClaim.totalSolLamports,
            minLaneValueUsd,
            solUsd,
            computeUnitLimit: 450_000,
            priorityFeeLamports: 5_000,
            dryRun,
            checkUsdcUsdt: true,
          }),
        )
      }
    }
  }

  // Audited skips (transparently recorded so zero claims are silently dropped)
  const auditedSkips: AuditedSkipEntry[] = [
    ...dynamicOpsecSkips,
    {
      venue: 'raydium_launchlab_platform',
      target: '8AiEh9ce PlatformFeeVault (0.0187 SOL)',
      estUsd: round(0.01871 * solUsd, 2),
      reason: 'feeWallet=8k67oHLy... is external (owned=false; 331n is only nftWallet)',
    },
    {
      venue: 'raydium_launchlab_platform',
      target: '7t3JFVsT (7KR5X1/SOL, 0.0203 SOL)',
      estUsd: round(0.02026 * solUsd, 2),
      reason: 'platformConfig=FfYek5vE... is external LetsBonk platform (owned=false)',
    },
    {
      venue: 'orca_non12n_config',
      target: '8fPTq5Qq (PENGU/USDC)',
      estUsd: 0.19,
      reason: 'configFeeAuth=2jGGDaSp... not present in local vaults & < $0.25 threshold',
    },
    {
      venue: 'raydium_cpmm_lock',
      target: 'HTvaXVbZ (SOL/42PBs6, owner HbwMdjpe)',
      estUsd: 0.18,
      reason: 'Below $0.25 threshold / half illiquid token dust',
    },
  ]

  // Summarize & apply 70/30 profit split (ONLY on confirmed live harvests — NEVER mutate on DRY-RUN!)
  const activeLanes = results.filter((r) => r.status === 'simulated_pass' || r.status === 'confirmed_live')
  const totalSolDelta = activeLanes.reduce((s, r) => s + r.net331SolDelta, 0)
  const totalUsdcDelta = activeLanes.reduce((s, r) => s + r.net331UsdcDelta, 0)
  const totalUsdtDelta = activeLanes.reduce((s, r) => s + r.net331UsdtDelta, 0)
  const totalUsd = activeLanes.reduce((s, r) => s + r.netTotalUsd, 0)
  const totalProceedsSplitSol = activeLanes.reduce((s, r) => s + r.proceedsSplitSol, 0)

  const f2fState = loadFleetToFloorState(FLEET_TO_FLOOR_STATE_FILE)
  const keepIn331Sol = round((totalSolDelta * KEEP_IN_331_PCT) / 100, 6)
  const creditBurnToNavSol = round((totalSolDelta * BURN_TO_NAV_PCT) / 100, 6)

  let fleetToFloorCredited = false
  if (!dryRun && totalSolDelta > 0) {
    const confirmedLanes = results.filter((r) => r.status === 'confirmed_live')
    if (confirmedLanes.length > 0) {
      const liveSol = confirmedLanes.reduce((s, r) => s + r.net331SolDelta, 0)
      const liveUsd = confirmedLanes.reduce((s, r) => s + r.netTotalUsd, 0)
      // Scale passed solAmount if subsidyRatePct ever differs from 30% so exact 30% hits pendingSubsidySol
      const ratePct = f2fState.subsidyRatePct > 0 ? f2fState.subsidyRatePct : BURN_TO_NAV_PCT
      const creditInputSol = ratePct === BURN_TO_NAV_PCT ? liveSol : (liveSol * BURN_TO_NAV_PCT) / ratePct
      const idempKey = `wave12-empire-v1-${confirmedLanes.map((l) => l.sig?.slice(0, 10)).join('-')}`
      recordNonToroFleetHarvest(creditInputSol, 'wave12-empire-fee-harvester-v1', {
        usdValue: round(liveUsd, 4),
        txSig: confirmedLanes[0]?.sig ?? undefined,
        idempotencyKey: idempKey,
      })
      fleetToFloorCredited = true
      log(
        `[70/30-split] LIVE credited ${round(liveSol * (BURN_TO_NAV_PCT / 100), 6)} SOL (30% of +${liveSol.toFixed(6)} SOL) -> Beat #5 toroSOL Burn-to-NAV; kept ${round(liveSol * (KEEP_IN_331_PCT / 100), 6)} SOL (70%) in 331n!`,
      )
    }
  }

  const report: EmpireHarvesterReport = {
    version: HARVESTER_V1_VERSION,
    updatedAt: new Date().toISOString(),
    dryRun,
    slot,
    solUsd: round(solUsd, 4),
    feePayer: payerPk.toBase58(),
    proceedsSplit: {
      recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
      bps: PROCEEDS_SPLIT_BPS,
      source: HARVESTER_PROCEEDS_SOURCE,
    },
    profitSplit: {
      keepIn331Pct: KEEP_IN_331_PCT,
      burnToNavPct: BURN_TO_NAV_PCT,
      fleetToFloorRatePct: f2fState.subsidyRatePct,
    },
    totals: {
      lanesEvaluated: results.length,
      lanesPassedSim: results.filter((r) => r.status === 'simulated_pass').length,
      lanesConfirmedLive: results.filter((r) => r.status === 'confirmed_live').length,
      lanesSkipped: results.filter((r) => r.status === 'skipped').length,
      lanesFailed: results.filter((r) => r.status === 'failed').length,
      projectedOrRealized331SolDelta: round(totalSolDelta, 6),
      projectedOrRealized331UsdcDelta: round(totalUsdcDelta, 6),
      projectedOrRealized331UsdtDelta: round(totalUsdtDelta, 6),
      projectedOrRealizedTotalUsd: round(totalUsd, 4),
      projectedOrRealizedProceedsSplitSol: round(totalProceedsSplitSol, 9),
      keepIn331Sol,
      creditBurnToNavSol,
      fleetToFloorCredited,
    },
    lanes: results,
    auditedSkips,
  }

  // STRICT: ZERO state-file writes under DRY_RUN=1!
  if (!dryRun) {
    writeJsonAtomic(HARVESTER_STATE_FILE, report)
  }
  return report
}

// ------------------------------------------------------------------- CLI entrypoint
async function cliMain() {
  const { dryRun, laneFilter, minLaneValueUsd } = parseHarvesterCli(process.argv.slice(2))
  log(
    `=== 26_empire_fee_harvester_v1 v${HARVESTER_V1_VERSION} (${dryRun ? 'DRY-RUN' : 'LIVE'}` +
      `${laneFilter ? ` lanes=${[...laneFilter].join(',')}` : ''}` +
      ` split=${PROCEEDS_SPLIT_BPS}bps->${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)}..) ===`,
  )
  const report = await runEmpireFeeHarvesterV1({ dryRun, laneFilter, minLaneValueUsd })
  log(
    `[summary] evaluated=${report.totals.lanesEvaluated} simPass=${report.totals.lanesPassedSim} ` +
      `liveOk=${report.totals.lanesConfirmedLive} skipped=${report.totals.lanesSkipped} failed=${report.totals.lanesFailed} | ` +
      `331n: +${report.totals.projectedOrRealized331SolDelta.toFixed(6)} SOL ` +
      `+${report.totals.projectedOrRealized331UsdcDelta.toFixed(4)} USDC ` +
      `+${report.totals.projectedOrRealized331UsdtDelta.toFixed(4)} USDT ` +
      `(+$${report.totals.projectedOrRealizedTotalUsd.toFixed(2)}) | ` +
      `1% split: +${report.totals.projectedOrRealizedProceedsSplitSol.toFixed(6)} SOL -> Fy61NW | ` +
      `70/30 split: keep=${report.totals.keepIn331Sol.toFixed(6)} SOL in 331n / burn=${report.totals.creditBurnToNavSol.toFixed(6)} SOL -> toroSOL`,
  )
  if (report.totals.lanesFailed > 0) {
    process.exitCode = 1
  }
}

if (import.meta.main) {
  cliMain().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
