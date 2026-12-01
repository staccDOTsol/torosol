#!/usr/bin/env bun
/**
 * 56_kingmake_protocol_launches.ts — 100% Delta-Neutral / +EV MostAggro 6-Pool Kingmaker Mesh
 *
 * Deploys and seeds all 6 `12Nqk2jy` `proto25` (`2JFwRaPC`, `ts=8`, 100% dual-control) Kingmaker
 * pools for our 3 live `toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG` mainnet launches:
 *   - toroUSDC     (`FYyD1er1...`, WrapVault `54gbPDBL...`, depth=1 -> USDC)
 *   - toro2USDC    (`3Sa4PBbW...`, WrapVault `7pK3m1kM...`, depth=2 -> toroUSDC -> USDC)
 *   - toroLST-ARpP (`ARpP8tFU...`, StakePool `75h5aG9V...`, LaunchedLst `CVMAcNmY...` -> SOL)
 *
 * Phases:
 *   0. Mandatory Explicit-Whitelist Safety Gate (`checkUnderlyingSafety()` on all 3 launches).
 *   1. Urgent pre-Epoch-1102 Double-T22 Wall Fix (`creator_set_wrap_fee_levers(150, 25)` on
 *      `54gbPDBL` & `7pK3m1kM` + `creator_set_lst_fee(150)` on `CVMAcNmY`).
 *   2. Exact Zero-Delta (`dSOL=0`, `dUSD=0`) Capital Sourcing:
 *        - USD sleeve: sweep 12N E2E USD dust + trim `rigA` (USDC) & `rigF` (USDT->USDC)
 *        - SOL sleeve: sweep 12N E2E LST dust + trim `rigB` (SOL, ephem WSOL), `rigD` (JitoSOL),
 *          `rigE` (mSOL), `rigG` (INF) -> SOL (ephem WSOL)
 *        - 0bp Minting: `toroWtvp::wrap` (`USDC->toroUSDC`, `toroUSDC->toro2USDC`) +
 *          `StakePool::depositSol` (`SOL->toroLST`, `SOL->toroSOL` @ 1.000x NAV)
 *   3. Pre-Seed +EV Snap on existing `K5` (`AowCFrJn`) & `K6` (`BDVSAJqj`) to exact live fair ticks.
 *   4. Initialize `K1..K4` (`2JFwRaPC`, `ts=8`, `proto25`, `100bp` calm) & open/seed all 6
 *      asymmetric concentrated positions (`K1..K6`, `331n` LP owner).
 *   5. Persist `state/protocol_kingmaker_rigs.json`, hot-append `K4/K5/K6` (`toroSOL` bridges)
 *      to `state/graph_bridge_rigs.json`, write `state/kingmake_56_receipt.json`, and probe
 *      live 2-way Jupiter routes (`USDC<->toroUSDC`, `USDC<->toro2USDC`, `SOL<->toroLST`).
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   - Default is strictly `DRY_RUN=1` (read-only simulation, 0 broadcasts, 0 state writes).
 *   - LIVE execution requires BOTH `DRY_RUN=0` AND `--execute` (no `--dry-run`/`--plan`).
 *   - ZERO touches to Flagship (`3m5V1Ufe`/`88MWfACM`), ReserveStake withdraw, Holosol stake,
 *     or `331n` canonical WSOL ATA (`DrfWXM7a` — enforced via `assertNoCanonicalWsolTouch`).
 *   - Strictly enforces `331n >= 0.25 SOL` AND `12Nqk2jy >= 0.25 SOL` pre- and simulated post-tx.
 *   - ZERO `1%` proceeds split (principal DN LP rebalancing, not fee harvest).
 *   - Simulates EVERY Solana tx with `sigVerify: true, replaceRecentBlockhash: false`.
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  AccountMeta,
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Signer,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createInitializeAccountInstruction,
  createTransferCheckedInstruction,
} from '@solana/spl-token'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  ORCA_WHIRLPOOL_PROGRAM,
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
  ixDepositSol,
  ixWithdrawWithheldFromAccounts,
  parseStakePoolData,
} from './sanctum'
import { confirmByPolling, log, sleep } from './tx'
import {
  alignTickCeil,
  alignTickFloor,
  computeAmountsForLiquidity,
  computeLiquidityForAmounts,
  deriveAta,
  deriveFeeTierPda,
  deriveOraclePda,
  derivePositionPda,
  deriveTickArrayPda,
  deriveWhirlpoolPda,
  getStartTickIndex,
  ixDecreaseLiquidityV2,
  ixIncreaseLiquidityV2,
  ixInitializeDynamicTickArray,
  ixInitializePoolV2,
  ixOpenPositionWithTokenExtensions,
  ixSetFeeRate,
  ixSetProtocolFeeRate,
  ixSwapV2,
  orderMints,
  parsePosition,
  parseWhirlpool,
  priceToSqrtPriceX64,
  priceToTickIndex,
  sqrtPriceX64ToPrice,
  tickIndexToSqrtPriceX64,
} from './whirlpool'
import {
  TORO_PROTOCOL_PROGRAM_ID,
  TOROSOL_MINT_PK,
  checkUnderlyingSafety,
  deriveLaunchedLstPda,
  deriveWrapSubPdas,
  discoverProtocolSnapshot,
} from './lib/underlying_safety'

// =============================================================================
// Constants & Addresses
// =============================================================================

const PROTECTED_FLAGSHIP_POOL = '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up'
const PROTECTED_FLAGSHIP_POS = '88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB'
const KINGMAKER_CONFIG = new PublicKey('2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z')
const KINGMAKER_TS = 8
const PROTO_FEE_25 = 2500

const TORO_USDC_MINT = new PublicKey('FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4')
const TORO_USDC_VAULT = new PublicKey('54gbPDBLWzNP3bjFVfc43cMp4QNUeFVucUkwADDPZsDL')
const TORO_USDC_VAULT_ID = 1n

const TORO2_USDC_MINT = new PublicKey('3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde')
const TORO2_USDC_VAULT = new PublicKey('7pK3m1kMLgzGgyNvXAqKvdyWmk497ELJv8QujJptCPqt')
const TORO2_USDC_VAULT_ID = 2n

const TORO_LST_MINT = new PublicKey('ARpP8tFULRYiqoMmdAi4yMycVEuqgBnMkUbj8qBmE1av')
const TORO_LST_PDA = new PublicKey('CVMAcNmYUkDAJG6Zo2n2imxiXkurhWhUvVbWmZcjkzYS')
const TORO_LST_STAKE_POOL = new PublicKey('75h5aG9VPdsVrE9jjUF79zVJJgvQMdLmyHP76RUFGyrh')

const USDT_MINT = new PublicKey('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB')
const JITOSOL_MINT = new PublicKey('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn')
const MSOL_MINT = new PublicKey('mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So')
const INF_MINT = new PublicKey('5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm')

const EXISTING_K5_WHIRLPOOL = new PublicKey('AowCFrJnuwXFCqXrukTpnrAwUsN8TjKcLLWdDg5ENrW6')
const EXISTING_K6_WHIRLPOOL = new PublicKey('BDVSAJqju1thg2KtCn3ei3QLpjqFoyKeTTo24XzzKwh8')

const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const GRAPH_BRIDGE_RIGS_FILE = path.join(STATE_DIR, 'graph_bridge_rigs.json')
const PROTOCOL_KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'protocol_kingmaker_rigs.json')
const RECEIPT_FILE = path.join(STATE_DIR, 'kingmake_56_receipt.json')

const HARD_MIN_FLOOR_SOL = 0.25
const TORO_KEEP_CUSHION_ATOMS = 15_000_000n // keep >= 0.015 toroSOL idle on 331n for Keeper
const PRIO_FEE_MICRO_LAMPORTS = 15_000
const SPL_TOKEN_ACCOUNT_SIZE = 165
const ASSOCIATED_TOKEN_PROGRAM_STR = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const MAX_JUP_SLIPPAGE_BPS = 50
const MAX_JUP_IMPACT_PCT = 1.5
const TARGET_STEPDOWN_T22_BPS = 150
const TARGET_UNWRAP_BPS = 25

// =============================================================================
// CLI Argument Validation (Fail-Closed)
// =============================================================================

interface CliOpts {
  execute: boolean
  stepDownOnly: boolean
  skipStepDown: boolean
  skipSourcing: boolean
  floorSol: number
}

const KNOWN_BOOL_FLAGS = new Set(['--execute', '--dry-run', '--plan', '--step-down-only', '--skip-step-down', '--skip-sourcing'])
const KNOWN_VALUE_FLAGS = new Set(['--floor-sol'])

function parseCli(): CliOpts {
  const argv = process.argv.slice(2)
  let hasExecute = false
  let hasDryFlag = false
  let stepDownOnly = false
  let skipStepDown = false
  let skipSourcing = false
  let floorSol = HARD_MIN_FLOOR_SOL

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!
    if (!tok.startsWith('--')) throw new Error(`Unexpected positional argument: ${tok}`)
    const eqIdx = tok.indexOf('=')
    const flag = eqIdx >= 0 ? tok.slice(0, eqIdx) : tok
    if (KNOWN_BOOL_FLAGS.has(flag)) {
      if (eqIdx >= 0) throw new Error(`Boolean flag ${flag} does not accept a value`)
      if (flag === '--execute') hasExecute = true
      if (flag === '--dry-run' || flag === '--plan') hasDryFlag = true
      if (flag === '--step-down-only') stepDownOnly = true
      if (flag === '--skip-step-down') skipStepDown = true
      if (flag === '--skip-sourcing') skipSourcing = true
    } else if (KNOWN_VALUE_FLAGS.has(flag)) {
      const raw = eqIdx >= 0 ? tok.slice(eqIdx + 1) : argv[++i]
      const val = Number(raw)
      if (!Number.isFinite(val) || val < HARD_MIN_FLOOR_SOL) {
        throw new Error(`Invalid ${flag}: must be finite number >= ${HARD_MIN_FLOOR_SOL}`)
      }
      floorSol = val
    } else {
      throw new Error(`Unknown CLI flag: ${flag}`)
    }
  }

  const dryEnv = process.env.DRY_RUN ?? '1'
  const execute = dryEnv === '0' && hasExecute && !hasDryFlag
  if (hasExecute && dryEnv !== '0') {
    throw new Error('Fail-closed guard: --execute requires DRY_RUN=0 explicitly in environment!')
  }
  return { execute, stepDownOnly, skipStepDown, skipSourcing, floorSol }
}

// =============================================================================
// Low-Level Protocol & Helpers
// =============================================================================

function u16le(v: number): Buffer {
  const b = Buffer.alloc(2)
  b.writeUInt16LE(v, 0)
  return b
}

function u64le(v: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v, 0)
  return b
}

function deriveEventAuthorityPda(programId = TORO_PROTOCOL_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], programId)[0]
}

function deriveActorRefPda(scope: PublicKey, actor: PublicKey, programId = TORO_PROTOCOL_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('actor-ref'), scope.toBuffer(), actor.toBuffer()], programId)[0]
}

function withEventCpi(keys: AccountMeta[], programId = TORO_PROTOCOL_PROGRAM_ID): AccountMeta[] {
  return [
    ...keys,
    { pubkey: deriveEventAuthorityPda(programId), isSigner: false, isWritable: false },
    { pubkey: programId, isSigner: false, isWritable: false },
  ]
}

function ixCreatorSetWrapFeeLevers(params: {
  creator: PublicKey
  wrapVault: PublicKey
  wrappedMint: PublicKey
  transferFeeBps: number
  unwrapFeeBps: number
  referralFeeBps?: number
  creatorHarvestBps?: number
}): TransactionInstruction {
  const data = Buffer.concat([
    Buffer.from([17]),
    u16le(params.transferFeeBps),
    u16le(params.unwrapFeeBps),
    u16le(params.referralFeeBps ?? 0xffff),
    u16le(params.creatorHarvestBps ?? 0xffff),
  ])
  return new TransactionInstruction({
    programId: TORO_PROTOCOL_PROGRAM_ID,
    keys: withEventCpi([
      { pubkey: params.creator, isSigner: true, isWritable: false },
      { pubkey: params.wrapVault, isSigner: false, isWritable: true },
      { pubkey: params.wrappedMint, isSigner: false, isWritable: true },
      { pubkey: TOKEN_2022_PROGRAM, isSigner: false, isWritable: false },
    ]),
    data,
  })
}

function ixCreatorSetLstFee(params: {
  creator: PublicKey
  launchedLst: PublicKey
  lstMint: PublicKey
  newFeeBps: number
}): TransactionInstruction {
  const data = Buffer.concat([Buffer.from([6]), u16le(params.newFeeBps)])
  return new TransactionInstruction({
    programId: TORO_PROTOCOL_PROGRAM_ID,
    keys: withEventCpi([
      { pubkey: params.creator, isSigner: true, isWritable: false },
      { pubkey: params.launchedLst, isSigner: false, isWritable: true },
      { pubkey: params.lstMint, isSigner: false, isWritable: true },
      { pubkey: TOKEN_2022_PROGRAM, isSigner: false, isWritable: false },
    ]),
    data,
  })
}

function ixInitWrapActorRef(payer: PublicKey, wrapVault: PublicKey, actor: PublicKey): TransactionInstruction {
  const actorRef = deriveActorRefPda(wrapVault, actor)
  return new TransactionInstruction({
    programId: TORO_PROTOCOL_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: wrapVault, isSigner: false, isWritable: false },
      { pubkey: actor, isSigner: false, isWritable: false },
      { pubkey: actorRef, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([19]),
  })
}

function ixWrapTokens(params: {
  user: PublicKey
  unwrappedMint: PublicKey
  unwrappedTokenProgram: PublicKey
  vaultId: bigint
  userUnwrappedAta: PublicKey
  userWrappedAta: PublicKey
  amount: bigint
  minWrappedOut: bigint
}): TransactionInstruction {
  const pdas = deriveWrapSubPdas(params.unwrappedMint, params.vaultId)
  const actorRef = deriveActorRefPda(pdas.wrapVault, params.user)
  const keys = withEventCpi([
    { pubkey: params.user, isSigner: true, isWritable: false },
    { pubkey: pdas.wrapVault, isSigner: false, isWritable: true },
    { pubkey: params.unwrappedMint, isSigner: false, isWritable: true },
    { pubkey: pdas.wrappedMint, isSigner: false, isWritable: true },
    { pubkey: pdas.escrow, isSigner: false, isWritable: true },
    { pubkey: params.userUnwrappedAta, isSigner: false, isWritable: true },
    { pubkey: params.userWrappedAta, isSigner: false, isWritable: true },
    { pubkey: params.unwrappedTokenProgram, isSigner: false, isWritable: false },
    { pubkey: TOKEN_2022_PROGRAM, isSigner: false, isWritable: false },
  ])
  keys.push(
    { pubkey: params.userWrappedAta, isSigner: false, isWritable: true },
    { pubkey: actorRef, isSigner: false, isWritable: true },
    { pubkey: pdas.protocolFeeTreasury, isSigner: false, isWritable: true },
  )
  return new TransactionInstruction({
    programId: TORO_PROTOCOL_PROGRAM_ID,
    keys,
    data: Buffer.concat([Buffer.from([11]), u64le(params.amount), u64le(params.minWrappedOut)]),
  })
}

function grossUpT22(net: bigint, t22Bps: number, extraSlippageBps = 50): bigint {
  if (net <= 0n) return 0n
  const afterFee = t22Bps > 0 ? (net * 10_000n + BigInt(10_000 - t22Bps) - 1n) / BigInt(10_000 - t22Bps) : net
  return (afterFee * BigInt(10_000 + extraSlippageBps)) / 10_000n + 2n
}

function assertNoCanonicalWsolTouch(ixs: TransactionInstruction[], canonicalWsolAta: PublicKey, label: string): void {
  const canon = canonicalWsolAta.toBase58()
  for (let i = 0; i < ixs.length; i++) {
    for (const k of ixs[i]!.keys) {
      if (k.pubkey.toBase58() === canon) {
        throw new Error(`GUARDRAIL BLOCK [${label}]: ix[${i}] touches 331n canonical WSOL ATA ${canon}!`)
      }
    }
  }
}

function assertNoProtectedPoolTouch(ixs: TransactionInstruction[], label: string): void {
  for (let i = 0; i < ixs.length; i++) {
    for (const k of ixs[i]!.keys) {
      const s = k.pubkey.toBase58()
      if (s === PROTECTED_FLAGSHIP_POOL || s === PROTECTED_FLAGSHIP_POS) {
        throw new Error(`GUARDRAIL BLOCK [${label}]: ix[${i}] touches protected Flagship ${s}!`)
      }
    }
  }
}

async function readTokenBalance(conn: Connection, ata: PublicKey): Promise<bigint> {
  const info = await conn.getAccountInfo(ata, 'confirmed')
  if (!info || info.data.length < 72) return 0n
  return Buffer.from(info.data).readBigUInt64LE(64)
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

async function fetchJupQuote(
  inputMint: string,
  outputMint: string,
  amount: bigint,
  extraParams: Record<string, string> = {},
): Promise<any> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  const base = JUPITER_URL.replace(/\/+$/, '')
  const quotePath = base.endsWith('/swap/v1') ? `${base}/quote` : `${base}/swap/v1/quote`
  const qs = new URLSearchParams({
    inputMint,
    outputMint,
    amount: amount.toString(),
    slippageBps: String(MAX_JUP_SLIPPAGE_BPS),
    ...extraParams,
  })
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${quotePath}?${qs.toString()}`, { headers, signal: AbortSignal.timeout(10_000) })
    if (res.status === 429 && attempt < 2) {
      await sleep(700 * (attempt + 1))
      continue
    }
    if (!res.ok) {
      throw new Error(`Jupiter quote ${inputMint.slice(0, 6)}->${outputMint.slice(0, 6)} HTTP ${res.status}`)
    }
    return await res.json()
  }
  throw new Error(`Jupiter quote ${inputMint.slice(0, 6)}->${outputMint.slice(0, 6)} exhausted retries`)
}

async function fetchJupSwapIxs(params: {
  quoteResponse: any
  userPublicKey: PublicKey
  destinationTokenAccount?: PublicKey
}): Promise<{ ixs: TransactionInstruction[]; lookupTableAddresses: string[] }> {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  const base = JUPITER_URL.replace(/\/+$/, '')
  const swapPath = base.endsWith('/swap/v1') ? `${base}/swap-instructions` : `${base}/swap/v1/swap-instructions`
  const body: Record<string, unknown> = {
    quoteResponse: params.quoteResponse,
    userPublicKey: params.userPublicKey.toBase58(),
    wrapAndUnwrapSol: false,
    useSharedAccounts: true,
    dynamicComputeUnitLimit: false,
  }
  if (params.destinationTokenAccount) {
    body.destinationTokenAccount = params.destinationTokenAccount.toBase58()
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(swapPath, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    })
    if (res.status === 429 && attempt < 2) {
      await sleep(700 * (attempt + 1))
      continue
    }
    if (!res.ok) {
      throw new Error(`Jupiter swap-instructions HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
    }
    const json = (await res.json()) as any
    const ixs: TransactionInstruction[] = []
    for (const s of json.setupInstructions ?? []) {
      const ix = parseJupIx(s)
      // Skip ComputeBudget (we set our own) and any unused ATokenGP CreateIdempotent for canonical WSOL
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

interface SimSendResult {
  sig: string | null
  cu: number
  bytes: number
  post331Sol: number
  post12NSol: number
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
  floorSol: number
  /** Dry-run-only simulated SOL credit from prior unbroadcast SOL trims (strictly 0 when execute=true!). */
  dryRunSolCredit?: number
  managerPk: PublicKey
  orcaAuthPk: PublicKey
  canonicalWsolAta: PublicKey
}): Promise<SimSendResult> {
  const { conn, ixs, payer, extraSigners = [], luts = [], cuLimit = 350_000, label, execute, floorSol } = params
  const dryCredit = execute ? 0 : Math.max(0, params.dryRunSolCredit ?? 0)
  assertNoCanonicalWsolTouch(ixs, params.canonicalWsolAta, label)
  assertNoProtectedPoolTouch(ixs, label)

  // Pre-tx native balance floor checks on BOTH 331n & 12Nqk2jy
  const [pre331Lam, pre12NLam] = await Promise.all([
    conn.getBalance(params.managerPk, 'confirmed'),
    conn.getBalance(params.orcaAuthPk, 'confirmed'),
  ])
  if (pre331Lam / LAMPORTS_PER_SOL < floorSol) {
    throw new Error(`PRE-TX FLOOR BLOCK [${label}]: 331n=${(pre331Lam / 1e9).toFixed(4)} < ${floorSol}`)
  }
  if (pre12NLam / LAMPORTS_PER_SOL < HARD_MIN_FLOOR_SOL) {
    throw new Error(`PRE-TX FLOOR BLOCK [${label}]: 12N=${(pre12NLam / 1e9).toFixed(4)} < ${HARD_MIN_FLOOR_SOL}`)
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
  const signers: Signer[] = [payer, ...extraSigners]
  const seenSigner = new Set<string>()
  const dedupSigners = signers.filter((s) => {
    const k = s.publicKey.toBase58()
    if (seenSigner.has(k)) return false
    seenSigner.add(k)
    return true
  })
  tx.sign(dedupSigners)

  const wire = tx.serialize()
  if (wire.length > 1232) {
    throw new Error(`TX SIZE BLOCK [${label}]: ${wire.length} B > 1232 B`)
  }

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
    throw new Error(`SIM FAIL [${label}]: ${JSON.stringify(sim.value.err)} | ${tail}`)
  }

  // #875 Fix #3: Strictly fail-closed if RPC omits simulated post-balances!
  const sim331Lam = sim.value.accounts?.[0]?.lamports
  const sim12NLam = sim.value.accounts?.[1]?.lamports
  if (typeof sim331Lam !== 'number' || typeof sim12NLam !== 'number') {
    throw new Error(`SIM FAIL-CLOSED [${label}]: RPC omitted simulated post-balances (331n=${sim331Lam}, 12N=${sim12NLam})`)
  }
  const post331Sol = sim331Lam / LAMPORTS_PER_SOL
  const post12NSol = sim12NLam / LAMPORTS_PER_SOL
  const cu = sim.value.unitsConsumed ?? 0

  // #875 Fix #2: 12Nqk2jy is the Keeper-isolated SOL staging vault/funder (331n SOL never touched -> always raw check!)
  if (post331Sol < floorSol) {
    throw new Error(`POST-TX FLOOR BLOCK [${label}]: sim 331n=${post331Sol.toFixed(4)} < ${floorSol}`)
  }
  const effectivePost12NSol = post12NSol + dryCredit
  if (effectivePost12NSol < HARD_MIN_FLOOR_SOL) {
    throw new Error(
      `POST-TX FLOOR BLOCK [${label}]: sim 12N=${post12NSol.toFixed(4)} (eff=${effectivePost12NSol.toFixed(4)}) < ${HARD_MIN_FLOOR_SOL}`,
    )
  }

  if (!execute) {
    log(
      `[DRY-RUN SIM OK] ${label} | cu=${cu} bytes=${wire.length} sim331=${post331Sol.toFixed(4)} ` +
        `sim12N=${post12NSol.toFixed(4)}${dryCredit > 0 ? `(proj=${effectivePost12NSol.toFixed(4)})` : ''}`,
    )
    return { sig: null, cu, bytes: wire.length, post331Sol, post12NSol }
  }

  // #875 Fix #1: Pass exact lastValidBlockHeight, 90s timeout, rawTx for resend, AND assert !conf.err!
  const sig = await conn.sendRawTransaction(wire, { skipPreflight: true, maxRetries: 3 })
  log(`[SENT] ${label} | ${sig} (cu=${cu}, bytes=${wire.length})`)
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, Buffer.from(wire))
  if (conf.err) {
    throw new Error(`TX CONFIRM ERR [${label}] ${sig}: ${JSON.stringify(conf.err)}`)
  }
  log(`[CONFIRMED] ${label} | ${sig}`)
  return { sig, cu, bytes: wire.length, post331Sol, post12NSol }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const tmp = `${filePath}.tmp.${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf-8')
  fs.renameSync(tmp, filePath)
}

// =============================================================================
// Pool Spec Builder (Exact #844 Math)
// =============================================================================

interface KingmakerTargetPool {
  id: string
  code: 'K1' | 'K2' | 'K3' | 'K4' | 'K5' | 'K6' | 'K7' | 'K8' | 'K9' | 'K10' | 'K11' | 'K12'
  pair: string
  category: 'USD_ANCHOR' | 'SOL_ANCHOR' | 'SOL_USD_BRIDGE'
  mintA: PublicKey
  mintB: PublicKey
  symA: string
  symB: string
  decA: number
  decB: number
  progA: PublicKey
  progB: PublicKey
  whirlpool: PublicKey
  existsExpected: boolean
  calmFeeRate: number // hundredths of a bp (10000 = 100bp, 25000 = 250bp)
  fairTick: number
  tickLower: number
  tickUpper: number
  targetUsdA: number
  targetUsdB: number
  pxUsdA: number
  pxUsdB: number
  t22BpsA: number
  t22BpsB: number
  needsPreSnap: boolean
}

function buildTargetPools(params: {
  solUsd: number
  toroSolNavSol: number
  toroUsdcNavUsdc: number
  toro2UsdcNavToroUsdc: number
  toroLstNavSol: number
  t22Bps: { toroUsdc: number; toro2Usdc: number; toroLst: number; toroSol: number }
}): KingmakerTargetPool[] {
  const { solUsd, toroSolNavSol, toroUsdcNavUsdc, toro2UsdcNavToroUsdc, toroLstNavSol, t22Bps } = params
  const toroUsdcUsd = toroUsdcNavUsdc
  const toro2UsdcUsd = toroUsdcNavUsdc * toro2UsdcNavToroUsdc
  const toroLstUsd = toroLstNavSol * solUsd
  const toroSolUsd = toroSolNavSol * solUsd

  const tokenMeta: Record<string, { sym: string; dec: number; prog: PublicKey; usd: number; t22: number }> = {
    [USDC_MINT.toBase58()]: { sym: 'USDC', dec: 6, prog: TOKEN_PROGRAM, usd: 1.0, t22: 0 },
    [TORO_USDC_MINT.toBase58()]: { sym: 'toroUSDC', dec: 6, prog: TOKEN_2022_PROGRAM, usd: toroUsdcUsd, t22: t22Bps.toroUsdc },
    [TORO2_USDC_MINT.toBase58()]: { sym: 'toro2USDC', dec: 6, prog: TOKEN_2022_PROGRAM, usd: toro2UsdcUsd, t22: t22Bps.toro2Usdc },
    [WSOL_MINT.toBase58()]: { sym: 'SOL', dec: 9, prog: TOKEN_PROGRAM, usd: solUsd, t22: 0 },
    [TORO_LST_MINT.toBase58()]: { sym: 'toroLST-ARpP', dec: 9, prog: TOKEN_2022_PROGRAM, usd: toroLstUsd, t22: t22Bps.toroLst },
    [TOROSOL_MINT_PK.toBase58()]: { sym: 'toroSOL', dec: 9, prog: TOKEN_2022_PROGRAM, usd: toroSolUsd, t22: t22Bps.toroSol },
  }

  // Exact Complete 12-Pool Pairwise Clique (#865): ALL 12 pairs of {USDC, toroUSDC, toro2USDC, SOL, toroLST, toroSOL}
  const defs: Array<{
    code: KingmakerTargetPool['code']
    id: string
    category: 'USD_ANCHOR' | 'SOL_ANCHOR' | 'SOL_USD_BRIDGE'
    m1: PublicKey
    m2: PublicKey
    lowPct: number
    highPct: number
    usdByMint: Record<string, number>
    calmFeeRate: number
    existsExpected: boolean
    needsPreSnap: boolean
  }> = [
    {
      code: 'K1',
      id: 'proto-k1-usdc-torousdc',
      category: 'USD_ANCHOR',
      m1: USDC_MINT,
      m2: TORO_USDC_MINT,
      lowPct: -0.06,
      highPct: 0.04,
      usdByMint: { [USDC_MINT.toBase58()]: 3.12, [TORO_USDC_MINT.toBase58()]: 4.88 },
      calmFeeRate: 10_000,
      existsExpected: false,
      needsPreSnap: false,
    },
    {
      code: 'K2',
      id: 'proto-k2-toro2usdc-torousdc',
      category: 'USD_ANCHOR',
      m1: TORO2_USDC_MINT,
      m2: TORO_USDC_MINT,
      lowPct: -0.05,
      highPct: 0.07,
      usdByMint: { [TORO2_USDC_MINT.toBase58()]: 3.13, [TORO_USDC_MINT.toBase58()]: 2.37 },
      calmFeeRate: 10_000,
      existsExpected: false,
      needsPreSnap: false,
    },
    {
      code: 'K3',
      id: 'proto-k3-sol-torolst',
      category: 'SOL_ANCHOR',
      m1: WSOL_MINT,
      m2: TORO_LST_MINT,
      lowPct: -0.06,
      highPct: 0.04,
      usdByMint: { [WSOL_MINT.toBase58()]: 5.46, [TORO_LST_MINT.toBase58()]: 8.54 },
      calmFeeRate: 10_000,
      existsExpected: false,
      needsPreSnap: false,
    },
    {
      code: 'K4',
      id: 'proto-k4-torolst-torosol',
      category: 'SOL_ANCHOR',
      m1: TORO_LST_MINT,
      m2: TOROSOL_MINT_PK,
      lowPct: -0.10,
      highPct: 0.08,
      usdByMint: { [TORO_LST_MINT.toBase58()]: 5.92, [TOROSOL_MINT_PK.toBase58()]: 8.08 },
      calmFeeRate: 10_000,
      existsExpected: false,
      needsPreSnap: false,
    },
    {
      code: 'K5',
      id: 'proto-k5-torousdc-torosol',
      category: 'SOL_USD_BRIDGE',
      m1: TORO_USDC_MINT,
      m2: TOROSOL_MINT_PK,
      lowPct: -0.18,
      highPct: 0.22,
      usdByMint: { [TORO_USDC_MINT.toBase58()]: 4.76, [TOROSOL_MINT_PK.toBase58()]: 4.74 },
      calmFeeRate: 25_000,
      existsExpected: true,
      needsPreSnap: true,
    },
    {
      code: 'K6',
      id: 'proto-k6-toro2usdc-torosol',
      category: 'SOL_USD_BRIDGE',
      m1: TORO2_USDC_MINT,
      m2: TOROSOL_MINT_PK,
      lowPct: -0.18,
      highPct: 0.22,
      usdByMint: { [TORO2_USDC_MINT.toBase58()]: 4.00, [TOROSOL_MINT_PK.toBase58()]: 4.00 },
      calmFeeRate: 25_000,
      existsExpected: true,
      needsPreSnap: true,
    },
    {
      code: 'K7',
      id: 'proto-k7-toro2usdc-usdc',
      category: 'USD_ANCHOR',
      m1: TORO2_USDC_MINT,
      m2: USDC_MINT,
      lowPct: -0.04,
      highPct: 0.08,
      usdByMint: { [TORO2_USDC_MINT.toBase58()]: 3.58, [USDC_MINT.toBase58()]: 1.92 },
      calmFeeRate: 10_000,
      existsExpected: false,
      needsPreSnap: false,
    },
    {
      code: 'K8',
      id: 'proto-k8-sol-torousdc',
      category: 'SOL_USD_BRIDGE',
      m1: WSOL_MINT,
      m2: TORO_USDC_MINT,
      lowPct: -0.18,
      highPct: 0.22,
      usdByMint: { [WSOL_MINT.toBase58()]: 4.25, [TORO_USDC_MINT.toBase58()]: 4.25 },
      calmFeeRate: 25_000,
      existsExpected: false,
      needsPreSnap: false,
    },
    {
      code: 'K9',
      id: 'proto-k9-sol-toro2usdc',
      category: 'SOL_USD_BRIDGE',
      m1: WSOL_MINT,
      m2: TORO2_USDC_MINT,
      lowPct: -0.18,
      highPct: 0.22,
      usdByMint: { [WSOL_MINT.toBase58()]: 3.50, [TORO2_USDC_MINT.toBase58()]: 3.50 },
      calmFeeRate: 25_000,
      existsExpected: false,
      needsPreSnap: false,
    },
    {
      code: 'K10',
      id: 'proto-k10-torolst-usdc',
      category: 'SOL_USD_BRIDGE',
      m1: TORO_LST_MINT,
      m2: USDC_MINT,
      lowPct: -0.18,
      highPct: 0.22,
      usdByMint: { [TORO_LST_MINT.toBase58()]: 4.25, [USDC_MINT.toBase58()]: 4.25 },
      calmFeeRate: 25_000,
      existsExpected: false,
      needsPreSnap: false,
    },
    {
      code: 'K11',
      id: 'proto-k11-torolst-torousdc',
      category: 'SOL_USD_BRIDGE',
      m1: TORO_LST_MINT,
      m2: TORO_USDC_MINT,
      lowPct: -0.18,
      highPct: 0.22,
      usdByMint: { [TORO_LST_MINT.toBase58()]: 2.50, [TORO_USDC_MINT.toBase58()]: 2.50 },
      calmFeeRate: 25_000,
      existsExpected: false,
      needsPreSnap: false,
    },
    {
      code: 'K12',
      id: 'proto-k12-toro2usdc-torolst',
      category: 'SOL_USD_BRIDGE',
      m1: TORO2_USDC_MINT,
      m2: TORO_LST_MINT,
      lowPct: -0.18,
      highPct: 0.22,
      usdByMint: { [TORO2_USDC_MINT.toBase58()]: 2.50, [TORO_LST_MINT.toBase58()]: 2.50 },
      calmFeeRate: 25_000,
      existsExpected: false,
      needsPreSnap: false,
    },
  ]

  return defs.map((d) => {
    const [mintA, mintB] = orderMints(d.m1, d.m2)
    const a = tokenMeta[mintA.toBase58()]!
    const b = tokenMeta[mintB.toBase58()]!
    const whirlpool = deriveWhirlpoolPda(KINGMAKER_CONFIG, mintA, mintB, KINGMAKER_TS)
    // Orca price = tokenB per tokenA = usdA / usdB
    const fairPriceBPerA = a.usd / b.usd
    const fairTick = priceToTickIndex(fairPriceBPerA, a.dec, b.dec)
    const tickLower = alignTickFloor(priceToTickIndex(fairPriceBPerA * (1 + d.lowPct), a.dec, b.dec), KINGMAKER_TS)
    const tickUpper = alignTickCeil(priceToTickIndex(fairPriceBPerA * (1 + d.highPct), a.dec, b.dec), KINGMAKER_TS)
    return {
      id: d.id,
      code: d.code,
      pair: `${a.sym} / ${b.sym}`,
      category: d.category,
      mintA,
      mintB,
      symA: a.sym,
      symB: b.sym,
      decA: a.dec,
      decB: b.dec,
      progA: a.prog,
      progB: b.prog,
      whirlpool,
      existsExpected: d.existsExpected,
      calmFeeRate: d.calmFeeRate,
      fairTick,
      tickLower,
      tickUpper,
      targetUsdA: d.usdByMint[mintA.toBase58()]!,
      targetUsdB: d.usdByMint[mintB.toBase58()]!,
      pxUsdA: a.usd,
      pxUsdB: b.usd,
      t22BpsA: a.t22,
      t22BpsB: b.t22,
      needsPreSnap: d.needsPreSnap,
    }
  })
}

// =============================================================================
// Helper: Partial Trim + Ephemeral Swap to Target Mint (SOL or USDC)
// =============================================================================

async function trimRigQuoteOnly(params: {
  conn: Connection
  rigKey: string
  whirlpoolPk: PublicKey
  positionPk: PublicKey
  tickSpacing: number
  quoteMint: PublicKey
  targetQuoteAtoms: bigint
  maxTrimFrac: number
  manager: Keypair
  orcaAuth: Keypair
  canonicalWsolAta: PublicKey
  execute: boolean
  floorSol: number
  dryRunSolCredit?: number
  rentTokenAccLam: number
}): Promise<{ trimmedQuoteAtoms: bigint; sigs: string[] }> {
  const { conn, rigKey, whirlpoolPk, positionPk, tickSpacing, quoteMint, targetQuoteAtoms, maxTrimFrac, manager, orcaAuth, execute, floorSol } = params
  if (whirlpoolPk.toBase58() === PROTECTED_FLAGSHIP_POOL || positionPk.toBase58() === PROTECTED_FLAGSHIP_POS) {
    throw new Error(`GUARDRAIL BLOCK: refusing to trim Flagship ${rigKey}!`)
  }
  const [wpInfo, posInfo] = await conn.getMultipleAccountsInfo([whirlpoolPk, positionPk], 'confirmed')
  if (!wpInfo || !posInfo) throw new Error(`Missing whirlpool/position for ${rigKey}`)
  const wp = parseWhirlpool(Buffer.from(wpInfo.data))
  const pos = parsePosition(Buffer.from(posInfo.data))
  if (pos.liquidity <= 0n) return { trimmedQuoteAtoms: 0n, sigs: [] }

  const { reqA, reqB } = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
  const quoteIsA = wp.tokenMintA.equals(quoteMint)
  const availQuote = quoteIsA ? reqA : reqB
  if (availQuote <= 0n) {
    log(`[trim:${rigKey}] 0 quote available (tick=${wp.tickCurrentIndex}, range=[${pos.tickLowerIndex},${pos.tickUpperIndex}])`)
    return { trimmedQuoteAtoms: 0n, sigs: [] }
  }

  const rawFrac = Math.min(maxTrimFrac, Number(targetQuoteAtoms) / Number(availQuote))
  if (rawFrac <= 0.01) return { trimmedQuoteAtoms: 0n, sigs: [] }
  const liqDelta = (pos.liquidity * BigInt(Math.floor(rawFrac * 10_000))) / 10_000n
  if (liqDelta <= 0n || liqDelta >= pos.liquidity) {
    throw new Error(`GUARDRAIL BLOCK [${rigKey}]: illegal liqDelta=${liqDelta} vs L=${pos.liquidity}`)
  }

  const expectedOut = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, liqDelta)
  const estQuoteOut = quoteIsA ? expectedOut.reqA : expectedOut.reqB
  const progA = wp.tokenMintA.equals(TOROSOL_MINT_PK) ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM
  const progB = wp.tokenMintB.equals(TOROSOL_MINT_PK) ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM

  const isWsolA = wp.tokenMintA.equals(WSOL_MINT)
  const isWsolB = wp.tokenMintB.equals(WSOL_MINT)
  const posTokenAcc = deriveAta(manager.publicKey, pos.positionMint, TOKEN_2022_PROGRAM)
  const taLow = deriveTickArrayPda(whirlpoolPk, getStartTickIndex(pos.tickLowerIndex, tickSpacing))
  const taHigh = deriveTickArrayPda(whirlpoolPk, getStartTickIndex(pos.tickUpperIndex, tickSpacing))

  const ixs: TransactionInstruction[] = []
  const extraSigners: Signer[] = [manager]
  let ephemWsol: Keypair | null = null

  let userTokA = deriveAta(manager.publicKey, wp.tokenMintA, progA)
  let userTokB = deriveAta(manager.publicKey, wp.tokenMintB, progB)

  // #875 Fix #2: orcaAuth (12Nqk2jy) funds ephemWsol & receives 100% unwrapped SOL directly (ZERO Keeper race on 331n!)
  if (isWsolA || isWsolB) {
    ephemWsol = Keypair.generate()
    extraSigners.push(ephemWsol)
    ixs.push(
      SystemProgram.createAccount({
        fromPubkey: orcaAuth.publicKey,
        newAccountPubkey: ephemWsol.publicKey,
        lamports: params.rentTokenAccLam,
        space: SPL_TOKEN_ACCOUNT_SIZE,
        programId: TOKEN_PROGRAM,
      }),
      createInitializeAccountInstruction(ephemWsol.publicKey, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM),
    )
    if (isWsolA) userTokA = ephemWsol.publicKey
    if (isWsolB) userTokB = ephemWsol.publicKey
  } else {
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(orcaAuth.publicKey, userTokA, manager.publicKey, wp.tokenMintA, progA),
      createAssociatedTokenAccountIdempotentInstruction(orcaAuth.publicKey, userTokB, manager.publicKey, wp.tokenMintB, progB),
    )
  }

  ixs.push(
    ixDecreaseLiquidityV2({
      whirlpool: whirlpoolPk,
      positionAuthority: manager.publicKey,
      position: positionPk,
      positionTokenAccount: posTokenAcc,
      tokenMintA: wp.tokenMintA,
      tokenMintB: wp.tokenMintB,
      tokenOwnerAccountA: userTokA,
      tokenOwnerAccountB: userTokB,
      tokenVaultA: wp.tokenVaultA,
      tokenVaultB: wp.tokenVaultB,
      tickArrayLower: taLow,
      tickArrayUpper: taHigh,
      tokenProgramA: progA,
      tokenProgramB: progB,
      liquidityAmount: liqDelta,
      tokenMinA: (expectedOut.reqA * 95n) / 100n,
      tokenMinB: (expectedOut.reqB * 95n) / 100n,
    }),
  )

  // Recover any T22 withheld fee on toroSOL released to 331n's ATA
  const toroOut = wp.tokenMintA.equals(TOROSOL_MINT_PK)
    ? expectedOut.reqA
    : wp.tokenMintB.equals(TOROSOL_MINT_PK)
      ? expectedOut.reqB
      : 0n
  if (toroOut > 0n) {
    const toroAta = deriveAta(manager.publicKey, TOROSOL_MINT_PK, TOKEN_2022_PROGRAM)
    ixs.push(
      ixWithdrawWithheldFromAccounts({
        mint: TOROSOL_MINT_PK,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [toroAta],
      }),
    )
  }

  if (ephemWsol) {
    // Unwrap WSOL directly to 12Nqk2jy staging vault (0 SOL parked on 331n!)
    ixs.push(createCloseAccountInstruction(ephemWsol.publicKey, orcaAuth.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
  }

  const res = await simulateAndMaybeSendV0({
    conn,
    ixs,
    payer: orcaAuth,
    extraSigners,
    cuLimit: 240_000,
    label: `trim:${rigKey}(${(rawFrac * 100).toFixed(1)}%,keep=${((1 - rawFrac) * 100).toFixed(1)}%)`,
    execute,
    floorSol,
    dryRunSolCredit: params.dryRunSolCredit,
    managerPk: manager.publicKey,
    orcaAuthPk: orcaAuth.publicKey,
    canonicalWsolAta: params.canonicalWsolAta,
  })

  return { trimmedQuoteAtoms: estQuoteOut, sigs: res.sig ? [res.sig] : [] }
}

async function swapViaJupEphemeral(params: {
  conn: Connection
  inputMint: PublicKey
  outputMint: PublicKey
  amountIn: bigint
  label: string
  manager: Keypair
  orcaAuth: Keypair
  canonicalWsolAta: PublicKey
  execute: boolean
  floorSol: number
  rentTokenAccLam: number
}): Promise<{ estOutAtoms: bigint; sig: string | null }> {
  const { conn, inputMint, outputMint, amountIn, label, manager, orcaAuth, canonicalWsolAta, execute, floorSol } = params
  if (amountIn <= 0n) return { estOutAtoms: 0n, sig: null }
  const outIsWsol = outputMint.equals(WSOL_MINT)
  const canonStr = canonicalWsolAta.toBase58()

  for (const maxAccounts of [44, 34, 26]) {
    const quote = await fetchJupQuote(inputMint.toBase58(), outputMint.toBase58(), amountIn, {
      maxAccounts: String(maxAccounts),
    })
    const impactPct = Math.abs(Number(quote.priceImpactPct ?? '0')) * 100
    if (impactPct > MAX_JUP_IMPACT_PCT) {
      throw new Error(`JUP IMPACT BLOCK [${label}]: impact=${impactPct.toFixed(3)}% > ${MAX_JUP_IMPACT_PCT}%`)
    }
    const outAtoms = BigInt(quote.outAmount ?? '0')
    if (outAtoms <= 0n) throw new Error(`JUP ZERO OUT [${label}]`)

    const ephemWsol = outIsWsol ? Keypair.generate() : null
    const destAccount = ephemWsol
      ? ephemWsol.publicKey
      : deriveAta(manager.publicKey, outputMint, TOKEN_PROGRAM)

    const { ixs: rawJupIxs, lookupTableAddresses } = await fetchJupSwapIxs({
      quoteResponse: quote,
      userPublicKey: manager.publicKey,
      destinationTokenAccount: destAccount,
    })

    // Strip any unused ATokenGP CreateIdempotent(DrfWXM7a) setup instruction Jupiter sometimes emits
    const filteredJupIxs = rawJupIxs.filter((ix) => {
      if (ix.programId.toBase58() === ASSOCIATED_TOKEN_PROGRAM_STR) {
        return !ix.keys.some((k) => k.pubkey.toBase58() === canonStr)
      }
      return true
    })

    const ixs: TransactionInstruction[] = []
    const extraSigners: Signer[] = [manager]
    if (ephemWsol) {
      extraSigners.push(ephemWsol)
      ixs.push(
        SystemProgram.createAccount({
          fromPubkey: orcaAuth.publicKey,
          newAccountPubkey: ephemWsol.publicKey,
          lamports: params.rentTokenAccLam,
          space: SPL_TOKEN_ACCOUNT_SIZE,
          programId: TOKEN_PROGRAM,
        }),
        createInitializeAccountInstruction(ephemWsol.publicKey, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM),
      )
    } else {
      ixs.push(
        createAssociatedTokenAccountIdempotentInstruction(
          orcaAuth.publicKey,
          destAccount,
          manager.publicKey,
          outputMint,
          TOKEN_PROGRAM,
        ),
      )
    }
    ixs.push(...filteredJupIxs)
    if (ephemWsol) {
      // Unwrap SOL straight to 12Nqk2jy staging vault (0 SOL parked on 331n!)
      ixs.push(createCloseAccountInstruction(ephemWsol.publicKey, orcaAuth.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
    }

    const luts = await resolveLuts(conn, lookupTableAddresses)
    try {
      const res = await simulateAndMaybeSendV0({
        conn,
        ixs,
        payer: orcaAuth,
        extraSigners,
        luts,
        cuLimit: 400_000,
        label: `jup:${label}(maxAcc=${maxAccounts},impact=${impactPct.toFixed(3)}%)`,
        execute,
        floorSol,
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsolAta,
      })
      return { estOutAtoms: outAtoms, sig: res.sig }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if ((msg.includes('TX SIZE BLOCK') || msg.includes('overruns')) && maxAccounts > 26) {
        log(`[jup:${label}] retrying tighter maxAccounts (${msg.slice(0, 80)})`)
        continue
      }
      throw e
    }
  }
  throw new Error(`jup:${label} failed to fit 1232 B`)
}

// =============================================================================
// Main Orchestrator
// =============================================================================

async function main(): Promise<void> {
  const cli = parseCli()
  const conn = new Connection(RPC_URL, 'confirmed')
  const manager = loadManagerKeypair() // 331n
  const orcaAuth = loadOrcaAuthKeypair() // 12Nqk2jy
  const dep = loadDeployment()
  if (!dep) throw new Error('Missing toroSOL deployment.json')
  const canonicalWsolAta = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)

  log(
    `=== 56_kingmake_protocol_launches [${cli.execute ? 'LIVE EXECUTE' : 'DRY-RUN SIM'}] ` +
      `floor=${cli.floorSol} SOL | stepDownOnly=${cli.stepDownOnly} ===`,
  )

  const [start331Lam, start12NLam, rentTokenAccLam, epochInfo, oracleAcc, toroSpAcc, lstSpAcc] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getBalance(orcaAuth.publicKey, 'confirmed'),
    conn.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE),
    conn.getEpochInfo('confirmed'),
    conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed'),
    conn.getAccountInfo(new PublicKey(dep.stakePool), 'confirmed'),
    conn.getAccountInfo(TORO_LST_STAKE_POOL, 'confirmed'),
  ])

  const start331Sol = start331Lam / LAMPORTS_PER_SOL
  const start12NSol = start12NLam / LAMPORTS_PER_SOL
  log(
    `Epoch ${epochInfo.epoch} (${((epochInfo.slotIndex / epochInfo.slotsInEpoch) * 100).toFixed(1)}%) | ` +
      `331n=${start331Sol.toFixed(4)} SOL | 12N=${start12NSol.toFixed(4)} SOL`,
  )
  if (start331Sol < cli.floorSol) throw new Error(`331n ${start331Sol} < floor ${cli.floorSol}`)
  if (start12NSol < HARD_MIN_FLOOR_SOL) throw new Error(`12N ${start12NSol} < floor ${HARD_MIN_FLOOR_SOL}`)

  if (!oracleAcc || !toroSpAcc || !lstSpAcc) throw new Error('Failed to fetch oracle or stake pools')
  const oracleWp = parseWhirlpool(Buffer.from(oracleAcc.data))
  const solUsd = sqrtPriceX64ToPrice(oracleWp.sqrtPrice, 9, 6)
  const toroSp = parseStakePoolData(Buffer.from(toroSpAcc.data))
  const toroSolNavSol = Number(toroSp.totalLamports) / Number(toroSp.poolTokenSupply)
  const lstSp = parseStakePoolData(Buffer.from(lstSpAcc.data))
  const toroLstNavSol = Number(lstSp.totalLamports) / Number(lstSp.poolTokenSupply)

  // ---------------------------------------------------------------------------
  // PHASE 0: Mandatory Explicit-Whitelist Safety Gate (#842)
  // ---------------------------------------------------------------------------
  log('--- Phase 0: Mandatory Explicit-Whitelist Safety Gate ---')
  const protoSnap = await discoverProtocolSnapshot(conn)
  const safetyReports = []
  for (const [label, mint] of [
    ['toroUSDC', TORO_USDC_MINT],
    ['toro2USDC', TORO2_USDC_MINT],
    ['toroLST-ARpP', TORO_LST_MINT],
  ] as const) {
    const rep = await checkUnderlyingSafety(conn, mint, { protocolSnapshot: protoSnap, solUsdPrice: solUsd })
    log(
      `[safety] ${label}: safe=${rep.safe} wl=${rep.whitelisted} root=${rep.rootSymbol} ` +
        `floorMult=${rep.stackedFloorMultiplier.toFixed(6)} rt500=${rep.referenceRoundTripLossPct ?? 'n/a'}% reasons=${JSON.stringify(rep.reasons)}`,
    )
    if (!rep.safe || !rep.whitelisted || !rep.allowedForCapitalSeeding) {
      throw new Error(`SAFETY GATE BLOCKED ${label}: ${rep.reasons.join(', ')}`)
    }
    safetyReports.push(rep)
  }

  const toroUsdcNavUsdc = safetyReports[0]!.stackedFloorMultiplier
  const toro2UsdcNavToroUsdc = safetyReports[1]!.wrapChain[0]!.layerNav

  // Read live T22 transfer fees
  const [fToroUsdc, fToro2Usdc, fToroLst, fToroSol] = await Promise.all([
    fetchMintTransferFeeBps(conn, TORO_USDC_MINT),
    fetchMintTransferFeeBps(conn, TORO2_USDC_MINT),
    fetchMintTransferFeeBps(conn, TORO_LST_MINT),
    fetchMintTransferFeeBps(conn, TOROSOL_MINT_PK),
  ])
  log(
    `[live-nav] SOL=$${solUsd.toFixed(2)} | toroSOL=${toroSolNavSol.toFixed(6)} SOL (t22=${fToroSol.bps}bp) | ` +
      `toroUSDC=${toroUsdcNavUsdc.toFixed(6)} USDC (t22=${fToroUsdc.bps}bp) | ` +
      `toro2USDC=${toro2UsdcNavToroUsdc.toFixed(6)} toroUSDC (t22=${fToro2Usdc.bps}bp) | ` +
      `toroLST=${toroLstNavSol.toFixed(6)} SOL (t22=${fToroLst.bps}bp)`,
  )

  const receipt: Record<string, any> = {
    mode: cli.execute ? 'live' : 'dry-run',
    generatedAtUtc: new Date().toISOString(),
    epoch: epochInfo.epoch,
    solUsd,
    toroSolNavSol,
    toroUsdcNavUsdc,
    toro2UsdcNavToroUsdc,
    toroLstNavSol,
    canonicalWsolAtaTouched: false,
    flagshipTouched: false,
    reserveStakeTouched: false,
    holosolTouched: false,
    proceedsSplitLamports: '0',
    safetyPassed: safetyReports.map((r) => ({
      mint: r.inputMint,
      rootSymbol: r.rootSymbol,
      floorMult: r.stackedFloorMultiplier,
      safe: r.safe,
    })),
    phase1StepDown: null,
    phase2SourcingSigs: [] as string[],
    phase3SnapSigs: [] as string[],
    phase4Pools: [] as any[],
    phase5JupiterChecks: {} as Record<string, any>,
  }

  // ---------------------------------------------------------------------------
  // PHASE 1: Urgent Pre-Epoch-1102 Double-T22 Wall Fix (150bp across all 3!)
  // ---------------------------------------------------------------------------
  if (!cli.skipStepDown) {
    log('--- Phase 1: Urgent Pre-Epoch-1102 Double-T22 Wall Fix (300/200bp -> 150bp) ---')
    const stepIxs: TransactionInstruction[] = [
      ixCreatorSetWrapFeeLevers({
        creator: orcaAuth.publicKey,
        wrapVault: TORO_USDC_VAULT,
        wrappedMint: TORO_USDC_MINT,
        transferFeeBps: TARGET_STEPDOWN_T22_BPS,
        unwrapFeeBps: TARGET_UNWRAP_BPS,
      }),
      ixCreatorSetWrapFeeLevers({
        creator: orcaAuth.publicKey,
        wrapVault: TORO2_USDC_VAULT,
        wrappedMint: TORO2_USDC_MINT,
        transferFeeBps: TARGET_STEPDOWN_T22_BPS,
        unwrapFeeBps: TARGET_UNWRAP_BPS,
      }),
      ixCreatorSetLstFee({
        creator: orcaAuth.publicKey,
        launchedLst: TORO_LST_PDA,
        lstMint: TORO_LST_MINT,
        newFeeBps: TARGET_STEPDOWN_T22_BPS,
      }),
    ]
    const stepRes = await simulateAndMaybeSendV0({
      conn,
      ixs: stepIxs,
      payer: orcaAuth,
      extraSigners: [],
      cuLimit: 120_000,
      label: 'phase1:stepdown-150bp(toroUSDC,toro2USDC,toroLST)',
      execute: cli.execute,
      floorSol: cli.floorSol,
      managerPk: manager.publicKey,
      orcaAuthPk: orcaAuth.publicKey,
      canonicalWsolAta,
    })
    receipt.phase1StepDown = {
      targetTransferFeeBps: TARGET_STEPDOWN_T22_BPS,
      targetUnwrapFeeBps: TARGET_UNWRAP_BPS,
      sig: stepRes.sig,
      cu: stepRes.cu,
      bytes: stepRes.bytes,
    }
    if (cli.stepDownOnly) {
      log('--step-down-only complete.')
      return
    }
  }

  // Build exact 6-pool target specs from live NAVs
  const pools = buildTargetPools({
    solUsd,
    toroSolNavSol,
    toroUsdcNavUsdc,
    toro2UsdcNavToroUsdc,
    toroLstNavSol,
    t22Bps: {
      toroUsdc: fToroUsdc.bps,
      toro2Usdc: fToro2Usdc.bps,
      toroLst: fToroLst.bps,
      toroSol: fToroSol.bps,
    },
  })

  // Verify K5 / K6 PDA addresses match live mainnet pools
  const k5 = pools.find((p) => p.code === 'K5')!
  const k6 = pools.find((p) => p.code === 'K6')!
  if (!k5.whirlpool.equals(EXISTING_K5_WHIRLPOOL)) {
    throw new Error(`K5 PDA mismatch: ${k5.whirlpool.toBase58()} !== ${EXISTING_K5_WHIRLPOOL.toBase58()}`)
  }
  if (!k6.whirlpool.equals(EXISTING_K6_WHIRLPOOL)) {
    throw new Error(`K6 PDA mismatch: ${k6.whirlpool.toBase58()} !== ${EXISTING_K6_WHIRLPOOL.toBase58()}`)
  }

  for (const p of pools) {
    log(
      `[plan ${p.code}] ${p.pair} | wp=${p.whirlpool.toBase58()} | t0=${p.fairTick} band=[${p.tickLower},${p.tickUpper}] | ` +
        `calm=${p.calmFeeRate / 100}bp | seed=$${p.targetUsdA.toFixed(2)} ${p.symA} + $${p.targetUsdB.toFixed(2)} ${p.symB}`,
    )
  }

  // Check if any pools are already deployed with live 331n positions (idempotent resume!)
  const existingProtoRigs: any[] = fs.existsSync(PROTOCOL_KINGMAKER_RIGS_FILE)
    ? JSON.parse(fs.readFileSync(PROTOCOL_KINGMAKER_RIGS_FILE, 'utf-8')).rigs ?? []
    : []
  const existingByPool = new Map<string, any>(existingProtoRigs.map((r: any) => [String(r.whirlpool), r]))

  // ---------------------------------------------------------------------------
  // PHASE 2: Exact Zero-Delta Capital Sourcing (USD Sleeve + SOL Sleeve + 0bp Minting)
  // ---------------------------------------------------------------------------
  const ata331Usdc = deriveAta(manager.publicKey, USDC_MINT, TOKEN_PROGRAM)
  const ata331Usdt = deriveAta(manager.publicKey, USDT_MINT, TOKEN_PROGRAM)
  const ata331Jito = deriveAta(manager.publicKey, JITOSOL_MINT, TOKEN_PROGRAM)
  const ata331Msol = deriveAta(manager.publicKey, MSOL_MINT, TOKEN_PROGRAM)
  const ata331Inf = deriveAta(manager.publicKey, INF_MINT, TOKEN_PROGRAM)
  const ata331ToroSol = deriveAta(manager.publicKey, TOROSOL_MINT_PK, TOKEN_2022_PROGRAM)
  const ata331ToroUsdc = deriveAta(manager.publicKey, TORO_USDC_MINT, TOKEN_2022_PROGRAM)
  const ata331Toro2Usdc = deriveAta(manager.publicKey, TORO2_USDC_MINT, TOKEN_2022_PROGRAM)
  const ata331ToroLst = deriveAta(manager.publicKey, TORO_LST_MINT, TOKEN_2022_PROGRAM)

  const ata12NUsdc = deriveAta(orcaAuth.publicKey, USDC_MINT, TOKEN_PROGRAM)
  const ata12NToroSol = deriveAta(orcaAuth.publicKey, TOROSOL_MINT_PK, TOKEN_2022_PROGRAM)
  const ata12NToroUsdc = deriveAta(orcaAuth.publicKey, TORO_USDC_MINT, TOKEN_2022_PROGRAM)
  const ata12NToro2Usdc = deriveAta(orcaAuth.publicKey, TORO2_USDC_MINT, TOKEN_2022_PROGRAM)
  const ata12NToroLst = deriveAta(orcaAuth.publicKey, TORO_LST_MINT, TOKEN_2022_PROGRAM)

  // Compute exact gross token requirements across all 6 pools (accounting for T22 deposit fee gross-up)
  const needGross = {
    usdc: 0n,
    toroUsdc: 0n,
    toro2Usdc: 0n,
    sol: 0n,
    toroLst: 0n,
    toroSol: 0n,
  }
  for (const p of pools) {
    if (existingByPool.has(p.whirlpool.toBase58())) continue
    const addSide = (mint: PublicKey, usd: number, px: number, dec: number, t22: number) => {
      const netAtoms = BigInt(Math.ceil((usd / px) * 10 ** dec))
      const gross = grossUpT22(netAtoms, t22, 60)
      if (mint.equals(USDC_MINT)) needGross.usdc += gross
      else if (mint.equals(TORO_USDC_MINT)) needGross.toroUsdc += gross
      else if (mint.equals(TORO2_USDC_MINT)) needGross.toro2Usdc += gross
      else if (mint.equals(WSOL_MINT)) needGross.sol += gross
      else if (mint.equals(TORO_LST_MINT)) needGross.toroLst += gross
      else if (mint.equals(TOROSOL_MINT_PK)) needGross.toroSol += gross
    }
    addSide(p.mintA, p.targetUsdA, p.pxUsdA, p.decA, p.t22BpsA)
    addSide(p.mintB, p.targetUsdB, p.pxUsdB, p.decB, p.t22BpsB)
  }
  // Add small ~0.0022 toroSOL for Pre-Seed +EV Snap on K5/K6 only if either is not yet deployed
  if (!existingByPool.has(k5.whirlpool.toBase58()) || !existingByPool.has(k6.whirlpool.toBase58())) {
    needGross.toroSol += 2_200_000n
  }
  const remainingPools = pools.filter((p) => !existingByPool.has(p.whirlpool.toBase58())).length

  // Track dry-run-only 12N SOL credit from simulated SOL trims (ALWAYS 0 in live execute!)
  let dryRunSolCredit = 0

  if (!cli.skipSourcing) {
    log('--- Phase 2: Exact Zero-Delta Capital Sourcing (12N SOL Staging Vault -> USD Sleeve -> 0bp Minting) ---')

    // Load kingmaker_rigs.json for exact rig references
    const kmFile = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as { rigs: any[] }
    const rigByKey = new Map<string, any>(kmFile.rigs.map((r) => [String(r.rigKey), r]))

    // 2A. SOL Sleeve FIRST -> unwrapped directly into 12Nqk2jy (orcaAuth) so Keeper v2.73 on 331n NEVER races deploy SOL!
    const [cur331ToroSol, cur331ToroLst, cur12NLam] = await Promise.all([
      readTokenBalance(conn, ata331ToroSol),
      readTokenBalance(conn, ata331ToroLst),
      conn.getBalance(orcaAuth.publicKey, 'confirmed'),
    ])
    const spendableToroSol = cur331ToroSol > TORO_KEEP_CUSHION_ATOMS ? cur331ToroSol - TORO_KEEP_CUSHION_ATOMS : 0n
    const shortToroSol = needGross.toroSol > spendableToroSol ? needGross.toroSol - spendableToroSol : 0n
    const shortToroLst = needGross.toroLst > cur331ToroLst ? needGross.toroLst - cur331ToroLst : 0n
    const solForToroSolMint = BigInt(Math.ceil(Number(shortToroSol) * toroSolNavSol * 1.005))
    const solForToroLstMint = BigInt(Math.ceil(Number(shortToroLst) * toroLstNavSol * 1.005))
    const rentAndBufferLam =
      remainingPools === 0
        ? 0n
        : BigInt(Math.min(245_000_000, remainingPools * 20_000_000 + 25_000_000))
    const totalSolNeededLam = needGross.sol + solForToroSolMint + solForToroLstMint + rentAndBufferLam
    const free12NSolLam =
      BigInt(cur12NLam) > BigInt(Math.ceil(HARD_MIN_FLOOR_SOL * 1e9))
        ? BigInt(cur12NLam) - BigInt(Math.ceil(HARD_MIN_FLOOR_SOL * 1e9))
        : 0n
    let shortSolLam = totalSolNeededLam > free12NSolLam ? totalSolNeededLam - free12NSolLam : 0n

    log(
      `[sol-sleeve -> 12N staging] remainingPools=${remainingPools} needSOL=${(Number(totalSolNeededLam) / 1e9).toFixed(4)} ` +
        `(k3+k8+k9=${(Number(needGross.sol) / 1e9).toFixed(4)}, mintToroLST=${(Number(solForToroLstMint) / 1e9).toFixed(4)}, ` +
        `mintToroSOL=${(Number(solForToroSolMint) / 1e9).toFixed(4)}, rentBuf=${(Number(rentAndBufferLam) / 1e9).toFixed(3)}) | ` +
        `free12NAbove0.25=${(Number(free12NSolLam) / 1e9).toFixed(4)} | short=${(Number(shortSolLam) / 1e9).toFixed(4)} SOL`,
    )

    const baseSolTrimPlan: Array<{
      rigKey: string
      quoteMint: PublicKey
      targetQuoteAtoms: bigint
      maxTrimFrac: number
      approxSolPerUnit: number
      ata: PublicKey | null
      sym: string
    }> = [
      { rigKey: 'rigB', quoteMint: WSOL_MINT, targetQuoteAtoms: 210_000_000n, maxTrimFrac: 0.77, approxSolPerUnit: 1.0, ata: null, sym: 'SOL' },
      { rigKey: 'rigD', quoteMint: JITOSOL_MINT, targetQuoteAtoms: 170_000_000n, maxTrimFrac: 0.78, approxSolPerUnit: 1.31, ata: ata331Jito, sym: 'JitoSOL' },
      { rigKey: 'rigE', quoteMint: MSOL_MINT, targetQuoteAtoms: 185_000_000n, maxTrimFrac: 0.80, approxSolPerUnit: 1.42, ata: ata331Msol, sym: 'mSOL' },
      { rigKey: 'rigG', quoteMint: INF_MINT, targetQuoteAtoms: 120_000_000n, maxTrimFrac: 0.75, approxSolPerUnit: 1.46, ata: ata331Inf, sym: 'INF' },
    ]
    // On small partial resume (e.g. final pool K12), pull from rigG (deepest remaining quote) first so rigB/D/E stay >=20% open
    const solTrimPlan =
      shortSolLam <= 80_000_000n
        ? [
            { rigKey: 'rigG', quoteMint: INF_MINT, targetQuoteAtoms: 60_000_000n, maxTrimFrac: 0.45, approxSolPerUnit: 1.46, ata: ata331Inf, sym: 'INF' },
            ...baseSolTrimPlan.slice(0, 3),
          ]
        : baseSolTrimPlan

    for (const item of solTrimPlan) {
      if (shortSolLam <= 15_000_000n) break
      const rig = rigByKey.get(item.rigKey)
      if (!rig) continue
      const desiredQuote = BigInt(Math.ceil(Number(shortSolLam) / item.approxSolPerUnit))
      const targetQuote = desiredQuote < item.targetQuoteAtoms ? desiredQuote : item.targetQuoteAtoms
      const tRes = await trimRigQuoteOnly({
        conn,
        rigKey: item.rigKey,
        whirlpoolPk: new PublicKey(rig.whirlpool),
        positionPk: new PublicKey(rig.position),
        tickSpacing: Number(rig.tickSpacing),
        quoteMint: item.quoteMint,
        targetQuoteAtoms: targetQuote,
        maxTrimFrac: item.maxTrimFrac,
        manager,
        orcaAuth,
        canonicalWsolAta,
        execute: cli.execute,
        floorSol: cli.floorSol,
        dryRunSolCredit,
        rentTokenAccLam,
      })
      receipt.phase2SourcingSigs.push(...tRes.sigs)

      if (item.quoteMint.equals(WSOL_MINT)) {
        shortSolLam = shortSolLam > tRes.trimmedQuoteAtoms ? shortSolLam - tRes.trimmedQuoteAtoms : 0n
        if (!cli.execute) dryRunSolCredit += Number(tRes.trimmedQuoteAtoms) / 1e9
      } else if (item.ata) {
        const amtToSwap = cli.execute ? await readTokenBalance(conn, item.ata) : tRes.trimmedQuoteAtoms
        if (amtToSwap > 1_000_000n) {
          if (cli.execute) {
            const sw = await swapViaJupEphemeral({
              conn,
              inputMint: item.quoteMint,
              outputMint: WSOL_MINT,
              amountIn: amtToSwap,
              label: `${item.sym}->SOL(12N)`,
              manager,
              orcaAuth,
              canonicalWsolAta,
              execute: cli.execute,
              floorSol: cli.floorSol,
              rentTokenAccLam,
            })
            if (sw.sig) receipt.phase2SourcingSigs.push(sw.sig)
            shortSolLam = shortSolLam > sw.estOutAtoms ? shortSolLam - sw.estOutAtoms : 0n
          } else {
            const q = await fetchJupQuote(item.quoteMint.toBase58(), WSOL_MINT.toBase58(), amtToSwap)
            const outLam = BigInt(q.outAmount ?? '0')
            log(`[DRY-RUN JUP QUOTE] ${item.sym}->SOL(12N): in=${(Number(amtToSwap) / 1e9).toFixed(4)} out=${(Number(outLam) / 1e9).toFixed(4)} SOL`)
            shortSolLam = shortSolLam > outLam ? shortSolLam - outLam : 0n
            dryRunSolCredit += Number(outLam) / 1e9
          }
        }
      }
    }

    // 2B. Sweep 12N Gate-3 leftover token dust -> 331n ATAs (12N pays ATA creation rent, 0 SOL taken from 331n!)
    const [b12Usdc, b12ToroUsdc, b12Toro2Usdc, b12ToroLst, b12ToroSol] = await Promise.all([
      readTokenBalance(conn, ata12NUsdc),
      readTokenBalance(conn, ata12NToroUsdc),
      readTokenBalance(conn, ata12NToro2Usdc),
      readTokenBalance(conn, ata12NToroLst),
      readTokenBalance(conn, ata12NToroSol),
    ])

    const sweepIxs: TransactionInstruction[] = []
    const addSweep = (
      bal: bigint,
      src: PublicKey,
      dst: PublicKey,
      mint: PublicKey,
      dec: number,
      prog: PublicKey,
    ) => {
      if (bal <= 10n) return
      sweepIxs.push(
        createAssociatedTokenAccountIdempotentInstruction(orcaAuth.publicKey, dst, manager.publicKey, mint, prog),
        createTransferCheckedInstruction(src, mint, dst, orcaAuth.publicKey, bal, dec, [], prog),
      )
    }
    addSweep(b12Usdc, ata12NUsdc, ata331Usdc, USDC_MINT, 6, TOKEN_PROGRAM)
    addSweep(b12ToroUsdc, ata12NToroUsdc, ata331ToroUsdc, TORO_USDC_MINT, 6, TOKEN_2022_PROGRAM)
    addSweep(b12Toro2Usdc, ata12NToro2Usdc, ata331Toro2Usdc, TORO2_USDC_MINT, 6, TOKEN_2022_PROGRAM)
    addSweep(b12ToroLst, ata12NToroLst, ata331ToroLst, TORO_LST_MINT, 9, TOKEN_2022_PROGRAM)
    addSweep(b12ToroSol, ata12NToroSol, ata331ToroSol, TOROSOL_MINT_PK, 9, TOKEN_2022_PROGRAM)

    if (sweepIxs.length > 0) {
      const sRes = await simulateAndMaybeSendV0({
        conn,
        ixs: sweepIxs,
        payer: orcaAuth,
        extraSigners: [],
        cuLimit: 240_000,
        label: 'phase2b:sweep-12N-dust-to-331n',
        execute: cli.execute,
        floorSol: cli.floorSol,
        dryRunSolCredit,
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsolAta,
      })
      if (sRes.sig) receipt.phase2SourcingSigs.push(sRes.sig)
      if (!cli.execute) dryRunSolCredit = Math.max(0, dryRunSolCredit - 0.008)
    }

    // 2C. USD Sleeve: Trim rigA (USDC, max 80% keeping >=20% open) + rigF (USDT, max 85% -> USDC)
    const [cur331Usdc, cur331ToroUsdc, cur331Toro2Usdc] = await Promise.all([
      readTokenBalance(conn, ata331Usdc),
      readTokenBalance(conn, ata331ToroUsdc),
      readTokenBalance(conn, ata331Toro2Usdc),
    ])
    const eff331Toro2Usdc = cur331Toro2Usdc + (cli.execute ? 0n : (b12Toro2Usdc * BigInt(10_000 - fToro2Usdc.bps)) / 10_000n)
    const eff331ToroUsdc = cur331ToroUsdc + (cli.execute ? 0n : (b12ToroUsdc * BigInt(10_000 - fToroUsdc.bps)) / 10_000n)
    const eff331Usdc = cur331Usdc + (cli.execute ? 0n : b12Usdc)

    const shortToro2 = needGross.toro2Usdc > eff331Toro2Usdc ? needGross.toro2Usdc - eff331Toro2Usdc : 0n
    const toroUsdcForToro2Wrap =
      shortToro2 > 0n
        ? grossUpT22(BigInt(Math.ceil(Number(shortToro2) * toro2UsdcNavToroUsdc)), fToroUsdc.bps, 40)
        : 0n
    const totalToroUsdcNeeded = needGross.toroUsdc + toroUsdcForToro2Wrap
    const shortToroUsdc = totalToroUsdcNeeded > eff331ToroUsdc ? totalToroUsdcNeeded - eff331ToroUsdc : 0n
    const usdcForToroUsdcWrap =
      shortToroUsdc > 0n ? BigInt(Math.ceil(Number(shortToroUsdc) * toroUsdcNavUsdc * 1.005)) : 0n
    const totalUsdcNeeded = needGross.usdc + usdcForToroUsdcWrap
    const shortUsdc = totalUsdcNeeded > eff331Usdc ? totalUsdcNeeded - eff331Usdc : 0n

    log(
      `[usd-sleeve] needUSDC=$${(Number(totalUsdcNeeded) / 1e6).toFixed(2)} have=$${(Number(eff331Usdc) / 1e6).toFixed(2)} ` +
        `short=$${(Number(shortUsdc) / 1e6).toFixed(2)} (wrapToroUSDC=$${(Number(usdcForToroUsdcWrap) / 1e6).toFixed(2)}, wrapToro2=$${(Number(toroUsdcForToro2Wrap) / 1e6).toFixed(2)})`,
    )

    let remainingUsdcShort = shortUsdc
    if (remainingUsdcShort > 500_000n) {
      const rigA = rigByKey.get('rigA')!
      const trimTargetA = remainingUsdcShort < 24_500_000n ? remainingUsdcShort : 24_500_000n
      const tA = await trimRigQuoteOnly({
        conn,
        rigKey: 'rigA',
        whirlpoolPk: new PublicKey(rigA.whirlpool),
        positionPk: new PublicKey(rigA.position),
        tickSpacing: Number(rigA.tickSpacing),
        quoteMint: USDC_MINT,
        targetQuoteAtoms: trimTargetA,
        maxTrimFrac: 0.80,
        manager,
        orcaAuth,
        canonicalWsolAta,
        execute: cli.execute,
        floorSol: cli.floorSol,
        dryRunSolCredit,
        rentTokenAccLam,
      })
      receipt.phase2SourcingSigs.push(...tA.sigs)
      remainingUsdcShort = remainingUsdcShort > tA.trimmedQuoteAtoms ? remainingUsdcShort - tA.trimmedQuoteAtoms : 0n
    }

    if (remainingUsdcShort > 500_000n) {
      const rigF = rigByKey.get('rigF')!
      const trimTargetF = BigInt(Math.ceil(Number(remainingUsdcShort) * 1.005))
      const tF = await trimRigQuoteOnly({
        conn,
        rigKey: 'rigF',
        whirlpoolPk: new PublicKey(rigF.whirlpool),
        positionPk: new PublicKey(rigF.position),
        tickSpacing: Number(rigF.tickSpacing),
        quoteMint: USDT_MINT,
        targetQuoteAtoms: trimTargetF,
        maxTrimFrac: 0.85,
        manager,
        orcaAuth,
        canonicalWsolAta,
        execute: cli.execute,
        floorSol: cli.floorSol,
        dryRunSolCredit,
        rentTokenAccLam,
      })
      receipt.phase2SourcingSigs.push(...tF.sigs)
      const usdtToSwap = cli.execute ? await readTokenBalance(conn, ata331Usdt) : tF.trimmedQuoteAtoms
      if (usdtToSwap > 100_000n && cli.execute) {
        const swUsdt = await swapViaJupEphemeral({
          conn,
          inputMint: USDT_MINT,
          outputMint: USDC_MINT,
          amountIn: usdtToSwap,
          label: 'USDT->USDC',
          manager,
          orcaAuth,
          canonicalWsolAta,
          execute: cli.execute,
          floorSol: cli.floorSol,
          rentTokenAccLam,
        })
        if (swUsdt.sig) receipt.phase2SourcingSigs.push(swUsdt.sig)
      } else if (!cli.execute && usdtToSwap > 100_000n) {
        const q = await fetchJupQuote(USDT_MINT.toBase58(), USDC_MINT.toBase58(), usdtToSwap)
        log(`[DRY-RUN JUP QUOTE] USDT->USDC: in=${(Number(usdtToSwap) / 1e6).toFixed(2)} out=${(Number(q.outAmount) / 1e6).toFixed(2)}`)
      }
    }

    // 2D. Zero-Fee Minting: USDC -> toroUSDC (0bp) -> toro2USDC (0bp) (12N pays rent/fee, 331n is wrap user!)
    const [ref1Info, ref2Info] = await conn.getMultipleAccountsInfo(
      [deriveActorRefPda(TORO_USDC_VAULT, manager.publicKey), deriveActorRefPda(TORO2_USDC_VAULT, manager.publicKey)],
      'confirmed',
    )

    if (usdcForToroUsdcWrap > 100_000n) {
      const liveUsdc = await readTokenBalance(conn, ata331Usdc)
      const maxWrapUsdc = cli.execute
        ? liveUsdc > needGross.usdc
          ? liveUsdc - needGross.usdc
          : 0n
        : usdcForToroUsdcWrap
      const wrapAmt1 = usdcForToroUsdcWrap < maxWrapUsdc ? usdcForToroUsdcWrap : maxWrapUsdc
      if (wrapAmt1 > 100_000n && (cli.execute || liveUsdc >= wrapAmt1)) {
        const w1Ixs: TransactionInstruction[] = [
          createAssociatedTokenAccountIdempotentInstruction(
            orcaAuth.publicKey,
            ata331ToroUsdc,
            manager.publicKey,
            TORO_USDC_MINT,
            TOKEN_2022_PROGRAM,
          ),
        ]
        if (!ref1Info) w1Ixs.push(ixInitWrapActorRef(orcaAuth.publicKey, TORO_USDC_VAULT, manager.publicKey))
        w1Ixs.push(
          ixWrapTokens({
            user: manager.publicKey,
            unwrappedMint: USDC_MINT,
            unwrappedTokenProgram: TOKEN_PROGRAM,
            vaultId: TORO_USDC_VAULT_ID,
            userUnwrappedAta: ata331Usdc,
            userWrappedAta: ata331ToroUsdc,
            amount: wrapAmt1,
            minWrappedOut: 1n,
          }),
        )
        const w1Res = await simulateAndMaybeSendV0({
          conn,
          ixs: w1Ixs,
          payer: orcaAuth,
          extraSigners: [manager],
          cuLimit: 180_000,
          label: `phase2d:wrap-USDC->toroUSDC($${(Number(wrapAmt1) / 1e6).toFixed(2)})`,
          execute: cli.execute,
          floorSol: cli.floorSol,
          dryRunSolCredit,
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsolAta,
        })
        if (w1Res.sig) receipt.phase2SourcingSigs.push(w1Res.sig)
      } else if (!cli.execute) {
        log(
          `[DRY-RUN PLAN] phase2d:wrap-USDC->toroUSDC ($${(Number(wrapAmt1) / 1e6).toFixed(2)}) — runs right after live rigA/rigF USDC trim`,
        )
      }
    }

    if (toroUsdcForToro2Wrap > 100_000n) {
      const liveToroUsdc = await readTokenBalance(conn, ata331ToroUsdc)
      const availForWrap2 = cli.execute
        ? liveToroUsdc > needGross.toroUsdc
          ? liveToroUsdc - needGross.toroUsdc
          : 0n
        : toroUsdcForToro2Wrap
      const wrapAmt2 = toroUsdcForToro2Wrap < availForWrap2 ? toroUsdcForToro2Wrap : availForWrap2
      if (wrapAmt2 > 100_000n && (cli.execute || liveToroUsdc >= wrapAmt2)) {
        const w2Ixs: TransactionInstruction[] = [
          createAssociatedTokenAccountIdempotentInstruction(
            orcaAuth.publicKey,
            ata331Toro2Usdc,
            manager.publicKey,
            TORO2_USDC_MINT,
            TOKEN_2022_PROGRAM,
          ),
        ]
        if (!ref2Info) w2Ixs.push(ixInitWrapActorRef(orcaAuth.publicKey, TORO2_USDC_VAULT, manager.publicKey))
        w2Ixs.push(
          ixWrapTokens({
            user: manager.publicKey,
            unwrappedMint: TORO_USDC_MINT,
            unwrappedTokenProgram: TOKEN_2022_PROGRAM,
            vaultId: TORO2_USDC_VAULT_ID,
            userUnwrappedAta: ata331ToroUsdc,
            userWrappedAta: ata331Toro2Usdc,
            amount: wrapAmt2,
            minWrappedOut: 1n,
          }),
        )
        const w2Res = await simulateAndMaybeSendV0({
          conn,
          ixs: w2Ixs,
          payer: orcaAuth,
          extraSigners: [manager],
          cuLimit: 200_000,
          label: `phase2d:wrap-toroUSDC->toro2USDC(${(Number(wrapAmt2) / 1e6).toFixed(2)})`,
          execute: cli.execute,
          floorSol: cli.floorSol,
          dryRunSolCredit,
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsolAta,
        })
        if (w2Res.sig) receipt.phase2SourcingSigs.push(w2Res.sig)
      } else if (!cli.execute) {
        log(
          `[DRY-RUN PLAN] phase2d:wrap-toroUSDC->toro2USDC (${(Number(wrapAmt2) / 1e6).toFixed(2)}) — runs right after live USDC->toroUSDC wrap`,
        )
      }
    }

    // 2E. Zero-Fee StakePool Minting: 12N funds depositSol -> mints straight into 331n ATAs (0 Keeper race!)
    if (solForToroLstMint > 2_000_000n) {
      const live12NLam = await conn.getBalance(orcaAuth.publicKey, 'confirmed')
      const avail12NLam = BigInt(live12NLam) - BigInt(Math.ceil((HARD_MIN_FLOOR_SOL + 0.04) * 1e9))
      const mintLam = cli.execute ? (solForToroLstMint < avail12NLam ? solForToroLstMint : avail12NLam) : solForToroLstMint
      if (mintLam > 2_000_000n && (cli.execute || BigInt(live12NLam) > mintLam + BigInt(Math.ceil(HARD_MIN_FLOOR_SOL * 1e9)))) {
        const lstIxs = [
          createAssociatedTokenAccountIdempotentInstruction(
            orcaAuth.publicKey,
            ata331ToroLst,
            manager.publicKey,
            TORO_LST_MINT,
            TOKEN_2022_PROGRAM,
          ),
          ixDepositSol({
            stakePool: TORO_LST_STAKE_POOL,
            reserveStake: lstSp.reserveStake,
            funder: orcaAuth.publicKey,
            destinationTokenAccount: ata331ToroLst,
            managerFeeAccount: lstSp.managerFeeAccount,
            referrerTokenAccount: ata331ToroLst,
            poolMint: TORO_LST_MINT,
            lamports: mintLam,
          }),
        ]
        const r = await simulateAndMaybeSendV0({
          conn,
          ixs: lstIxs,
          payer: orcaAuth,
          extraSigners: [],
          cuLimit: 120_000,
          label: `phase2e:depositSol(12N)->toroLST(${(Number(mintLam) / 1e9).toFixed(4)} SOL)`,
          execute: cli.execute,
          floorSol: cli.floorSol,
          dryRunSolCredit,
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsolAta,
        })
        if (r.sig) receipt.phase2SourcingSigs.push(r.sig)
      } else if (!cli.execute) {
        log(`[DRY-RUN PLAN] phase2e:depositSol(12N)->toroLST (${(Number(mintLam) / 1e9).toFixed(4)} SOL) — runs after live SOL sleeve -> 12N`)
      }
    }

    if (solForToroSolMint > 2_000_000n) {
      const live12NLam = await conn.getBalance(orcaAuth.publicKey, 'confirmed')
      const avail12NLam = BigInt(live12NLam) - BigInt(Math.ceil((HARD_MIN_FLOOR_SOL + 0.04) * 1e9))
      const mintLam = cli.execute ? (solForToroSolMint < avail12NLam ? solForToroSolMint : avail12NLam) : solForToroSolMint
      if (mintLam > 2_000_000n && (cli.execute || BigInt(live12NLam) > mintLam + BigInt(Math.ceil(HARD_MIN_FLOOR_SOL * 1e9)))) {
        const toroIxs = [
          createAssociatedTokenAccountIdempotentInstruction(
            orcaAuth.publicKey,
            ata331ToroSol,
            manager.publicKey,
            TOROSOL_MINT_PK,
            TOKEN_2022_PROGRAM,
          ),
          ixDepositSol({
            stakePool: new PublicKey(dep.stakePool),
            reserveStake: toroSp.reserveStake,
            funder: orcaAuth.publicKey,
            destinationTokenAccount: ata331ToroSol,
            managerFeeAccount: toroSp.managerFeeAccount,
            referrerTokenAccount: ata331ToroSol,
            poolMint: TOROSOL_MINT_PK,
            lamports: mintLam,
          }),
        ]
        const r = await simulateAndMaybeSendV0({
          conn,
          ixs: toroIxs,
          payer: orcaAuth,
          extraSigners: [],
          cuLimit: 120_000,
          label: `phase2e:depositSol(12N)->toroSOL(${(Number(mintLam) / 1e9).toFixed(4)} SOL)`,
          execute: cli.execute,
          floorSol: cli.floorSol,
          dryRunSolCredit,
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsolAta,
        })
        if (r.sig) receipt.phase2SourcingSigs.push(r.sig)
      } else if (!cli.execute) {
        log(`[DRY-RUN PLAN] phase2e:depositSol(12N)->toroSOL (${(Number(mintLam) / 1e9).toFixed(4)} SOL) — runs after live SOL sleeve -> 12N`)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // PHASE 3: Pre-Seed +EV Snap on K5 (AowCFrJn) & K6 (BDVSAJqj)
  // ---------------------------------------------------------------------------
  log('--- Phase 3: Pre-Seed +EV Snap on K5 (AowCFrJn) & K6 (BDVSAJqj) ---')
  for (const p of [k5, k6]) {
    if (existingByPool.has(p.whirlpool.toBase58())) {
      log(`[snap ${p.code}] already seeded & registered, skipping pre-seed snap`)
      continue
    }
    const wpAcc = await conn.getAccountInfo(p.whirlpool, 'confirmed')
    if (!wpAcc) throw new Error(`Expected existing whirlpool ${p.whirlpool.toBase58()} not found!`)
    const wp = parseWhirlpool(Buffer.from(wpAcc.data))
    const tickDiff = p.fairTick - wp.tickCurrentIndex
    log(`[snap ${p.code}] liveTick=${wp.tickCurrentIndex} fairTick=${p.fairTick} diff=${tickDiff} poolL=${wp.liquidity}`)
    if (Math.abs(tickDiff) <= 80 || wp.liquidity === 0n) {
      log(`[snap ${p.code}] already aligned (|diff|<=80), skipping pre-snap`)
      continue
    }

    // If fairTick > currentTick: priceB/A needs to RISE -> bToA (aToB=false: sell tokenB=toroSOL, buy tokenA=toroUSDC/toro2USDC!)
    const aToB = tickDiff < 0
    const taStart0 = getStartTickIndex(wp.tickCurrentIndex, KINGMAKER_TS, 0)
    const taStart1 = getStartTickIndex(wp.tickCurrentIndex, KINGMAKER_TS, aToB ? -1 : 1)
    const taStart2 = getStartTickIndex(wp.tickCurrentIndex, KINGMAKER_TS, aToB ? -2 : 2)
    const taStarts = [...new Set([taStart0, taStart1, taStart2])]
    const taPdas = taStarts.map((s) => deriveTickArrayPda(p.whirlpool, s))
    const taSpan = 88 * KINGMAKER_TS
    const snapTargetTick = aToB
      ? Math.max(p.fairTick, taStart2)
      : Math.min(p.fairTick, taStart2 + taSpan - 1)
    const targetSqrt = tickIndexToSqrtPriceX64(snapTargetTick)
    const taInfos = await conn.getMultipleAccountsInfo(taPdas, 'confirmed')

    const snapIxs: TransactionInstruction[] = []
    for (let j = 0; j < taStarts.length; j++) {
      if (!taInfos[j]) {
        snapIxs.push(
          ixInitializeDynamicTickArray({
            whirlpool: p.whirlpool,
            funder: orcaAuth.publicKey,
            startTickIndex: taStarts[j]!,
            idempotent: true,
          }),
        )
      }
    }

    const userAtaA = deriveAta(manager.publicKey, p.mintA, p.progA)
    const userAtaB = deriveAta(manager.publicKey, p.mintB, p.progB)
    snapIxs.push(
      createAssociatedTokenAccountIdempotentInstruction(orcaAuth.publicKey, userAtaA, manager.publicKey, p.mintA, p.progA),
      createAssociatedTokenAccountIdempotentInstruction(orcaAuth.publicKey, userAtaB, manager.publicKey, p.mintB, p.progB),
      // Set 2bp temporarily for zero-friction +EV snap, then restore 250bp atomically!
      ixSetFeeRate({ config: KINGMAKER_CONFIG, whirlpool: p.whirlpool, feeAuthority: orcaAuth.publicKey, feeRate: 200 }),
      ixSwapV2({
        whirlpool: p.whirlpool,
        tokenAuthority: manager.publicKey,
        tokenMintA: p.mintA,
        tokenMintB: p.mintB,
        tokenOwnerAccountA: userAtaA,
        tokenOwnerAccountB: userAtaB,
        tokenVaultA: wp.tokenVaultA,
        tokenVaultB: wp.tokenVaultB,
        tokenProgramA: p.progA,
        tokenProgramB: p.progB,
        tickArray0: taPdas[0]!,
        tickArray1: taPdas[Math.min(1, taPdas.length - 1)]!,
        tickArray2: taPdas[Math.min(2, taPdas.length - 1)]!,
        oracle: deriveOraclePda(p.whirlpool),
        amount: 2_000_000n, // up to 0.002 toroSOL (capped by sqrtPriceLimit at fairTick!)
        otherAmountThreshold: 0n,
        sqrtPriceLimit: targetSqrt,
        amountSpecifiedIsInput: true,
        aToB,
      }),
      ixSetFeeRate({ config: KINGMAKER_CONFIG, whirlpool: p.whirlpool, feeAuthority: orcaAuth.publicKey, feeRate: p.calmFeeRate }),
    )

    const snapRes = await simulateAndMaybeSendV0({
      conn,
      ixs: snapIxs,
      payer: orcaAuth,
      extraSigners: [manager],
      cuLimit: 260_000,
      label: `phase3:ev-snap-${p.code}(${wp.tickCurrentIndex}->${p.fairTick})`,
      execute: cli.execute,
      floorSol: cli.floorSol,
      dryRunSolCredit,
      managerPk: manager.publicKey,
      orcaAuthPk: orcaAuth.publicKey,
      canonicalWsolAta,
    })
    if (snapRes.sig) receipt.phase3SnapSigs.push(snapRes.sig)
  }

  // ---------------------------------------------------------------------------
  // PHASE 4: Initialize K1..K12 (12N Funder, 331n Owner) + Incremental Checkpoint
  // ---------------------------------------------------------------------------
  log('--- Phase 4: Initialize K1..K12 (2JFwRaPC ts=8 proto25, 12N funder) & Seed All 12 Positions ---')
  const feeTierPda = deriveFeeTierPda(KINGMAKER_CONFIG, KINGMAKER_TS)
  const deployedRigs: any[] = [...existingProtoRigs]

  const persistIncrementalCheckpoint = (rigsSnapshot: any[], latestRig: any) => {
    // #875 Fix #4: Atomic incremental checkpoint immediately after EACH pool confirms!
    writeJsonAtomic(PROTOCOL_KINGMAKER_RIGS_FILE, {
      schemaVersion: '1.0.0',
      updatedAtUtc: new Date().toISOString(),
      programId: TORO_PROTOCOL_PROGRAM_ID.toBase58(),
      config: KINGMAKER_CONFIG.toBase58(),
      rigs: rigsSnapshot,
    })
    const hasToroSol =
      latestRig.tokenMintA === TOROSOL_MINT_PK.toBase58() || latestRig.tokenMintB === TOROSOL_MINT_PK.toBase58()
    if (hasToroSol) {
      const gbFile = fs.existsSync(GRAPH_BRIDGE_RIGS_FILE)
        ? (JSON.parse(fs.readFileSync(GRAPH_BRIDGE_RIGS_FILE, 'utf-8')) as { rigs: any[]; [k: string]: any })
        : { rigs: [] }
      const gbSeen = new Set<string>((gbFile.rigs ?? []).map((r: any) => String(r.whirlpool)))
      if (!gbSeen.has(latestRig.whirlpool)) {
        gbFile.rigs.push(latestRig)
        gbFile.updatedAtUtc = new Date().toISOString()
        writeJsonAtomic(GRAPH_BRIDGE_RIGS_FILE, gbFile)
      }
    }
  }

  for (const p of pools) {
    if (existingByPool.has(p.whirlpool.toBase58())) {
      log(`[phase4 ${p.code}] already registered in protocol_kingmaker_rigs.json, skipping`)
      continue
    }

    const wpAcc = await conn.getAccountInfo(p.whirlpool, 'confirmed')
    let tokenVaultA: PublicKey
    let tokenVaultB: PublicKey
    let liveSqrtPrice = priceToSqrtPriceX64(p.pxUsdA / p.pxUsdB, p.decA, p.decB)
    const poolTxSigs: string[] = []

    const taStartLo = getStartTickIndex(p.tickLower, KINGMAKER_TS)
    const taStartHi = getStartTickIndex(p.tickUpper, KINGMAKER_TS)
    const taStartCur = getStartTickIndex(p.fairTick, KINGMAKER_TS)
    const uniqueTaStarts = [...new Set([taStartLo, taStartHi, taStartCur])]

    if (!wpAcc) {
      const vaultAKp = Keypair.generate()
      const vaultBKp = Keypair.generate()
      tokenVaultA = vaultAKp.publicKey
      tokenVaultB = vaultBKp.publicKey

      const initIxs: TransactionInstruction[] = [
        ixInitializePoolV2({
          config: KINGMAKER_CONFIG,
          tokenMintA: p.mintA,
          tokenMintB: p.mintB,
          tokenProgramA: p.progA,
          tokenProgramB: p.progB,
          funder: orcaAuth.publicKey,
          tokenVaultA,
          tokenVaultB,
          tickSpacing: KINGMAKER_TS,
          initialSqrtPrice: liveSqrtPrice,
        }),
        ixSetProtocolFeeRate({
          config: KINGMAKER_CONFIG,
          whirlpool: p.whirlpool,
          feeAuthority: orcaAuth.publicKey,
          protocolFeeRate: PROTO_FEE_25,
        }),
        ixSetFeeRate({
          config: KINGMAKER_CONFIG,
          whirlpool: p.whirlpool,
          feeAuthority: orcaAuth.publicKey,
          feeRate: p.calmFeeRate,
        }),
      ]
      for (const s of uniqueTaStarts) {
        initIxs.push(
          ixInitializeDynamicTickArray({
            whirlpool: p.whirlpool,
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
        label: `phase4:initPool-${p.code}(${p.pair},ts=8,proto25,${p.calmFeeRate / 100}bp)`,
        execute: cli.execute,
        floorSol: cli.floorSol,
        dryRunSolCredit,
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsolAta,
      })
      if (initRes.sig) poolTxSigs.push(initRes.sig)
      if (!cli.execute) dryRunSolCredit = Math.max(0, dryRunSolCredit - 0.015)
    } else {
      const wp = parseWhirlpool(Buffer.from(wpAcc.data))
      tokenVaultA = wp.tokenVaultA
      tokenVaultB = wp.tokenVaultB
      liveSqrtPrice = cli.execute ? wp.sqrtPrice : priceToSqrtPriceX64(p.pxUsdA / p.pxUsdB, p.decA, p.decB)
      const taPdas = uniqueTaStarts.map((s) => deriveTickArrayPda(p.whirlpool, s))
      const taInfos = await conn.getMultipleAccountsInfo(taPdas, 'confirmed')
      const prepIxs: TransactionInstruction[] = []
      for (let j = 0; j < uniqueTaStarts.length; j++) {
        if (!taInfos[j]) {
          prepIxs.push(
            ixInitializeDynamicTickArray({
              whirlpool: p.whirlpool,
              funder: orcaAuth.publicKey,
              startTickIndex: uniqueTaStarts[j]!,
              idempotent: true,
            }),
          )
        }
      }
      if (wp.protocolFeeRate !== PROTO_FEE_25) {
        prepIxs.push(
          ixSetProtocolFeeRate({
            config: KINGMAKER_CONFIG,
            whirlpool: p.whirlpool,
            feeAuthority: orcaAuth.publicKey,
            protocolFeeRate: PROTO_FEE_25,
          }),
        )
      }
      if (wp.feeRate !== p.calmFeeRate) {
        prepIxs.push(
          ixSetFeeRate({
            config: KINGMAKER_CONFIG,
            whirlpool: p.whirlpool,
            feeAuthority: orcaAuth.publicKey,
            feeRate: p.calmFeeRate,
          }),
        )
      }
      if (prepIxs.length > 0) {
        const prepRes = await simulateAndMaybeSendV0({
          conn,
          ixs: prepIxs,
          payer: orcaAuth,
          extraSigners: [],
          cuLimit: 200_000,
          label: `phase4:prepExisting-${p.code}(${p.pair})`,
          execute: cli.execute,
          floorSol: cli.floorSol,
          dryRunSolCredit,
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsolAta,
        })
        if (prepRes.sig) poolTxSigs.push(prepRes.sig)
      }
    }

    // Open Position (12N funder, 331n owner!) + IncreaseLiquidityV2 (12N funds ephem WSOL for K3/K8/K9!)
    const posMintKp = Keypair.generate()
    const positionPda = derivePositionPda(posMintKp.publicKey)
    const positionTokenAccount = deriveAta(manager.publicKey, posMintKp.publicKey, TOKEN_2022_PROGRAM)

    const targetNetA = BigInt(Math.floor((p.targetUsdA / p.pxUsdA) * 10 ** p.decA))
    const targetNetB = BigInt(Math.floor((p.targetUsdB / p.pxUsdB) * 10 ** p.decB))

    let availNetA = targetNetA
    let availNetB = targetNetB
    if (cli.execute) {
      const getSpendableNet = async (mint: PublicKey, prog: PublicKey, t22Bps: number): Promise<bigint> => {
        if (mint.equals(WSOL_MINT)) {
          const lam = BigInt(await conn.getBalance(orcaAuth.publicKey, 'confirmed'))
          const floorLam = BigInt(Math.ceil((HARD_MIN_FLOOR_SOL + 0.03) * 1e9))
          return lam > floorLam ? lam - floorLam : 0n
        }
        let raw = await readTokenBalance(conn, deriveAta(manager.publicKey, mint, prog))
        if (mint.equals(TOROSOL_MINT_PK)) {
          raw = raw > TORO_KEEP_CUSHION_ATOMS ? raw - TORO_KEEP_CUSHION_ATOMS : 0n
        }
        return (raw * BigInt(10_000 - t22Bps - 50)) / 10_000n
      }
      const spA = await getSpendableNet(p.mintA, p.progA, p.t22BpsA)
      const spB = await getSpendableNet(p.mintB, p.progB, p.t22BpsB)
      availNetA = spA < targetNetA ? spA : targetNetA
      availNetB = spB < targetNetB ? spB : targetNetB
    }

    const liqCalc = computeLiquidityForAmounts(liveSqrtPrice, p.tickLower, p.tickUpper, availNetA, availNetB)
    if (liqCalc.liquidity <= 0n) {
      throw new Error(`Computed liquidity <= 0 for ${p.code} (${p.pair})! availNetA=${availNetA} availNetB=${availNetB}`)
    }
    const maxA = grossUpT22(liqCalc.reqA, p.t22BpsA, 150)
    const maxB = grossUpT22(liqCalc.reqB, p.t22BpsB, 150)

    const isWsolA = p.mintA.equals(WSOL_MINT)
    const isWsolB = p.mintB.equals(WSOL_MINT)
    const seedIxs: TransactionInstruction[] = []
    const seedSigners: Signer[] = [manager, posMintKp]
    let ephemWsol: Keypair | null = null
    let userTokA = deriveAta(manager.publicKey, p.mintA, p.progA)
    let userTokB = deriveAta(manager.publicKey, p.mintB, p.progB)

    if (isWsolA || isWsolB) {
      ephemWsol = Keypair.generate()
      seedSigners.push(ephemWsol)
      const fundLam = (isWsolA ? maxA : maxB) + BigInt(rentTokenAccLam)
      seedIxs.push(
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

    seedIxs.push(
      ixOpenPositionWithTokenExtensions({
        funder: orcaAuth.publicKey,
        owner: manager.publicKey,
        positionMint: posMintKp.publicKey,
        whirlpool: p.whirlpool,
        tickLowerIndex: p.tickLower,
        tickUpperIndex: p.tickUpper,
      }),
      ixIncreaseLiquidityV2({
        whirlpool: p.whirlpool,
        positionAuthority: manager.publicKey,
        position: positionPda,
        positionTokenAccount,
        tokenMintA: p.mintA,
        tokenMintB: p.mintB,
        tokenOwnerAccountA: userTokA,
        tokenOwnerAccountB: userTokB,
        tokenVaultA,
        tokenVaultB,
        tickArrayLower: deriveTickArrayPda(p.whirlpool, taStartLo),
        tickArrayUpper: deriveTickArrayPda(p.whirlpool, taStartHi),
        tokenProgramA: p.progA,
        tokenProgramB: p.progB,
        liquidityAmount: liqCalc.liquidity,
        tokenMaxA: maxA,
        tokenMaxB: maxB,
      }),
    )

    if (ephemWsol) {
      // Return leftover WSOL dust + rent directly to 12N staging vault!
      seedIxs.push(createCloseAccountInstruction(ephemWsol.publicKey, orcaAuth.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
    }

    if (cli.execute) {
      const seedRes = await simulateAndMaybeSendV0({
        conn,
        ixs: seedIxs,
        payer: orcaAuth,
        extraSigners: seedSigners,
        cuLimit: 320_000,
        label: `phase4:open+seed-${p.code}(${p.pair},L=${liqCalc.liquidity})`,
        execute: true,
        floorSol: cli.floorSol,
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsolAta,
      })
      if (seedRes.sig) poolTxSigs.push(seedRes.sig)
    } else {
      assertNoCanonicalWsolTouch(seedIxs, canonicalWsolAta, `dry-check:${p.code}`)
      assertNoProtectedPoolTouch(seedIxs, `dry-check:${p.code}`)
      const { blockhash: dryBh } = await conn.getLatestBlockhash('confirmed')
      const dryMsg = new TransactionMessage({
        payerKey: orcaAuth.publicKey,
        recentBlockhash: dryBh,
        instructions: [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 320_000 }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
          ...seedIxs,
        ],
      }).compileToV0Message()
      const dryTx = new VersionedTransaction(dryMsg)
      dryTx.sign([orcaAuth, ...seedSigners])
      const dryBytes = dryTx.serialize().length
      if (dryBytes > 1232) {
        throw new Error(`DRY-RUN WIRE SIZE BLOCK [${p.code}]: ${dryBytes} B > 1232 B`)
      }
      log(
        `[DRY-RUN SEED PLAN] ${p.code} ${p.pair} | wp=${p.whirlpool.toBase58()} | wire=${dryBytes}B<=1232B | L=${liqCalc.liquidity} | ` +
          `reqA=${(Number(liqCalc.reqA) / 10 ** p.decA).toFixed(4)} ${p.symA} (maxA=${(Number(maxA) / 10 ** p.decA).toFixed(4)}) + ` +
          `reqB=${(Number(liqCalc.reqB) / 10 ** p.decB).toFixed(4)} ${p.symB} (maxB=${(Number(maxB) / 10 ** p.decB).toFixed(4)})`,
      )
    }

    const rigRecord = {
      id: p.id,
      code: p.code,
      rigKey: `proto:${p.code.toLowerCase()}`,
      category: p.category,
      pair: p.pair,
      status: 'live',
      config: KINGMAKER_CONFIG.toBase58(),
      whirlpool: p.whirlpool.toBase58(),
      feeTier: feeTierPda.toBase58(),
      tickSpacing: KINGMAKER_TS,
      feeRate: p.calmFeeRate,
      feeBps: p.calmFeeRate / 100,
      protocolFeeRate: PROTO_FEE_25,
      tokenMintA: p.mintA.toBase58(),
      tokenMintB: p.mintB.toBase58(),
      tokenSymbolA: p.symA,
      tokenSymbolB: p.symB,
      tokenProgramA: p.progA.toBase58(),
      tokenProgramB: p.progB.toBase58(),
      tokenVaultA: tokenVaultA.toBase58(),
      tokenVaultB: tokenVaultB.toBase58(),
      position: positionPda.toBase58(),
      positionMint: posMintKp.publicKey.toBase58(),
      positionTokenAccount: positionTokenAccount.toBase58(),
      tickLower: p.tickLower,
      tickUpper: p.tickUpper,
      fairTickAtDeploy: p.fairTick,
      liquidity: liqCalc.liquidity.toString(),
      depositedA: liqCalc.reqA.toString(),
      depositedB: liqCalc.reqB.toString(),
      depositedUsdEst: Number((p.targetUsdA + p.targetUsdB).toFixed(2)),
      ownedBacking: `toroWtvp Protocol Kingmaker (${p.code} ${p.category}, 12N proto25)`,
      txSigs: poolTxSigs,
      deployedAtUtc: new Date().toISOString(),
    }
    deployedRigs.push(rigRecord)
    receipt.phase4Pools.push(rigRecord)
    if (cli.execute) {
      persistIncrementalCheckpoint(deployedRigs, rigRecord)
      log(`[checkpoint] atomically persisted ${p.code} (${deployedRigs.length}/${pools.length}) to state/protocol_kingmaker_rigs.json`)
    }
  }

  // ---------------------------------------------------------------------------
  // PHASE 5: Persist State (LIVE ONLY!) & Probe Jupiter 2-Way Quotes
  // ---------------------------------------------------------------------------
  if (cli.execute) {
    // 5A. Write state/protocol_kingmaker_rigs.json (all 6 K1..K6 for Fleet v2.6.15!)
    writeJsonAtomic(PROTOCOL_KINGMAKER_RIGS_FILE, {
      schemaVersion: '1.0.0',
      updatedAtUtc: new Date().toISOString(),
      programId: TORO_PROTOCOL_PROGRAM_ID.toBase58(),
      config: KINGMAKER_CONFIG.toBase58(),
      rigs: deployedRigs,
    })
    log(`[state] wrote ${deployedRigs.length} rigs to state/protocol_kingmaker_rigs.json`)

    // 5B. Hot-append K4, K5, K6 (toroSOL bridges) to state/graph_bridge_rigs.json so Keeper v2.73 auto-sweeps toroSOL vaults!
    const gbFile = fs.existsSync(GRAPH_BRIDGE_RIGS_FILE)
      ? (JSON.parse(fs.readFileSync(GRAPH_BRIDGE_RIGS_FILE, 'utf-8')) as { rigs: any[]; [k: string]: any })
      : { rigs: [] }
    const gbSeen = new Set<string>((gbFile.rigs ?? []).map((r: any) => String(r.whirlpool)))
    let addedGb = 0
    for (const r of deployedRigs) {
      const hasToroSol =
        r.tokenMintA === TOROSOL_MINT_PK.toBase58() || r.tokenMintB === TOROSOL_MINT_PK.toBase58()
      if (!hasToroSol || gbSeen.has(r.whirlpool)) continue
      gbFile.rigs.push(r)
      gbSeen.add(r.whirlpool)
      addedGb++
    }
    if (addedGb > 0) {
      gbFile.updatedAtUtc = new Date().toISOString()
      writeJsonAtomic(GRAPH_BRIDGE_RIGS_FILE, gbFile)
      log(`[state] hot-appended ${addedGb} toroSOL protocol bridges (K4/K5/K6) into state/graph_bridge_rigs.json`)
    }

    // 5C. Probe live Jupiter 2-way quotes (allow 15s indexing warm-up if pools just initialized)
    log('--- Phase 5: Probing Live Jupiter 2-Way Routes ---')
    const jupProbes: Array<[string, string, string, bigint]> = [
      ['USDC->toroUSDC', USDC_MINT.toBase58(), TORO_USDC_MINT.toBase58(), 1_000_000n],
      ['toroUSDC->USDC', TORO_USDC_MINT.toBase58(), USDC_MINT.toBase58(), 1_000_000n],
      ['USDC->toro2USDC', USDC_MINT.toBase58(), TORO2_USDC_MINT.toBase58(), 1_000_000n],
      ['toro2USDC->USDC', TORO2_USDC_MINT.toBase58(), USDC_MINT.toBase58(), 1_000_000n],
      ['SOL->toroLST', WSOL_MINT.toBase58(), TORO_LST_MINT.toBase58(), 10_000_000n],
      ['toroLST->SOL', TORO_LST_MINT.toBase58(), WSOL_MINT.toBase58(), 10_000_000n],
    ]
    for (const [name, inM, outM, amt] of jupProbes) {
      try {
        const q = await fetchJupQuote(inM, outM, amt)
        receipt.phase5JupiterChecks[name] = {
          ok: BigInt(q.outAmount ?? '0') > 0n,
          outAmount: q.outAmount,
          routeLabels: (q.routePlan ?? []).map((s: any) => s.swapInfo?.label ?? 'unknown'),
        }
        log(`[jup-verify] ${name}: ok=true out=${q.outAmount} route=${JSON.stringify(receipt.phase5JupiterChecks[name].routeLabels)}`)
      } catch (e) {
        receipt.phase5JupiterChecks[name] = { ok: false, note: e instanceof Error ? e.message : String(e) }
        log(`[jup-verify] ${name}: pending Jupiter indexer (${receipt.phase5JupiterChecks[name].note})`)
      }
      await sleep(750)
    }

    const [end331Lam, end12NLam] = await Promise.all([
      conn.getBalance(manager.publicKey, 'confirmed'),
      conn.getBalance(orcaAuth.publicKey, 'confirmed'),
    ])
    receipt.phase4Pools = deployedRigs
    receipt.end331nSol = Number((end331Lam / LAMPORTS_PER_SOL).toFixed(6))
    receipt.end12NSol = Number((end12NLam / LAMPORTS_PER_SOL).toFixed(6))
    writeJsonAtomic(RECEIPT_FILE, receipt)
    log(`[DONE LIVE] 331n=${receipt.end331nSol} SOL | 12N=${receipt.end12NSol} SOL | receipt=${RECEIPT_FILE}`)
  } else {
    log('[DONE DRY-RUN] Zero broadcasts, zero state files mutated. Pass DRY_RUN=0 ... --execute to deploy live.')
  }
}

main().catch((err) => {
  console.error('FATAL [56_kingmake_protocol_launches]:', err instanceof Error ? err.message : err)
  process.exit(1)
})
