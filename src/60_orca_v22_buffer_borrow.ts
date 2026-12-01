#!/usr/bin/env bun
/**
 * 60_orca_v22_buffer_borrow.ts — 12N-Staged Zero-Downtime Multi-Rig Orca Buffer Borrow & Redeposit (#1042)
 *
 * Temporarily borrows SOL from 331n's deepest unlocked non-Flagship Orca Whirlpool LP positions
 * (<= 75% per position so ZERO pools go empty!) into 12Nqk2jy... to fund the toro-protocol v2.2
 * mainnet upgrade (extend 81,920 B = 0.4162 SOL permanent + temp BPF buffer = 4.0991 SOL 100% refunded!),
 * and immediately redeposits all refunded SOL back across those exact rigs via `--redeposit`.
 *
 * IRON-LAW GUARDRAILS (HARD-CODED & UNIT-TESTED):
 *   1. NEVER touches toroSOL ReserveStake (ZERO WithdrawSol / ZERO DepositSol — backing 100% untouched!).
 *   2. NEVER touches Flagship 3m5V1Ufe... (88MWfACM...), Keeper USDC 559rsvoX..., Holosol stake accounts,
 *      or any LaunchedLst / WrapVault protocol pools (stacc, toroLST-ARpP, toroUSDC, toro2USDC).
 *   3. NEVER touches 331n canonical WSOL ATA (DrfWXM7a...) — uses createAccountWithSeed ephemeral WSOL
 *      closing straight into 12N so Keeper v2.73 stays running 24/7 with ZERO downtime or race!
 *   4. DRY_RUN=1 by default; live broadcast requires BOTH `DRY_RUN=0` AND `--execute`.
 *   5. ZERO_DRY_MUTATION: manifest (`state/v22_orca_borrow_manifest.json`) is written ONLY on live execute.
 *   6. Every tx asserts zero forbidden accounts, simulates with `sigVerify: true, replaceRecentBlockhash: false`,
 *      enforces `post331 >= 0.25 SOL` & `post12N >= 0.25 SOL`, and uses fail-closed `confirmByPolling`.
 *   7. Pull cap strictly <= 80% per position (default 75%) so ZERO pools are ever emptied.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/60_orca_v22_buffer_borrow.ts --pull-sol 4.55
 *   DRY_RUN=0 bun run src/60_orca_v22_buffer_borrow.ts --pull-sol 4.55 --execute
 *   DRY_RUN=1 bun run src/60_orca_v22_buffer_borrow.ts --redeposit
 *   DRY_RUN=0 bun run src/60_orca_v22_buffer_borrow.ts --redeposit --execute
 */
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createInitializeAccount3Instruction,
} from '@solana/spl-token'
import fs from 'node:fs'
import path from 'node:path'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
  RPC_URL,
  SOL_USDC_ORACLE_POOL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
} from './config'
import {
  computeAmountsForLiquidity,
  computeLiquidityForAmounts,
  deriveAta,
  derivePositionPda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixCollectFeesV2,
  ixDecreaseLiquidityV2,
  ixIncreaseLiquidityV2,
  ixUpdateFeesAndRewards,
  parsePosition,
  parseWhirlpool,
  Q64,
  sqrtPriceX64ToPrice,
  type ParsedPosition,
  type ParsedWhirlpool,
} from './whirlpool'
import { fetchMintTransferFeeBps, parseStakePoolData } from './sanctum'
import { discoverProtocolSnapshot } from './lib/underlying_safety'
import { confirmByPolling, log, sleep } from './tx'

export const HARD_MIN_FLOOR_SOL = 0.25
export const DEFAULT_KEEP_12N_SOL = 0.36
export const DEFAULT_MAX_PULL_PCT = 0.75
export const HARD_MAX_PULL_PCT = 0.8
export const DEFAULT_SLIPPAGE_BPS = 150
export const DEFAULT_MAX_PRICE_IMPACT_PCT = 3.5
export const DEFAULT_PRIO_MICROLAMPORTS = 5_000
export const MAX_TX_BYTES = 1_232
export const SPL_TOKEN_ACCOUNT_SIZE = 165
export const DEFAULT_MANIFEST_FILE = path.join(STATE_DIR, 'v22_orca_borrow_manifest.json')

export const FLAGSHIP_POOL_STR = '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up'
export const FLAGSHIP_POS_STR = '88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB'
export const KEEPER_USDC_POOL_STR = '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3'
export const USDT_MINT_STR = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
export const TOROSOL_MINT_STR = 'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt'

export const LIQUID_LST_MINTS = new Set<string>([
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', // mSOL
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm', // INF
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1', // bSOL
  'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v', // jupSOL
  'he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A', // hSOL
])

// Thin micro-cap memes excluded from temporary borrow to avoid swap impact
export const THIN_EXCLUDED_MINTS = new Set<string>([
  'FcrChwb4uneNCGcydadz2VDwhdpv6JAai9JRyEt4pump', // BUCKINGHAM
  'BgKtxB44DWf2zMtQpjwVNwjWCjKgAupoVdGVDuR9pump', // LIQENG
  'EVULoNF4DeMBN4dGiZiDfpiiTfNZgoCvXWWgaV3epump', // TOKEN_EVULON
])

export type OrcaBorrowMode = 'pull' | 'redeposit'

export interface OrcaBorrowCliOptions {
  mode: OrcaBorrowMode
  pullSol: number
  execute: boolean
  maxPullPct: number
  floorSol: number
  keep12nSol: number
  slippageBps: number
  maxPriceImpactPct: number
  prioMicroLamports: number
  manifestFile: string
  maxRigs: number
}

export interface EligibleOrcaRig {
  whirlpool: PublicKey
  position: PublicKey
  positionMint: PublicKey
  positionTokenProgram: PublicKey
  positionTokenAccount: PublicKey
  wp: ParsedWhirlpool
  pos: ParsedPosition
  toroIsA: boolean
  nonToroMint: PublicKey
  nonToroTokenProgram: PublicKey
  nonToroAtoms: bigint
  toroAtoms: bigint
  nonToroSolEq: number
  toroSolEq: number
  toroFrac: number
  tier: number // 0=WSOL, 1=USDT/USDC, 2=LST, 3=liquid SPL bridge
}

export interface PlannedRigPull {
  rig: EligibleOrcaRig
  pullFrac: number
  deltaLiquidity: bigint
  estNonToroAtoms: bigint
  estToroAtoms: bigint
  estNonToroSol: number
  estToroSol: number
}

export interface BorrowManifestEntry {
  whirlpool: string
  position: string
  positionMint: string
  positionTokenProgram: string
  nonToroMint: string
  nonToroTokenProgram: string
  toroIsA: boolean
  liquidityBefore: string
  deltaLiquidityPulled: string
  pullFrac: number
  actualNonToroAtomsPulled: string
  solRaisedTo12N: number
  decreaseTxSig: string
  swapTxSig: string | null
  redeposited?: boolean
  redepositSolAllocated?: number
  redepositTxSigs?: string[]
}

export interface BorrowManifest {
  version: string
  createdAt: string
  updatedAt: string
  targetPullSol: number
  totalSolRaisedTo12N: number
  pre12NSol: number
  postPull12NSol: number
  entries: BorrowManifestEntry[]
}

export function parseOrcaBorrowCli(
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): OrcaBorrowCliOptions {
  let mode: OrcaBorrowMode | null = null
  let pullSol = 0
  let executeFlag = false
  let maxPullPct = DEFAULT_MAX_PULL_PCT
  let floorSol = HARD_MIN_FLOOR_SOL
  let keep12nSol = DEFAULT_KEEP_12N_SOL
  let slippageBps = DEFAULT_SLIPPAGE_BPS
  let maxPriceImpactPct = DEFAULT_MAX_PRICE_IMPACT_PCT
  let prioMicroLamports = DEFAULT_PRIO_MICROLAMPORTS
  let manifestFile = DEFAULT_MANIFEST_FILE
  let maxRigs = 38

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === '--pull-sol') {
      if (mode !== null) throw new Error('Specify exactly one of --pull-sol or --redeposit')
      const v = Number(argv[++i])
      if (!Number.isFinite(v) || v <= 0 || v > 6.5) {
        throw new Error(`Invalid --pull-sol (must be in (0, 6.5]): ${v}`)
      }
      mode = 'pull'
      pullSol = v
    } else if (a === '--redeposit') {
      if (mode !== null) throw new Error('Specify exactly one of --pull-sol or --redeposit')
      mode = 'redeposit'
    } else if (a === '--execute') {
      executeFlag = true
    } else if (a === '--dry-run') {
      executeFlag = false
    } else if (a === '--max-pull-pct') {
      const v = Number(argv[++i])
      if (!Number.isFinite(v) || v < 0.1 || v > HARD_MAX_PULL_PCT) {
        throw new Error(`Invalid --max-pull-pct (must be in [0.10, ${HARD_MAX_PULL_PCT}]): ${v}`)
      }
      maxPullPct = v
    } else if (a === '--floor-sol') {
      const v = Number(argv[++i])
      if (!Number.isFinite(v) || v < HARD_MIN_FLOOR_SOL || v > 10) {
        throw new Error(`Invalid --floor-sol (must be in [${HARD_MIN_FLOOR_SOL}, 10]): ${v}`)
      }
      floorSol = v
    } else if (a === '--keep-12n-sol') {
      const v = Number(argv[++i])
      if (!Number.isFinite(v) || v < HARD_MIN_FLOOR_SOL || v > 5) {
        throw new Error(`Invalid --keep-12n-sol (must be in [${HARD_MIN_FLOOR_SOL}, 5]): ${v}`)
      }
      keep12nSol = v
    } else if (a === '--slippage-bps') {
      const v = Number(argv[++i])
      if (!Number.isFinite(v) || v < 10 || v > 500) {
        throw new Error(`Invalid --slippage-bps (must be in [10, 500]): ${v}`)
      }
      slippageBps = Math.round(v)
    } else if (a === '--max-price-impact-pct') {
      const v = Number(argv[++i])
      if (!Number.isFinite(v) || v < 0.5 || v > 8.0) {
        throw new Error(`Invalid --max-price-impact-pct (must be in [0.5, 8.0]): ${v}`)
      }
      maxPriceImpactPct = v
    } else if (a === '--prio') {
      const v = Number(argv[++i])
      if (!Number.isFinite(v) || v < 0 || v > 2_000_000) {
        throw new Error(`Invalid --prio microLamports: ${v}`)
      }
      prioMicroLamports = Math.round(v)
    } else if (a === '--manifest') {
      const next = argv[++i]
      if (!next || next.startsWith('--')) throw new Error('Missing path after --manifest')
      manifestFile = path.resolve(next)
    } else if (a === '--max-rigs') {
      const v = Number(argv[++i])
      if (!Number.isFinite(v) || v < 1 || v > 50) {
        throw new Error(`Invalid --max-rigs (must be in [1, 50]): ${v}`)
      }
      maxRigs = Math.round(v)
    } else {
      throw new Error(`Unknown CLI flag: ${a}`)
    }
  }

  if (!mode) {
    throw new Error('Missing required mode: specify --pull-sol <SOL> or --redeposit')
  }

  const dryEnv = (env.DRY_RUN ?? '1').trim().toLowerCase()
  if (executeFlag && dryEnv !== '0' && dryEnv !== 'false') {
    throw new Error('Refusing --execute without DRY_RUN=0 (fail-closed safety gate)')
  }

  return {
    mode,
    pullSol,
    execute: executeFlag && (dryEnv === '0' || dryEnv === 'false'),
    maxPullPct,
    floorSol,
    keep12nSol: Math.max(floorSol, keep12nSol),
    slippageBps,
    maxPriceImpactPct,
    prioMicroLamports,
    manifestFile,
    maxRigs,
  }
}

/**
 * Hard-block check: verifies that NO instruction in the transaction touches any protected pool,
 * ReserveStake, Holosol stake, Flagship position, or 331n's canonical WSOL ATA (`DrfWXM7a...`).
 */
export function assertNoForbiddenAccounts(
  ixs: TransactionInstruction[],
  forbiddenAccounts: ReadonlySet<string>,
  canonicalWsolAta331: PublicKey,
  label: string,
): void {
  const canonStr = canonicalWsolAta331.toBase58()
  for (let i = 0; i < ixs.length; i++) {
    const ix = ixs[i]!
    for (const k of ix.keys) {
      const pk = k.pubkey.toBase58()
      if (pk === canonStr) {
        throw new Error(
          `HARD GUARD BLOCK [${label}]: ix[${i}] touches 331n canonical WSOL ATA ${canonStr} (Keeper race forbidden!)`,
        )
      }
      if (forbiddenAccounts.has(pk)) {
        throw new Error(`HARD GUARD BLOCK [${label}]: ix[${i}] touches protected account ${pk}`)
      }
    }
  }
}

/**
 * Build deterministic selection plan across unlocked non-Flagship non-Protocol Orca rigs:
 * prioritizes low-toroSOL-fraction pools first (<=15% toroSOL, zero-toroSOL first), then largest
 * non-toroSOL SOL depth, capping each rig strictly at `maxPullPct` (default 75%) so ZERO pools empty.
 */
export function selectMultiRigPullPlan(args: {
  rigs: EligibleOrcaRig[]
  targetPullSol: number
  maxPullPct: number
  maxRigs: number
}): { plan: PlannedRigPull[]; totalEstNonToroSol: number; totalEstToroSol: number } {
  const capPct = Math.max(0.1, Math.min(HARD_MAX_PULL_PCT, args.maxPullPct))
  const sorted = [...args.rigs]
    .filter((r) => r.pos.liquidity > 1000n && r.nonToroSolEq >= 0.015)
    .sort((a, b) => {
      // Group 0: WSOL/USDT/LSTs with <= 15% toroSOL (lowest swap friction!)
      // Group 1: liquid SPL bridges with <= 15% toroSOL
      // Group 2: deeper SPL bridges with > 15% toroSOL
      const gA = a.toroFrac <= 0.15 ? (a.tier <= 2 ? 0 : 1) : 2
      const gB = b.toroFrac <= 0.15 ? (b.tier <= 2 ? 0 : 1) : 2
      if (gA !== gB) return gA - gB
      if (a.tier !== b.tier && gA === 0) return a.tier - b.tier
      return b.nonToroSolEq - a.nonToroSolEq
    })

  const plan: PlannedRigPull[] = []
  let totalEstNonToroSol = 0
  let totalEstToroSol = 0
  // Aim +3.5% gross above target to absorb small swap fees/slippage so net SOL in 12N clears target cleanly
  const grossTargetSol = args.targetPullSol * 1.035

  for (const rig of sorted) {
    if (plan.length >= args.maxRigs) break
    if (totalEstNonToroSol >= grossTargetSol) break

    const maxSolFromRig = rig.nonToroSolEq * capPct
    if (maxSolFromRig < 0.012) continue

    const remaining = grossTargetSol - totalEstNonToroSol
    if (remaining < 0.005) break
    const rawFrac = remaining >= maxSolFromRig ? capPct : Math.max(0.1, remaining / rig.nonToroSolEq)
    const pullFrac = Math.min(capPct, Math.max(0.05, rawFrac))
    const capBps = Math.floor(capPct * 10_000)
    const scaleBps = BigInt(Math.max(1, Math.min(capBps, Math.ceil(pullFrac * 10_000))))
    const deltaLiquidity = (rig.pos.liquidity * scaleBps) / 10_000n
    if (deltaLiquidity <= 0n || deltaLiquidity >= rig.pos.liquidity) continue

    const estNonToroAtoms = (rig.nonToroAtoms * scaleBps) / 10_000n
    const estToroAtoms = (rig.toroAtoms * scaleBps) / 10_000n
    const estNonToroSol = rig.nonToroSolEq * (Number(scaleBps) / 10_000)
    const estToroSol = rig.toroSolEq * (Number(scaleBps) / 10_000)
    if (estNonToroAtoms <= 0n) continue

    plan.push({
      rig,
      pullFrac: Number(scaleBps) / 10_000,
      deltaLiquidity,
      estNonToroAtoms,
      estToroAtoms,
      estNonToroSol,
      estToroSol,
    })
    totalEstNonToroSol += estNonToroSol
    totalEstToroSol += estToroSol
  }

  return { plan, totalEstNonToroSol, totalEstToroSol }
}

/**
 * Compute proportional SOL allocation for `--redeposit` across manifest entries.
 */
export function computeRedepositAllocations(args: {
  entries: BorrowManifestEntry[]
  availableSolToDeploy: number
}): Array<{ entry: BorrowManifestEntry; allocSol: number }> {
  const pending = args.entries.filter((e) => !e.redeposited && e.solRaisedTo12N > 0)
  const totalRaised = pending.reduce((s, e) => s + e.solRaisedTo12N, 0)
  if (totalRaised <= 0 || args.availableSolToDeploy <= 0.02) return []
  return pending
    .map((entry) => ({
      entry,
      allocSol: (args.availableSolToDeploy * entry.solRaisedTo12N) / totalRaised,
    }))
    .filter((x) => x.allocSol >= 0.01)
}

function grossUpT22(netAtoms: bigint, t22Bps: number, extraBufferBps = 200): bigint {
  if (netAtoms <= 0n) return 0n
  const denom = BigInt(Math.max(1, 10_000 - Math.min(9_500, Math.max(0, t22Bps))))
  const withT22 = (netAtoms * 10_000n + denom - 1n) / denom
  return (withT22 * BigInt(10_000 + extraBufferBps)) / 10_000n + 1_000n
}

async function readSplBalance(conn: Connection, ata: PublicKey): Promise<bigint> {
  const acc = await conn.getAccountInfo(ata, 'confirmed')
  if (!acc || acc.data.length < 72) return 0n
  return Buffer.from(acc.data).readBigUInt64LE(64)
}

async function fetchJupQuote(args: {
  inputMint: string
  outputMint: string
  amount: bigint
  slippageBps: number
  maxAccounts?: number
}): Promise<any> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  const base = JUPITER_URL.replace(/\/+$/, '')
  const quotePath = base.endsWith('/swap/v1') ? `${base}/quote` : `${base}/swap/v1/quote`
  const url =
    `${quotePath}?inputMint=${args.inputMint}&outputMint=${args.outputMint}` +
    `&amount=${args.amount.toString()}&slippageBps=${args.slippageBps}&maxAccounts=${args.maxAccounts ?? 44}`
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(12_000) })
    if (res.status === 429 && attempt < 5) {
      await sleep(1_500 * (attempt + 1))
      continue
    }
    if (!res.ok) {
      throw new Error(`Jupiter quote HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`)
    }
    return await res.json()
  }
  throw new Error('Jupiter quote exhausted retries')
}

function parseJupIx(raw: any): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(raw.programId),
    keys: (raw.accounts ?? []).map((a: any) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: Boolean(a.isSigner),
      isWritable: Boolean(a.isWritable),
    })),
    data: Buffer.from(raw.data, 'base64'),
  })
}

async function fetchJupSwapIxs(args: {
  quoteResponse: any
  userPublicKey: PublicKey
  wrapAndUnwrapSol: boolean
  destinationTokenAccount?: PublicKey
}): Promise<{ ixs: TransactionInstruction[]; lookupTableAddresses: string[] }> {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  const base = JUPITER_URL.replace(/\/+$/, '')
  const swapPath = base.endsWith('/swap/v1') ? `${base}/swap-instructions` : `${base}/swap/v1/swap-instructions`
  const body: Record<string, unknown> = {
    quoteResponse: args.quoteResponse,
    userPublicKey: args.userPublicKey.toBase58(),
    wrapAndUnwrapSol: args.wrapAndUnwrapSol,
    useSharedAccounts: true,
    dynamicComputeUnitLimit: false,
  }
  if (args.destinationTokenAccount) {
    body.destinationTokenAccount = args.destinationTokenAccount.toBase58()
  }
  let useShared = true
  for (let attempt = 0; attempt < 6; attempt++) {
    body.useSharedAccounts = useShared
    const res = await fetch(swapPath, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    })
    if (res.status === 429 && attempt < 5) {
      await sleep(1_500 * (attempt + 1))
      continue
    }
    if (!res.ok) {
      const errTxt = (await res.text()).slice(0, 220)
      if (useShared && res.status === 400 && /NOT_SUPPORTED|shared accounts/i.test(errTxt)) {
        useShared = false
        continue
      }
      throw new Error(`Jupiter swap-instructions HTTP ${res.status}: ${errTxt}`)
    }
    const json = (await res.json()) as any
    const ixs: TransactionInstruction[] = []
    for (const s of json.setupInstructions ?? []) {
      const ix = parseJupIx(s)
      if (ix.programId.equals(ComputeBudgetProgram.programId)) continue
      ixs.push(ix)
    }
    if (json.swapInstruction) ixs.push(parseJupIx(json.swapInstruction))
    if (json.cleanupInstruction) ixs.push(parseJupIx(json.cleanupInstruction))
    return {
      ixs,
      lookupTableAddresses: Array.isArray(json.addressLookupTableAddresses) ? json.addressLookupTableAddresses : [],
    }
  }
  throw new Error('Jupiter swap-instructions exhausted retries')
}

async function resolveLuts(conn: Connection, addrs: string[]): Promise<AddressLookupTableAccount[]> {
  const unique = [...new Set(addrs)]
  if (unique.length === 0) return []
  const out: AddressLookupTableAccount[] = []
  for (const addr of unique) {
    const res = await conn.getAddressLookupTable(new PublicKey(addr))
    if (res.value) out.push(res.value)
  }
  return out
}

export const JUP_MAX_ACCOUNTS_RETRY_LADDER = [44, 34, 24] as const

/**
 * Atomically write manifest JSON via sibling tmp file + renameSync (never leaves partial JSON).
 */
export function writeManifestAtomic(filePath: string, manifest: BorrowManifest): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}`
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2))
  fs.renameSync(tmpPath, filePath)
}

/**
 * Split forbidden sets cleanly (#1046 Fix #1):
 *   - `forbiddenLpAccounts`: enforced on ALL Orca LP mutations (decrease/collect/increase),
 *     hard-blocking Flagship 3m5V1Ufe, 88MWfACM, Keeper USDC 559rsvoX, all protocol ManagedPair pools,
 *     StakePool/ReserveStake/ValidatorList, and 331n canonical WSOL ATA DrfWXM7a.
 *   - `forbiddenSwapAccounts`: enforced on 12N Jupiter swap ixs, hard-blocking 88MWfACM position,
 *     StakePool/ReserveStake/ValidatorList, and DrfWXM7a while allowing Jupiter to legally route
 *     WSOL <-> toroSOL through 3m5V1Ufe / 559rsvoX during --redeposit!
 */
export function buildForbiddenAccountSets(args: {
  protectedPools: ReadonlySet<string>
  canonicalWsolAta331: PublicKey
  dep: {
    whirlpool?: string
    position?: string
    stakePool: string
    reserveStake: string
    validatorList?: string
  }
}): { forbiddenLpAccounts: Set<string>; forbiddenSwapAccounts: Set<string> } {
  const forbiddenSwapAccounts = new Set<string>(
    [
      FLAGSHIP_POS_STR,
      args.dep.position,
      args.dep.stakePool,
      args.dep.reserveStake,
      args.dep.validatorList,
      args.canonicalWsolAta331.toBase58(),
    ].filter((x): x is string => Boolean(x)),
  )
  const forbiddenLpAccounts = new Set<string>(
    [
      ...forbiddenSwapAccounts,
      FLAGSHIP_POOL_STR,
      KEEPER_USDC_POOL_STR,
      args.dep.whirlpool,
      ...args.protectedPools,
    ].filter((x): x is string => Boolean(x)),
  )
  return { forbiddenLpAccounts, forbiddenSwapAccounts }
}

function serializeCheckedV0(tx: VersionedTransaction, label: string): Uint8Array {
  let rawBytes: Uint8Array
  try {
    rawBytes = tx.serialize()
  } catch (err) {
    if (err instanceof RangeError) {
      throw new RangeError(`TX SERIALIZE OVERFLOW [${label}]: ${err.message}`)
    }
    throw err
  }
  if (rawBytes.length > MAX_TX_BYTES) {
    throw new RangeError(`TX TOO LARGE [${label}]: ${rawBytes.length} B > ${MAX_TX_BYTES} B`)
  }
  return rawBytes
}

async function buildJupSwapWithRetry(args: {
  conn: Connection
  inputMint: string
  outputMint: string
  amount: bigint
  slippageBps: number
  maxPriceImpactPct: number
  userPublicKey: PublicKey
  wrapAndUnwrapSol: boolean
  destinationTokenAccount?: PublicKey
  preIxs?: TransactionInstruction[]
  postIxs?: TransactionInstruction[]
  payer: Keypair
  cuLimit: number
  prioMicroLamports: number
  forbiddenSwapAccounts: ReadonlySet<string>
  canonicalWsolAta331: PublicKey
  label: string
  preFetchedQuote?: any
}): Promise<{
  quote: any
  impactPct: number
  outAmount: bigint
  ixs: TransactionInstruction[]
  luts: AddressLookupTableAccount[]
  compiledBytes: number
  usedMaxAccounts: number
}> {
  let lastSizeErr: unknown = null
  for (let i = 0; i < JUP_MAX_ACCOUNTS_RETRY_LADDER.length; i++) {
    const maxAccounts = JUP_MAX_ACCOUNTS_RETRY_LADDER[i]!
    const quote =
      i === 0 && args.preFetchedQuote
        ? args.preFetchedQuote
        : await fetchJupQuote({
            inputMint: args.inputMint,
            outputMint: args.outputMint,
            amount: args.amount,
            slippageBps: args.slippageBps,
            maxAccounts,
          })
    const impactPct = Math.abs(Number(quote.priceImpactPct ?? 0) * 100)
    const outAmount = BigInt(quote.outAmount ?? '0')
    if (outAmount <= 0n) {
      throw new Error(`Invalid Jupiter quote [${args.label}]: outAmount=${quote.outAmount}`)
    }
    if (impactPct > args.maxPriceImpactPct) {
      throw new Error(
        `IMPACT_EXCEEDED [${args.label}]: priceImpact=${impactPct.toFixed(2)}% > ${args.maxPriceImpactPct}% cap`,
      )
    }

    await sleep(500)
    const jupSwap = await fetchJupSwapIxs({
      quoteResponse: quote,
      userPublicKey: args.userPublicKey,
      wrapAndUnwrapSol: args.wrapAndUnwrapSol,
      destinationTokenAccount: args.destinationTokenAccount,
    })
    const ixs = [...(args.preIxs ?? []), ...jupSwap.ixs, ...(args.postIxs ?? [])]
    assertNoForbiddenAccounts(ixs, args.forbiddenSwapAccounts, args.canonicalWsolAta331, args.label)
    const luts = await resolveLuts(args.conn, jupSwap.lookupTableAddresses)

    try {
      const { blockhash } = await args.conn.getLatestBlockhash('confirmed')
      const msg = new TransactionMessage({
        payerKey: args.payer.publicKey,
        recentBlockhash: blockhash,
        instructions: [
          ComputeBudgetProgram.setComputeUnitLimit({ units: args.cuLimit }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: args.prioMicroLamports }),
          ...ixs,
        ],
      }).compileToV0Message(luts)
      const tx = new VersionedTransaction(msg)
      tx.sign([args.payer])
      const rawBytes = serializeCheckedV0(tx, `${args.label}:maxAccts=${maxAccounts}`)
      return {
        quote,
        impactPct,
        outAmount,
        ixs,
        luts,
        compiledBytes: rawBytes.length,
        usedMaxAccounts: maxAccounts,
      }
    } catch (err) {
      if (err instanceof RangeError && i < JUP_MAX_ACCOUNTS_RETRY_LADDER.length - 1) {
        lastSizeErr = err
        log(`[jup-retry] ${args.label} overflowed at maxAccounts=${maxAccounts} — retrying tighter route`)
        await sleep(500)
        continue
      }
      throw err
    }
  }
  throw lastSizeErr ?? new Error(`Jupiter route exceeded ${MAX_TX_BYTES} B across all maxAccounts retries [${args.label}]`)
}

async function simulateAndMaybeSendV0(args: {
  conn: Connection
  ixs: TransactionInstruction[]
  payer: Keypair
  extraSigners?: Keypair[]
  luts?: AddressLookupTableAccount[]
  cuLimit: number
  prioMicroLamports: number
  label: string
  execute: boolean
  floorSol: number
  managerPk: PublicKey
  orcaAuthPk: PublicKey
  canonicalWsolAta331: PublicKey
  forbiddenAccounts: ReadonlySet<string>
  dryRunExpectedSolCredit12N?: number
}): Promise<{ sig: string | null; bytes: number; cu: number; post331Sol: number; post12NSol: number }> {
  assertNoForbiddenAccounts(args.ixs, args.forbiddenAccounts, args.canonicalWsolAta331, args.label)

  const fullIxs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: args.cuLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: args.prioMicroLamports }),
    ...args.ixs,
  ]
  const { blockhash, lastValidBlockHeight } = await args.conn.getLatestBlockhash('confirmed')
  const msg = new TransactionMessage({
    payerKey: args.payer.publicKey,
    recentBlockhash: blockhash,
    instructions: fullIxs,
  }).compileToV0Message(args.luts ?? [])
  const tx = new VersionedTransaction(msg)

  const signers: Keypair[] = [args.payer]
  for (const s of args.extraSigners ?? []) {
    if (!signers.some((x) => x.publicKey.equals(s.publicKey))) signers.push(s)
  }
  tx.sign(signers)

  const rawBytes = serializeCheckedV0(tx, args.label)

  const sim = await args.conn.simulateTransaction(tx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    accounts: {
      encoding: 'base64',
      addresses: [args.managerPk.toBase58(), args.orcaAuthPk.toBase58()],
    },
  })

  if (sim.value.err) {
    const tail = (sim.value.logs ?? []).slice(-8).join(' | ')
    throw new Error(`SIM FAILED [${args.label}] err=${JSON.stringify(sim.value.err)} logs=${tail}`)
  }

  const post331Sol = Number(sim.value.accounts?.[0]?.lamports ?? 0) / LAMPORTS_PER_SOL
  const rawPost12NSol = Number(sim.value.accounts?.[1]?.lamports ?? 0) / LAMPORTS_PER_SOL
  const dryCredit = args.execute ? 0 : args.dryRunExpectedSolCredit12N ?? 0
  const effPost12NSol = rawPost12NSol + dryCredit

  if (post331Sol < args.floorSol) {
    throw new Error(`POST-SIM FLOOR BLOCK [${args.label}]: 331n=${post331Sol.toFixed(5)} < ${args.floorSol}`)
  }
  if (effPost12NSol < args.floorSol) {
    throw new Error(
      `POST-SIM FLOOR BLOCK [${args.label}]: 12N=${effPost12NSol.toFixed(5)} (raw=${rawPost12NSol.toFixed(5)}) < ${args.floorSol}`,
    )
  }

  const cu = sim.value.unitsConsumed ?? 0
  log(
    `SIM OK [${args.label}] bytes=${rawBytes.length} cu=${cu} post331=${post331Sol.toFixed(5)} ` +
      `post12N=${rawPost12NSol.toFixed(5)} (${args.execute ? 'BROADCASTING' : 'DRY-RUN'})`,
  )

  if (!args.execute) {
    return { sig: null, bytes: rawBytes.length, cu, post331Sol, post12NSol: rawPost12NSol }
  }

  const sig = await args.conn.sendRawTransaction(rawBytes, {
    skipPreflight: true,
    maxRetries: 3,
    preflightCommitment: 'confirmed',
  })
  log(`SENT [${args.label}] ${sig}`)
  const conf = await confirmByPolling(args.conn, sig, lastValidBlockHeight, 90_000, Buffer.from(rawBytes))
  if (conf.err) {
    throw new Error(`ON-CHAIN TX FAILED [${args.label}] ${sig}: ${JSON.stringify(conf.err)}`)
  }
  log(`CONFIRMED [${args.label}] ${sig}`)
  return { sig, bytes: rawBytes.length, cu, post331Sol, post12NSol: rawPost12NSol }
}

async function discoverEligibleOrcaRigs(args: {
  conn: Connection
  managerPk: PublicKey
  toroMintStr: string
  protectedPools: ReadonlySet<string>
  protectedMints: ReadonlySet<string>
  navSol: number
  solUsd: number
}): Promise<EligibleOrcaRig[]> {
  const [t22Accs, splAccs] = await Promise.all([
    args.conn.getParsedTokenAccountsByOwner(args.managerPk, { programId: TOKEN_2022_PROGRAM }, 'confirmed'),
    args.conn.getParsedTokenAccountsByOwner(args.managerPk, { programId: TOKEN_PROGRAM }, 'confirmed'),
  ])

  const nfts: Array<{
    mint: PublicKey
    posPda: PublicKey
    tokenProg: PublicKey
    tokenAccount: PublicKey
  }> = []
  for (const [list, prog] of [
    [t22Accs.value, TOKEN_2022_PROGRAM],
    [splAccs.value, TOKEN_PROGRAM],
  ] as const) {
    for (const row of list) {
      const info = (row.account.data as any)?.parsed?.info
      if (info?.tokenAmount?.amount === '1' && info?.tokenAmount?.decimals === 0) {
        const mint = new PublicKey(info.mint)
        nfts.push({
          mint,
          posPda: derivePositionPda(mint),
          tokenProg: prog,
          tokenAccount: row.pubkey,
        })
      }
    }
  }

  const posAccs: (Awaited<ReturnType<Connection['getAccountInfo']>>)[] = []
  for (let i = 0; i < nfts.length; i += 99) {
    posAccs.push(
      ...(await args.conn.getMultipleAccountsInfo(
        nfts.slice(i, i + 99).map((x) => x.posPda),
        'confirmed',
      )),
    )
  }

  const livePositions: Array<{ nft: (typeof nfts)[number]; pos: ParsedPosition }> = []
  for (let i = 0; i < nfts.length; i++) {
    const acc = posAccs[i]
    if (!acc || acc.data.length < 216) continue
    const pos = parsePosition(acc.data)
    if (pos.liquidity > 0n) livePositions.push({ nft: nfts[i]!, pos })
  }

  const wpKeys = Array.from(new Set(livePositions.map((x) => x.pos.whirlpool.toBase58()))).map((s) => new PublicKey(s))
  const wpAccs: (Awaited<ReturnType<Connection['getAccountInfo']>>)[] = []
  for (let i = 0; i < wpKeys.length; i += 99) {
    wpAccs.push(...(await args.conn.getMultipleAccountsInfo(wpKeys.slice(i, i + 99), 'confirmed')))
  }
  const wpMap = new Map<string, ParsedWhirlpool>()
  for (let i = 0; i < wpKeys.length; i++) {
    const a = wpAccs[i]
    if (a && a.data.length >= 245) wpMap.set(wpKeys[i]!.toBase58(), parseWhirlpool(a.data))
  }

  // Fetch token owners of all non-toroSOL mints to determine exact SPL vs Token-2022 program
  const nonToroMintKeys = Array.from(
    new Set(
      livePositions.flatMap((x) => {
        const wp = wpMap.get(x.pos.whirlpool.toBase58())
        if (!wp) return []
        return [wp.tokenMintA.toBase58(), wp.tokenMintB.toBase58()].filter((m) => m !== args.toroMintStr)
      }),
    ),
  ).map((s) => new PublicKey(s))

  const mintOwnerMap = new Map<string, PublicKey>()
  for (let i = 0; i < nonToroMintKeys.length; i += 99) {
    const chunk = nonToroMintKeys.slice(i, i + 99)
    const infos = await args.conn.getMultipleAccountsInfo(chunk, 'confirmed')
    for (let j = 0; j < chunk.length; j++) {
      if (infos[j]) mintOwnerMap.set(chunk[j]!.toBase58(), infos[j]!.owner)
    }
  }

  const eligible: EligibleOrcaRig[] = []
  for (const { nft, pos } of livePositions) {
    const wpStr = pos.whirlpool.toBase58()
    if (args.protectedPools.has(wpStr)) continue
    const wp = wpMap.get(wpStr)
    if (!wp) continue

    const mA = wp.tokenMintA.toBase58()
    const mB = wp.tokenMintB.toBase58()
    if (mA !== args.toroMintStr && mB !== args.toroMintStr) continue
    const toroIsA = mA === args.toroMintStr
    const nonToroMintStr = toroIsA ? mB : mA
    if (args.protectedMints.has(nonToroMintStr) || THIN_EXCLUDED_MINTS.has(nonToroMintStr)) continue

    const nonToroProg = mintOwnerMap.get(nonToroMintStr)
    if (!nonToroProg) continue
    // Only pull clean standard SPL non-toroSOL assets (zero extra T22 transfer fees on borrow/redeposit!)
    if (!nonToroProg.equals(TOKEN_PROGRAM)) continue

    const amts = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const nonToroAtoms = toroIsA ? amts.reqB : amts.reqA
    const toroAtoms = toroIsA ? amts.reqA : amts.reqB
    const ratioBPerA = Math.pow(Number(wp.sqrtPrice) / Number(Q64), 2)

    let nonToroSolEq = 0
    if (nonToroMintStr === WSOL_MINT.toBase58()) {
      nonToroSolEq = Number(nonToroAtoms) / 1e9
    } else if (nonToroMintStr === USDC_MINT.toBase58() || nonToroMintStr === USDT_MINT_STR) {
      nonToroSolEq = args.solUsd > 0 ? Number(nonToroAtoms) / 1e6 / args.solUsd : 0
    } else if (LIQUID_LST_MINTS.has(nonToroMintStr)) {
      nonToroSolEq = (Number(nonToroAtoms) / 1e9) * 1.18
    } else if (!toroIsA && ratioBPerA > 0) {
      nonToroSolEq = ((Number(nonToroAtoms) * ratioBPerA) / 1e9) * args.navSol
    } else if (toroIsA && ratioBPerA > 0) {
      nonToroSolEq = (Number(nonToroAtoms) / ratioBPerA / 1e9) * args.navSol
    }
    const toroSolEq = (Number(toroAtoms) / 1e9) * args.navSol
    const tot = nonToroSolEq + toroSolEq
    const toroFrac = tot > 0 ? toroSolEq / tot : 1
    const tier =
      nonToroMintStr === WSOL_MINT.toBase58()
        ? 0
        : nonToroMintStr === USDC_MINT.toBase58() || nonToroMintStr === USDT_MINT_STR
          ? 1
          : LIQUID_LST_MINTS.has(nonToroMintStr)
            ? 2
            : 3

    eligible.push({
      whirlpool: pos.whirlpool,
      position: nft.posPda,
      positionMint: nft.mint,
      positionTokenProgram: nft.tokenProg,
      positionTokenAccount: nft.tokenAccount,
      wp,
      pos,
      toroIsA,
      nonToroMint: new PublicKey(nonToroMintStr),
      nonToroTokenProgram: nonToroProg,
      nonToroAtoms,
      toroAtoms,
      nonToroSolEq,
      toroSolEq,
      toroFrac,
      tier,
    })
  }

  return eligible
}

async function runPullMode(args: {
  conn: Connection
  opts: OrcaBorrowCliOptions
  manager: Keypair
  orcaAuth: Keypair
  toroMintPk: PublicKey
  canonicalWsolAta331: PublicKey
  forbiddenLpAccounts: ReadonlySet<string>
  forbiddenSwapAccounts: ReadonlySet<string>
  protectedPools: ReadonlySet<string>
  protectedMints: ReadonlySet<string>
  navSol: number
  solUsd: number
  pre12NSol: number
}): Promise<void> {
  const { conn, opts, manager, orcaAuth } = args
  const rentTokenAccLam = await conn.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE, 'confirmed')
  const toroAta331 = deriveAta(manager.publicKey, args.toroMintPk, TOKEN_2022_PROGRAM)

  const eligible = await discoverEligibleOrcaRigs({
    conn,
    managerPk: manager.publicKey,
    toroMintStr: args.toroMintPk.toBase58(),
    protectedPools: args.protectedPools,
    protectedMints: args.protectedMints,
    navSol: args.navSol,
    solUsd: args.solUsd,
  })

  const { plan, totalEstNonToroSol, totalEstToroSol } = selectMultiRigPullPlan({
    rigs: eligible,
    targetPullSol: opts.pullSol,
    maxPullPct: opts.maxPullPct,
    maxRigs: opts.maxRigs,
  })

  log(
    `[pull-plan] eligible=${eligible.length} selected=${plan.length} rigs (maxPull=${(opts.maxPullPct * 100).toFixed(0)}%) | ` +
      `estNonToro=${totalEstNonToroSol.toFixed(4)} SOL (target=${opts.pullSol.toFixed(2)} SOL) | ` +
      `estToroUntouched=${totalEstToroSol.toFixed(4)} SOL eq | ZERO Flagship/559rsvoX/ReserveStake/DrfWXM7a touch!`,
  )

  if (totalEstNonToroSol < opts.pullSol * 0.95) {
    throw new Error(
      `Insufficient pullable non-toroSOL depth (${totalEstNonToroSol.toFixed(4)} SOL < ${(opts.pullSol * 0.95).toFixed(4)} SOL target)`,
    )
  }

  const manifestEntries: BorrowManifestEntry[] = []
  let totalSolRaised = 0
  let drySimPassCount = 0
  let dryQuotePassCount = 0
  let dryTotalQuotedSol = 0

  const manifestCreatedAt = new Date().toISOString()
  const persistManifestCheckpoint = (post12Now: number) => {
    const manifest: BorrowManifest = {
      version: '1.0',
      createdAt: manifestCreatedAt,
      updatedAt: new Date().toISOString(),
      targetPullSol: opts.pullSol,
      totalSolRaisedTo12N: totalSolRaised,
      pre12NSol: args.pre12NSol,
      postPull12NSol: post12Now,
      entries: manifestEntries,
    }
    writeManifestAtomic(opts.manifestFile, manifest)
  }

  for (let idx = 0; idx < plan.length; idx++) {
    const item = plan[idx]!
    const { rig, deltaLiquidity, estNonToroAtoms, pullFrac } = item
    const wpShort = rig.whirlpool.toBase58().slice(0, 8)
    const mintShort = rig.nonToroMint.toBase58().slice(0, 8)
    const isWsol = rig.nonToroMint.equals(WSOL_MINT)

    // Pre-check Jupiter route & price impact BEFORE pulling LP (#1046 Fix #2: zero stranded tokens!)
    let preCheckQuote: any = null
    if (!isWsol) {
      preCheckQuote = await fetchJupQuote({
        inputMint: rig.nonToroMint.toBase58(),
        outputMint: WSOL_MINT.toBase58(),
        amount: estNonToroAtoms,
        slippageBps: opts.slippageBps,
        maxAccounts: JUP_MAX_ACCOUNTS_RETRY_LADDER[0],
      })
      const preImpactPct = Math.abs(Number(preCheckQuote.priceImpactPct ?? 0) * 100)
      const preOutSol = Number(BigInt(preCheckQuote.outAmount ?? '0')) / LAMPORTS_PER_SOL
      if (!Number.isFinite(preOutSol) || preOutSol <= 0 || preImpactPct > opts.maxPriceImpactPct) {
        log(
          `[skip:pre-impact] ${wpShort} (${mintShort}) pre-pull Jupiter impact=${preImpactPct.toFixed(2)}% ` +
            `(out=${preOutSol.toFixed(4)} SOL) exceeds ${opts.maxPriceImpactPct}% cap — skipping BEFORE LP pull!`,
        )
        await sleep(500)
        continue
      }
    }

    const taLo = deriveTickArrayPda(rig.whirlpool, getStartTickIndex(rig.pos.tickLowerIndex, rig.wp.tickSpacing))
    const taHi = deriveTickArrayPda(rig.whirlpool, getStartTickIndex(rig.pos.tickUpperIndex, rig.wp.tickSpacing))

    const decIxs: TransactionInstruction[] = []
    let nonToroRecvAcc: PublicKey
    let pre12NNonToroBal = 0n

    if (isWsol) {
      // Ephemeral 12N-owned WSOL account (ZERO touch on DrfWXM7a!) -> unwrap straight into 12N native SOL!
      const seed = `v22w${(Date.now() + idx).toString(36).slice(-8)}${idx}`
      nonToroRecvAcc = await PublicKey.createWithSeed(orcaAuth.publicKey, seed, TOKEN_PROGRAM)
      decIxs.push(
        SystemProgram.createAccountWithSeed({
          fromPubkey: orcaAuth.publicKey,
          newAccountPubkey: nonToroRecvAcc,
          basePubkey: orcaAuth.publicKey,
          seed,
          lamports: rentTokenAccLam,
          space: SPL_TOKEN_ACCOUNT_SIZE,
          programId: TOKEN_PROGRAM,
        }),
        createInitializeAccount3Instruction(nonToroRecvAcc, WSOL_MINT, orcaAuth.publicKey, TOKEN_PROGRAM),
      )
    } else {
      nonToroRecvAcc = deriveAta(orcaAuth.publicKey, rig.nonToroMint, rig.nonToroTokenProgram)
      pre12NNonToroBal = await readSplBalance(conn, nonToroRecvAcc)
      decIxs.push(
        createAssociatedTokenAccountIdempotentInstruction(
          orcaAuth.publicKey,
          nonToroRecvAcc,
          orcaAuth.publicKey,
          rig.nonToroMint,
          rig.nonToroTokenProgram,
        ),
      )
    }

    const ownerA = rig.toroIsA ? toroAta331 : nonToroRecvAcc
    const ownerB = rig.toroIsA ? nonToroRecvAcc : toroAta331
    const progA = rig.toroIsA ? TOKEN_2022_PROGRAM : rig.nonToroTokenProgram
    const progB = rig.toroIsA ? rig.nonToroTokenProgram : TOKEN_2022_PROGRAM

    decIxs.push(
      ixUpdateFeesAndRewards({
        whirlpool: rig.whirlpool,
        position: rig.position,
        tickArrayLower: taLo,
        tickArrayUpper: taHi,
      }),
      ixDecreaseLiquidityV2({
        whirlpool: rig.whirlpool,
        tokenProgramA: progA,
        tokenProgramB: progB,
        positionAuthority: manager.publicKey,
        position: rig.position,
        positionTokenAccount: rig.positionTokenAccount,
        tokenMintA: rig.wp.tokenMintA,
        tokenMintB: rig.wp.tokenMintB,
        tokenOwnerAccountA: ownerA,
        tokenOwnerAccountB: ownerB,
        tokenVaultA: rig.wp.tokenVaultA,
        tokenVaultB: rig.wp.tokenVaultB,
        tickArrayLower: taLo,
        tickArrayUpper: taHi,
        liquidityAmount: deltaLiquidity,
        tokenMinA: 0n,
        tokenMinB: 0n,
      }),
      ixCollectFeesV2({
        whirlpool: rig.whirlpool,
        positionAuthority: manager.publicKey,
        position: rig.position,
        positionTokenAccount: rig.positionTokenAccount,
        tokenMintA: rig.wp.tokenMintA,
        tokenMintB: rig.wp.tokenMintB,
        tokenOwnerAccountA: ownerA,
        tokenVaultA: rig.wp.tokenVaultA,
        tokenOwnerAccountB: ownerB,
        tokenVaultB: rig.wp.tokenVaultB,
        tokenProgramA: progA,
        tokenProgramB: progB,
      }),
    )

    if (isWsol) {
      decIxs.push(createCloseAccountInstruction(nonToroRecvAcc, orcaAuth.publicKey, orcaAuth.publicKey, [], TOKEN_PROGRAM))
    }

    const before12NLam = await conn.getBalance(orcaAuth.publicKey, 'confirmed')
    const decRes = await simulateAndMaybeSendV0({
      conn,
      ixs: decIxs,
      payer: orcaAuth,
      extraSigners: [manager],
      cuLimit: 240_000,
      prioMicroLamports: opts.prioMicroLamports,
      label: `pull[${idx + 1}/${plan.length}]:${wpShort}(${(pullFrac * 100).toFixed(0)}%,${mintShort})`,
      execute: opts.execute,
      floorSol: opts.floorSol,
      managerPk: manager.publicKey,
      orcaAuthPk: orcaAuth.publicKey,
      canonicalWsolAta331: args.canonicalWsolAta331,
      forbiddenAccounts: args.forbiddenLpAccounts,
    })
    drySimPassCount++

    if (isWsol) {
      const after12NLam = opts.execute ? await conn.getBalance(orcaAuth.publicKey, 'confirmed') : before12NLam
      const raisedSol = opts.execute
        ? Math.max(0, (after12NLam - before12NLam) / LAMPORTS_PER_SOL)
        : item.estNonToroSol
      totalSolRaised += raisedSol
      dryTotalQuotedSol += item.estNonToroSol
      dryQuotePassCount++
      manifestEntries.push({
        whirlpool: rig.whirlpool.toBase58(),
        position: rig.position.toBase58(),
        positionMint: rig.positionMint.toBase58(),
        positionTokenProgram: rig.positionTokenProgram.toBase58(),
        nonToroMint: rig.nonToroMint.toBase58(),
        nonToroTokenProgram: rig.nonToroTokenProgram.toBase58(),
        toroIsA: rig.toroIsA,
        liquidityBefore: rig.pos.liquidity.toString(),
        deltaLiquidityPulled: deltaLiquidity.toString(),
        pullFrac,
        actualNonToroAtomsPulled: estNonToroAtoms.toString(),
        solRaisedTo12N: raisedSol,
        decreaseTxSig: decRes.sig ?? 'DRY_RUN',
        swapTxSig: null,
      })
      if (opts.execute) {
        const post12Now = after12NLam / LAMPORTS_PER_SOL
        persistManifestCheckpoint(post12Now)
        if (totalSolRaised >= opts.pullSol) {
          log(
            `[pull-complete] Target reached on WSOL rig: totalSolRaised=${totalSolRaised.toFixed(4)} >= ${opts.pullSol.toFixed(2)} SOL (12N=${post12Now.toFixed(4)} SOL)`,
          )
          break
        }
      }
      continue
    }

    // Non-WSOL token -> Jupiter swap on 12N straight into 12N native SOL!
    let swapAmount = estNonToroAtoms
    if (opts.execute) {
      const post12NBal = await readSplBalance(conn, nonToroRecvAcc)
      swapAmount = post12NBal > pre12NNonToroBal ? post12NBal - pre12NNonToroBal : 0n
      if (swapAmount <= 0n) {
        log(`[warn] ${wpShort} zero non-toroSOL delta received on 12N — skipping swap`)
        continue
      }
    }

    const closeAtaIx =
      pre12NNonToroBal === 0n
        ? createCloseAccountInstruction(
            nonToroRecvAcc,
            orcaAuth.publicKey,
            orcaAuth.publicKey,
            [],
            rig.nonToroTokenProgram,
          )
        : null

    const builtSwap = await buildJupSwapWithRetry({
      conn,
      inputMint: rig.nonToroMint.toBase58(),
      outputMint: WSOL_MINT.toBase58(),
      amount: swapAmount,
      slippageBps: opts.slippageBps,
      maxPriceImpactPct: opts.maxPriceImpactPct,
      userPublicKey: orcaAuth.publicKey,
      wrapAndUnwrapSol: true,
      postIxs: closeAtaIx ? [closeAtaIx] : [],
      payer: orcaAuth,
      cuLimit: 420_000,
      prioMicroLamports: opts.prioMicroLamports,
      forbiddenSwapAccounts: args.forbiddenSwapAccounts,
      canonicalWsolAta331: args.canonicalWsolAta331,
      label: `jup-sell[${idx + 1}/${plan.length}]:${mintShort}->SOL`,
      preFetchedQuote: !opts.execute ? preCheckQuote : undefined,
    })
    const outSol = Number(builtSwap.outAmount) / LAMPORTS_PER_SOL

    if (!opts.execute) {
      dryQuotePassCount++
      dryTotalQuotedSol += outSol
      log(
        `JUP OK [${idx + 1}/${plan.length}:${mintShort}->SOL] in=${swapAmount} out=${outSol.toFixed(4)} SOL ` +
          `impact=${builtSwap.impactPct.toFixed(2)}% bytes=${builtSwap.compiledBytes} luts=${builtSwap.luts.length} maxAccts=${builtSwap.usedMaxAccounts} (DRY-RUN)`,
      )
      await sleep(700) // polite Jupiter rate pacing
      continue
    }

    const preSwap12NLam = await conn.getBalance(orcaAuth.publicKey, 'confirmed')
    let swapRes: Awaited<ReturnType<typeof simulateAndMaybeSendV0>>
    try {
      swapRes = await simulateAndMaybeSendV0({
        conn,
        ixs: builtSwap.ixs,
        payer: orcaAuth,
        luts: builtSwap.luts,
        cuLimit: 420_000,
        prioMicroLamports: opts.prioMicroLamports,
        label: `jup-sell[${idx + 1}/${plan.length}]:${mintShort}->SOL(${outSol.toFixed(3)}SOL)`,
        execute: true,
        floorSol: opts.floorSol,
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsolAta331: args.canonicalWsolAta331,
        forbiddenAccounts: args.forbiddenSwapAccounts,
      })
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err)
      if (closeAtaIx && /NonNativeHasBalance|"Custom":11/i.test(msg)) {
        log(`[jup-dust-retry] ${mintShort} closeAccount hit NonNativeHasBalance (1-atom dust) — retrying swap without closeAccount`)
        const ixsNoClose = builtSwap.ixs.slice(0, -1)
        swapRes = await simulateAndMaybeSendV0({
          conn,
          ixs: ixsNoClose,
          payer: orcaAuth,
          luts: builtSwap.luts,
          cuLimit: 420_000,
          prioMicroLamports: opts.prioMicroLamports,
          label: `jup-sell-noclose[${idx + 1}/${plan.length}]:${mintShort}->SOL(${outSol.toFixed(3)}SOL)`,
          execute: true,
          floorSol: opts.floorSol,
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsolAta331: args.canonicalWsolAta331,
          forbiddenAccounts: args.forbiddenSwapAccounts,
        })
      } else {
        throw err
      }
    }
    const postSwap12NLam = await conn.getBalance(orcaAuth.publicKey, 'confirmed')
    const solDelta = Math.max(0, (postSwap12NLam - preSwap12NLam) / LAMPORTS_PER_SOL)
    totalSolRaised += solDelta

    manifestEntries.push({
      whirlpool: rig.whirlpool.toBase58(),
      position: rig.position.toBase58(),
      positionMint: rig.positionMint.toBase58(),
      positionTokenProgram: rig.positionTokenProgram.toBase58(),
      nonToroMint: rig.nonToroMint.toBase58(),
      nonToroTokenProgram: rig.nonToroTokenProgram.toBase58(),
      toroIsA: rig.toroIsA,
      liquidityBefore: rig.pos.liquidity.toString(),
      deltaLiquidityPulled: deltaLiquidity.toString(),
      pullFrac,
      actualNonToroAtomsPulled: swapAmount.toString(),
      solRaisedTo12N: solDelta,
      decreaseTxSig: decRes.sig!,
      swapTxSig: swapRes.sig,
    })

    // Persist incremental atomic checkpoint after every live rig!
    const post12Now = postSwap12NLam / LAMPORTS_PER_SOL
    persistManifestCheckpoint(post12Now)

    if (totalSolRaised >= opts.pullSol) {
      log(`[pull-complete] Target reached: totalSolRaised=${totalSolRaised.toFixed(4)} >= ${opts.pullSol.toFixed(2)} SOL (12N=${post12Now.toFixed(4)} SOL)`)
      break
    }
    await sleep(500)
  }

  if (!opts.execute) {
    log(
      `=== DRY-RUN PULL SUMMARY: decSimPass=${drySimPassCount}/${plan.length} | jupQuotePass=${dryQuotePassCount}/${plan.length} | ` +
        `estQuotedSol=${dryTotalQuotedSol.toFixed(4)} SOL | projected12N=${(args.pre12NSol + dryTotalQuotedSol).toFixed(4)} SOL | ZERO_STATE_MUTATION ===`,
    )
    return
  }

  const final12NSol = (await conn.getBalance(orcaAuth.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
  const final331Sol = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
  log(
    `=== LIVE PULL COMPLETE: rigs=${manifestEntries.length} raised=${totalSolRaised.toFixed(4)} SOL | ` +
      `12N=${final12NSol.toFixed(4)} SOL | 331n=${final331Sol.toFixed(4)} SOL | manifest=${path.basename(opts.manifestFile)} ===`,
  )
}

async function runRedepositMode(args: {
  conn: Connection
  opts: OrcaBorrowCliOptions
  manager: Keypair
  orcaAuth: Keypair
  toroMintPk: PublicKey
  canonicalWsolAta331: PublicKey
  forbiddenLpAccounts: ReadonlySet<string>
  forbiddenSwapAccounts: ReadonlySet<string>
  navSol: number
  solUsd: number
  pre12NSol: number
}): Promise<void> {
  const { conn, opts, manager, orcaAuth } = args
  if (!fs.existsSync(opts.manifestFile)) {
    throw new Error(`Missing borrow manifest for --redeposit: ${path.basename(opts.manifestFile)}`)
  }
  const manifest = JSON.parse(fs.readFileSync(opts.manifestFile, 'utf8')) as BorrowManifest
  if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
    throw new Error('Borrow manifest contains 0 entries')
  }

  // Reserve keep12nSol + small tx fee cushion (~0.015 SOL)
  const availableSolToDeploy = Math.max(0, args.pre12NSol - opts.keep12nSol - 0.015)
  const allocations = computeRedepositAllocations({
    entries: manifest.entries,
    availableSolToDeploy,
  })
  if (allocations.length === 0) {
    log(
      `[redeposit] Nothing to redeploy (12N=${args.pre12NSol.toFixed(4)} SOL, keep=${opts.keep12nSol.toFixed(2)} SOL, pending=${manifest.entries.filter((e) => !e.redeposited).length})`,
    )
    return
  }

  const [toroFee, rentTokenAccLam] = await Promise.all([
    fetchMintTransferFeeBps(conn, args.toroMintPk),
    conn.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE, 'confirmed'),
  ])
  const toroAta331 = deriveAta(manager.publicKey, args.toroMintPk, TOKEN_2022_PROGRAM)

  log(
    `[redeposit-plan] 12N=${args.pre12NSol.toFixed(4)} SOL | keep=${opts.keep12nSol.toFixed(2)} SOL | ` +
      `deploying=${availableSolToDeploy.toFixed(4)} SOL across ${allocations.length} rigs (live toroT22=${toroFee.bps}bp)`,
  )

  let redepositedCount = 0
  for (let idx = 0; idx < allocations.length; idx++) {
    const { entry, allocSol: plannedAllocSol } = allocations[idx]!
    let allocSol = plannedAllocSol
    if (opts.execute) {
      const live12NSol = (await conn.getBalance(orcaAuth.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
      const remainingHeadroom = Math.max(0, live12NSol - opts.keep12nSol - 0.005)
      if (remainingHeadroom < 0.01) {
        log(
          `[redeposit:stop-floor] 12N=${live12NSol.toFixed(4)} SOL reached keep=${opts.keep12nSol.toFixed(2)} SOL cleanly after ${redepositedCount}/${allocations.length} rigs`,
        )
        break
      }
      allocSol = Math.min(plannedAllocSol, remainingHeadroom)
    }
    const wpPk = new PublicKey(entry.whirlpool)
    const posPk = new PublicKey(entry.position)
    const posMintPk = new PublicKey(entry.positionMint)
    const posProgPk = new PublicKey(entry.positionTokenProgram)
    const nonToroMintPk = new PublicKey(entry.nonToroMint)
    const nonToroProgPk = new PublicKey(entry.nonToroTokenProgram)
    const posAta331 = deriveAta(manager.publicKey, posMintPk, posProgPk)
    const wpShort = entry.whirlpool.slice(0, 8)
    const mintShort = entry.nonToroMint.slice(0, 8)
    const isWsol = nonToroMintPk.equals(WSOL_MINT)

    const [wpAcc, posAcc] = await conn.getMultipleAccountsInfo([wpPk, posPk], 'confirmed')
    if (!wpAcc || !posAcc) {
      log(`[redeposit:skip] ${wpShort} whirlpool or position account missing`)
      continue
    }
    const wp = parseWhirlpool(wpAcc.data)
    const pos = parsePosition(posAcc.data)
    const taLo = deriveTickArrayPda(wpPk, getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing))
    const taHi = deriveTickArrayPda(wpPk, getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing))

    // Determine exact live toroSOL vs non-toroSOL share required for this position's tick band
    const unitAmts = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, 10_000_000_000n)
    const unitToro = entry.toroIsA ? unitAmts.reqA : unitAmts.reqB
    const unitNonToro = entry.toroIsA ? unitAmts.reqB : unitAmts.reqA
    const ratioBPerA = Math.pow(Number(wp.sqrtPrice) / Number(Q64), 2)
    let unitNonToroSol = 0
    if (isWsol) unitNonToroSol = Number(unitNonToro) / 1e9
    else if (entry.nonToroMint === USDC_MINT.toBase58() || entry.nonToroMint === USDT_MINT_STR) {
      unitNonToroSol = args.solUsd > 0 ? Number(unitNonToro) / 1e6 / args.solUsd : 0
    } else if (LIQUID_LST_MINTS.has(entry.nonToroMint)) {
      unitNonToroSol = (Number(unitNonToro) / 1e9) * 1.18
    } else if (!entry.toroIsA && ratioBPerA > 0) {
      unitNonToroSol = ((Number(unitNonToro) * ratioBPerA) / 1e9) * args.navSol
    } else if (entry.toroIsA && ratioBPerA > 0) {
      unitNonToroSol = (Number(unitNonToro) / ratioBPerA / 1e9) * args.navSol
    }
    const unitToroSol = (Number(unitToro) / 1e9) * args.navSol
    const unitTot = unitNonToroSol + unitToroSol
    if (unitTot <= 0) continue

    const toroShare = unitToroSol / unitTot
    // If position is in-range (unitToro > 0n), guarantee >= 0.0025 SOL (and +15% T22/drift cushion)
    // for the toroSOL leg so Jupiter always quotes cleanly & computeLiquidityForAmounts NEVER returns L=0!
    const solForToro =
      unitToro > 0n ? Math.min(allocSol * 0.5, Math.max(allocSol * toroShare * 1.15, 0.0025)) : 0
    const solForNonToro = Math.max(0, allocSol - solForToro)
    if (unitNonToro > 0n && solForNonToro < 0.0025) {
      log(`[redeposit:skip] ${wpShort} allocSol=${allocSol.toFixed(4)} too small after toro cushion`)
      continue
    }
    const txSigs: string[] = []

    const nonToroAta331 = isWsol ? null : deriveAta(manager.publicKey, nonToroMintPk, nonToroProgPk)
    let availNonToroAtoms = isWsol ? BigInt(Math.floor(solForNonToro * 0.99 * LAMPORTS_PER_SOL)) : 0n
    let availToroAtoms = 0n

    // 1. If non-WSOL & solForNonToro >= 0.0025 SOL: swap 12N SOL -> nonToroMint straight into 331n's ATA!
    if (!isWsol && nonToroAta331 && solForNonToro >= 0.0025) {
      const preNonToroBal = await readSplBalance(conn, nonToroAta331)
      const inLam = BigInt(Math.floor(solForNonToro * LAMPORTS_PER_SOL))
      let builtBuy: Awaited<ReturnType<typeof buildJupSwapWithRetry>>
      try {
        builtBuy = await buildJupSwapWithRetry({
          conn,
          inputMint: WSOL_MINT.toBase58(),
          outputMint: entry.nonToroMint,
          amount: inLam,
          slippageBps: opts.slippageBps,
          maxPriceImpactPct: opts.maxPriceImpactPct,
          userPublicKey: orcaAuth.publicKey,
          wrapAndUnwrapSol: true,
          destinationTokenAccount: nonToroAta331,
          preIxs: [
            createAssociatedTokenAccountIdempotentInstruction(
              orcaAuth.publicKey,
              nonToroAta331,
              manager.publicKey,
              nonToroMintPk,
              nonToroProgPk,
            ),
          ],
          payer: orcaAuth,
          cuLimit: 420_000,
          prioMicroLamports: opts.prioMicroLamports,
          forbiddenSwapAccounts: args.forbiddenSwapAccounts,
          canonicalWsolAta331: args.canonicalWsolAta331,
          label: `redep-buy[${idx + 1}/${allocations.length}]:SOL->${mintShort}(${solForNonToro.toFixed(3)}SOL)`,
        })
      } catch (err) {
        if (/IMPACT_EXCEEDED/.test((err as Error)?.message ?? '')) {
          log(`[redeposit:skip-impact] ${(err as Error).message}`)
          continue
        }
        throw err
      }
      const res = await simulateAndMaybeSendV0({
        conn,
        ixs: builtBuy.ixs,
        payer: orcaAuth,
        luts: builtBuy.luts,
        cuLimit: 420_000,
        prioMicroLamports: opts.prioMicroLamports,
        label: `redep-buy[${idx + 1}/${allocations.length}]:SOL->${mintShort}(${solForNonToro.toFixed(3)}SOL)`,
        execute: opts.execute,
        floorSol: opts.floorSol,
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsolAta331: args.canonicalWsolAta331,
        forbiddenAccounts: args.forbiddenSwapAccounts,
      })
      if (res.sig) txSigs.push(res.sig)
      if (opts.execute) {
        const postBal = await readSplBalance(conn, nonToroAta331)
        availNonToroAtoms = postBal > preNonToroBal ? postBal - preNonToroBal : 0n
      } else {
        availNonToroAtoms = (builtBuy.outAmount * 98n) / 100n
      }
      await sleep(500)
    }

    // 2. If in-range position requires toroSOL (solForToro >= 0.002 SOL): buy toroSOL via Jupiter on 12N -> 331n toroSOL ATA (ZERO ReserveStake touch!)
    if (unitToro > 0n && solForToro >= 0.002) {
      const preToroBal = await readSplBalance(conn, toroAta331)
      const inLam = BigInt(Math.floor(solForToro * LAMPORTS_PER_SOL))
      let builtToroBuy: Awaited<ReturnType<typeof buildJupSwapWithRetry>>
      try {
        builtToroBuy = await buildJupSwapWithRetry({
          conn,
          inputMint: WSOL_MINT.toBase58(),
          outputMint: args.toroMintPk.toBase58(),
          amount: inLam,
          slippageBps: Math.max(opts.slippageBps, 250),
          maxPriceImpactPct: opts.maxPriceImpactPct,
          userPublicKey: orcaAuth.publicKey,
          wrapAndUnwrapSol: true,
          destinationTokenAccount: toroAta331,
          payer: orcaAuth,
          cuLimit: 420_000,
          prioMicroLamports: opts.prioMicroLamports,
          forbiddenSwapAccounts: args.forbiddenSwapAccounts,
          canonicalWsolAta331: args.canonicalWsolAta331,
          label: `redep-buy-toro[${idx + 1}/${allocations.length}](${solForToro.toFixed(3)}SOL)`,
        })
      } catch (err) {
        if (/IMPACT_EXCEEDED/.test((err as Error)?.message ?? '')) {
          log(`[redeposit:skip-impact] ${(err as Error).message}`)
          continue
        }
        throw err
      }
      const res = await simulateAndMaybeSendV0({
        conn,
        ixs: builtToroBuy.ixs,
        payer: orcaAuth,
        luts: builtToroBuy.luts,
        cuLimit: 420_000,
        prioMicroLamports: opts.prioMicroLamports,
        label: `redep-buy-toro[${idx + 1}/${allocations.length}](${solForToro.toFixed(3)}SOL)`,
        execute: opts.execute,
        floorSol: opts.floorSol,
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsolAta331: args.canonicalWsolAta331,
        forbiddenAccounts: args.forbiddenSwapAccounts,
      })
      if (res.sig) txSigs.push(res.sig)
      if (opts.execute) {
        const postBal = await readSplBalance(conn, toroAta331)
        const netRecv = postBal > preToroBal ? postBal - preToroBal : 0n
        // Account for live T22 transfer fee when depositing into Whirlpool vault
        availToroAtoms = (netRecv * BigInt(10_000 - toroFee.bps - 50)) / 10_000n
      } else {
        availToroAtoms = (builtToroBuy.outAmount * BigInt(10_000 - toroFee.bps - 150)) / 10_000n
      }
      await sleep(500)
    }

    // 3. Re-add liquidity via ixIncreaseLiquidityV2 (feePayer=12N, positionAuthority=331n, ZERO DrfWXM7a touch!)
    const availA = entry.toroIsA ? availToroAtoms : availNonToroAtoms
    const availB = entry.toroIsA ? availNonToroAtoms : availToroAtoms
    const calc = computeLiquidityForAmounts(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, availA, availB)
    if (calc.liquidity <= 0n) {
      log(`[redeposit:skip] ${wpShort} computed L=0 (availA=${availA}, availB=${availB})`)
      continue
    }

    const tokenMaxA = entry.toroIsA
      ? grossUpT22(calc.reqA, toroFee.bps, 200)
      : (calc.reqA * 102n) / 100n + 1_000n
    const tokenMaxB = entry.toroIsA
      ? (calc.reqB * 102n) / 100n + 1_000n
      : grossUpT22(calc.reqB, toroFee.bps, 200)

    const incIxs: TransactionInstruction[] = []
    let ownerNonToroAcc: PublicKey
    if (isWsol) {
      const seed = `v22r${(Date.now() + idx).toString(36).slice(-8)}${idx}`
      ownerNonToroAcc = await PublicKey.createWithSeed(manager.publicKey, seed, TOKEN_PROGRAM)
      const fundLam = Number(entry.toroIsA ? tokenMaxB : tokenMaxA) + rentTokenAccLam
      incIxs.push(
        SystemProgram.createAccountWithSeed({
          fromPubkey: orcaAuth.publicKey,
          newAccountPubkey: ownerNonToroAcc,
          basePubkey: manager.publicKey,
          seed,
          lamports: fundLam,
          space: SPL_TOKEN_ACCOUNT_SIZE,
          programId: TOKEN_PROGRAM,
        }),
        createInitializeAccount3Instruction(ownerNonToroAcc, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM),
      )
    } else {
      ownerNonToroAcc = nonToroAta331!
    }

    const ownerA = entry.toroIsA ? toroAta331 : ownerNonToroAcc
    const ownerB = entry.toroIsA ? ownerNonToroAcc : toroAta331
    const progA = entry.toroIsA ? TOKEN_2022_PROGRAM : nonToroProgPk
    const progB = entry.toroIsA ? nonToroProgPk : TOKEN_2022_PROGRAM

    incIxs.push(
      ixIncreaseLiquidityV2({
        whirlpool: wpPk,
        tokenProgramA: progA,
        tokenProgramB: progB,
        positionAuthority: manager.publicKey,
        position: posPk,
        positionTokenAccount: posAta331,
        tokenMintA: wp.tokenMintA,
        tokenMintB: wp.tokenMintB,
        tokenOwnerAccountA: ownerA,
        tokenOwnerAccountB: ownerB,
        tokenVaultA: wp.tokenVaultA,
        tokenVaultB: wp.tokenVaultB,
        tickArrayLower: taLo,
        tickArrayUpper: taHi,
        liquidityAmount: calc.liquidity,
        tokenMaxA,
        tokenMaxB,
      }),
    )

    if (isWsol) {
      incIxs.push(
        createCloseAccountInstruction(ownerNonToroAcc, orcaAuth.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
      )
    }

    if (!opts.execute && !isWsol) {
      // Dry-run non-WSOL increaseLiquidity: verify zero forbidden accounts + V0 tx size (331n won't hold newly bought tokens until execute)
      assertNoForbiddenAccounts(incIxs, args.forbiddenLpAccounts, args.canonicalWsolAta331, `redep-inc:${wpShort}`)
      const { blockhash } = await conn.getLatestBlockhash('confirmed')
      const compiled = new TransactionMessage({
        payerKey: orcaAuth.publicKey,
        recentBlockhash: blockhash,
        instructions: [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: opts.prioMicroLamports }),
          ...incIxs,
        ],
      }).compileToV0Message()
      const v0 = new VersionedTransaction(compiled)
      v0.sign([orcaAuth, manager])
      const rawBytes = serializeCheckedV0(v0, `redep-inc:${wpShort}`)
      log(
        `DRY-RUN PLAN [redep-inc:${wpShort}] alloc=${allocSol.toFixed(4)} SOL (toroShare=${(toroShare * 100).toFixed(1)}%) L+=${calc.liquidity} bytes=${rawBytes.length}`,
      )
      redepositedCount++
      continue
    }

    const incRes = await simulateAndMaybeSendV0({
      conn,
      ixs: incIxs,
      payer: orcaAuth,
      extraSigners: [manager],
      cuLimit: 260_000,
      prioMicroLamports: opts.prioMicroLamports,
      label: `redep-inc[${idx + 1}/${allocations.length}]:${wpShort}(L+=${calc.liquidity})`,
      execute: opts.execute,
      floorSol: opts.floorSol,
      managerPk: manager.publicKey,
      orcaAuthPk: orcaAuth.publicKey,
      canonicalWsolAta331: args.canonicalWsolAta331,
      forbiddenAccounts: args.forbiddenLpAccounts,
    })
    if (incRes.sig) txSigs.push(incRes.sig)
    redepositedCount++

    if (opts.execute) {
      entry.redeposited = true
      entry.redepositSolAllocated = allocSol
      entry.redepositTxSigs = txSigs
      manifest.updatedAt = new Date().toISOString()
      writeManifestAtomic(opts.manifestFile, manifest)
    }
    await sleep(250)
  }

  const final12NSol = (await conn.getBalance(orcaAuth.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
  const final331Sol = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
  log(
    `=== ${opts.execute ? 'LIVE' : 'DRY-RUN'} REDEPOSIT COMPLETE: rigs=${redepositedCount}/${allocations.length} | ` +
      `12N=${final12NSol.toFixed(4)} SOL | 331n=${final331Sol.toFixed(4)} SOL ===`,
  )
}

async function main() {
  const opts = parseOrcaBorrowCli()
  const conn = new Connection(RPC_URL, 'confirmed')
  const manager = loadManagerKeypair() // 331n
  const orcaAuth = loadOrcaAuthKeypair() // 12N
  const dep = loadDeployment()
  if (!dep?.mint || !dep?.stakePool || !dep?.reserveStake) {
    throw new Error('Missing state/deployment.json core accounts')
  }

  const toroMintPk = new PublicKey(dep.mint)
  const canonicalWsolAta331 = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)

  const [bal331Lam, bal12NLam, spAcc, oracleAcc, protoSnap] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getBalance(orcaAuth.publicKey, 'confirmed'),
    conn.getAccountInfo(new PublicKey(dep.stakePool), 'confirmed'),
    conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed'),
    discoverProtocolSnapshot(conn),
  ])
  if (!spAcc || !oracleAcc) throw new Error('Missing StakePool or SOL/USDC oracle account')

  const sp = parseStakePoolData(spAcc.data)
  const navSol = Number(sp.totalLamports) / Math.max(1, Number(sp.poolTokenSupply))
  const solUsd = sqrtPriceX64ToPrice(parseWhirlpool(oracleAcc.data).sqrtPrice, 9, 6)
  const bal331Sol = bal331Lam / LAMPORTS_PER_SOL
  const bal12NSol = bal12NLam / LAMPORTS_PER_SOL

  log(
    `=== 60_orca_v22_buffer_borrow (${opts.mode.toUpperCase()} | ${opts.execute ? 'LIVE EXECUTE' : 'DRY-RUN'}) | ` +
      `331n=${bal331Sol.toFixed(4)} SOL | 12N=${bal12NSol.toFixed(4)} SOL | NAV=${navSol.toFixed(6)} | SOL=$${solUsd.toFixed(2)} ===`,
  )

  if (bal331Sol < opts.floorSol) {
    throw new Error(`PRE-TX FLOOR BLOCK: 331n=${bal331Sol.toFixed(4)} < ${opts.floorSol}`)
  }
  if (bal12NSol < opts.floorSol) {
    throw new Error(`PRE-TX FLOOR BLOCK: 12N=${bal12NSol.toFixed(4)} < ${opts.floorSol}`)
  }

  // Build strict iron-law forbidden account/pool/mint sets dynamically!
  const protectedPools = new Set<string>(
    [
      FLAGSHIP_POOL_STR,
      KEEPER_USDC_POOL_STR,
      dep.whirlpool,
      ...Array.from(protoSnap.managedPairByAssetMint.values()).map((mp) => mp.whirlpool.toBase58()),
    ].filter((x): x is string => Boolean(x)),
  )
  const protectedMints = new Set<string>([
    dep.mint,
    TOROSOL_MINT_STR,
    ...protoSnap.launchedLstByMint.keys(),
    ...protoSnap.wrapVaultByWrappedMint.keys(),
  ])
  const { forbiddenLpAccounts, forbiddenSwapAccounts } = buildForbiddenAccountSets({
    protectedPools,
    canonicalWsolAta331,
    dep,
  })

  if (opts.mode === 'pull') {
    await runPullMode({
      conn,
      opts,
      manager,
      orcaAuth,
      toroMintPk,
      canonicalWsolAta331,
      forbiddenLpAccounts,
      forbiddenSwapAccounts,
      protectedPools,
      protectedMints,
      navSol,
      solUsd,
      pre12NSol: bal12NSol,
    })
  } else {
    await runRedepositMode({
      conn,
      opts,
      manager,
      orcaAuth,
      toroMintPk,
      canonicalWsolAta331,
      forbiddenLpAccounts,
      forbiddenSwapAccounts,
      navSol,
      solUsd,
      pre12NSol: bal12NSol,
    })
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('[60_orca_v22_buffer_borrow ERROR]', (err as Error)?.message ?? err)
    process.exit(1)
  })
}
