#!/usr/bin/env bun
/**
 * 58_epoch1102_width_depth.ts — Epoch 1102 +1.0067 SOL Exact 50/50 Width & Depth Deployment (#937).
 *
 * Deploys ~0.95 SOL from 12Nqk2jy staging vault (1.3442 SOL -> >= 0.35 SOL post-deploy headroom):
 *   - 50% DEPTH (~0.475 SOL): Deepens 5 live in-range Explicit-WL SOL/toroSOL-beta + protocol clique positions
 *       1. K3 (SOL / toroLST-ARpP, GaTKDnGF)       +0.100 SOL
 *       2. K4 (toroLST-ARpP / toroSOL, qLxb9oJR)   +0.100 SOL
 *       3. SOL / stacc (HjMozQ1A)                   +0.100 SOL
 *       4. stacc / toroSOL (EB6gqgSx)               +0.100 SOL
 *       5. rigB (SOL / toroSOL, ENoKoKnK)           +0.075 SOL
 *   - 50% WIDTH (~0.472 SOL): Launches 4 Round 5B verified-CLEAN pure-SPL Kingmaker rigs on 2JFwRaPC ts=8 proto25
 *       1. VINE       (6AJcP7wuLwmRYLBNbi825wgguaPsWzPBEHcHndpRpump)   ~0.118 SOL (0.050+0.050+rent)
 *       2. TROLL      (5UUH9RTDiSpq6HKS6bp4NdU9PNJpXRXuiw6ShBTBhgH2)   ~0.118 SOL
 *       3. jellyjelly (FeR8VBqNRSUD5NtXAj2n3j1dAHkZHfyDktKuLXD4pump)   ~0.118 SOL
 *       4. ALCH       (HNg5PYJmtqcmzXrv6S9zP1CDKk5BgDuyFBxbvNApump)    ~0.118 SOL
 *     (2Z explicitly SKIPPED due to active mintAuthority per #848!)
 *
 * HARD GUARDRAILS (FAIL-CLOSED):
 *   - Defaults to DRY_RUN=1. Live broadcast requires BOTH `--execute` AND `DRY_RUN=0`.
 *   - Enforces post-tx simulated wallet floors FAIL-CLOSED on EVERY tx (`sigVerify: true, replaceRecentBlockhash: false`):
 *       331n >= 0.25 SOL AND 12Nqk2jy >= 0.35 SOL (throws if RPC omits post-balances!).
 *   - 12Nqk2jy pays ALL tx fees, rent, ephemeral WSOL accounts, and 0bp DepositSol calls (0 SOL spent by 331n!).
 *   - ZERO touches to Flagship (3m5V1Ufe / 88MWfACM), validatorList (9mzC5oFs), Holosol active stake,
 *     canonical 331n WSOL ATA (DrfWXM7a), or ReserveStake withdraw (DepositSol variant 14 credit-only!).
 *   - 0% proceeds split (principal LP deployment).
 *   - Verifies live on-chain SPL owner, mintAuthority=null, freezeAuthority=null on all 4 Width mints before buying.
 *   - Atomically checkpoints every confirmed pool into state/graph_bridge_rigs.json & receipt JSON.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/58_epoch1102_width_depth.ts
 *   DRY_RUN=0 bun run src/58_epoch1102_width_depth.ts --execute
 */

import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Signer,
  StakeProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createInitializeAccountInstruction,
} from '@solana/spl-token'
import fs from 'node:fs'
import path from 'node:path'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  PROJECT_ROOT,
  RPC_URL,
  SOL_USDC_ORACLE_POOL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
} from './config'
import {
  fetchMintTransferFeeBps,
  parseStakePoolData,
  parseValidatorListData,
  validatorStakePairs,
} from './sanctum'
import { confirmByPolling, log, sleep } from './tx'
import {
  alignTickCeil,
  alignTickFloor,
  computeAmountsForLiquidity,
  computeLiquidityForAmounts,
  deriveAta,
  deriveFeeTierPda,
  derivePositionPda,
  deriveTickArrayPda,
  deriveWhirlpoolPda,
  getStartTickIndex,
  ixIncreaseLiquidityV2,
  ixInitializeDynamicTickArray,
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
import {
  TOROSOL_MINT_PK,
  deriveStakePoolWithdrawAuthority,
  discoverProtocolSnapshot,
} from './lib/underlying_safety'
import {
  GRAPH_BRIDGE_RIGS_FILE,
  KINGMAKER_CONFIG,
  KINGMAKER_RIGS_FILE,
  KINGMAKER_TS,
  PROTO_FEE_25,
  PROTOCOL_KINGMAKER_RIGS_FILE,
  assertNoCanonicalWsolTouch,
  assertNoProtectedPoolTouch,
  buildProtectedAccountSet,
} from './lib/auto_kingmaker_seeder'

// =============================================================================
// Constants & Target Specs (#937)
// =============================================================================

export const HARD_MIN_FLOOR_331_SOL = 0.25
export const HARD_MIN_FLOOR_12N_SOL = 0.35
const SPL_TOKEN_ACCOUNT_SIZE = 165
const PRIO_FEE_MICRO_LAMPORTS = 25_000
const TORO_KEEP_CUSHION_ATOMS = 20_000_000n // keep >= 0.02 toroSOL cushion on 331n
const WIDTH_FEE_RATE_30BP = 3_000 // 30bp stationary most-aggro Graph Bridge fee
const WIDTH_LEG_SOL_LAM = 50_000_000n // 0.050 SOL per side = 0.100 SOL LP + ~0.018 rent = ~0.118 SOL/rig

const RECEIPT_FILE = path.join(STATE_DIR, 'epoch1102_width_depth_receipt.json')

const TORO_LST_MINT = new PublicKey('ARpP8tFULRYiqoMmdAi4yMycVEuqgBnMkUbj8qBmE1av')
const STACC_MINT = new PublicKey('8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq')

export interface DepthTargetSpec {
  key: string
  rigId: string
  pair: string
  sourceFile: 'protocol' | 'kingmaker'
  budgetSol: number
}

export const DEPTH_TARGETS: readonly DepthTargetSpec[] = [
  { key: 'depth-k3', rigId: 'proto-k3-sol-torolst', pair: 'SOL / toroLST-ARpP', sourceFile: 'protocol', budgetSol: 0.100 },
  { key: 'depth-k4', rigId: 'proto-k4-torolst-torosol', pair: 'toroLST-ARpP / toroSOL', sourceFile: 'protocol', budgetSol: 0.100 },
  { key: 'depth-stacc-sol', rigId: 'proto-auto-stacc-sol-8dbgsy', pair: 'SOL / stacc', sourceFile: 'protocol', budgetSol: 0.100 },
  { key: 'depth-stacc-torosol', rigId: 'proto-auto-stacc-torosol-8dbgsy', pair: 'stacc / toroSOL', sourceFile: 'protocol', budgetSol: 0.100 },
  { key: 'depth-rigB', rigId: 'sol-toro-funnel', pair: 'SOL / toroSOL', sourceFile: 'kingmaker', budgetSol: 0.075 },
]

export interface WidthTargetSpec {
  symbol: string
  mint: string
  lowPct: number
  highPct: number
}

// Exact #937 / #848 CLEAN pure-SPL Round 5B targets (2Z explicitly excluded due to active mintAuthority!)
export const ROUND_5B_WIDTH_TARGETS: readonly WidthTargetSpec[] = [
  { symbol: 'VINE', mint: '6AJcP7wuLwmRYLBNbi825wgguaPsWzPBEHcHndpRpump', lowPct: -0.30, highPct: 0.35 },
  { symbol: 'TROLL', mint: '5UUH9RTDiSpq6HKS6bp4NdU9PNJpXRXuiw6ShBTBhgH2', lowPct: -0.30, highPct: 0.35 },
  { symbol: 'jellyjelly', mint: 'FeR8VBqNRSUD5NtXAj2n3j1dAHkZHfyDktKuLXD4pump', lowPct: -0.30, highPct: 0.35 },
  { symbol: 'ALCH', mint: 'HNg5PYJmtqcmzXrv6S9zP1CDKk5BgDuyFBxbvNApump', lowPct: -0.30, highPct: 0.35 },
]

// =============================================================================
// Fail-Closed CLI Parser
// =============================================================================

export interface Epoch1102CliOpts {
  execute: boolean
  floor331Sol: number
  floor12NSol: number
  depthOnly: boolean
  widthOnly: boolean
}

export function parseEpoch1102Cli(
  argv: string[] = process.argv.slice(2),
  envDryRun: string | undefined = process.env.DRY_RUN,
): Epoch1102CliOpts {
  let hasExecute = false
  let hasDryRun = false
  let depthOnly = false
  let widthOnly = false
  let floor331Sol = HARD_MIN_FLOOR_331_SOL
  let floor12NSol = HARD_MIN_FLOOR_12N_SOL

  const parseStrictNum = (flag: string, raw: string | undefined): number => {
    if (!raw || raw.trim() === '' || raw.startsWith('--')) {
      throw new Error(`CLI BLOCK: missing numeric value for ${flag}`)
    }
    const n = Number(raw)
    if (!Number.isFinite(n)) throw new Error(`CLI BLOCK: non-finite value for ${flag}: ${raw}`)
    return n
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--execute') hasExecute = true
    else if (arg === '--dry-run' || arg === '--plan') hasDryRun = true
    else if (arg === '--depth-only') depthOnly = true
    else if (arg === '--width-only') widthOnly = true
    else if (arg === '--floor-331') floor331Sol = parseStrictNum('--floor-331', argv[++i])
    else if (arg === '--floor-12n') floor12NSol = parseStrictNum('--floor-12n', argv[++i])
    else throw new Error(`CLI BLOCK: unrecognized flag or positional argument: ${arg}`)
  }

  if (hasExecute && hasDryRun) throw new Error('CLI BLOCK: cannot pass both --execute and --dry-run/--plan')
  if (depthOnly && widthOnly) throw new Error('CLI BLOCK: cannot pass both --depth-only and --width-only')
  if (hasExecute && envDryRun !== '0') throw new Error('CLI BLOCK: --execute requires explicit DRY_RUN=0!')
  if (floor331Sol < HARD_MIN_FLOOR_331_SOL) {
    throw new Error(`CLI BLOCK: --floor-331=${floor331Sol} < hard min ${HARD_MIN_FLOOR_331_SOL} SOL`)
  }
  if (floor12NSol < HARD_MIN_FLOOR_12N_SOL) {
    throw new Error(`CLI BLOCK: --floor-12n=${floor12NSol} < hard min ${HARD_MIN_FLOOR_12N_SOL} SOL`)
  }

  return {
    execute: hasExecute && envDryRun === '0',
    floor331Sol,
    floor12NSol,
    depthOnly,
    widthOnly,
  }
}

// =============================================================================
// Helpers
// =============================================================================

function loadDotEnv() {
  const envPath = path.join(PROJECT_ROOT, '.env')
  if (!fs.existsSync(envPath)) return
  for (const line of fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const k = trimmed.slice(0, eq).trim()
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
    if (!process.env[k]) process.env[k] = v
  }
}

function u64le(v: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v, 0)
  return b
}

function grossUpT22(netAtoms: bigint, feeBps: number, extraBps = 60): bigint {
  if (netAtoms <= 0n) return 0n
  const totalBps = BigInt(Math.min(2500, Math.max(0, feeBps) + extraBps))
  return (netAtoms * 10_000n) / (10_000n - totalBps) + 2n
}

function writeJsonAtomic(filePath: string, obj: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf-8')
  fs.renameSync(tmp, filePath)
}

async function readTokenBalance(conn: Connection, ata: PublicKey): Promise<bigint> {
  const info = await conn.getAccountInfo(ata, 'confirmed')
  if (!info || info.data.length < 72) return 0n
  return Buffer.from(info.data).readBigUInt64LE(64)
}

function ixDepositSolDynamic(args: {
  stakePoolProgram: PublicKey
  stakePool: PublicKey
  reserveStake: PublicKey
  funder: PublicKey
  destinationTokenAccount: PublicKey
  managerFeeAccount: PublicKey
  referrerTokenAccount: PublicKey
  poolMint: PublicKey
  poolTokenProgram: PublicKey
  lamports: bigint
}): TransactionInstruction {
  const [withdrawAuth] = deriveStakePoolWithdrawAuthority(args.stakePool, args.stakePoolProgram)
  return new TransactionInstruction({
    programId: args.stakePoolProgram,
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: true },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.funder, isSigner: true, isWritable: true },
      { pubkey: args.destinationTokenAccount, isSigner: false, isWritable: true },
      { pubkey: args.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.referrerTokenAccount, isSigner: false, isWritable: true },
      { pubkey: args.poolMint, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: args.poolTokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([14]), u64le(args.lamports)]),
  })
}

async function buildStakePoolEpochRefreshIxs(params: {
  conn: Connection
  stakePoolProgram: PublicKey
  stakePool: PublicKey
  sp: ReturnType<typeof parseStakePoolData>
  poolMint: PublicKey
  poolTokenProgram: PublicKey
}): Promise<TransactionInstruction[]> {
  const epochInfo = await params.conn.getEpochInfo('confirmed')
  if (params.sp.lastUpdateEpoch >= BigInt(epochInfo.epoch)) return []
  const [withdrawAuth] = deriveStakePoolWithdrawAuthority(params.stakePool, params.stakePoolProgram)
  const vlAcc = await params.conn.getAccountInfo(params.sp.validatorList, 'confirmed')
  const validators = vlAcc ? parseValidatorListData(Buffer.from(vlAcc.data)) : []
  const pairs = validators.length > 0 ? validatorStakePairs(params.stakePool, validators) : []
  const extraKeys = pairs.flatMap((p) => [
    { pubkey: p.validatorStake, isSigner: false, isWritable: true },
    { pubkey: p.transientStake, isSigner: false, isWritable: true },
  ])
  const updVlData = Buffer.alloc(6)
  updVlData.writeUInt8(6, 0)
  updVlData.writeUInt32LE(0, 1)
  updVlData.writeUInt8(0, 5)
  return [
    new TransactionInstruction({
      programId: params.stakePoolProgram,
      keys: [
        { pubkey: params.stakePool, isSigner: false, isWritable: false },
        { pubkey: withdrawAuth, isSigner: false, isWritable: false },
        { pubkey: params.sp.validatorList, isSigner: false, isWritable: true },
        { pubkey: params.sp.reserveStake, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
        ...extraKeys,
      ],
      data: updVlData,
    }),
    new TransactionInstruction({
      programId: params.stakePoolProgram,
      keys: [
        { pubkey: params.stakePool, isSigner: false, isWritable: true },
        { pubkey: withdrawAuth, isSigner: false, isWritable: false },
        { pubkey: params.sp.validatorList, isSigner: false, isWritable: true },
        { pubkey: params.sp.reserveStake, isSigner: false, isWritable: false },
        { pubkey: params.sp.managerFeeAccount, isSigner: false, isWritable: true },
        { pubkey: params.poolMint, isSigner: false, isWritable: true },
        { pubkey: params.poolTokenProgram, isSigner: false, isWritable: false },
      ],
      data: Buffer.from([7]),
    }),
    new TransactionInstruction({
      programId: params.stakePoolProgram,
      keys: [
        { pubkey: params.stakePool, isSigner: false, isWritable: false },
        { pubkey: params.sp.validatorList, isSigner: false, isWritable: true },
      ],
      data: Buffer.from([8]),
    }),
  ]
}

async function fetchJupQuote(
  inputMint: string,
  outputMint: string,
  amount: bigint,
  slippageBps = 100,
  maxAccounts = 44,
): Promise<any> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  const base = JUPITER_URL.replace(/\/+$/, '')
  const quotePath = base.endsWith('/swap/v1') ? `${base}/quote` : `${base}/swap/v1/quote`
  const url =
    `${quotePath}?inputMint=${inputMint}&outputMint=${outputMint}` +
    `&amount=${amount.toString()}&slippageBps=${slippageBps}&maxAccounts=${maxAccounts}`
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) })
    if (res.status === 429 && attempt < 3) {
      await sleep(900 * (attempt + 1))
      continue
    }
    if (!res.ok) throw new Error(`Jupiter quote HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`)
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

async function fetchJupSwapIxs(params: {
  quoteResponse: any
  userPublicKey: PublicKey
  destinationTokenAccount: PublicKey
}): Promise<{ ixs: TransactionInstruction[]; lookupTableAddresses: string[] }> {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  const base = JUPITER_URL.replace(/\/+$/, '')
  const swapPath = base.endsWith('/swap/v1') ? `${base}/swap-instructions` : `${base}/swap/v1/swap-instructions`
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(swapPath, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        quoteResponse: params.quoteResponse,
        userPublicKey: params.userPublicKey.toBase58(),
        destinationTokenAccount: params.destinationTokenAccount.toBase58(),
        wrapAndUnwrapSol: false,
        useSharedAccounts: true,
        dynamicComputeUnitLimit: false,
      }),
      signal: AbortSignal.timeout(12_000),
    })
    if (res.status === 429 && attempt < 3) {
      await sleep(900 * (attempt + 1))
      continue
    }
    if (!res.ok) throw new Error(`Jupiter swap-instructions HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`)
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
  const out: AddressLookupTableAccount[] = []
  for (const addr of [...new Set(addrs)]) {
    const res = await conn.getAddressLookupTable(new PublicKey(addr))
    if (res.value) out.push(res.value)
  }
  return out
}

async function simulateAndMaybeSendV0(params: {
  conn: Connection
  ixs: TransactionInstruction[]
  payer: Keypair
  extraSigners?: Signer[]
  luts?: AddressLookupTableAccount[]
  cuLimit?: number
  label: string
  execute: boolean
  floor331Sol: number
  floor12NSol: number
  managerPk: PublicKey
  orcaAuthPk: PublicKey
  canonicalWsolAta: PublicKey
  protectedAccounts: Set<string>
  allowedStakePools?: Set<string>
}): Promise<{ sig: string | null; cu: number; bytes: number; post331Sol: number; post12NSol: number }> {
  const { conn, ixs, payer, extraSigners = [], luts = [], cuLimit = 360_000, label, execute } = params
  if (!Number.isFinite(params.floor331Sol) || params.floor331Sol < HARD_MIN_FLOOR_331_SOL) {
    throw new Error(`INVALID FLOOR331 [${label}]: ${params.floor331Sol}`)
  }
  if (!Number.isFinite(params.floor12NSol) || params.floor12NSol < HARD_MIN_FLOOR_12N_SOL) {
    throw new Error(`INVALID FLOOR12N [${label}]: ${params.floor12NSol}`)
  }

  assertNoCanonicalWsolTouch(ixs, params.canonicalWsolAta, label)
  assertNoProtectedPoolTouch(ixs, label, params.protectedAccounts, params.allowedStakePools)

  const [pre331Lam, pre12NLam] = await Promise.all([
    conn.getBalance(params.managerPk, 'confirmed'),
    conn.getBalance(params.orcaAuthPk, 'confirmed'),
  ])
  if (pre331Lam / LAMPORTS_PER_SOL < params.floor331Sol) {
    throw new Error(`PRE-TX FLOOR BLOCK [${label}]: 331n=${(pre331Lam / 1e9).toFixed(4)} < ${params.floor331Sol}`)
  }
  if (pre12NLam / LAMPORTS_PER_SOL < params.floor12NSol) {
    throw new Error(`PRE-TX FLOOR BLOCK [${label}]: 12N=${(pre12NLam / 1e9).toFixed(4)} < ${params.floor12NSol}`)
  }

  const allIxs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
    ...ixs,
  ]
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  const msg = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash,
    instructions: allIxs,
  }).compileToV0Message(luts)

  const tx = new VersionedTransaction(msg)
  const signers: Signer[] = [payer]
  for (const s of extraSigners) {
    if (!signers.some((x) => x.publicKey.equals(s.publicKey))) signers.push(s)
  }
  tx.sign(signers)

  const wire = tx.serialize()
  if (wire.length > 1232) throw new Error(`WIRE SIZE BLOCK [${label}]: ${wire.length} B > 1232 B`)

  const sim = await conn.simulateTransaction(tx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    accounts: {
      encoding: 'base64',
      addresses: [params.managerPk.toBase58(), params.orcaAuthPk.toBase58()],
    },
  })
  if (sim.value.err) {
    const tail = (sim.value.logs ?? []).slice(-10).join(' | ')
    throw new Error(`SIM FAILED [${label}]: ${JSON.stringify(sim.value.err)} | ${tail}`)
  }
  const simAccs = sim.value.accounts ?? []
  if (typeof simAccs[0]?.lamports !== 'number' || typeof simAccs[1]?.lamports !== 'number') {
    throw new Error(`POST-TX FLOOR BLOCK [${label}]: fail-closed — RPC omitted simulated post-tx lamports!`)
  }
  const post331Sol = simAccs[0].lamports / LAMPORTS_PER_SOL
  const post12NSol = simAccs[1].lamports / LAMPORTS_PER_SOL
  if (post331Sol < params.floor331Sol) {
    throw new Error(`POST-TX FLOOR BLOCK [${label}]: sim 331n=${post331Sol.toFixed(4)} < ${params.floor331Sol}`)
  }
  if (post12NSol < params.floor12NSol) {
    throw new Error(`POST-TX FLOOR BLOCK [${label}]: sim 12N=${post12NSol.toFixed(4)} < ${params.floor12NSol}`)
  }

  const cu = sim.value.unitsConsumed ?? 0
  if (!execute) {
    log(
      `[DRY-RUN SIM OK] ${label} | cu=${cu} bytes=${wire.length} sim331=${post331Sol.toFixed(4)} sim12N=${post12NSol.toFixed(4)}`,
    )
    return { sig: null, cu, bytes: wire.length, post331Sol, post12NSol }
  }

  const sig = await conn.sendRawTransaction(wire, { skipPreflight: true, maxRetries: 3 })
  log(`[SENT] ${label} | ${sig} (cu=${cu}, bytes=${wire.length})`)
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, Buffer.from(wire))
  if (conf.err) throw new Error(`TX ON-CHAIN FAILED [${label}] (${sig}): ${JSON.stringify(conf.err)}`)
  log(`[CONFIRMED] ${label} | ${sig}`)
  return { sig, cu, bytes: wire.length, post331Sol, post12NSol }
}

/**
 * Buys a pure-SPL token from 12Nqk2jy SOL via Jupiter using an ephemeral WSOL input account owned by 12N,
 * outputting directly into 331n's SPL ATA (ZERO touch to 331n canonical WSOL ATA DrfWXM7a!).
 */
async function buyWidthTokenFrom12N(params: {
  conn: Connection
  tokenMint: PublicKey
  symbol: string
  solInLam: bigint
  manager: Keypair
  orcaAuth: Keypair
  canonicalWsolAta: PublicKey
  protectedAccounts: Set<string>
  execute: boolean
  floor331Sol: number
  floor12NSol: number
  rentTokenAccLam: number
}): Promise<{ boughtAtoms: bigint; sig: string | null; quotePriceSolPerToken: number }> {
  const { conn, tokenMint, symbol, solInLam, manager, orcaAuth, execute, floor331Sol, floor12NSol } = params
  const dest331Ata = deriveAta(manager.publicKey, tokenMint, TOKEN_PROGRAM)
  const pre331Bal = execute ? await readTokenBalance(conn, dest331Ata) : 0n

  for (const maxAcc of [40, 32, 24]) {
    try {
      const quote = await fetchJupQuote(WSOL_MINT.toBase58(), tokenMint.toBase58(), solInLam, 150, maxAcc)
      const estOut = BigInt(quote.outAmount ?? '0')
      if (estOut <= 0n) throw new Error('zero outAmount')
      const impactPct = Number(quote.priceImpactPct ?? 0)
      if (Math.abs(impactPct) > 0.03) {
        throw new Error(`excessive Jupiter price impact ${(impactPct * 100).toFixed(2)}% > 3.0%`)
      }
      const quotePriceSolPerToken = (Number(solInLam) / 1e9) / (Number(estOut) / 1e6)

      // 12N creates its OWN canonical WSOL ATA temporarily (NOT 331n's DrfWXM7a!), wraps solInLam, swaps -> 331n destAta, closes 12N WSOL ATA!
      const wsol12N = deriveAta(orcaAuth.publicKey, WSOL_MINT, TOKEN_PROGRAM)
      const ixs: TransactionInstruction[] = [
        createAssociatedTokenAccountIdempotentInstruction(orcaAuth.publicKey, dest331Ata, manager.publicKey, tokenMint, TOKEN_PROGRAM),
        createAssociatedTokenAccountIdempotentInstruction(orcaAuth.publicKey, wsol12N, orcaAuth.publicKey, WSOL_MINT, TOKEN_PROGRAM),
        SystemProgram.transfer({ fromPubkey: orcaAuth.publicKey, toPubkey: wsol12N, lamports: Number(solInLam) }),
        // SyncNative on 12N's WSOL ATA (spl-token ix byte 17)
        new TransactionInstruction({
          programId: TOKEN_PROGRAM,
          keys: [{ pubkey: wsol12N, isSigner: false, isWritable: true }],
          data: Buffer.from([17]),
        }),
      ]

      const sw = await fetchJupSwapIxs({
        quoteResponse: quote,
        userPublicKey: orcaAuth.publicKey,
        destinationTokenAccount: dest331Ata,
      })
      const filteredJup = sw.ixs.filter(
        (ix) =>
          !(
            ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) &&
            ix.keys.some((k) => k.pubkey.equals(params.canonicalWsolAta))
          ),
      )
      ixs.push(...filteredJup)
      // Close 12N's WSOL ATA back to 12N so zero dust or rent is stranded!
      ixs.push(createCloseAccountInstruction(wsol12N, orcaAuth.publicKey, orcaAuth.publicKey, [], TOKEN_PROGRAM))

      const luts = await resolveLuts(conn, sw.lookupTableAddresses)
      const res = await simulateAndMaybeSendV0({
        conn,
        ixs,
        payer: orcaAuth,
        extraSigners: [],
        luts,
        cuLimit: 450_000,
        label: `width:buy-${symbol}(${(Number(solInLam) / 1e9).toFixed(3)}SOL,imp=${(impactPct * 100).toFixed(2)}%,maxAcc=${maxAcc})`,
        execute,
        floor331Sol,
        floor12NSol,
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsolAta: params.canonicalWsolAta,
        protectedAccounts: params.protectedAccounts,
      })

      if (!execute) {
        return { boughtAtoms: estOut, sig: null, quotePriceSolPerToken }
      }
      const post331Bal = await readTokenBalance(conn, dest331Ata)
      const delta = post331Bal > pre331Bal ? post331Bal - pre331Bal : 0n
      if (delta <= 0n) throw new Error(`Bought delta == 0 for ${symbol} after confirmed swap ${res.sig}`)
      return { boughtAtoms: delta, sig: res.sig, quotePriceSolPerToken }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (maxAcc === 24) throw new Error(`buyWidthTokenFrom12N(${symbol}) failed: ${msg}`)
      log(`[width jup-retry] ${symbol} maxAcc=${maxAcc} failed (${msg.slice(0, 100)}), retrying smaller...`)
      await sleep(800)
    }
  }
  throw new Error(`buyWidthTokenFrom12N(${symbol}) exhausted retries`)
}

// =============================================================================
// Main Execution
// =============================================================================

async function main() {
  loadDotEnv()
  const cli = parseEpoch1102Cli()
  const conn = new Connection(RPC_URL, { commitment: 'confirmed', disableRetryOnRateLimit: true })
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const canonicalWsolAta = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)
  const protectedAccounts = buildProtectedAccountSet()

  const dep = loadDeployment()
  if (!dep?.stakePool) throw new Error('Missing deployment.json stakePool')
  const toroSpPk = new PublicKey(dep.stakePool)

  const [epochInfo, start331Lam, start12NLam, rentTokenAccLam, solOracleAcc, snap] = await Promise.all([
    conn.getEpochInfo('confirmed'),
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getBalance(orcaAuth.publicKey, 'confirmed'),
    conn.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE, 'confirmed'),
    conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed'),
    discoverProtocolSnapshot(conn),
  ])
  const solUsd = solOracleAcc ? sqrtPriceX64ToPrice(parseWhirlpool(Buffer.from(solOracleAcc.data)).sqrtPrice, 9, 6) : 73

  log(
    `=== 58_epoch1102_width_depth [${cli.execute ? 'LIVE EXECUTE' : 'DRY-RUN SIM'}] Epoch=${epochInfo.epoch} | ` +
      `SOL=$${solUsd.toFixed(2)} | 331n=${(start331Lam / 1e9).toFixed(4)} (fl=${cli.floor331Sol}) | ` +
      `12N=${(start12NLam / 1e9).toFixed(4)} (fl=${cli.floor12NSol}) ===`,
  )

  // Resolve live StakePools for toroSOL, toroLST-ARpP, and stacc dynamically
  const lstArpp = snap.launchedLstByMint.get(TORO_LST_MINT.toBase58())
  const lstStacc = snap.launchedLstByMint.get(STACC_MINT.toBase58())
  if (!lstArpp || !lstStacc) {
    throw new Error('Missing live LaunchedLst PDA for toroLST-ARpP or stacc in protocol snapshot!')
  }
  const [toroSpAcc, arppSpAcc, staccSpAcc, fToro, fArpp, fStacc] = await Promise.all([
    conn.getAccountInfo(toroSpPk, 'confirmed'),
    conn.getAccountInfo(lstArpp.stakePool, 'confirmed'),
    conn.getAccountInfo(lstStacc.stakePool, 'confirmed'),
    fetchMintTransferFeeBps(conn, TOROSOL_MINT_PK),
    fetchMintTransferFeeBps(conn, TORO_LST_MINT),
    fetchMintTransferFeeBps(conn, STACC_MINT),
  ])
  if (!toroSpAcc || !arppSpAcc || !staccSpAcc) throw new Error('Missing StakePool account(s)')
  const toroSp = parseStakePoolData(Buffer.from(toroSpAcc.data))
  const arppSp = parseStakePoolData(Buffer.from(arppSpAcc.data))
  const staccSp = parseStakePoolData(Buffer.from(staccSpAcc.data))

  const toroNavSol = Number(toroSp.totalLamports) / Math.max(1, Number(toroSp.poolTokenSupply))
  const arppNavSol = Number(arppSp.totalLamports) / Math.max(1, Number(arppSp.poolTokenSupply))
  const staccNavSol = Number(staccSp.totalLamports) / Math.max(1, Number(staccSp.poolTokenSupply))
  log(
    `[navs] toroSOL=${toroNavSol.toFixed(6)} SOL (t22=${fToro.bps}bp) | toroLST-ARpP=${arppNavSol.toFixed(6)} SOL (t22=${fArpp.bps}bp) | ` +
      `stacc=${staccNavSol.toFixed(6)} SOL (t22=${fStacc.bps}bp)`,
  )

  const allowedStakePools = new Set<string>([
    toroSpPk.toBase58(),
    toroSp.reserveStake.toBase58(),
    lstArpp.stakePool.toBase58(),
    arppSp.reserveStake.toBase58(),
    lstStacc.stakePool.toBase58(),
    staccSp.reserveStake.toBase58(),
  ])

  // Load existing receipt for idempotent Depth resume & graph_bridge_rigs.json for idempotent Width resume
  const prevReceipt: any = fs.existsSync(RECEIPT_FILE) ? JSON.parse(fs.readFileSync(RECEIPT_FILE, 'utf-8')) : null
  const completedDepthKeys = new Set<string>(
    Array.isArray(prevReceipt?.depthResults)
      ? prevReceipt.depthResults.filter((d: any) => d.status === 'confirmed').map((d: any) => String(d.key))
      : [],
  )
  const gbFile = JSON.parse(fs.readFileSync(GRAPH_BRIDGE_RIGS_FILE, 'utf-8')) as { rigs: any[]; [k: string]: any }
  const existingGbPools = new Set<string>((gbFile.rigs ?? []).map((r: any) => String(r.whirlpool)))

  const protoRigs: any[] = JSON.parse(fs.readFileSync(PROTOCOL_KINGMAKER_RIGS_FILE, 'utf-8')).rigs ?? []
  const kmRigs: any[] = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')).rigs ?? []

  const receipt: any = {
    mode: cli.execute ? 'live' : 'dry_run',
    generatedAtUtc: new Date().toISOString(),
    epoch: epochInfo.epoch,
    solUsd,
    start331nSol: Number((start331Lam / 1e9).toFixed(6)),
    start12NSol: Number((start12NLam / 1e9).toFixed(6)),
    proceedsSplitLamports: '0',
    canonicalWsolAtaTouched: false,
    flagshipTouched: false,
    holosolTouched: false,
    mintSigs: [] as string[],
    depthResults: Array.isArray(prevReceipt?.depthResults) ? [...prevReceipt.depthResults] : ([] as any[]),
    widthResults: Array.isArray(prevReceipt?.widthResults) ? [...prevReceipt.widthResults] : ([] as any[]),
    jupiterVerification: {} as Record<string, any>,
    end331nSol: 0,
    end12NSol: 0,
  }

  // ---------------------------------------------------------------------------
  // Pre-Flight On-Chain Safety Verification of ALL 4 Round 5B Width Mints (#937/#848)
  // ---------------------------------------------------------------------------
  const widthPlans: Array<{
    spec: WidthTargetSpec
    mintPk: PublicKey
    decimals: number
    whirlpool: PublicKey
    alreadyDeployed: boolean
  }> = []

  if (!cli.depthOnly) {
    log('--- Pre-Flight: Strict On-Chain Verification of 4 Round 5B Clean Pure-SPL Width Mints ---')
    for (const w of ROUND_5B_WIDTH_TARGETS) {
      const mintPk = new PublicKey(w.mint)
      const [mA, mB] = orderMints(mintPk, TOROSOL_MINT_PK)
      const whirlpool = deriveWhirlpoolPda(KINGMAKER_CONFIG, mA, mB, KINGMAKER_TS)
      const mAcc = await conn.getAccountInfo(mintPk, 'confirmed')
      if (!mAcc || mAcc.data.length < 82) throw new Error(`SAFETY BLOCK [${w.symbol}]: mint account missing`)
      if (!mAcc.owner.equals(TOKEN_PROGRAM)) {
        throw new Error(`SAFETY BLOCK [${w.symbol}]: expected pure SPL Tokenkeg, got ${mAcc.owner.toBase58()}`)
      }
      const buf = Buffer.from(mAcc.data)
      const mintAuthOpt = buf.readUInt32LE(0)
      const decimals = buf.readUInt8(44)
      const freezeAuthOpt = buf.readUInt32LE(46)
      if (mintAuthOpt !== 0) throw new Error(`SAFETY BLOCK [${w.symbol}]: active mintAuthority detected!`)
      if (freezeAuthOpt !== 0) throw new Error(`SAFETY BLOCK [${w.symbol}]: active freezeAuthority detected!`)
      const alreadyDeployed = existingGbPools.has(whirlpool.toBase58())
      log(
        `[width-verify PASS] ${w.symbol} (${w.mint.slice(0, 8)}): pure SPL dec=${decimals} mintAuth=null freezeAuth=null | wp=${whirlpool.toBase58()} already=${alreadyDeployed}`,
      )
      widthPlans.push({ spec: w, mintPk, decimals, whirlpool, alreadyDeployed })
    }
  }

  // ---------------------------------------------------------------------------
  // Plan 50% DEPTH Increases (Live On-Chain Ratios for Exact Zero-Waste Sizing!)
  // ---------------------------------------------------------------------------
  const solPerUnitByMint: Record<string, number> = {
    [WSOL_MINT.toBase58()]: 1.0,
    [TORO_LST_MINT.toBase58()]: arppNavSol,
    [STACC_MINT.toBase58()]: staccNavSol,
    [TOROSOL_MINT_PK.toBase58()]: toroNavSol,
  }
  const t22BpsByMint: Record<string, number> = {
    [WSOL_MINT.toBase58()]: 0,
    [TORO_LST_MINT.toBase58()]: fArpp.bps,
    [STACC_MINT.toBase58()]: fStacc.bps,
    [TOROSOL_MINT_PK.toBase58()]: fToro.bps,
  }

  interface ResolvedDepthPlan {
    spec: DepthTargetSpec
    whirlpool: PublicKey
    position: PublicKey
    positionMint: PublicKey
    tickSpacing: number
    tickLower: number
    tickUpper: number
    mintA: PublicKey
    mintB: PublicKey
    progA: PublicKey
    progB: PublicKey
    vaultA: PublicKey
    vaultB: PublicKey
    liquidityDelta: bigint
    reqA: bigint
    reqB: bigint
    maxA: bigint
    maxB: bigint
  }

  const depthPlans: ResolvedDepthPlan[] = []
  let needArppAtoms = 0n
  let needStaccAtoms = 0n
  let needToroSolAtoms = 0n
  let needDepthWsolLam = 0n

  if (!cli.widthOnly) {
    log('--- Planning 50% DEPTH (~0.475 SOL across 5 Core In-Range Positions) ---')
    for (const d of DEPTH_TARGETS) {
      if (completedDepthKeys.has(d.key)) {
        log(`[depth ${d.key}] already confirmed in receipt, skipping`)
        continue
      }
      const list = d.sourceFile === 'protocol' ? protoRigs : kmRigs
      const rig = list.find((r) => r.id === d.rigId)
      if (!rig) throw new Error(`Missing Depth rig ${d.rigId} in ${d.sourceFile} rigs file`)
      const wpPk = new PublicKey(rig.whirlpool)
      const posPk = new PublicKey(rig.position)
      const [wpAcc, posAcc] = await conn.getMultipleAccountsInfo([wpPk, posPk], 'confirmed')
      if (!wpAcc || !posAcc) throw new Error(`Missing on-chain wp/pos for ${d.key}`)
      const wp = parseWhirlpool(Buffer.from(wpAcc.data))
      const pos = parsePosition(Buffer.from(posAcc.data))
      if (pos.liquidity <= 0n) throw new Error(`Position ${d.key} has 0 liquidity`)

      // Compute exact ratio of A & B per unit liquidity at live sqrtPrice
      const cur = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
      const solA = (Number(cur.reqA) / 1e9) * (solPerUnitByMint[wp.tokenMintA.toBase58()] ?? 1)
      const solB = (Number(cur.reqB) / 1e9) * (solPerUnitByMint[wp.tokenMintB.toBase58()] ?? 1)
      const curTotalSol = solA + solB
      if (curTotalSol <= 0) throw new Error(`Zero SOL value for ${d.key}`)

      const scale = d.budgetSol / curTotalSol
      const liqDelta = BigInt(Math.floor(Number(pos.liquidity) * scale))
      if (liqDelta <= 0n) throw new Error(`Zero liqDelta for ${d.key}`)
      const add = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, liqDelta)

      const t22A = t22BpsByMint[wp.tokenMintA.toBase58()] ?? 0
      const t22B = t22BpsByMint[wp.tokenMintB.toBase58()] ?? 0
      const grossA = grossUpT22(add.reqA, t22A, 80)
      const grossB = grossUpT22(add.reqB, t22B, 80)
      const maxA = grossUpT22(add.reqA, t22A, 160)
      const maxB = grossUpT22(add.reqB, t22B, 160)

      const addNeed = (mint: PublicKey, gross: bigint) => {
        if (mint.equals(WSOL_MINT)) needDepthWsolLam += gross
        else if (mint.equals(TORO_LST_MINT)) needArppAtoms += gross
        else if (mint.equals(STACC_MINT)) needStaccAtoms += gross
        else if (mint.equals(TOROSOL_MINT_PK)) needToroSolAtoms += gross
      }
      addNeed(wp.tokenMintA, grossA)
      addNeed(wp.tokenMintB, grossB)

      const progA = wp.tokenMintA.equals(WSOL_MINT) ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM
      const progB = wp.tokenMintB.equals(WSOL_MINT) ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM
      log(
        `[depth-plan ${d.key}] ${d.pair} (+${d.budgetSol.toFixed(3)} SOL, +${(scale * 100).toFixed(1)}% L) | ` +
          `reqA=${(Number(add.reqA) / 1e9).toFixed(4)} + reqB=${(Number(add.reqB) / 1e9).toFixed(4)}`,
      )
      depthPlans.push({
        spec: d,
        whirlpool: wpPk,
        position: posPk,
        positionMint: pos.positionMint,
        tickSpacing: wp.tickSpacing,
        tickLower: pos.tickLowerIndex,
        tickUpper: pos.tickUpperIndex,
        mintA: wp.tokenMintA,
        mintB: wp.tokenMintB,
        progA,
        progB,
        vaultA: wp.tokenVaultA,
        vaultB: wp.tokenVaultB,
        liquidityDelta: liqDelta,
        reqA: add.reqA,
        reqB: add.reqB,
        maxA,
        maxB,
      })
    }
  }

  // Add toroSOL needed for all remaining Round 5B Width rigs (0.050 SOL worth of toroSOL per rig!)
  const remainingWidth = widthPlans.filter((w) => !w.alreadyDeployed)
  const toroPerWidthNet = BigInt(Math.floor((Number(WIDTH_LEG_SOL_LAM) / 1e9 / toroNavSol) * 1e9))
  const toroPerWidthGross = grossUpT22(toroPerWidthNet, fToro.bps, 80)
  needToroSolAtoms += toroPerWidthGross * BigInt(remainingWidth.length)

  // ---------------------------------------------------------------------------
  // Phase 1: Batched 0bp DepositSol Minting from 12N Staging Vault -> 331n ATAs
  // ---------------------------------------------------------------------------
  log('--- Phase 1: Batched 0bp StakePool Minting (12N -> 331n ATAs) ---')
  const ata331Arpp = deriveAta(manager.publicKey, TORO_LST_MINT, TOKEN_2022_PROGRAM)
  const ata331Stacc = deriveAta(manager.publicKey, STACC_MINT, TOKEN_2022_PROGRAM)
  const ata331Toro = deriveAta(manager.publicKey, TOROSOL_MINT_PK, TOKEN_2022_PROGRAM)

  const [curArpp, curStacc, curToro] = await Promise.all([
    readTokenBalance(conn, ata331Arpp),
    readTokenBalance(conn, ata331Stacc),
    readTokenBalance(conn, ata331Toro),
  ])
  const spendableToro = curToro > TORO_KEEP_CUSHION_ATOMS ? curToro - TORO_KEEP_CUSHION_ATOMS : 0n
  const shortArpp = needArppAtoms > curArpp ? needArppAtoms - curArpp : 0n
  const shortStacc = needStaccAtoms > curStacc ? needStaccAtoms - curStacc : 0n
  const shortToro = needToroSolAtoms > spendableToro ? needToroSolAtoms - spendableToro : 0n

  const mintSpecs = [
    {
      name: 'toroLST-ARpP',
      shortAtoms: shortArpp,
      navSol: arppNavSol,
      spPk: lstArpp.stakePool,
      spProg: arppSpAcc.owner,
      sp: arppSp,
      mintPk: TORO_LST_MINT,
      destAta: ata331Arpp,
    },
    {
      name: 'stacc',
      shortAtoms: shortStacc,
      navSol: staccNavSol,
      spPk: lstStacc.stakePool,
      spProg: staccSpAcc.owner,
      sp: staccSp,
      mintPk: STACC_MINT,
      destAta: ata331Stacc,
    },
    {
      name: 'toroSOL',
      shortAtoms: shortToro,
      navSol: toroNavSol,
      spPk: toroSpPk,
      spProg: toroSpAcc.owner,
      sp: toroSp,
      mintPk: TOROSOL_MINT_PK,
      destAta: ata331Toro,
    },
  ]

  let estTotalSolSpend = Number(needDepthWsolLam) / 1e9 + remainingWidth.length * (Number(WIDTH_LEG_SOL_LAM) / 1e9 + 0.018)
  for (const m of mintSpecs) {
    const lam = BigInt(Math.ceil(Number(m.shortAtoms) * m.navSol * 1.005))
    estTotalSolSpend += Number(lam) / 1e9
    if (lam <= 1_000_000n) {
      log(`[phase1 ${m.name}] 331n already has sufficient balance, skipping DepositSol`)
      continue
    }
    const refreshIxs = m.mintPk.equals(TOROSOL_MINT_PK)
      ? []
      : await buildStakePoolEpochRefreshIxs({
          conn,
          stakePoolProgram: m.spProg,
          stakePool: m.spPk,
          sp: m.sp,
          poolMint: m.mintPk,
          poolTokenProgram: TOKEN_2022_PROGRAM,
        })
    const ixs = [
      ...refreshIxs,
      createAssociatedTokenAccountIdempotentInstruction(orcaAuth.publicKey, m.destAta, manager.publicKey, m.mintPk, TOKEN_2022_PROGRAM),
      ixDepositSolDynamic({
        stakePoolProgram: m.spProg,
        stakePool: m.spPk,
        reserveStake: m.sp.reserveStake,
        funder: orcaAuth.publicKey,
        destinationTokenAccount: m.destAta,
        managerFeeAccount: m.sp.managerFeeAccount,
        referrerTokenAccount: m.destAta,
        poolMint: m.mintPk,
        poolTokenProgram: TOKEN_2022_PROGRAM,
        lamports: lam,
      }),
    ]
    const r = await simulateAndMaybeSendV0({
      conn,
      ixs,
      payer: orcaAuth,
      extraSigners: [],
      cuLimit: refreshIxs.length > 0 ? 220_000 : 140_000,
      label: `phase1:depositSol(12N)->${m.name}(${(Number(lam) / 1e9).toFixed(4)} SOL)`,
      execute: cli.execute,
      floor331Sol: cli.floor331Sol,
      floor12NSol: cli.floor12NSol,
      managerPk: manager.publicKey,
      orcaAuthPk: orcaAuth.publicKey,
      canonicalWsolAta,
      protectedAccounts,
      allowedStakePools,
    })
    if (r.sig) receipt.mintSigs.push(r.sig)
  }

  const projEnd12NSol = start12NLam / 1e9 - estTotalSolSpend
  log(
    `[budget] estTotalSpend=${estTotalSolSpend.toFixed(4)} SOL (Depth=${depthPlans.reduce((a, b) => a + b.spec.budgetSol, 0).toFixed(3)} + ` +
      `Width=${remainingWidth.length}x~0.118) | projEnd12N=${projEnd12NSol.toFixed(4)} SOL (floor=${cli.floor12NSol})`,
  )
  if (projEnd12NSol < cli.floor12NSol - 0.01) {
    throw new Error(`BUDGET BLOCK: projected end 12N=${projEnd12NSol.toFixed(4)} < floor ${cli.floor12NSol} SOL`)
  }

  // ---------------------------------------------------------------------------
  // Phase 2: 50% DEPTH — IncreaseLiquidityV2 on All 5 Core In-Range Positions
  // ---------------------------------------------------------------------------
  if (depthPlans.length > 0) {
    log('--- Phase 2: 50% DEPTH — Deepening 5 Core In-Range Positions ---')
    for (const d of depthPlans) {
      const posTokenAcc = deriveAta(manager.publicKey, d.positionMint, TOKEN_2022_PROGRAM)
      const taLow = deriveTickArrayPda(d.whirlpool, getStartTickIndex(d.tickLower, d.tickSpacing))
      const taHigh = deriveTickArrayPda(d.whirlpool, getStartTickIndex(d.tickUpper, d.tickSpacing))

      const isWsolA = d.mintA.equals(WSOL_MINT)
      const isWsolB = d.mintB.equals(WSOL_MINT)
      const ixs: TransactionInstruction[] = []
      const extraSigners: Signer[] = [manager]
      let ephemWsol: Keypair | null = null
      let userTokA = deriveAta(manager.publicKey, d.mintA, d.progA)
      let userTokB = deriveAta(manager.publicKey, d.mintB, d.progB)

      if (isWsolA || isWsolB) {
        ephemWsol = Keypair.generate()
        extraSigners.push(ephemWsol)
        const fundLam = (isWsolA ? d.maxA : d.maxB) + BigInt(rentTokenAccLam)
        ixs.push(
          SystemProgram.createAccount({
            fromPubkey: orcaAuth.publicKey,
            newAccountPubkey: ephemWsol.publicKey,
            lamports: Number(fundLam),
            space: SPL_TOKEN_ACCOUNT_SIZE,
            programId: TOKEN_PROGRAM,
          }),
          createInitializeAccountInstruction(ephemWsol.publicKey, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM),
        )
        if (isWsolA) userTokA = ephemWsol.publicKey
        if (isWsolB) userTokB = ephemWsol.publicKey
      }

      // Live re-cap liquidityDelta if on-chain balance is slightly tighter than pre-planned estimate
      let liqDelta = d.liquidityDelta
      let maxA = d.maxA
      let maxB = d.maxB
      if (cli.execute) {
        const getSpendableNet = async (mint: PublicKey, prog: PublicKey): Promise<bigint> => {
          if (mint.equals(WSOL_MINT)) return isWsolA ? d.reqA : d.reqB
          let raw = await readTokenBalance(conn, deriveAta(manager.publicKey, mint, prog))
          if (mint.equals(TOROSOL_MINT_PK)) {
            raw = raw > TORO_KEEP_CUSHION_ATOMS ? raw - TORO_KEEP_CUSHION_ATOMS : 0n
          }
          const bps = t22BpsByMint[mint.toBase58()] ?? 0
          return (raw * BigInt(10_000 - bps - 50)) / 10_000n
        }
        const spA = await getSpendableNet(d.mintA, d.progA)
        const spB = await getSpendableNet(d.mintB, d.progB)
        // Allow tiny buffer on an edge-side (req===0) in case spot ticks 1 tick inside range between plan & execute
        const capA = d.reqA > 0n ? (spA < d.reqA ? spA : d.reqA) : spA
        const capB = d.reqB > 0n ? (spB < d.reqB ? spB : d.reqB) : spB
        const wpFresh = parseWhirlpool(Buffer.from((await conn.getAccountInfo(d.whirlpool, 'confirmed'))!.data))
        const recalc = computeLiquidityForAmounts(wpFresh.sqrtPrice, d.tickLower, d.tickUpper, capA, capB)
        if (recalc.liquidity > 0n) {
          liqDelta = recalc.liquidity < d.liquidityDelta ? recalc.liquidity : d.liquidityDelta
          const freshAdd = computeAmountsForLiquidity(wpFresh.sqrtPrice, d.tickLower, d.tickUpper, liqDelta)
          maxA = grossUpT22(freshAdd.reqA, t22BpsByMint[d.mintA.toBase58()] ?? 0, 160)
          maxB = grossUpT22(freshAdd.reqB, t22BpsByMint[d.mintB.toBase58()] ?? 0, 160)
        }
      }

      ixs.push(
        ixIncreaseLiquidityV2({
          whirlpool: d.whirlpool,
          positionAuthority: manager.publicKey,
          position: d.position,
          positionTokenAccount: posTokenAcc,
          tokenMintA: d.mintA,
          tokenMintB: d.mintB,
          tokenOwnerAccountA: userTokA,
          tokenOwnerAccountB: userTokB,
          tokenVaultA: d.vaultA,
          tokenVaultB: d.vaultB,
          tickArrayLower: taLow,
          tickArrayUpper: taHigh,
          tokenProgramA: d.progA,
          tokenProgramB: d.progB,
          liquidityAmount: liqDelta,
          tokenMaxA: maxA,
          tokenMaxB: maxB,
        }),
      )
      if (ephemWsol) {
        ixs.push(createCloseAccountInstruction(ephemWsol.publicKey, orcaAuth.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
      }

      if (cli.execute) {
        const res = await simulateAndMaybeSendV0({
          conn,
          ixs,
          payer: orcaAuth,
          extraSigners,
          cuLimit: 240_000,
          label: `phase2:${d.spec.key}(${d.spec.pair},+L=${liqDelta})`,
          execute: true,
          floor331Sol: cli.floor331Sol,
          floor12NSol: cli.floor12NSol,
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsolAta,
          protectedAccounts,
        })
        receipt.depthResults.push({
          key: d.spec.key,
          pair: d.spec.pair,
          whirlpool: d.whirlpool.toBase58(),
          position: d.position.toBase58(),
          budgetSol: d.spec.budgetSol,
          liquidityAdded: liqDelta.toString(),
          status: 'confirmed',
          sig: res.sig,
          confirmedAtUtc: new Date().toISOString(),
        })
        writeJsonAtomic(RECEIPT_FILE, receipt)
      } else {
        assertNoCanonicalWsolTouch(ixs, canonicalWsolAta, `dry-depth:${d.spec.key}`)
        assertNoProtectedPoolTouch(ixs, `dry-depth:${d.spec.key}`, protectedAccounts)
        const { blockhash } = await conn.getLatestBlockhash('confirmed')
        const dryMsg = new TransactionMessage({
          payerKey: orcaAuth.publicKey,
          recentBlockhash: blockhash,
          instructions: [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 240_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
            ...ixs,
          ],
        }).compileToV0Message()
        const dryTx = new VersionedTransaction(dryMsg)
        dryTx.sign([orcaAuth, ...extraSigners])
        const bytes = dryTx.serialize().length
        if (bytes > 1232) throw new Error(`DRY-RUN WIRE SIZE BLOCK [${d.spec.key}]: ${bytes} B > 1232 B`)
        log(`[DRY-RUN DEPTH PLAN] ${d.spec.key} (${d.spec.pair}) | wire=${bytes}B<=1232B | +L=${liqDelta}`)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Phase 3: 50% WIDTH — Launch 4 Round 5B Clean Pure-SPL Kingmaker Rigs!
  // ---------------------------------------------------------------------------
  const feeTierPda = deriveFeeTierPda(KINGMAKER_CONFIG, KINGMAKER_TS)
  if (remainingWidth.length > 0) {
    log('--- Phase 3: 50% WIDTH — Launching 4 Round 5B Clean Pure-SPL Rigs (2JFwRaPC ts=8 proto25) ---')
    for (const w of remainingWidth) {
      await sleep(800) // Respect Jupiter quote pacing cleanly
      const buyRes = await buyWidthTokenFrom12N({
        conn,
        tokenMint: w.mintPk,
        symbol: w.spec.symbol,
        solInLam: WIDTH_LEG_SOL_LAM,
        manager,
        orcaAuth,
        canonicalWsolAta,
        protectedAccounts,
        execute: cli.execute,
        floor331Sol: cli.floor331Sol,
        floor12NSol: cli.floor12NSol,
        rentTokenAccLam,
      })

      const [mintA, mintB] = orderMints(w.mintPk, TOROSOL_MINT_PK)
      const tokIsA = mintA.equals(w.mintPk)
      const decA = tokIsA ? w.decimals : 9
      const decB = tokIsA ? 9 : w.decimals
      const progA = tokIsA ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM
      const progB = tokIsA ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM
      const symA = tokIsA ? w.spec.symbol : 'toroSOL'
      const symB = tokIsA ? 'toroSOL' : w.spec.symbol
      const t22A = tokIsA ? 0 : fToro.bps
      const t22B = tokIsA ? fToro.bps : 0

      // Orca price = tokenB per tokenA
      const fairPriceBPerA = tokIsA
        ? buyRes.quotePriceSolPerToken / toroNavSol // toroSOL per TOKEN
        : toroNavSol / buyRes.quotePriceSolPerToken // TOKEN per toroSOL
      const fairTick = priceToTickIndex(fairPriceBPerA, decA, decB)
      const tickLower = alignTickFloor(priceToTickIndex(fairPriceBPerA * (1 + w.spec.lowPct), decA, decB), KINGMAKER_TS)
      const tickUpper = alignTickCeil(priceToTickIndex(fairPriceBPerA * (1 + w.spec.highPct), decA, decB), KINGMAKER_TS)
      const initSqrt = priceToSqrtPriceX64(fairPriceBPerA, decA, decB)

      const taStartLo = getStartTickIndex(tickLower, KINGMAKER_TS)
      const taStartHi = getStartTickIndex(tickUpper, KINGMAKER_TS)
      const taStartCur = getStartTickIndex(fairTick, KINGMAKER_TS)
      const uniqueTaStarts = [...new Set([taStartLo, taStartHi, taStartCur])]

      const poolTxSigs: string[] = []
      if (buyRes.sig) poolTxSigs.push(buyRes.sig)

      const wpAcc = await conn.getAccountInfo(w.whirlpool, 'confirmed')
      let tokenVaultA: PublicKey
      let tokenVaultB: PublicKey
      let liveSqrt = initSqrt

      if (!wpAcc) {
        const vaultAKp = Keypair.generate()
        const vaultBKp = Keypair.generate()
        tokenVaultA = vaultAKp.publicKey
        tokenVaultB = vaultBKp.publicKey
        const initIxs: TransactionInstruction[] = [
          ixInitializePoolV2({
            config: KINGMAKER_CONFIG,
            tokenMintA: mintA,
            tokenMintB: mintB,
            tokenProgramA: progA,
            tokenProgramB: progB,
            funder: orcaAuth.publicKey,
            tokenVaultA,
            tokenVaultB,
            tickSpacing: KINGMAKER_TS,
            initialSqrtPrice: initSqrt,
          }),
          ixSetProtocolFeeRate({
            config: KINGMAKER_CONFIG,
            whirlpool: w.whirlpool,
            feeAuthority: orcaAuth.publicKey,
            protocolFeeRate: PROTO_FEE_25,
          }),
          ixSetFeeRate({
            config: KINGMAKER_CONFIG,
            whirlpool: w.whirlpool,
            feeAuthority: orcaAuth.publicKey,
            feeRate: WIDTH_FEE_RATE_30BP,
          }),
        ]
        for (const s of uniqueTaStarts) {
          initIxs.push(
            ixInitializeDynamicTickArray({
              whirlpool: w.whirlpool,
              funder: orcaAuth.publicKey,
              startTickIndex: s,
              idempotent: true,
            }),
          )
        }
        const initRes = await simulateAndMaybeSendV0({
          conn,
          ixs: initIxs,
          payer: orcaAuth,
          extraSigners: [vaultAKp, vaultBKp],
          cuLimit: 320_000,
          label: `phase3:initPool(${symA}/${symB},ts=8,proto25,30bp)`,
          execute: cli.execute,
          floor331Sol: cli.floor331Sol,
          floor12NSol: cli.floor12NSol,
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsolAta,
          protectedAccounts,
        })
        if (initRes.sig) poolTxSigs.push(initRes.sig)
      } else {
        const wp = parseWhirlpool(Buffer.from(wpAcc.data))
        tokenVaultA = wp.tokenVaultA
        tokenVaultB = wp.tokenVaultB
        liveSqrt = wp.sqrtPrice
      }

      const posMintKp = Keypair.generate()
      const positionPda = derivePositionPda(posMintKp.publicKey)
      const positionTokenAccount = deriveAta(manager.publicKey, posMintKp.publicKey, TOKEN_2022_PROGRAM)
      const tokAta331 = deriveAta(manager.publicKey, w.mintPk, TOKEN_PROGRAM)

      const availTokNet = (buyRes.boughtAtoms * 995n) / 1000n
      let availToroNet = toroPerWidthNet
      if (cli.execute) {
        const rawToro = await readTokenBalance(conn, ata331Toro)
        const spToro = rawToro > TORO_KEEP_CUSHION_ATOMS ? rawToro - TORO_KEEP_CUSHION_ATOMS : 0n
        const netToro = (spToro * BigInt(10_000 - fToro.bps - 60)) / 10_000n
        if (netToro < availToroNet) availToroNet = netToro
      }

      const availA = tokIsA ? availTokNet : availToroNet
      const availB = tokIsA ? availToroNet : availTokNet
      const liqCalc = computeLiquidityForAmounts(liveSqrt, tickLower, tickUpper, availA, availB)
      if (liqCalc.liquidity <= 0n) {
        throw new Error(`Computed liquidity <= 0 for ${symA}/${symB} (availA=${availA}, availB=${availB})`)
      }
      const maxA = grossUpT22(liqCalc.reqA, t22A, 160)
      const maxB = grossUpT22(liqCalc.reqB, t22B, 160)

      const seedIxs: TransactionInstruction[] = [
        ixOpenPositionWithTokenExtensions({
          funder: orcaAuth.publicKey,
          owner: manager.publicKey,
          positionMint: posMintKp.publicKey,
          whirlpool: w.whirlpool,
          tickLowerIndex: tickLower,
          tickUpperIndex: tickUpper,
        }),
        ixIncreaseLiquidityV2({
          whirlpool: w.whirlpool,
          positionAuthority: manager.publicKey,
          position: positionPda,
          positionTokenAccount,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenOwnerAccountA: tokIsA ? tokAta331 : ata331Toro,
          tokenOwnerAccountB: tokIsA ? ata331Toro : tokAta331,
          tokenVaultA,
          tokenVaultB,
          tickArrayLower: deriveTickArrayPda(w.whirlpool, taStartLo),
          tickArrayUpper: deriveTickArrayPda(w.whirlpool, taStartHi),
          tokenProgramA: progA,
          tokenProgramB: progB,
          liquidityAmount: liqCalc.liquidity,
          tokenMaxA: maxA,
          tokenMaxB: maxB,
        }),
      ]

      if (cli.execute) {
        const seedRes = await simulateAndMaybeSendV0({
          conn,
          ixs: seedIxs,
          payer: orcaAuth,
          extraSigners: [manager, posMintKp],
          cuLimit: 300_000,
          label: `phase3:open+seed(${symA}/${symB},L=${liqCalc.liquidity})`,
          execute: true,
          floor331Sol: cli.floor331Sol,
          floor12NSol: cli.floor12NSol,
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsolAta,
          protectedAccounts,
        })
        if (seedRes.sig) poolTxSigs.push(seedRes.sig)

        const rigId = `dropin-${w.spec.symbol.toLowerCase()}-torosol-${w.whirlpool.toBase58().slice(0, 6).toLowerCase()}`
        const rigRecord = {
          id: rigId,
          symbol: w.spec.symbol,
          pair: `${symA} / ${symB}`,
          status: 'live',
          config: KINGMAKER_CONFIG.toBase58(),
          whirlpool: w.whirlpool.toBase58(),
          feeTier: feeTierPda.toBase58(),
          tickSpacing: KINGMAKER_TS,
          feeRate: WIDTH_FEE_RATE_30BP,
          feeBps: WIDTH_FEE_RATE_30BP / 100,
          protocolFeeRate: PROTO_FEE_25,
          tokenMintA: mintA.toBase58(),
          tokenMintB: mintB.toBase58(),
          tokenSymbolA: symA,
          tokenSymbolB: symB,
          tokenProgramA: progA.toBase58(),
          tokenProgramB: progB.toBase58(),
          tokenVaultA: tokenVaultA.toBase58(),
          tokenVaultB: tokenVaultB.toBase58(),
          position: positionPda.toBase58(),
          positionMint: posMintKp.publicKey.toBase58(),
          positionTokenAccount: positionTokenAccount.toBase58(),
          tickLower,
          tickUpper,
          currentTick: fairTick,
          liquidity: liqCalc.liquidity.toString(),
          poolLiquidity: liqCalc.liquidity.toString(),
          depositedA: liqCalc.reqA.toString(),
          depositedB: liqCalc.reqB.toString(),
          depositedUiA: Number((Number(liqCalc.reqA) / 10 ** decA).toFixed(6)),
          depositedUiB: Number((Number(liqCalc.reqB) / 10 ** decB).toFixed(9)),
          swapSolSpent: Number((Number(WIDTH_LEG_SOL_LAM) / 1e9).toFixed(4)),
          estRentSol: 0.018,
          ownedBacking: 'Epoch 1102 Round 5B Width (Shid/toroSOL, 12N proto25)',
          txSigs: poolTxSigs,
          deployedAtUtc: new Date().toISOString(),
        }

        // Atomic hot-append to state/graph_bridge_rigs.json!
        const liveGb = JSON.parse(fs.readFileSync(GRAPH_BRIDGE_RIGS_FILE, 'utf-8')) as { rigs: any[]; [k: string]: any }
        if (!liveGb.rigs.some((r: any) => String(r.whirlpool) === rigRecord.whirlpool)) {
          liveGb.rigs.push(rigRecord)
          liveGb.updatedAtUtc = new Date().toISOString()
          writeJsonAtomic(GRAPH_BRIDGE_RIGS_FILE, liveGb)
        }
        receipt.widthResults.push(rigRecord)
        writeJsonAtomic(RECEIPT_FILE, receipt)
        log(`[checkpoint] hot-appended ${rigRecord.pair} (${rigRecord.whirlpool.slice(0, 8)}) to graph_bridge_rigs.json!`)
      } else {
        assertNoCanonicalWsolTouch(seedIxs, canonicalWsolAta, `dry-width-seed:${w.spec.symbol}`)
        assertNoProtectedPoolTouch(seedIxs, `dry-width-seed:${w.spec.symbol}`, protectedAccounts)
        const { blockhash } = await conn.getLatestBlockhash('confirmed')
        const dryMsg = new TransactionMessage({
          payerKey: orcaAuth.publicKey,
          recentBlockhash: blockhash,
          instructions: [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
            ...seedIxs,
          ],
        }).compileToV0Message()
        const dryTx = new VersionedTransaction(dryMsg)
        dryTx.sign([orcaAuth, manager, posMintKp])
        const bytes = dryTx.serialize().length
        if (bytes > 1232) throw new Error(`DRY-RUN WIRE SIZE BLOCK [width:${w.spec.symbol}]: ${bytes} B > 1232 B`)
        log(
          `[DRY-RUN WIDTH SEED PLAN] ${symA}/${symB} | wp=${w.whirlpool.toBase58()} | wire=${bytes}B<=1232B | ` +
            `band=[${tickLower},${tickUpper}] t0=${fairTick} | L=${liqCalc.liquidity}`,
        )
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Phase 4: Final Live Balances & Jupiter Verification
  // ---------------------------------------------------------------------------
  const [end331Lam, end12NLam] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getBalance(orcaAuth.publicKey, 'confirmed'),
  ])
  receipt.end331nSol = Number((end331Lam / 1e9).toFixed(6))
  receipt.end12NSol = Number((end12NLam / 1e9).toFixed(6))

  if (cli.execute) {
    for (const w of ROUND_5B_WIDTH_TARGETS) {
      await sleep(750)
      try {
        const q = await fetchJupQuote(TOROSOL_MINT_PK.toBase58(), w.mint, 1_000_000n, 200)
        receipt.jupiterVerification[`toroSOL->${w.symbol}`] = {
          ok: BigInt(q.outAmount ?? '0') > 0n,
          outAmount: q.outAmount,
          routeLabels: (q.routePlan ?? []).map((s: any) => s.swapInfo?.label ?? 'unknown'),
        }
      } catch (e) {
        receipt.jupiterVerification[`toroSOL->${w.symbol}`] = {
          ok: false,
          note: e instanceof Error ? e.message : String(e),
        }
      }
    }
    writeJsonAtomic(RECEIPT_FILE, receipt)
    log(`[DONE LIVE] 331n=${receipt.end331nSol} SOL | 12N=${receipt.end12NSol} SOL | receipt=${RECEIPT_FILE}`)
  } else {
    log(
      `[DONE DRY-RUN] 331n=${receipt.end331nSol} SOL | 12N=${receipt.end12NSol} SOL | projEnd12N=${projEnd12NSol.toFixed(4)} SOL | ZERO broadcasts / ZERO mutations.`,
    )
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('FATAL [58_epoch1102_width_depth]:', err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
