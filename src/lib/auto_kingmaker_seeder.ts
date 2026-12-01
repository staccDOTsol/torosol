/**
 * auto_kingmaker_seeder.ts — Dynamic, Fail-Closed Automatic DN Kingmaker Pool Seeder
 * for Verified Explicit-Whitelist `toroWtvp...` Launches (LaunchedLst & WrapVault).
 *
 * ZERO static launch tables (#904):
 *   - Discovers ALL live `toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG` LaunchedLst & WrapVault
 *     accounts dynamically on-chain via `discoverProtocolSnapshot()`.
 *   - Decodes each mint's live decimals, T22 TransferFeeConfig, and T22 TokenMetadata symbol
 *     directly from mainnet accounts.
 *
 * HARD GUARDRAILS (FAIL-CLOSED, NON-NEGOTIABLE):
 *   1. STRICT EXPLICIT-WHITELIST GATE (#842/#902): ONLY seeds launches that PASS
 *      `checkUnderlyingSafety()` (`safe && whitelisted && allowedForCapitalSeeding && oracleTrusted`).
 *      Non-WL memes receive strictly $0 capital and 0 txs.
 *   2. 100% DELTA-NEUTRAL (ΔSOL=0 for SOL-rooted, ΔUSD=0 for USD-rooted) / +EV, 0% proceeds split.
 *   3. STRICT BUDGET CAPS: $15–$20 DN per net-new WL launch (default $18: 2x $9 anchor pools)
 *      and $100 cumulative global cap persisted atomically in `state/auto_kingmaker_ledger.json`.
 *   4. HARD WALLET FLOORS: BOTH 331n >= 0.25 SOL AND 12Nqk2jy >= 0.25 SOL verified fail-closed
 *      on EVERY simulated tx (`sigVerify: true, replaceRecentBlockhash: false`). Throws if RPC
 *      omits simulated post-balances.
 *   5. 12Nqk2jy SOL STAGING VAULT: 12N pays all tx fees, rent, ephemeral WSOL accounts, and
 *      0bp StakePool deposits; unwrapped SOL closes straight back to 12N (ZERO Keeper v2.73 race!).
 *   6. ZERO TOUCHES TO PROTECTED ACCOUNTS: NEVER touches Flagship (`3m5V1Ufe` / live deployment
 *      position), ReserveStake, Holosol stake pool, `331n` canonical WSOL ATA (`DrfWXM7a`),
 *      or existing `protocol_kingmaker_rigs.json` pools.
 *   7. SOURCE RIG PROTECTION: Trims only non-Flagship eligible SOL/LST or USD rigs and ALWAYS
 *      leaves >= 20% of each source rig's liquidity open.
 *   8. ATOMIC CHECKPOINTING: Immediately persists each confirmed pool into
 *      `state/protocol_kingmaker_rigs.json`, updates `state/auto_kingmaker_ledger.json`,
 *      and hot-appends any `toroSOL` pair into `state/graph_bridge_rigs.json`.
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
  type AccountMeta,
} from '@solana/web3.js'
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createInitializeAccountInstruction,
  createTransferCheckedInstruction,
} from '@solana/spl-token'
import fs from 'node:fs'
import path from 'node:path'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
  loadDeployment,
} from '../config'
import {
  fetchMintTransferFeeBps,
  ixWithdrawWithheldFromAccounts,
  parseStakePoolData,
  parseValidatorListData,
  validatorStakePairs,
} from '../sanctum'
import { confirmByPolling, log, sleep } from '../tx'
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
  ixDecreaseLiquidityV2,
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
} from '../whirlpool'
import {
  EXPLICIT_UNDERLYING_WHITELIST,
  TOROSOL_MINT_PK,
  TORO_PROTOCOL_PROGRAM_ID,
  checkUnderlyingSafety,
  deriveStakePoolWithdrawAuthority,
  deriveWrapSubPdas,
  discoverProtocolSnapshot,
  type ProtocolDiscoverySnapshot,
  type UnderlyingSafetyReport,
} from './underlying_safety'

// =============================================================================
// Constants & State Paths
// =============================================================================

export const KINGMAKER_CONFIG = new PublicKey('2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z')
export const KINGMAKER_TS = 8
export const PROTO_FEE_25 = 2500 // 25.00% max protocol rake
export const HARD_MIN_FLOOR_SOL = 0.25
export const DEFAULT_PER_LAUNCH_BUDGET_USD = 18
export const MAX_PER_LAUNCH_BUDGET_USD = 20
export const MIN_PER_LAUNCH_BUDGET_USD = 10
export const DEFAULT_GLOBAL_CAP_USD = 100
export const MIN_SOURCE_RIG_REMAIN_FRAC = 0.20
export const MAX_SOURCE_TRIM_FRAC = 0.70

const SPL_TOKEN_ACCOUNT_SIZE = 165
const PRIO_FEE_MICRO_LAMPORTS = 25_000
const TORO_KEEP_CUSHION_ATOMS = 20_000_000n // keep >= 0.02 toroSOL cushion on 331n

export const PROTECTED_FLAGSHIP_POOL = '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up'
export const PROTECTED_FLAGSHIP_POS = '88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB'
export const PROTECTED_VALIDATOR_LIST = '9mzC5oFsYvDehZzJHVc39kZeGTekLXRrhP54R2UUUq5k'
export const PROTECTED_RESERVE_STAKE = 'FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS'

export const PROTOCOL_KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'protocol_kingmaker_rigs.json')
export const GRAPH_BRIDGE_RIGS_FILE = path.join(STATE_DIR, 'graph_bridge_rigs.json')
export const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
export const AUTO_KINGMAKER_LEDGER_FILE = path.join(STATE_DIR, 'auto_kingmaker_ledger.json')

const USDT_MINT_PK = new PublicKey('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB')

// =============================================================================
// Types
// =============================================================================

export interface AutoAnchorPoolSpec {
  id: string
  rigKey: string
  pair: string
  category: 'SOL_ANCHOR' | 'USD_ANCHOR'
  mintA: PublicKey
  mintB: PublicKey
  symA: string
  symB: string
  decA: number
  decB: number
  progA: PublicKey
  progB: PublicKey
  whirlpool: PublicKey
  calmFeeRate: number
  fairTick: number
  tickLower: number
  tickUpper: number
  targetUsdA: number
  targetUsdB: number
  pxUsdA: number
  pxUsdB: number
  t22BpsA: number
  t22BpsB: number
  targetMint: string
  targetSymbol: string
}

export interface AutoKingmakerLedgerEntry {
  mint: string
  symbol: string
  assetKind: string
  rootSymbol: string
  deployedUsd: number
  pools: Array<{
    whirlpool: string
    pair: string
    position: string
    depositedUsdEst: number
    txSigs: string[]
    deployedAtUtc: string
  }>
  updatedAtUtc: string
}

export interface AutoKingmakerLedger {
  schemaVersion: '1.0.0'
  globalCapUsd: number
  totalDeployedUsd: number
  updatedAtUtc: string
  launches: Record<string, AutoKingmakerLedgerEntry>
}

export interface AutoKingmakerLaunchResult {
  mint: string
  symbol: string
  status:
    | 'seeded'
    | 'dry_run_ok'
    | 'already_seeded'
    | 'rejected_safety'
    | 'skipped_global_cap'
    | 'skipped_insufficient_sourcing'
    | 'error'
  reason?: string
  safetyTier?: string
  plannedUsd: number
  deployedUsd: number
  pools: Array<{
    whirlpool: string
    pair: string
    position?: string
    liquidity?: string
    txSigs: string[]
  }>
  sourcingSigs: string[]
}

export interface AutoKingmakerRunSummary {
  mode: 'live' | 'dry_run'
  checkedMints: number
  seededPoolsCount: number
  totalDeployedUsdThisRun: number
  ledgerTotalDeployedUsd: number
  globalCapUsd: number
  end331nSol: number
  end12NSol: number
  results: AutoKingmakerLaunchResult[]
}

export interface AutoKingmakerOptions {
  conn: Connection
  manager: Keypair
  orcaAuth: Keypair
  execute: boolean
  solUsdPrice: number
  protocolSnapshot?: ProtocolDiscoverySnapshot
  /** Optional single-mint filter (CLI `--mint <pubkey>`). Undefined = scan ALL discovered launches. */
  onlyMint?: string
  /** Target DN budget per net-new WL launch ($10–$20, default $18). */
  perLaunchBudgetUsd?: number
  /** Global cumulative cap across auto-seeded launches (default $100). */
  globalCapUsd?: number
  /** Hard native SOL floor enforced fail-closed on BOTH 331n and 12Nqk2jy (min 0.25). */
  floorSol?: number
  /** Override file paths (used by unit tests). */
  ledgerFile?: string
  protocolRigsFile?: string
  graphBridgeRigsFile?: string
  kingmakerRigsFile?: string
  /** Optional pre-computed safety reports from Fleet discovery loop. */
  safetyCache?: Map<string, UnderlyingSafetyReport>
  /** Max new launches to seed in a single invocation (default 1 in Fleet tick, unlimited in CLI). */
  maxLaunchesPerRun?: number
}

// =============================================================================
// Low-Level Helpers (Encoding, Atomic IO, On-Chain Metadata & Instructions)
// =============================================================================

function u16le(v: number): Buffer {
  const b = Buffer.alloc(2)
  b.writeUInt16LE(v, 0)
  return b
}

function u32le(v: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(v, 0)
  return b
}

function i32le(v: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeInt32LE(v, 0)
  return b
}

function u64le(v: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v, 0)
  return b
}

function writeJsonAtomic(filePath: string, obj: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf-8')
  fs.renameSync(tmp, filePath)
}

export function loadAutoKingmakerLedger(
  ledgerFile = AUTO_KINGMAKER_LEDGER_FILE,
  globalCapUsd = DEFAULT_GLOBAL_CAP_USD,
): AutoKingmakerLedger {
  if (fs.existsSync(ledgerFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(ledgerFile, 'utf-8')) as Partial<AutoKingmakerLedger>
      const launches = parsed.launches && typeof parsed.launches === 'object' ? parsed.launches : {}
      const total = Object.values(launches).reduce((acc, e) => acc + (Number(e?.deployedUsd) || 0), 0)
      return {
        schemaVersion: '1.0.0',
        globalCapUsd: Math.min(globalCapUsd, Number(parsed.globalCapUsd) || globalCapUsd),
        totalDeployedUsd: Number(total.toFixed(2)),
        updatedAtUtc: String(parsed.updatedAtUtc || new Date().toISOString()),
        launches,
      }
    } catch {}
  }
  return {
    schemaVersion: '1.0.0',
    globalCapUsd,
    totalDeployedUsd: 0,
    updatedAtUtc: new Date().toISOString(),
    launches: {},
  }
}

export function checkBudgetCap(params: {
  ledgerTotalDeployedUsd: number
  plannedUsd: number
  globalCapUsd: number
  perLaunchBudgetUsd: number
}): { ok: boolean; reason?: string; remainingUsd: number } {
  if (
    !Number.isFinite(params.ledgerTotalDeployedUsd) ||
    !Number.isFinite(params.plannedUsd) ||
    !Number.isFinite(params.globalCapUsd) ||
    !Number.isFinite(params.perLaunchBudgetUsd) ||
    params.ledgerTotalDeployedUsd < 0 ||
    params.plannedUsd < 0 ||
    params.globalCapUsd < 0
  ) {
    return { ok: false, reason: 'INVALID_NON_FINITE_BUDGET_PARAM', remainingUsd: 0 }
  }
  const cap = params.globalCapUsd
  const perLaunch = Math.min(MAX_PER_LAUNCH_BUDGET_USD, Math.max(MIN_PER_LAUNCH_BUDGET_USD, params.perLaunchBudgetUsd))
  const remaining = Math.max(0, cap - params.ledgerTotalDeployedUsd)
  if (params.plannedUsd > perLaunch + 0.01) {
    return {
      ok: false,
      reason: `PER_LAUNCH_CAP_EXCEEDED ($${params.plannedUsd.toFixed(2)} > $${perLaunch.toFixed(2)})`,
      remainingUsd: remaining,
    }
  }
  if (params.ledgerTotalDeployedUsd + params.plannedUsd > cap + 0.01) {
    return {
      ok: false,
      reason: `GLOBAL_CAP_EXCEEDED ($${(params.ledgerTotalDeployedUsd + params.plannedUsd).toFixed(2)} > $${cap.toFixed(2)})`,
      remainingUsd: remaining,
    }
  }
  return { ok: true, remainingUsd: Number((cap - params.ledgerTotalDeployedUsd - params.plannedUsd).toFixed(2)) }
}

/**
 * Decode Token-2022 TokenMetadata (extension type 19) symbol & decimals directly from mint bytes.
 * Returns null symbol when no T22 TokenMetadata extension is present.
 */
export function decodeOnChainMintSymbolAndDecimals(
  mintData: Buffer,
  owner: PublicKey,
): { decimals: number; symbol: string | null; name: string | null; tokenProgram: PublicKey } {
  const decimals = mintData.length >= 45 ? mintData.readUInt8(44) : 9
  let symbol: string | null = null
  let name: string | null = null
  if (owner.equals(TOKEN_2022_PROGRAM) && mintData.length > 166) {
    let off = 166
    while (off + 4 <= mintData.length) {
      const extType = mintData.readUInt16LE(off)
      const extLen = mintData.readUInt16LE(off + 2)
      off += 4
      if (off + extLen > mintData.length) break
      if (extType === 19 && extLen >= 76) {
        try {
          let p = off + 64
          const nLen = mintData.readUInt32LE(p)
          p += 4
          if (nLen <= 64 && p + nLen + 4 <= off + extLen) {
            name = mintData.subarray(p, p + nLen).toString('utf8').replace(/\0/g, '').trim() || null
            p += nLen
            const sLen = mintData.readUInt32LE(p)
            p += 4
            if (sLen <= 32 && p + sLen <= off + extLen) {
              symbol = mintData.subarray(p, p + sLen).toString('utf8').replace(/\0/g, '').trim() || null
            }
          }
        } catch {}
      }
      off += extLen
    }
  }
  return { decimals, symbol, name, tokenProgram: owner }
}

function grossUpT22(netAtoms: bigint, feeBps: number, extraBps = 60): bigint {
  if (netAtoms <= 0n) return 0n
  const totalBps = BigInt(Math.min(2500, Math.max(0, feeBps) + extraBps))
  return (netAtoms * 10_000n) / (10_000n - totalBps) + 2n
}

async function readTokenBalance(conn: Connection, ata: PublicKey): Promise<bigint> {
  const info = await conn.getAccountInfo(ata, 'confirmed')
  if (!info || info.data.length < 72) return 0n
  return Buffer.from(info.data).readBigUInt64LE(64)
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

export function deriveProtocolConfigPda(programId = TORO_PROTOCOL_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('protocol-config')], programId)[0]
}

export function deriveManagedPairPda(assetMint: PublicKey, programId = TORO_PROTOCOL_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('managed-pair'), assetMint.toBuffer()], programId)[0]
}

export function derivePairSolBridgePda(
  managedPair: PublicKey,
  programId = TORO_PROTOCOL_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from('pair-sol-bridge'), managedPair.toBuffer()], programId)
}

/**
 * [20] toroWtvp::bootstrap_mandatory_torosol_pool — registers a 0-custody PDA-owned ManagedPair
 * so program-keeper routes 60% Burn Floor / 40% Auto-LP via crank_60_40 + handle_graph (50/50 Width/Depth)!
 */
export function ixBootstrapMandatoryToroSolPool(params: {
  payer: PublicKey
  creator: PublicKey
  torosolStakePool: PublicKey
  assetMint: PublicKey
  backingAccount: PublicKey
  whirlpool: PublicKey
  position: PublicKey
  positionTokenAccount: PublicKey
  pairAssetAta: PublicKey
  pairTorosolAta: PublicKey
  tickSpacing: number
  pairKind: 0 | 1 // 0 = StakePoolLst, 1 = WrappedAsset
  programId?: PublicKey
}): TransactionInstruction {
  const programId = params.programId ?? TORO_PROTOCOL_PROGRAM_ID
  const configPda = deriveProtocolConfigPda(programId)
  const managedPair = deriveManagedPairPda(params.assetMint, programId)
  const [, solBridgeBump] = derivePairSolBridgePda(managedPair, programId)
  const width = params.tickSpacing * 16
  const creatorIsSigner = !params.creator.equals(PublicKey.default) && params.creator.equals(params.payer)

  const keys = withEventCpi(
    [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: params.creator, isSigner: creatorIsSigner, isWritable: false },
      { pubkey: configPda, isSigner: false, isWritable: true },
      { pubkey: params.assetMint, isSigner: false, isWritable: false },
      { pubkey: params.backingAccount, isSigner: false, isWritable: false },
      { pubkey: params.torosolStakePool, isSigner: false, isWritable: false },
      { pubkey: params.whirlpool, isSigner: false, isWritable: false },
      { pubkey: params.position, isSigner: false, isWritable: false },
      { pubkey: params.positionTokenAccount, isSigner: false, isWritable: false },
      { pubkey: params.pairAssetAta, isSigner: false, isWritable: false },
      { pubkey: params.pairTorosolAta, isSigner: false, isWritable: false },
      { pubkey: params.pairAssetAta, isSigner: false, isWritable: false }, // creator_fee_asset_ata (0 creator_harvest_bps)
      { pubkey: params.pairTorosolAta, isSigner: false, isWritable: false }, // creator_fee_torosol_ata
      { pubkey: managedPair, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    programId,
  )

  // PAIR_FLAG_FLOOR_HARD_BOUND (1) | PAIR_FLAG_ENABLE_GRAPH_EXPAND (8) = 9
  const data = Buffer.concat([
    Buffer.from([20]),
    Buffer.from([params.pairKind, 2, 2, 2]), // pair_kind, MostAggro, Hybrid, Hybrid
    u16le(6000), // 60% Burn Floor / 40% Auto-LP
    u16le(0), // 0 creator_harvest_bps (0-custody)
    u16le(150), // crank_tip_bps
    i32le(width),
    i32le(width),
    i32le(params.tickSpacing * 2),
    u64le(10n), // min_rebalance_slots
    u64le(100n), // slot_ref_min_amount
    u64le(10n), // min_harvest_threshold
    u16le(500), // max_spot_twap_dev_bps
    u32le(9), // PAIR_FLAG_FLOOR_HARD_BOUND | PAIR_FLAG_ENABLE_GRAPH_EXPAND
    Buffer.from([solBridgeBump]),
  ])
  return new TransactionInstruction({ programId, keys, data })
}

/**
 * Dynamic StakePool epoch-refresh bundle (variants 6, 7, 8) supporting BOTH SP12tWFx (T22) and SPoo1 (SPL).
 * Prevents StakePoolOutOfDate (0x11) immediately after Solana epoch rollovers!
 */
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

/**
 * Dynamic StakePoolInstruction::DepositSol (variant 14) supporting BOTH SP12tWFx (T22) and SPoo1 (SPL).
 */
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

// =============================================================================
// Hard Guardrail Assertions (Exported for Unit Tests)
// =============================================================================

export function assertNoCanonicalWsolTouch(
  ixs: TransactionInstruction[],
  canonicalWsolAta: PublicKey,
  label: string,
): void {
  const bad = canonicalWsolAta.toBase58()
  for (const ix of ixs) {
    for (const k of ix.keys) {
      if (k.pubkey.toBase58() === bad) {
        throw new Error(`GUARDRAIL BLOCK [${label}]: instruction touches canonical 331n WSOL ATA ${bad}!`)
      }
    }
  }
}

export function buildProtectedAccountSet(): Set<string> {
  const dep = loadDeployment()
  const out = new Set<string>([
    PROTECTED_FLAGSHIP_POOL,
    PROTECTED_FLAGSHIP_POS,
    PROTECTED_VALIDATOR_LIST,
    PROTECTED_RESERVE_STAKE,
  ])
  if (dep?.whirlpool) out.add(dep.whirlpool)
  if (dep?.position) out.add(dep.position)
  if (dep?.reserveStake) out.add(dep.reserveStake)
  if (dep?.validatorList) out.add(dep.validatorList)
  return out
}

export function assertNoProtectedPoolTouch(
  ixs: TransactionInstruction[],
  label: string,
  protectedAccounts: Set<string>,
  allowedStakePools?: Set<string>,
): void {
  const dep = loadDeployment()
  const reserveSet = new Set<string>([PROTECTED_RESERVE_STAKE, ...(dep?.reserveStake ? [dep.reserveStake] : [])])
  for (const ix of ixs) {
    for (const k of ix.keys) {
      const pk = k.pubkey.toBase58()
      if (!protectedAccounts.has(pk)) continue
      if (!allowedStakePools?.has(pk)) {
        throw new Error(`GUARDRAIL BLOCK [${label}]: instruction touches protected account ${pk}!`)
      }
      // #916 Fix #3: ReserveStake may ONLY be touched by StakePool::DepositSol (variant 14 — credit ONLY!)
      if (reserveSet.has(pk) && (ix.data.length < 1 || ix.data[0] !== 14)) {
        throw new Error(
          `GUARDRAIL BLOCK [${label}]: ReserveStake ${pk} only permitted for DepositSol(14), got variant=${ix.data[0]}!`,
        )
      }
    }
  }
}

// =============================================================================
// Jupiter Quote & Ephemeral Swap Helpers (12N Staging Vault)
// =============================================================================

async function fetchJupQuote(
  inputMint: string,
  outputMint: string,
  amount: bigint,
  slippageBps = 50,
  maxAccounts = 44,
): Promise<any> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  const base = JUPITER_URL.replace(/\/+$/, '')
  const quotePath = base.endsWith('/swap/v1') ? `${base}/quote` : `${base}/swap/v1/quote`
  const url =
    `${quotePath}?inputMint=${inputMint}&outputMint=${outputMint}` +
    `&amount=${amount.toString()}&slippageBps=${slippageBps}&maxAccounts=${maxAccounts}`
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) })
    if (res.status === 429 && attempt < 2) {
      await sleep(700 * (attempt + 1))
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
      throw new Error(`Jupiter swap-instructions HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`)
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

// =============================================================================
// Fail-Closed V0 Simulation & Broadcast Gate
// =============================================================================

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
  dryRunSolCredit?: number
  managerPk: PublicKey
  orcaAuthPk: PublicKey
  canonicalWsolAta: PublicKey
  protectedAccounts: Set<string>
  allowedStakePools?: Set<string>
}): Promise<{ sig: string | null; cu: number; bytes: number; post331Sol: number; post12NSol: number }> {
  const { conn, ixs, payer, extraSigners = [], luts = [], cuLimit = 350_000, label, execute } = params
  if (!Number.isFinite(params.floorSol) || params.floorSol < HARD_MIN_FLOOR_SOL) {
    throw new Error(`INVALID FLOOR GUARD [${label}]: floorSol=${params.floorSol} must be finite >= ${HARD_MIN_FLOOR_SOL}`)
  }
  const effectiveFloor = Math.max(HARD_MIN_FLOOR_SOL, params.floorSol)
  const dryCredit = execute ? 0 : Math.max(0, Number.isFinite(params.dryRunSolCredit) ? params.dryRunSolCredit! : 0)

  assertNoCanonicalWsolTouch(ixs, params.canonicalWsolAta, label)
  assertNoProtectedPoolTouch(ixs, label, params.protectedAccounts, params.allowedStakePools)

  const [pre331Lam, pre12NLam] = await Promise.all([
    conn.getBalance(params.managerPk, 'confirmed'),
    conn.getBalance(params.orcaAuthPk, 'confirmed'),
  ])
  if (pre331Lam / LAMPORTS_PER_SOL < effectiveFloor) {
    throw new Error(`PRE-TX FLOOR BLOCK [${label}]: 331n=${(pre331Lam / 1e9).toFixed(4)} < ${effectiveFloor}`)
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
  const signers: Signer[] = [payer]
  for (const s of extraSigners) {
    if (!signers.some((x) => x.publicKey.equals(s.publicKey))) signers.push(s)
  }
  tx.sign(signers)

  const wire = tx.serialize()
  if (wire.length > 1232) {
    throw new Error(`WIRE SIZE BLOCK [${label}]: ${wire.length} B > 1232 B`)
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
    throw new Error(`SIM FAILED [${label}]: ${JSON.stringify(sim.value.err)} | ${tail}`)
  }

  const simAccs = sim.value.accounts ?? []
  if (typeof simAccs[0]?.lamports !== 'number' || typeof simAccs[1]?.lamports !== 'number') {
    throw new Error(
      `POST-TX FLOOR BLOCK [${label}]: fail-closed — RPC simulateTransaction omitted post-tx lamports!`,
    )
  }
  const post331Sol = simAccs[0].lamports / LAMPORTS_PER_SOL
  const post12NSol = simAccs[1].lamports / LAMPORTS_PER_SOL
  const eff12NSol = execute ? post12NSol : post12NSol + dryCredit

  if (post331Sol < effectiveFloor) {
    throw new Error(`POST-TX FLOOR BLOCK [${label}]: sim 331n=${post331Sol.toFixed(4)} < ${effectiveFloor}`)
  }
  if (eff12NSol < HARD_MIN_FLOOR_SOL) {
    throw new Error(
      `POST-TX FLOOR BLOCK [${label}]: sim 12N=${post12NSol.toFixed(4)} (eff=${eff12NSol.toFixed(4)}) < ${HARD_MIN_FLOOR_SOL}`,
    )
  }

  const cu = sim.value.unitsConsumed ?? 0
  if (!execute) {
    log(
      `[auto-seed DRY-RUN SIM OK] ${label} | cu=${cu} bytes=${wire.length} sim331=${post331Sol.toFixed(4)} ` +
        `sim12N=${post12NSol.toFixed(4)}${dryCredit > 0 ? `(proj=${eff12NSol.toFixed(4)})` : ''}`,
    )
    return { sig: null, cu, bytes: wire.length, post331Sol, post12NSol }
  }

  const sig = await conn.sendRawTransaction(wire, { skipPreflight: true, maxRetries: 3 })
  log(`[auto-seed SENT] ${label} | ${sig} (cu=${cu}, bytes=${wire.length})`)
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, Buffer.from(wire))
  if (conf.err) {
    throw new Error(`TX ON-CHAIN FAILED [${label}] (${sig}): ${JSON.stringify(conf.err)}`)
  }
  log(`[auto-seed CONFIRMED] ${label} | ${sig}`)
  return { sig, cu, bytes: wire.length, post331Sol, post12NSol }
}

// =============================================================================
// Dynamic Anchor Pool Planner (Pure Function, Zero Hardcoded Launches!)
// =============================================================================

export function planAnchorPoolsForLaunch(params: {
  targetMint: PublicKey
  targetSymbol: string
  targetDecimals: number
  targetTokenProgram: PublicKey
  targetT22Bps: number
  report: UnderlyingSafetyReport
  solUsdPrice: number
  toroSolNavSol: number
  toroSolT22Bps: number
  budgetUsd: number
  /** Optional parent mint metadata when targetMint is a WrapVault (direct underlying mint). */
  parentMintMeta?: {
    mint: PublicKey
    symbol: string
    decimals: number
    tokenProgram: PublicKey
    t22Bps: number
    usdPrice: number
  }
}): AutoAnchorPoolSpec[] {
  const {
    targetMint,
    targetSymbol,
    targetDecimals,
    targetTokenProgram,
    targetT22Bps,
    report,
    solUsdPrice,
    toroSolNavSol,
    toroSolT22Bps,
  } = params

  if (!report.safe || !report.whitelisted || !report.allowedForCapitalSeeding || !report.oracleTrusted) {
    return []
  }

  const budget = Math.min(MAX_PER_LAUNCH_BUDGET_USD, Math.max(MIN_PER_LAUNCH_BUDGET_USD, params.budgetUsd))
  const targetUsd = report.fairValueUsd ?? 0
  if (targetUsd <= 0 || solUsdPrice <= 1 || toroSolNavSol <= 0) return []

  const toroSolUsd = toroSolNavSol * solUsdPrice
  const slug = targetSymbol.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || targetMint.toBase58().slice(0, 6).toLowerCase()
  const shortTag = targetMint.toBase58().slice(0, 6).toLowerCase()

  const buildSpec = (def: {
    suffix: string
    category: 'SOL_ANCHOR' | 'USD_ANCHOR'
    m1: { mint: PublicKey; sym: string; dec: number; prog: PublicKey; usd: number; t22: number; targetUsd: number }
    m2: { mint: PublicKey; sym: string; dec: number; prog: PublicKey; usd: number; t22: number; targetUsd: number }
    lowPct: number
    highPct: number
  }): AutoAnchorPoolSpec => {
    const [mintA, mintB] = orderMints(def.m1.mint, def.m2.mint)
    const a = mintA.equals(def.m1.mint) ? def.m1 : def.m2
    const b = mintB.equals(def.m1.mint) ? def.m1 : def.m2
    const whirlpool = deriveWhirlpoolPda(KINGMAKER_CONFIG, mintA, mintB, KINGMAKER_TS)
    const fairPriceBPerA = a.usd / b.usd
    const fairTick = priceToTickIndex(fairPriceBPerA, a.dec, b.dec)
    const tickLower = alignTickFloor(priceToTickIndex(fairPriceBPerA * (1 + def.lowPct), a.dec, b.dec), KINGMAKER_TS)
    const tickUpper = alignTickCeil(priceToTickIndex(fairPriceBPerA * (1 + def.highPct), a.dec, b.dec), KINGMAKER_TS)
    return {
      id: `proto-auto-${slug}-${def.suffix}-${shortTag}`,
      rigKey: `proto:auto:${slug}:${def.suffix}`,
      pair: `${a.sym} / ${b.sym}`,
      category: def.category,
      mintA,
      mintB,
      symA: a.sym,
      symB: b.sym,
      decA: a.dec,
      decB: b.dec,
      progA: a.prog,
      progB: b.prog,
      whirlpool,
      calmFeeRate: 10_000, // 100bp calm -> 2bp flash (MostAggro anchor curve!)
      fairTick,
      tickLower,
      tickUpper,
      targetUsdA: a.targetUsd,
      targetUsdB: b.targetUsd,
      pxUsdA: a.usd,
      pxUsdB: b.usd,
      t22BpsA: a.t22,
      t22BpsB: b.t22,
      targetMint: targetMint.toBase58(),
      targetSymbol,
    }
  }

  const rootIsSolSleeve =
    report.rootUnderlying === WSOL_MINT.toBase58() ||
    report.whitelistCategory === 'native' ||
    report.whitelistCategory === 'lst' ||
    report.whitelistCategory === 'torosol'

  const rootIsUsdSleeve =
    report.whitelistCategory === 'stable' || report.whitelistCategory === 'regulated_t22_stable'

  // Case 1: Canonical LaunchedLst (1:1 SOL-backed StakePool) -> SOL/<sym> ($9) + <sym>/toroSOL ($9)
  if (report.assetKind === 'LAUNCHED_LST' && rootIsSolSleeve) {
    const p1Total = Number((budget * 0.5).toFixed(2))
    const p2Total = Number((budget - p1Total).toFixed(2))
    // Asymmetric [-6%, +4%] on SOL/<sym> biased 39% SOL / 61% <sym> (rising LST NAV!)
    // Double-burn [-10%, +8%] on <sym>/toroSOL biased 44% <sym> / 56% toroSOL
    const specs: AutoAnchorPoolSpec[] = [
      buildSpec({
        suffix: 'sol',
        category: 'SOL_ANCHOR',
        m1: {
          mint: WSOL_MINT,
          sym: 'SOL',
          dec: 9,
          prog: TOKEN_PROGRAM,
          usd: solUsdPrice,
          t22: 0,
          targetUsd: Number((p1Total * 0.39).toFixed(2)),
        },
        m2: {
          mint: targetMint,
          sym: targetSymbol,
          dec: targetDecimals,
          prog: targetTokenProgram,
          usd: targetUsd,
          t22: targetT22Bps,
          targetUsd: Number((p1Total * 0.61).toFixed(2)),
        },
        lowPct: -0.06,
        highPct: 0.04,
      }),
      buildSpec({
        suffix: 'torosol',
        category: 'SOL_ANCHOR',
        m1: {
          mint: targetMint,
          sym: targetSymbol,
          dec: targetDecimals,
          prog: targetTokenProgram,
          usd: targetUsd,
          t22: targetT22Bps,
          targetUsd: Number((p2Total * 0.44).toFixed(2)),
        },
        m2: {
          mint: TOROSOL_MINT_PK,
          sym: 'toroSOL',
          dec: 9,
          prog: TOKEN_2022_PROGRAM,
          usd: toroSolUsd,
          t22: toroSolT22Bps,
          targetUsd: Number((p2Total * 0.56).toFixed(2)),
        },
        lowPct: -0.10,
        highPct: 0.08,
      }),
    ]
    return specs
  }

  // Case 2: Verified Explicit-WL WrapVault -> USD_ANCHOR (ΔUSD=0) or SOL_ANCHOR (ΔSOL=0)
  if (report.assetKind === 'WRAP_VAULT' && params.parentMintMeta) {
    const parent = params.parentMintMeta
    if (rootIsUsdSleeve) {
      const hasSecondAnchor = !parent.mint.equals(USDC_MINT)
      const p1Total = hasSecondAnchor ? Number((budget * 0.5).toFixed(2)) : Number(budget.toFixed(2))
      const specs: AutoAnchorPoolSpec[] = [
        buildSpec({
          suffix: parent.symbol.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'base',
          category: 'USD_ANCHOR',
          m1: {
            mint: parent.mint,
            sym: parent.symbol,
            dec: parent.decimals,
            prog: parent.tokenProgram,
            usd: parent.usdPrice,
            t22: parent.t22Bps,
            targetUsd: Number((p1Total * 0.40).toFixed(2)),
          },
          m2: {
            mint: targetMint,
            sym: targetSymbol,
            dec: targetDecimals,
            prog: targetTokenProgram,
            usd: targetUsd,
            t22: targetT22Bps,
            targetUsd: Number((p1Total * 0.60).toFixed(2)),
          },
          lowPct: -0.06,
          highPct: 0.04,
        }),
      ]
      if (hasSecondAnchor) {
        const p2Total = Number((budget - p1Total).toFixed(2))
        specs.push(
          buildSpec({
            suffix: 'usdc',
            category: 'USD_ANCHOR',
            m1: {
              mint: USDC_MINT,
              sym: 'USDC',
              dec: 6,
              prog: TOKEN_PROGRAM,
              usd: 1.0,
              t22: 0,
              targetUsd: Number((p2Total * 0.40).toFixed(2)),
            },
            m2: {
              mint: targetMint,
              sym: targetSymbol,
              dec: targetDecimals,
              prog: targetTokenProgram,
              usd: targetUsd,
              t22: targetT22Bps,
              targetUsd: Number((p2Total * 0.60).toFixed(2)),
            },
            lowPct: -0.06,
            highPct: 0.04,
          }),
        )
      }
      return specs
    }

    if (rootIsSolSleeve) {
      const p1Total = Number((budget * 0.5).toFixed(2))
      const p2Total = Number((budget - p1Total).toFixed(2))
      return [
        buildSpec({
          suffix: 'sol',
          category: 'SOL_ANCHOR',
          m1: {
            mint: WSOL_MINT,
            sym: 'SOL',
            dec: 9,
            prog: TOKEN_PROGRAM,
            usd: solUsdPrice,
            t22: 0,
            targetUsd: Number((p1Total * 0.39).toFixed(2)),
          },
          m2: {
            mint: targetMint,
            sym: targetSymbol,
            dec: targetDecimals,
            prog: targetTokenProgram,
            usd: targetUsd,
            t22: targetT22Bps,
            targetUsd: Number((p1Total * 0.61).toFixed(2)),
          },
          lowPct: -0.06,
          highPct: 0.04,
        }),
        buildSpec({
          suffix: 'torosol',
          category: 'SOL_ANCHOR',
          m1: {
            mint: targetMint,
            sym: targetSymbol,
            dec: targetDecimals,
            prog: targetTokenProgram,
            usd: targetUsd,
            t22: targetT22Bps,
            targetUsd: Number((p2Total * 0.44).toFixed(2)),
          },
          m2: {
            mint: TOROSOL_MINT_PK,
            sym: 'toroSOL',
            dec: 9,
            prog: TOKEN_2022_PROGRAM,
            usd: toroSolUsd,
            t22: toroSolT22Bps,
            targetUsd: Number((p2Total * 0.56).toFixed(2)),
          },
          lowPct: -0.10,
          highPct: 0.08,
        }),
      ]
    }
  }

  return []
}

// =============================================================================
// Dynamic Non-Flagship Source Rig Trimmer + 12N Ephemeral Jup Unwrap
// =============================================================================

interface DynamicSourceCandidate {
  rigKey: string
  pair: string
  whirlpool: PublicKey
  position: PublicKey
  tickSpacing: number
  quoteMint: PublicKey
  quoteSym: string
  quoteDec: number
  quoteProg: PublicKey
  availQuoteAtoms: bigint
  availUsdEst: number
  approxQuoteUsd: number
}

async function discoverDynamicSourceRigs(params: {
  conn: Connection
  sleeve: 'SOL' | 'USD'
  solUsdPrice: number
  protectedAccounts: Set<string>
  protocolRigsSet: Set<string>
  kingmakerRigsFile: string
  graphBridgeRigsFile: string
}): Promise<DynamicSourceCandidate[]> {
  const rawRigs: any[] = []
  for (const file of [params.graphBridgeRigsFile, params.kingmakerRigsFile]) {
    if (!fs.existsSync(file)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as { rigs?: any[] }
      if (Array.isArray(parsed.rigs)) rawRigs.push(...parsed.rigs)
    } catch {}
  }

  // Dedupe by whirlpool; NEVER include Flagship, protected accounts, or protocol_kingmaker_rigs!
  const seenWp = new Set<string>()
  const eligible: Array<{ r: any; quoteMint: string; quoteSym: string; quoteDec: number; approxUsd: number }> = []
  for (const r of rawRigs) {
    const wp = String(r?.whirlpool || '')
    const pos = String(r?.position || '')
    if (!wp || !pos || seenWp.has(wp)) continue
    if (params.protectedAccounts.has(wp) || params.protectedAccounts.has(pos)) continue
    if (params.protocolRigsSet.has(wp)) continue
    if (String(r.status || 'live').toLowerCase() === 'pruned') continue

    const mA = String(r.tokenMintA || '')
    const mB = String(r.tokenMintB || '')
    if (mA !== TOROSOL_MINT_PK.toBase58() && mB !== TOROSOL_MINT_PK.toBase58()) continue
    const quoteMint = mA === TOROSOL_MINT_PK.toBase58() ? mB : mA
    const wl = EXPLICIT_UNDERLYING_WHITELIST.get(quoteMint)
    if (!wl) continue

    if (params.sleeve === 'SOL') {
      if (wl.category !== 'native' && wl.category !== 'lst') continue
      const approxUsd = wl.category === 'native' ? params.solUsdPrice : params.solUsdPrice * 1.15
      seenWp.add(wp)
      eligible.push({ r, quoteMint, quoteSym: wl.symbol, quoteDec: wl.decimals, approxUsd })
    } else {
      if (wl.category !== 'stable') continue
      seenWp.add(wp)
      eligible.push({ r, quoteMint, quoteSym: wl.symbol, quoteDec: wl.decimals, approxUsd: 1.0 })
    }
  }

  if (eligible.length === 0) return []

  const pks: PublicKey[] = []
  for (const e of eligible) {
    pks.push(new PublicKey(e.r.whirlpool), new PublicKey(e.r.position), new PublicKey(e.quoteMint))
  }
  const accs: Array<import('@solana/web3.js').AccountInfo<Buffer> | null> = []
  for (let i = 0; i < pks.length; i += 99) {
    const chunk = await params.conn.getMultipleAccountsInfo(pks.slice(i, i + 99), 'confirmed')
    accs.push(...chunk)
  }

  const out: DynamicSourceCandidate[] = []
  for (let i = 0; i < eligible.length; i++) {
    const e = eligible[i]!
    const wpAcc = accs[i * 3]
    const posAcc = accs[i * 3 + 1]
    const mintAcc = accs[i * 3 + 2]
    if (!wpAcc || !posAcc || !mintAcc || wpAcc.data.length < 245 || posAcc.data.length < 216) continue
    const wp = parseWhirlpool(Buffer.from(wpAcc.data))
    const pos = parsePosition(Buffer.from(posAcc.data))
    if (pos.liquidity <= 0n) continue
    const { reqA, reqB } = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const quotePk = new PublicKey(e.quoteMint)
    const availQuoteAtoms = wp.tokenMintA.equals(quotePk) ? reqA : reqB
    if (availQuoteAtoms <= 0n) continue
    const availUi = Number(availQuoteAtoms) / 10 ** e.quoteDec
    const availUsdEst = availUi * e.approxUsd
    if (availUsdEst < 3.0) continue // skip tiny source rigs so we never strip thin pools
    out.push({
      rigKey: String(e.r.rigKey || e.r.id || wp.tokenMintA.toBase58().slice(0, 6)),
      pair: String(e.r.pair || `${e.quoteSym} / toroSOL`),
      whirlpool: new PublicKey(e.r.whirlpool),
      position: new PublicKey(e.r.position),
      tickSpacing: Number(e.r.tickSpacing || wp.tickSpacing),
      quoteMint: quotePk,
      quoteSym: e.quoteSym,
      quoteDec: e.quoteDec,
      quoteProg: mintAcc.owner,
      availQuoteAtoms,
      availUsdEst,
      approxQuoteUsd: e.approxUsd,
    })
  }

  // Deepest available quote liquidity first (keeps thinner rigs completely untouched!)
  out.sort((a, b) => b.availUsdEst - a.availUsdEst)
  return out
}

async function trimSourceRig(params: {
  conn: Connection
  cand: DynamicSourceCandidate
  targetQuoteAtoms: bigint
  manager: Keypair
  orcaAuth: Keypair
  canonicalWsolAta: PublicKey
  protectedAccounts: Set<string>
  execute: boolean
  floorSol: number
  dryRunSolCredit: number
  rentTokenAccLam: number
}): Promise<{ trimmedQuoteAtoms: bigint; trimmedToroSolAtoms: bigint; sigs: string[] }> {
  const { conn, cand, manager, orcaAuth, execute, floorSol } = params
  if (params.protectedAccounts.has(cand.whirlpool.toBase58()) || params.protectedAccounts.has(cand.position.toBase58())) {
    throw new Error(`GUARDRAIL BLOCK: refusing to trim protected rig ${cand.rigKey}!`)
  }
  const [wpInfo, posInfo] = await conn.getMultipleAccountsInfo([cand.whirlpool, cand.position], 'confirmed')
  if (!wpInfo || !posInfo) return { trimmedQuoteAtoms: 0n, trimmedToroSolAtoms: 0n, sigs: [] }
  const wp = parseWhirlpool(Buffer.from(wpInfo.data))
  const pos = parsePosition(Buffer.from(posInfo.data))
  if (pos.liquidity <= 0n) return { trimmedQuoteAtoms: 0n, trimmedToroSolAtoms: 0n, sigs: [] }

  const { reqA, reqB } = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
  const quoteIsA = wp.tokenMintA.equals(cand.quoteMint)
  const availQuote = quoteIsA ? reqA : reqB
  if (availQuote <= 0n) return { trimmedQuoteAtoms: 0n, trimmedToroSolAtoms: 0n, sigs: [] }

  const maxAllowedFrac = Math.min(MAX_SOURCE_TRIM_FRAC, 1 - MIN_SOURCE_RIG_REMAIN_FRAC)
  const rawFrac = Math.min(maxAllowedFrac, Number(params.targetQuoteAtoms) / Number(availQuote))
  if (rawFrac <= 0.02) return { trimmedQuoteAtoms: 0n, trimmedToroSolAtoms: 0n, sigs: [] }
  const liqDelta = (pos.liquidity * BigInt(Math.floor(rawFrac * 10_000))) / 10_000n
  if (liqDelta <= 0n || liqDelta >= pos.liquidity) {
    throw new Error(`GUARDRAIL BLOCK [${cand.rigKey}]: illegal liqDelta=${liqDelta} vs L=${pos.liquidity}`)
  }

  const expectedOut = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, liqDelta)
  const estQuoteOut = quoteIsA ? expectedOut.reqA : expectedOut.reqB
  const estToroOut = quoteIsA ? expectedOut.reqB : expectedOut.reqA

  const progA = wp.tokenMintA.equals(TOROSOL_MINT_PK) ? TOKEN_2022_PROGRAM : cand.quoteProg
  const progB = wp.tokenMintB.equals(TOROSOL_MINT_PK) ? TOKEN_2022_PROGRAM : cand.quoteProg
  const isWsolA = wp.tokenMintA.equals(WSOL_MINT)
  const isWsolB = wp.tokenMintB.equals(WSOL_MINT)

  const posTokenAcc = deriveAta(manager.publicKey, pos.positionMint, TOKEN_2022_PROGRAM)
  const taLow = deriveTickArrayPda(cand.whirlpool, getStartTickIndex(pos.tickLowerIndex, cand.tickSpacing))
  const taHigh = deriveTickArrayPda(cand.whirlpool, getStartTickIndex(pos.tickUpperIndex, cand.tickSpacing))

  const ixs: TransactionInstruction[] = []
  const extraSigners: Signer[] = [manager]
  let ephemWsol: Keypair | null = null
  let userTokA = deriveAta(manager.publicKey, wp.tokenMintA, progA)
  let userTokB = deriveAta(manager.publicKey, wp.tokenMintB, progB)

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
      whirlpool: cand.whirlpool,
      positionAuthority: manager.publicKey,
      position: cand.position,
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

  if (estToroOut > 0n) {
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
    // Unwrap WSOL straight into 12N staging vault (0 SOL parked on 331n!)
    ixs.push(createCloseAccountInstruction(ephemWsol.publicKey, orcaAuth.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
  }

  const res = await simulateAndMaybeSendV0({
    conn,
    ixs,
    payer: orcaAuth,
    extraSigners,
    cuLimit: 240_000,
    label: `trim:${cand.rigKey}(${(rawFrac * 100).toFixed(1)}%,keep=${((1 - rawFrac) * 100).toFixed(1)}%)`,
    execute,
    floorSol,
    dryRunSolCredit: params.dryRunSolCredit,
    managerPk: manager.publicKey,
    orcaAuthPk: orcaAuth.publicKey,
    canonicalWsolAta: params.canonicalWsolAta,
    protectedAccounts: params.protectedAccounts,
  })
  return {
    trimmedQuoteAtoms: estQuoteOut,
    trimmedToroSolAtoms: estToroOut,
    sigs: res.sig ? [res.sig] : [],
  }
}

async function swapViaJupToStaging(params: {
  conn: Connection
  inputMint: PublicKey
  outputMint: PublicKey
  amountIn: bigint
  label: string
  manager: Keypair
  orcaAuth: Keypair
  canonicalWsolAta: PublicKey
  protectedAccounts: Set<string>
  execute: boolean
  floorSol: number
  dryRunSolCredit: number
  rentTokenAccLam: number
}): Promise<{ estOutAtoms: bigint; sig: string | null }> {
  const { conn, inputMint, outputMint, amountIn, label, manager, orcaAuth, execute, floorSol } = params
  const outIsWsol = outputMint.equals(WSOL_MINT)

  for (const maxAcc of [44, 32, 24]) {
    try {
      const quote = await fetchJupQuote(inputMint.toBase58(), outputMint.toBase58(), amountIn, 50, maxAcc)
      const estOut = BigInt(quote.outAmount ?? '0')
      if (estOut <= 0n) throw new Error('zero outAmount')
      const impactPct = Number(quote.priceImpactPct ?? 0)
      if (Math.abs(impactPct) > 0.015) {
        throw new Error(`excessive Jupiter price impact ${(impactPct * 100).toFixed(2)}% > 1.5%`)
      }

      if (!execute) {
        log(
          `[auto-seed DRY-RUN JUP QUOTE] ${label}: in=${amountIn} -> out=${estOut} (impact=${(impactPct * 100).toFixed(3)}%)`,
        )
        return { estOutAtoms: estOut, sig: null }
      }

      const ixs: TransactionInstruction[] = []
      const extraSigners: Signer[] = [manager]
      let ephemOut: Keypair | null = null
      let destAta: PublicKey | undefined

      if (outIsWsol) {
        ephemOut = Keypair.generate()
        extraSigners.push(ephemOut)
        destAta = ephemOut.publicKey
        ixs.push(
          SystemProgram.createAccount({
            fromPubkey: orcaAuth.publicKey,
            newAccountPubkey: ephemOut.publicKey,
            lamports: params.rentTokenAccLam,
            space: SPL_TOKEN_ACCOUNT_SIZE,
            programId: TOKEN_PROGRAM,
          }),
          createInitializeAccountInstruction(ephemOut.publicKey, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM),
        )
      } else {
        const dst = deriveAta(manager.publicKey, outputMint, TOKEN_PROGRAM)
        destAta = dst
        ixs.push(
          createAssociatedTokenAccountIdempotentInstruction(orcaAuth.publicKey, dst, manager.publicKey, outputMint, TOKEN_PROGRAM),
        )
      }

      const sw = await fetchJupSwapIxs({
        quoteResponse: quote,
        userPublicKey: manager.publicKey,
        destinationTokenAccount: destAta,
      })
      // #916 Fix #2: Strip ONLY ATokenGP CreateIdempotent setup ixs targeting canonicalWsolAta;
      // NEVER filter swapInstruction so assertNoCanonicalWsolTouch remains strictly fail-closed!
      const filteredJup = sw.ixs.filter(
        (ix) =>
          !(
            ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) &&
            ix.keys.some((k) => k.pubkey.equals(params.canonicalWsolAta))
          ),
      )
      ixs.push(...filteredJup)

      if (ephemOut) {
        // Unwrap swapped SOL directly into 12N staging vault!
        ixs.push(createCloseAccountInstruction(ephemOut.publicKey, orcaAuth.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
      }

      const luts = await resolveLuts(conn, sw.lookupTableAddresses)
      const res = await simulateAndMaybeSendV0({
        conn,
        ixs,
        payer: orcaAuth,
        extraSigners,
        luts,
        cuLimit: 420_000,
        label: `jup:${label}(maxAcc=${maxAcc},impact=${(impactPct * 100).toFixed(3)}%)`,
        execute: true,
        floorSol,
        dryRunSolCredit: 0,
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsolAta: params.canonicalWsolAta,
        protectedAccounts: params.protectedAccounts,
      })
      return { estOutAtoms: estOut, sig: res.sig }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (maxAcc === 24) throw new Error(`Jupiter swap ${label} failed: ${msg}`)
      log(`[auto-seed jup-retry] ${label} maxAcc=${maxAcc} failed (${msg.slice(0, 100)}), retrying smaller...`)
    }
  }
  throw new Error(`Jupiter swap ${label} exhausted retries`)
}

// =============================================================================
// Atomic Checkpointing Helpers (protocol_kingmaker_rigs + graph_bridge + ledger)
// =============================================================================

function persistPoolCheckpoint(params: {
  rigRecord: any
  targetMint: string
  targetSymbol: string
  assetKind: string
  rootSymbol: string
  protocolRigsFile: string
  graphBridgeRigsFile: string
  ledgerFile: string
  globalCapUsd: number
}) {
  // 1. Append to state/protocol_kingmaker_rigs.json
  const protoFile = fs.existsSync(params.protocolRigsFile)
    ? (JSON.parse(fs.readFileSync(params.protocolRigsFile, 'utf-8')) as { rigs?: any[]; [k: string]: any })
    : {
        schemaVersion: '1.0.0',
        programId: TORO_PROTOCOL_PROGRAM_ID.toBase58(),
        config: KINGMAKER_CONFIG.toBase58(),
        rigs: [],
      }
  const existingRigs = Array.isArray(protoFile.rigs) ? protoFile.rigs : []
  if (!existingRigs.some((r: any) => String(r.whirlpool) === params.rigRecord.whirlpool)) {
    existingRigs.push(params.rigRecord)
    writeJsonAtomic(params.protocolRigsFile, {
      ...protoFile,
      schemaVersion: '1.0.0',
      updatedAtUtc: new Date().toISOString(),
      programId: TORO_PROTOCOL_PROGRAM_ID.toBase58(),
      config: KINGMAKER_CONFIG.toBase58(),
      rigs: existingRigs,
    })
  }

  // 2. Hot-append any toroSOL pair to state/graph_bridge_rigs.json so Keeper v2.73 auto-sweeps!
  const hasToroSol =
    params.rigRecord.tokenMintA === TOROSOL_MINT_PK.toBase58() ||
    params.rigRecord.tokenMintB === TOROSOL_MINT_PK.toBase58()
  if (hasToroSol) {
    const gbFile = fs.existsSync(params.graphBridgeRigsFile)
      ? (JSON.parse(fs.readFileSync(params.graphBridgeRigsFile, 'utf-8')) as { rigs?: any[]; [k: string]: any })
      : { rigs: [] }
    const gbRigs = Array.isArray(gbFile.rigs) ? gbFile.rigs : []
    if (!gbRigs.some((r: any) => String(r.whirlpool) === params.rigRecord.whirlpool)) {
      gbRigs.push(params.rigRecord)
      writeJsonAtomic(params.graphBridgeRigsFile, {
        ...gbFile,
        updatedAtUtc: new Date().toISOString(),
        rigs: gbRigs,
      })
    }
  }

  // 3. Record spend in state/auto_kingmaker_ledger.json (cumulative $100 cap enforcement!)
  const ledger = loadAutoKingmakerLedger(params.ledgerFile, params.globalCapUsd)
  const entry = ledger.launches[params.targetMint] ?? {
    mint: params.targetMint,
    symbol: params.targetSymbol,
    assetKind: params.assetKind,
    rootSymbol: params.rootSymbol,
    deployedUsd: 0,
    pools: [],
    updatedAtUtc: new Date().toISOString(),
  }
  if (!entry.pools.some((p) => p.whirlpool === params.rigRecord.whirlpool)) {
    const usdEst = Number(params.rigRecord.depositedUsdEst) || 0
    entry.pools.push({
      whirlpool: params.rigRecord.whirlpool,
      pair: params.rigRecord.pair,
      position: params.rigRecord.position,
      depositedUsdEst: usdEst,
      txSigs: params.rigRecord.txSigs ?? [],
      deployedAtUtc: params.rigRecord.deployedAtUtc,
    })
    entry.deployedUsd = Number((entry.deployedUsd + usdEst).toFixed(2))
    entry.updatedAtUtc = new Date().toISOString()
    ledger.launches[params.targetMint] = entry
    ledger.totalDeployedUsd = Number(
      Object.values(ledger.launches)
        .reduce((acc, e) => acc + (Number(e.deployedUsd) || 0), 0)
        .toFixed(2),
    )
    ledger.updatedAtUtc = new Date().toISOString()
    writeJsonAtomic(params.ledgerFile, ledger)
  }
}

// =============================================================================
// Main Entrypoint: autoKingmakeNewLaunches
// =============================================================================

/**
 * Fail-closed live Token-2022 transfer-fee reader for auto-seeding & ManagedPair bootstrap (#975).
 * NEVER silently falls back to hardcoded 200bp on transient RPC errors, which would under-gross
 * T22 transfer fees once Epoch 1103 rolls toroSOL -> 300bp or dynamic fee levers adjust.
 */
export async function requireLiveMintTransferFeeBps(
  conn: Connection,
  mint: PublicKey,
  label?: string,
  fetcher: typeof fetchMintTransferFeeBps = fetchMintTransferFeeBps,
): Promise<{ bps: number; withheldInMint: bigint; supply: bigint }> {
  try {
    const res = await fetcher(conn, mint)
    if (typeof res?.bps !== 'number' || !Number.isFinite(res.bps) || res.bps < 0 || res.bps > 10_000) {
      throw new Error(`Invalid live transferFeeBps=${String(res?.bps)}`)
    }
    return res
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err)
    throw new Error(
      `Fail-closed T22 fee fetch for ${label ?? mint.toBase58()} (refusing 200bp fallback): ${msg}`,
    )
  }
}

export async function autoKingmakeNewLaunches(opts: AutoKingmakerOptions): Promise<AutoKingmakerRunSummary> {
  const { conn, manager, orcaAuth, execute, solUsdPrice } = opts
  const rawPerLaunch = opts.perLaunchBudgetUsd ?? DEFAULT_PER_LAUNCH_BUDGET_USD
  const rawGlobalCap = opts.globalCapUsd ?? DEFAULT_GLOBAL_CAP_USD
  const rawFloorSol = opts.floorSol ?? HARD_MIN_FLOOR_SOL
  if (!Number.isFinite(solUsdPrice) || solUsdPrice <= 1) {
    throw new Error(`INVALID solUsdPrice=${solUsdPrice}`)
  }
  if (!Number.isFinite(rawPerLaunch) || rawPerLaunch < MIN_PER_LAUNCH_BUDGET_USD || rawPerLaunch > MAX_PER_LAUNCH_BUDGET_USD) {
    throw new Error(
      `INVALID perLaunchBudgetUsd=${rawPerLaunch} (must be finite in [${MIN_PER_LAUNCH_BUDGET_USD}, ${MAX_PER_LAUNCH_BUDGET_USD}])`,
    )
  }
  if (!Number.isFinite(rawGlobalCap) || rawGlobalCap < 0 || rawGlobalCap > 1000) {
    throw new Error(`INVALID globalCapUsd=${rawGlobalCap} (must be finite in [0, 1000])`)
  }
  if (!Number.isFinite(rawFloorSol) || rawFloorSol < HARD_MIN_FLOOR_SOL) {
    throw new Error(`INVALID floorSol=${rawFloorSol} (must be finite >= ${HARD_MIN_FLOOR_SOL})`)
  }
  const perLaunchBudgetUsd = rawPerLaunch
  const globalCapUsd = rawGlobalCap
  const floorSol = rawFloorSol
  const protocolRigsFile = opts.protocolRigsFile ?? PROTOCOL_KINGMAKER_RIGS_FILE
  const graphBridgeRigsFile = opts.graphBridgeRigsFile ?? GRAPH_BRIDGE_RIGS_FILE
  const kingmakerRigsFile = opts.kingmakerRigsFile ?? KINGMAKER_RIGS_FILE
  const ledgerFile = opts.ledgerFile ?? AUTO_KINGMAKER_LEDGER_FILE
  const maxLaunches = opts.maxLaunchesPerRun ?? 10

  const canonicalWsolAta = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)
  const protectedAccounts = buildProtectedAccountSet()
  const dep = loadDeployment()
  if (!dep?.stakePool) {
    throw new Error('Missing deployment.json stakePool — cannot resolve toroSOL StakePool!')
  }
  const toroSpPk = new PublicKey(dep.stakePool)

  // Fetch live toroSOL StakePool NAV + T22 fee + rent exemption
  const [toroSpInfo, toroFee, rentTokenAccLam] = await Promise.all([
    conn.getAccountInfo(toroSpPk, 'confirmed'),
    fetchMintTransferFeeBps(conn, TOROSOL_MINT_PK),
    conn.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE, 'confirmed'),
  ])
  if (!toroSpInfo) throw new Error(`toroSOL StakePool ${toroSpPk.toBase58()} not found`)
  const toroSp = parseStakePoolData(Buffer.from(toroSpInfo.data))
  const toroSolNavSol = Number(toroSp.totalLamports) / Math.max(1, Number(toroSp.poolTokenSupply))

  // Discover ALL live toroWtvp... launches dynamically (ZERO static launch table!)
  const snap = opts.protocolSnapshot ?? (await discoverProtocolSnapshot(conn))
  const discoveredMints = opts.onlyMint
    ? [opts.onlyMint]
    : [...new Set([...snap.launchedLstByMint.keys(), ...snap.wrapVaultByWrappedMint.keys()])]

  // Load existing protocol_kingmaker_rigs.json so already-seeded pools are skipped cleanly
  const existingProtoRigs: any[] = fs.existsSync(protocolRigsFile)
    ? JSON.parse(fs.readFileSync(protocolRigsFile, 'utf-8')).rigs ?? []
    : []
  const existingProtoPools = new Set<string>(existingProtoRigs.map((r: any) => String(r.whirlpool)))

  const ledger = loadAutoKingmakerLedger(ledgerFile, globalCapUsd)
  const results: AutoKingmakerLaunchResult[] = []
  let seededLaunchesThisRun = 0
  let seededPoolsCount = 0
  let totalDeployedUsdThisRun = 0
  const feeTierPda = deriveFeeTierPda(KINGMAKER_CONFIG, KINGMAKER_TS)

  for (const mintStr of discoveredMints) {
    if (seededLaunchesThisRun >= maxLaunches) break
    let targetMintPk: PublicKey
    try {
      targetMintPk = new PublicKey(mintStr)
    } catch {
      continue
    }

    // Step 1: Mandatory FAIL-CLOSED Explicit-Whitelist Safety Gate (#842/#902)
    const report =
      opts.safetyCache?.get(mintStr) ??
      (await checkUnderlyingSafety(conn, targetMintPk, {
        protocolSnapshot: snap,
        solUsdPrice: solUsdPrice > 1 ? solUsdPrice : undefined,
      }))

    if (!report.safe || !report.whitelisted || !report.allowedForCapitalSeeding || !report.oracleTrusted) {
      results.push({
        mint: mintStr,
        symbol: mintStr.slice(0, 6),
        status: 'rejected_safety',
        reason: report.reasons.join(', ') || 'NON_WHITELISTED_OR_UNSAFE',
        safetyTier: report.tier,
        plannedUsd: 0,
        deployedUsd: 0,
        pools: [],
        sourcingSigs: [],
      })
      continue
    }

    // Step 2: Decode live on-chain mint decimals, T22 transfer fee (FAIL-CLOSED — never fallback to 200bp!), and TokenMetadata symbol
    let mintAcc: Awaited<ReturnType<Connection['getAccountInfo']>>
    let targetFee: { bps: number; withheldInMint: bigint; supply: bigint }
    try {
      ;[mintAcc, targetFee] = await Promise.all([
        conn.getAccountInfo(targetMintPk, 'confirmed'),
        requireLiveMintTransferFeeBps(conn, targetMintPk, `target:${mintStr.slice(0, 8)}`),
      ])
    } catch (err) {
      results.push({
        mint: mintStr,
        symbol: mintStr.slice(0, 6),
        status: 'error',
        reason: (err as Error)?.message ?? String(err),
        safetyTier: report.tier,
        plannedUsd: 0,
        deployedUsd: 0,
        pools: [],
        sourcingSigs: [],
      })
      continue
    }
    if (!mintAcc) continue
    const decodedMint = decodeOnChainMintSymbolAndDecimals(Buffer.from(mintAcc.data), mintAcc.owner)
    const targetSymbol =
      decodedMint.symbol ||
      (report.assetKind === 'LAUNCHED_LST'
        ? `toroLST-${mintStr.slice(0, 4)}`
        : report.rootSymbol
          ? `toro${report.wrapChain.length > 1 ? report.wrapChain.length : ''}${report.rootSymbol}`
          : `toroWrap-${mintStr.slice(0, 4)}`)

    // If WrapVault, decode direct parent underlying metadata dynamically too (fail-closed for Token-2022 parents!)
    let parentMintMeta:
      | { mint: PublicKey; symbol: string; decimals: number; tokenProgram: PublicKey; t22Bps: number; usdPrice: number }
      | undefined
    const directVault = snap.wrapVaultByWrappedMint.get(mintStr)
    if (directVault) {
      const parentPk = directVault.unwrappedMint
      const parentAcc = await conn.getAccountInfo(parentPk, 'confirmed')
      if (parentAcc) {
        let parentFeeBps = 0
        if (parentAcc.owner.equals(TOKEN_2022_PROGRAM)) {
          try {
            const pFee = await requireLiveMintTransferFeeBps(conn, parentPk, `parent:${parentPk.toBase58().slice(0, 8)}`)
            parentFeeBps = pFee.bps
          } catch (err) {
            results.push({
              mint: mintStr,
              symbol: targetSymbol,
              status: 'error',
              reason: (err as Error)?.message ?? String(err),
              safetyTier: report.tier,
              plannedUsd: 0,
              deployedUsd: 0,
              pools: [],
              sourcingSigs: [],
            })
            continue
          }
        }
        const pDec = decodeOnChainMintSymbolAndDecimals(Buffer.from(parentAcc.data), parentAcc.owner)
        const wlP = EXPLICIT_UNDERLYING_WHITELIST.get(parentPk.toBase58())
        const parentSym = pDec.symbol || wlP?.symbol || parentPk.toBase58().slice(0, 6)
        const parentUsd =
          parentPk.equals(WSOL_MINT)
            ? solUsdPrice
            : wlP?.category === 'stable' || wlP?.category === 'regulated_t22_stable'
              ? 1.0
              : (report.fairValueUsd ?? 0) / Math.max(1e-9, report.wrapChain[0]?.layerNav ?? 1)
        parentMintMeta = {
          mint: parentPk,
          symbol: parentSym,
          decimals: pDec.decimals,
          tokenProgram: parentAcc.owner,
          t22Bps: parentFeeBps,
          usdPrice: parentUsd,
        }
      }
    }

    // Step 3: Plan missing anchor pools dynamically
    const allPlanned = planAnchorPoolsForLaunch({
      targetMint: targetMintPk,
      targetSymbol,
      targetDecimals: decodedMint.decimals,
      targetTokenProgram: mintAcc.owner,
      targetT22Bps: targetFee.bps,
      report,
      solUsdPrice,
      toroSolNavSol,
      toroSolT22Bps: toroFee.bps,
      budgetUsd: perLaunchBudgetUsd,
      parentMintMeta,
    })

    const missingPools = allPlanned.filter((p) => !existingProtoPools.has(p.whirlpool.toBase58()))
    if (missingPools.length === 0) {
      results.push({
        mint: mintStr,
        symbol: targetSymbol,
        status: 'already_seeded',
        safetyTier: report.tier,
        plannedUsd: 0,
        deployedUsd: 0,
        pools: [],
        sourcingSigs: [],
      })
      continue
    }

    const plannedUsd = Number(
      missingPools.reduce((acc, p) => acc + p.targetUsdA + p.targetUsdB, 0).toFixed(2),
    )

    // Step 4: Enforce $100 global cap + $15–$20 per-launch cap
    const capCheck = checkBudgetCap({
      ledgerTotalDeployedUsd: ledger.totalDeployedUsd + totalDeployedUsdThisRun,
      plannedUsd,
      globalCapUsd,
      perLaunchBudgetUsd,
    })
    if (!capCheck.ok) {
      results.push({
        mint: mintStr,
        symbol: targetSymbol,
        status: 'skipped_global_cap',
        reason: capCheck.reason,
        safetyTier: report.tier,
        plannedUsd,
        deployedUsd: 0,
        pools: [],
        sourcingSigs: [],
      })
      continue
    }

    // Step 5: Execute Zero-Delta Sourcing + Minting + Pool Init + Position Seed
    log(
      `[auto-seed] ${execute ? 'LIVE' : 'DRY-RUN'} seeding ${targetSymbol} (${mintStr.slice(0, 8)}, ${report.assetKind}, root=${report.rootSymbol}, NAV=$${(report.fairValueUsd ?? 0).toFixed(4)}): ` +
        `${missingPools.length} pools ($${plannedUsd.toFixed(2)} DN) [${missingPools.map((p) => p.pair).join(', ')}]`,
    )

    const launchRes: AutoKingmakerLaunchResult = {
      mint: mintStr,
      symbol: targetSymbol,
      status: execute ? 'seeded' : 'dry_run_ok',
      safetyTier: report.tier,
      plannedUsd,
      deployedUsd: 0,
      pools: [],
      sourcingSigs: [],
    }

    try {
      const isSolSleeve = missingPools.every((p) => p.category === 'SOL_ANCHOR')
      const allowedStakePools = new Set<string>([toroSpPk.toBase58()])
      if (report.stakePool) allowedStakePools.add(report.stakePool)
      if (toroSp.reserveStake) allowedStakePools.add(toroSp.reserveStake.toBase58())

      const ata331Target = deriveAta(manager.publicKey, targetMintPk, mintAcc.owner)
      const ata331ToroSol = deriveAta(manager.publicKey, TOROSOL_MINT_PK, TOKEN_2022_PROGRAM)
      const ata331Usdc = deriveAta(manager.publicKey, USDC_MINT, TOKEN_PROGRAM)

      let dryRunSolCredit = 0

      if (isSolSleeve) {
        // Compute exact gross token needs across the missing SOL_ANCHOR pools
        let needWsolLam = 0n
        let needTargetAtoms = 0n
        let needToroSolAtoms = 0n
        for (const p of missingPools) {
          const addSide = (mint: PublicKey, usd: number, px: number, dec: number, t22: number) => {
            const net = BigInt(Math.ceil((usd / px) * 10 ** dec))
            const gross = grossUpT22(net, t22, 60)
            if (mint.equals(WSOL_MINT)) needWsolLam += gross
            else if (mint.equals(targetMintPk)) needTargetAtoms += gross
            else if (mint.equals(TOROSOL_MINT_PK)) needToroSolAtoms += gross
          }
          addSide(p.mintA, p.targetUsdA, p.pxUsdA, p.decA, p.t22BpsA)
          addSide(p.mintB, p.targetUsdB, p.pxUsdB, p.decB, p.t22BpsB)
        }

        const [cur331Target, cur331ToroSol, cur12NLam] = await Promise.all([
          readTokenBalance(conn, ata331Target),
          readTokenBalance(conn, ata331ToroSol),
          conn.getBalance(orcaAuth.publicKey, 'confirmed'),
        ])
        const spendableToroSol =
          cur331ToroSol > TORO_KEEP_CUSHION_ATOMS ? cur331ToroSol - TORO_KEEP_CUSHION_ATOMS : 0n
        const shortTarget = needTargetAtoms > cur331Target ? needTargetAtoms - cur331Target : 0n
        const shortToroSolInitial = needToroSolAtoms > spendableToroSol ? needToroSolAtoms - spendableToroSol : 0n

        const targetNavSol = (report.fairValueUsd ?? solUsdPrice) / solUsdPrice
        const solForTargetMint = BigInt(Math.ceil(Number(shortTarget) * targetNavSol * 1.006))
        const solForToroSolMintInitial = BigInt(Math.ceil(Number(shortToroSolInitial) * toroSolNavSol * 1.006))
        const mpExists = Boolean(await conn.getAccountInfo(deriveManagedPairPda(targetMintPk), 'confirmed'))
        const mpRentReserveLam = mpExists ? 0n : 24_000_000n // reserve 0.024 SOL headroom for 0-custody ManagedPair bootstrap!
        const rentAndBufferLam = BigInt(missingPools.length * 22_000_000 + 18_000_000) + mpRentReserveLam
        const totalSolNeededLam = needWsolLam + solForTargetMint + solForToroSolMintInitial + rentAndBufferLam
        const free12NLam =
          BigInt(cur12NLam) > BigInt(Math.ceil(HARD_MIN_FLOOR_SOL * 1e9))
            ? BigInt(cur12NLam) - BigInt(Math.ceil(HARD_MIN_FLOOR_SOL * 1e9))
            : 0n
        let shortSolLam = totalSolNeededLam > free12NLam ? totalSolNeededLam - free12NLam : 0n

        log(
          `[auto-seed sol-sleeve] needSOL=${(Number(totalSolNeededLam) / 1e9).toFixed(4)} ` +
            `(wsol=${(Number(needWsolLam) / 1e9).toFixed(4)}, mint${targetSymbol}=${(Number(solForTargetMint) / 1e9).toFixed(4)}, ` +
            `mintToroSOL=${(Number(solForToroSolMintInitial) / 1e9).toFixed(4)}, rentBuf=${(Number(rentAndBufferLam) / 1e9).toFixed(3)}) | ` +
            `free12N=${(Number(free12NLam) / 1e9).toFixed(4)} | short=${(Number(shortSolLam) / 1e9).toFixed(4)} SOL`,
        )

        let extraToroSolReleased = 0n
        let remainingToroSolCreditLam = solForToroSolMintInitial
        if (shortSolLam > 10_000_000n) {
          const sources = await discoverDynamicSourceRigs({
            conn,
            sleeve: 'SOL',
            solUsdPrice,
            protectedAccounts,
            protocolRigsSet: existingProtoPools,
            kingmakerRigsFile,
            graphBridgeRigsFile,
          })
          for (const cand of sources) {
            if (shortSolLam <= 10_000_000n) break
            const approxSolPerQuote = cand.approxQuoteUsd / solUsdPrice
            const desiredQuote = BigInt(Math.ceil((Number(shortSolLam) / 1e9 / approxSolPerQuote) * 10 ** cand.quoteDec))
            const quoteAta = cand.quoteMint.equals(WSOL_MINT)
              ? null
              : deriveAta(manager.publicKey, cand.quoteMint, cand.quoteProg)
            const preQuoteBal = execute && quoteAta ? await readTokenBalance(conn, quoteAta) : 0n
            const tRes = await trimSourceRig({
              conn,
              cand,
              targetQuoteAtoms: desiredQuote,
              manager,
              orcaAuth,
              canonicalWsolAta,
              protectedAccounts,
              execute,
              floorSol,
              dryRunSolCredit,
              rentTokenAccLam,
            })
            launchRes.sourcingSigs.push(...tRes.sigs)
            extraToroSolReleased += tRes.trimmedToroSolAtoms
            // Any released toroSOL reduces how much toroSOL we need to mint from SOL (clamped to initial need!)
            if (tRes.trimmedToroSolAtoms > 0n && remainingToroSolCreditLam > 0n) {
              const rawSaved = BigInt(Math.floor(Number(tRes.trimmedToroSolAtoms) * toroSolNavSol * 0.96))
              const savedSolLam = rawSaved < remainingToroSolCreditLam ? rawSaved : remainingToroSolCreditLam
              remainingToroSolCreditLam -= savedSolLam
              shortSolLam = shortSolLam > savedSolLam ? shortSolLam - savedSolLam : 0n
            }

            if (cand.quoteMint.equals(WSOL_MINT)) {
              shortSolLam = shortSolLam > tRes.trimmedQuoteAtoms ? shortSolLam - tRes.trimmedQuoteAtoms : 0n
              if (!execute) dryRunSolCredit += Number(tRes.trimmedQuoteAtoms) / 1e9
            } else if (quoteAta) {
              // #916 Fix #3: Swap ONLY the trimmed delta (post - pre) so unrelated 331n balances are NEVER swept!
              const postQuoteBal = execute ? await readTokenBalance(conn, quoteAta) : tRes.trimmedQuoteAtoms
              const amtToSwap = execute
                ? postQuoteBal > preQuoteBal
                  ? postQuoteBal - preQuoteBal
                  : 0n
                : tRes.trimmedQuoteAtoms
              if (amtToSwap > 1_000_000n) {
                const sw = await swapViaJupToStaging({
                  conn,
                  inputMint: cand.quoteMint,
                  outputMint: WSOL_MINT,
                  amountIn: amtToSwap,
                  label: `${cand.quoteSym}->SOL(12N)`,
                  manager,
                  orcaAuth,
                  canonicalWsolAta,
                  protectedAccounts,
                  execute,
                  floorSol,
                  dryRunSolCredit,
                  rentTokenAccLam,
                })
                if (sw.sig) launchRes.sourcingSigs.push(sw.sig)
                shortSolLam = shortSolLam > sw.estOutAtoms ? shortSolLam - sw.estOutAtoms : 0n
                if (!execute) dryRunSolCredit += Number(sw.estOutAtoms) / 1e9
              }
            }
          }
        }

        if (shortSolLam > 35_000_000n) {
          launchRes.status = 'skipped_insufficient_sourcing'
          launchRes.reason = `Remaining SOL shortfall ${(Number(shortSolLam) / 1e9).toFixed(4)} SOL after non-Flagship trims`
          results.push(launchRes)
          continue
        }

        // 0bp StakePool::DepositSol -> target LaunchedLst (12N funds, 331n receives!)
        if (report.assetKind === 'LAUNCHED_LST' && report.stakePool && report.stakePoolProgram && solForTargetMint > 2_000_000n) {
          const spPk = new PublicKey(report.stakePool)
          const spProg = new PublicKey(report.stakePoolProgram)
          const spAcc = await conn.getAccountInfo(spPk, 'confirmed')
          if (!spAcc) throw new Error(`Target StakePool ${report.stakePool} missing on-chain`)
          const sp = parseStakePoolData(Buffer.from(spAcc.data))
          allowedStakePools.add(sp.reserveStake.toBase58())

          const live12NLam = await conn.getBalance(orcaAuth.publicKey, 'confirmed')
          const avail12NLam = BigInt(live12NLam) - BigInt(Math.ceil((HARD_MIN_FLOOR_SOL + 0.03) * 1e9))
          const mintLam = execute ? (solForTargetMint < avail12NLam ? solForTargetMint : avail12NLam) : solForTargetMint

          if (mintLam > 2_000_000n && (execute || BigInt(live12NLam) + BigInt(Math.floor(dryRunSolCredit * 1e9)) > mintLam + BigInt(Math.ceil(HARD_MIN_FLOOR_SOL * 1e9)))) {
            const refreshIxs = await buildStakePoolEpochRefreshIxs({
              conn,
              stakePoolProgram: spProg,
              stakePool: spPk,
              sp,
              poolMint: targetMintPk,
              poolTokenProgram: mintAcc.owner,
            })
            const depIxs = [
              ...refreshIxs,
              createAssociatedTokenAccountIdempotentInstruction(
                orcaAuth.publicKey,
                ata331Target,
                manager.publicKey,
                targetMintPk,
                mintAcc.owner,
              ),
              ixDepositSolDynamic({
                stakePoolProgram: spProg,
                stakePool: spPk,
                reserveStake: sp.reserveStake,
                funder: orcaAuth.publicKey,
                destinationTokenAccount: ata331Target,
                managerFeeAccount: sp.managerFeeAccount,
                referrerTokenAccount: ata331Target,
                poolMint: targetMintPk,
                poolTokenProgram: mintAcc.owner,
                lamports: mintLam,
              }),
            ]
            if (execute || BigInt(live12NLam) > mintLam + BigInt(Math.ceil(HARD_MIN_FLOOR_SOL * 1e9))) {
              const r = await simulateAndMaybeSendV0({
                conn,
                ixs: depIxs,
                payer: orcaAuth,
                extraSigners: [],
                cuLimit: 220_000,
                label: `depositSol(12N)->${targetSymbol}(${(Number(mintLam) / 1e9).toFixed(4)} SOL)`,
                execute,
                floorSol,
                dryRunSolCredit,
                managerPk: manager.publicKey,
                orcaAuthPk: orcaAuth.publicKey,
                canonicalWsolAta,
                protectedAccounts,
                allowedStakePools,
              })
              if (r.sig) launchRes.sourcingSigs.push(r.sig)
            } else {
              log(
                `[auto-seed DRY-RUN PLAN] depositSol(12N)->${targetSymbol} (${(Number(mintLam) / 1e9).toFixed(4)} SOL) — runs after live LST->SOL(12N) staging`,
              )
              dryRunSolCredit = Math.max(0, dryRunSolCredit - Number(mintLam) / 1e9)
            }
          }
        }

        // 0bp StakePool::DepositSol -> toroSOL if still short after trims
        const live331ToroSol = execute ? await readTokenBalance(conn, ata331ToroSol) : cur331ToroSol + extraToroSolReleased
        const liveSpendableToro =
          live331ToroSol > TORO_KEEP_CUSHION_ATOMS ? live331ToroSol - TORO_KEEP_CUSHION_ATOMS : 0n
        const stillShortToro = needToroSolAtoms > liveSpendableToro ? needToroSolAtoms - liveSpendableToro : 0n
        const solForToroMint = BigInt(Math.ceil(Number(stillShortToro) * toroSolNavSol * 1.006))

        if (solForToroMint > 2_000_000n) {
          const live12NLam = await conn.getBalance(orcaAuth.publicKey, 'confirmed')
          const avail12NLam = BigInt(live12NLam) - BigInt(Math.ceil((HARD_MIN_FLOOR_SOL + 0.03) * 1e9))
          const mintLam = execute ? (solForToroMint < avail12NLam ? solForToroMint : avail12NLam) : solForToroMint
          if (mintLam > 2_000_000n) {
            const toroIxs = [
              createAssociatedTokenAccountIdempotentInstruction(
                orcaAuth.publicKey,
                ata331ToroSol,
                manager.publicKey,
                TOROSOL_MINT_PK,
                TOKEN_2022_PROGRAM,
              ),
              ixDepositSolDynamic({
                stakePoolProgram: toroSpInfo.owner,
                stakePool: toroSpPk,
                reserveStake: toroSp.reserveStake,
                funder: orcaAuth.publicKey,
                destinationTokenAccount: ata331ToroSol,
                managerFeeAccount: toroSp.managerFeeAccount,
                referrerTokenAccount: ata331ToroSol,
                poolMint: TOROSOL_MINT_PK,
                poolTokenProgram: TOKEN_2022_PROGRAM,
                lamports: mintLam,
              }),
            ]
            if (execute || BigInt(live12NLam) > mintLam + BigInt(Math.ceil(HARD_MIN_FLOOR_SOL * 1e9))) {
              const r = await simulateAndMaybeSendV0({
                conn,
                ixs: toroIxs,
                payer: orcaAuth,
                extraSigners: [],
                cuLimit: 140_000,
                label: `depositSol(12N)->toroSOL(${(Number(mintLam) / 1e9).toFixed(4)} SOL)`,
                execute,
                floorSol,
                dryRunSolCredit,
                managerPk: manager.publicKey,
                orcaAuthPk: orcaAuth.publicKey,
                canonicalWsolAta,
                protectedAccounts,
                allowedStakePools,
              })
              if (r.sig) launchRes.sourcingSigs.push(r.sig)
            } else {
              log(
                `[auto-seed DRY-RUN PLAN] depositSol(12N)->toroSOL (${(Number(mintLam) / 1e9).toFixed(4)} SOL) — runs after live LST->SOL(12N) staging`,
              )
              dryRunSolCredit = Math.max(0, dryRunSolCredit - Number(mintLam) / 1e9)
            }
          }
        }
      } else {
        // USD-rooted WrapVault sleeve (ΔUSD=0): verify 12N has rent buffer first, then trim stable rig -> recursive 0bp wrap
        const rentNeededUsdSleeveLam = BigInt(missingPools.length * 22_000_000 + 10_000_000)
        const cur12NLam = BigInt(await conn.getBalance(orcaAuth.publicKey, 'confirmed'))
        const free12NLam =
          cur12NLam > BigInt(Math.ceil(HARD_MIN_FLOOR_SOL * 1e9))
            ? cur12NLam - BigInt(Math.ceil(HARD_MIN_FLOOR_SOL * 1e9))
            : 0n
        if (free12NLam < rentNeededUsdSleeveLam) {
          launchRes.status = 'skipped_insufficient_sourcing'
          launchRes.reason = `12N free SOL above 0.25 (${(Number(free12NLam) / 1e9).toFixed(4)}) < rent buffer (${(Number(rentNeededUsdSleeveLam) / 1e9).toFixed(4)}) for USD WrapVault`
          results.push(launchRes)
          continue
        }
        const rootMintPk = new PublicKey(report.rootUnderlying)
        const totalUsdGross = BigInt(Math.ceil(plannedUsd * 1.04 * 1e6))
        const curUsdc = await readTokenBalance(conn, ata331Usdc)
        let shortUsdc = totalUsdGross > curUsdc ? totalUsdGross - curUsdc : 0n
        if (shortUsdc > 500_000n) {
          const usdSources = await discoverDynamicSourceRigs({
            conn,
            sleeve: 'USD',
            solUsdPrice,
            protectedAccounts,
            protocolRigsSet: existingProtoPools,
            kingmakerRigsFile,
            graphBridgeRigsFile,
          })
          for (const cand of usdSources) {
            if (shortUsdc <= 500_000n) break
            const quoteAta = cand.quoteMint.equals(USDC_MINT)
              ? null
              : deriveAta(manager.publicKey, cand.quoteMint, cand.quoteProg)
            const preQuoteBal = execute && quoteAta ? await readTokenBalance(conn, quoteAta) : 0n
            const tRes = await trimSourceRig({
              conn,
              cand,
              targetQuoteAtoms: shortUsdc,
              manager,
              orcaAuth,
              canonicalWsolAta,
              protectedAccounts,
              execute,
              floorSol,
              dryRunSolCredit,
              rentTokenAccLam,
            })
            launchRes.sourcingSigs.push(...tRes.sigs)
            if (cand.quoteMint.equals(USDC_MINT)) {
              shortUsdc = shortUsdc > tRes.trimmedQuoteAtoms ? shortUsdc - tRes.trimmedQuoteAtoms : 0n
            } else if (quoteAta) {
              // #916 Fix #3: Swap ONLY the trimmed delta (post - pre) so unrelated 331n balances are NEVER swept!
              const postQuoteBal = execute ? await readTokenBalance(conn, quoteAta) : tRes.trimmedQuoteAtoms
              const amtToSwap = execute
                ? postQuoteBal > preQuoteBal
                  ? postQuoteBal - preQuoteBal
                  : 0n
                : tRes.trimmedQuoteAtoms
              if (amtToSwap > 100_000n) {
                const sw = await swapViaJupToStaging({
                  conn,
                  inputMint: cand.quoteMint,
                  outputMint: USDC_MINT,
                  amountIn: amtToSwap,
                  label: `${cand.quoteSym}->USDC`,
                  manager,
                  orcaAuth,
                  canonicalWsolAta,
                  protectedAccounts,
                  execute,
                  floorSol,
                  dryRunSolCredit,
                  rentTokenAccLam,
                })
                if (sw.sig) launchRes.sourcingSigs.push(sw.sig)
                shortUsdc = shortUsdc > sw.estOutAtoms ? shortUsdc - sw.estOutAtoms : 0n
              }
            }
          }
        }
        // Recursive 0bp WrapVault wrapping from root -> targetMint (root-first order)
        if (report.wrapChain.length > 0 && rootMintPk.equals(USDC_MINT)) {
          const orderedLinks = [...report.wrapChain].reverse()
          let curAmt = BigInt(Math.ceil(plannedUsd * 0.62 * 1e6))
          for (const link of orderedLinks) {
            const vInfo = snap.wrapVaultByWrappedMint.get(link.wrappedMint)
            if (!vInfo) break
            const uMint = vInfo.unwrappedMint
            const wMint = vInfo.wrappedMint
            const uAcc = await conn.getAccountInfo(uMint, 'confirmed')
            const uProg = uAcc?.owner ?? TOKEN_PROGRAM
            const uAta = deriveAta(manager.publicKey, uMint, uProg)
            const wAta = deriveAta(manager.publicKey, wMint, TOKEN_2022_PROGRAM)
            const actorRefPda = deriveActorRefPda(vInfo.address, manager.publicKey)
            const refAcc = await conn.getAccountInfo(actorRefPda, 'confirmed')
            const wIxs: TransactionInstruction[] = [
              createAssociatedTokenAccountIdempotentInstruction(orcaAuth.publicKey, wAta, manager.publicKey, wMint, TOKEN_2022_PROGRAM),
            ]
            if (!refAcc) wIxs.push(ixInitWrapActorRef(orcaAuth.publicKey, vInfo.address, manager.publicKey))
            wIxs.push(
              ixWrapTokens({
                user: manager.publicKey,
                unwrappedMint: uMint,
                unwrappedTokenProgram: uProg,
                vaultId: vInfo.vaultId,
                userUnwrappedAta: uAta,
                userWrappedAta: wAta,
                amount: curAmt,
                minWrappedOut: 1n,
              }),
            )
            if (execute) {
              const r = await simulateAndMaybeSendV0({
                conn,
                ixs: wIxs,
                payer: orcaAuth,
                extraSigners: [manager],
                cuLimit: 200_000,
                label: `wrap(${uMint.toBase58().slice(0, 6)}->${wMint.toBase58().slice(0, 6)})`,
                execute: true,
                floorSol,
                dryRunSolCredit: 0,
                managerPk: manager.publicKey,
                orcaAuthPk: orcaAuth.publicKey,
                canonicalWsolAta,
                protectedAccounts,
              })
              if (r.sig) launchRes.sourcingSigs.push(r.sig)
              curAmt = await readTokenBalance(conn, wAta)
            } else {
              log(`[auto-seed DRY-RUN PLAN] wrap ${uMint.toBase58().slice(0, 6)} -> ${wMint.toBase58().slice(0, 6)} (${curAmt} atoms)`)
            }
          }
        }
      }

      // Step 6: Initialize + Open & Seed each missing anchor pool on 2JFwRaPC ts=8 proto25
      for (const p of missingPools) {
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
            label: `initPool(${p.pair},ts=8,proto25,${p.calmFeeRate / 100}bp)`,
            execute,
            floorSol,
            dryRunSolCredit,
            managerPk: manager.publicKey,
            orcaAuthPk: orcaAuth.publicKey,
            canonicalWsolAta,
            protectedAccounts,
          })
          if (initRes.sig) poolTxSigs.push(initRes.sig)
          if (!execute) dryRunSolCredit = Math.max(0, dryRunSolCredit - 0.015)
        } else {
          const wp = parseWhirlpool(Buffer.from(wpAcc.data))
          tokenVaultA = wp.tokenVaultA
          tokenVaultB = wp.tokenVaultB
          liveSqrtPrice = execute ? wp.sqrtPrice : liveSqrtPrice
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
              label: `prepExisting(${p.pair})`,
              execute,
              floorSol,
              dryRunSolCredit,
              managerPk: manager.publicKey,
              orcaAuthPk: orcaAuth.publicKey,
              canonicalWsolAta,
              protectedAccounts,
            })
            if (prepRes.sig) poolTxSigs.push(prepRes.sig)
          }
        }

        const posMintKp = Keypair.generate()
        const positionPda = derivePositionPda(posMintKp.publicKey)
        const positionTokenAccount = deriveAta(manager.publicKey, posMintKp.publicKey, TOKEN_2022_PROGRAM)

        const targetNetA = BigInt(Math.floor((p.targetUsdA / p.pxUsdA) * 10 ** p.decA))
        const targetNetB = BigInt(Math.floor((p.targetUsdB / p.pxUsdB) * 10 ** p.decB))
        let availNetA = targetNetA
        let availNetB = targetNetB

        if (execute) {
          const getSpendableNet = async (mint: PublicKey, prog: PublicKey, t22Bps: number): Promise<bigint> => {
            if (mint.equals(WSOL_MINT)) {
              const lam = BigInt(await conn.getBalance(orcaAuth.publicKey, 'confirmed'))
              const fLam = BigInt(Math.ceil((HARD_MIN_FLOOR_SOL + 0.025) * 1e9))
              return lam > fLam ? lam - fLam : 0n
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
          throw new Error(`Computed liquidity <= 0 for ${p.pair} (availNetA=${availNetA}, availNetB=${availNetB})`)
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
          seedIxs.push(createCloseAccountInstruction(ephemWsol.publicKey, orcaAuth.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
        }

        if (execute) {
          const seedRes = await simulateAndMaybeSendV0({
            conn,
            ixs: seedIxs,
            payer: orcaAuth,
            extraSigners: seedSigners,
            cuLimit: 320_000,
            label: `open+seed(${p.pair},L=${liqCalc.liquidity})`,
            execute: true,
            floorSol,
            dryRunSolCredit: 0,
            managerPk: manager.publicKey,
            orcaAuthPk: orcaAuth.publicKey,
            canonicalWsolAta,
            protectedAccounts,
          })
          if (seedRes.sig) poolTxSigs.push(seedRes.sig)
        } else {
          assertNoCanonicalWsolTouch(seedIxs, canonicalWsolAta, `dry-seed:${p.pair}`)
          assertNoProtectedPoolTouch(seedIxs, `dry-seed:${p.pair}`, protectedAccounts)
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
            throw new Error(`DRY-RUN WIRE SIZE BLOCK [${p.pair}]: ${dryBytes} B > 1232 B`)
          }
          log(
            `[auto-seed DRY-RUN SEED PLAN] ${p.pair} | wp=${p.whirlpool.toBase58()} | wire=${dryBytes}B<=1232B | L=${liqCalc.liquidity} | ` +
              `reqA=${(Number(liqCalc.reqA) / 10 ** p.decA).toFixed(4)} ${p.symA} + reqB=${(Number(liqCalc.reqB) / 10 ** p.decB).toFixed(4)} ${p.symB}`,
          )
        }

        const depositedUsdEst = Number((p.targetUsdA + p.targetUsdB).toFixed(2))
        const rigRecord = {
          id: p.id,
          code: `AUTO-${p.targetSymbol.toUpperCase().slice(0, 8)}`,
          rigKey: p.rigKey,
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
          depositedUsdEst,
          ownedBacking: `Auto-Seeded toroWtvp WL Kingmaker (${p.category}, root=${report.rootSymbol}, 12N proto25)`,
          txSigs: poolTxSigs,
          deployedAtUtc: new Date().toISOString(),
        }

        launchRes.pools.push({
          whirlpool: p.whirlpool.toBase58(),
          pair: p.pair,
          position: positionPda.toBase58(),
          liquidity: liqCalc.liquidity.toString(),
          txSigs: poolTxSigs,
        })
        launchRes.deployedUsd = Number((launchRes.deployedUsd + depositedUsdEst).toFixed(2))
        seededPoolsCount++
        existingProtoPools.add(p.whirlpool.toBase58())

        if (execute) {
          persistPoolCheckpoint({
            rigRecord,
            targetMint: mintStr,
            targetSymbol,
            assetKind: report.assetKind,
            rootSymbol: report.rootSymbol ?? report.rootUnderlying.slice(0, 6),
            protocolRigsFile,
            graphBridgeRigsFile,
            ledgerFile,
            globalCapUsd,
          })
          totalDeployedUsdThisRun = Number((totalDeployedUsdThisRun + depositedUsdEst).toFixed(2))
          log(`[auto-seed checkpoint] persisted ${p.pair} (${p.whirlpool.toBase58().slice(0, 8)}) to protocol_kingmaker_rigs + ledger`)
        }
      }

      seededLaunchesThisRun++
      results.push(launchRes)
    } catch (e) {
      launchRes.status = 'error'
      launchRes.reason = e instanceof Error ? e.message : String(e)
      log(`[auto-seed ERROR] ${targetSymbol} (${mintStr.slice(0, 8)}): ${launchRes.reason}`)
      results.push(launchRes)
    }
  }

  const [end331Lam, end12NLam] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getBalance(orcaAuth.publicKey, 'confirmed'),
  ])
  const finalLedger = loadAutoKingmakerLedger(ledgerFile, globalCapUsd)

  return {
    mode: execute ? 'live' : 'dry_run',
    checkedMints: discoveredMints.length,
    seededPoolsCount,
    totalDeployedUsdThisRun,
    ledgerTotalDeployedUsd: finalLedger.totalDeployedUsd,
    globalCapUsd,
    end331nSol: Number((end331Lam / LAMPORTS_PER_SOL).toFixed(6)),
    end12NSol: Number((end12NLam / LAMPORTS_PER_SOL).toFixed(6)),
    results,
  }
}

// =============================================================================
// 0-Custody ManagedPair Flywheel Bootstrap (#910: 60% Burn / 40% Auto-LP)
// =============================================================================

export interface BootstrapManagedPairResult {
  mint: string
  symbol: string
  managedPair: string
  whirlpool: string
  status:
    | 'bootstrapped'
    | 'dry_run_ok'
    | 'already_exists'
    | 'rejected_safety'
    | 'pool_not_initialized'
    | 'skipped_insufficient_balance'
    | 'error'
  reason?: string
  position?: string
  txSigs: string[]
}

/**
 * Dynamically scans ALL verified Explicit-WL `toroWtvp...` launches (`LaunchedLst` & `WrapVault`)
 * that have an active `<Asset> / toroSOL` Whirlpool on `2JFwRaPC...` (`ts=8`) without a 0-custody
 * `ManagedPair` PDA, and bootstraps a tiny starter 0-custody position locked in `ManagedPair`
 * (`flags = FLOOR_HARD_BOUND | ENABLE_GRAPH_EXPAND`, `60% BURN / 40% AUTO-LP`, `MostAggro`) so
 * `program-keeper` automatically compounds `40%` proceeds via `crank_60_40` + `handle_graph`!
 */
export async function bootstrapMissingManagedPairs(opts: {
  conn: Connection
  manager: Keypair
  orcaAuth: Keypair
  execute: boolean
  solUsdPrice: number
  onlyMint?: string
  floorSol?: number
  protocolSnapshot?: ProtocolDiscoverySnapshot
}): Promise<{
  mode: 'live' | 'dry_run'
  bootstrappedCount: number
  end331nSol: number
  end12NSol: number
  results: BootstrapManagedPairResult[]
}> {
  const { conn, manager, orcaAuth, execute, solUsdPrice } = opts
  const rawFloorSol = opts.floorSol ?? HARD_MIN_FLOOR_SOL
  if (!Number.isFinite(rawFloorSol) || rawFloorSol < HARD_MIN_FLOOR_SOL) {
    throw new Error(`INVALID floorSol=${rawFloorSol} (must be finite >= ${HARD_MIN_FLOOR_SOL})`)
  }
  if (!Number.isFinite(solUsdPrice) || solUsdPrice <= 1) {
    throw new Error(`INVALID solUsdPrice=${solUsdPrice}`)
  }

  const dep = loadDeployment()
  if (!dep?.stakePool) throw new Error('Missing deployment.json stakePool')
  const toroSpPk = new PublicKey(dep.stakePool)
  const canonicalWsolAta = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)
  const protectedAccounts = buildProtectedAccountSet()

  const snap = opts.protocolSnapshot ?? (await discoverProtocolSnapshot(conn))
  const discoveredMints = opts.onlyMint
    ? [opts.onlyMint]
    : [...new Set([...snap.launchedLstByMint.keys(), ...snap.wrapVaultByWrappedMint.keys()])]

  const results: BootstrapManagedPairResult[] = []
  let bootstrappedCount = 0

  for (const mintStr of discoveredMints) {
    const assetMint = new PublicKey(mintStr)
    const managedPairPda = deriveManagedPairPda(assetMint)
    const [mintA, mintB] = orderMints(assetMint, TOROSOL_MINT_PK)
    const whirlpool = deriveWhirlpoolPda(KINGMAKER_CONFIG, mintA, mintB, KINGMAKER_TS)

    const [mpInfo, wpInfo, mintAcc] = await conn.getMultipleAccountsInfo(
      [managedPairPda, whirlpool, assetMint],
      'confirmed',
    )
    const dec = mintAcc ? decodeOnChainMintSymbolAndDecimals(Buffer.from(mintAcc.data), mintAcc.owner) : null
    const sym = dec?.symbol || mintStr.slice(0, 6)

    if (mpInfo) {
      results.push({
        mint: mintStr,
        symbol: sym,
        managedPair: managedPairPda.toBase58(),
        whirlpool: whirlpool.toBase58(),
        status: 'already_exists',
        txSigs: [],
      })
      continue
    }

    const rep = await checkUnderlyingSafety(conn, assetMint, {
      protocolSnapshot: snap,
      solUsdPrice,
    })
    if (!rep.safe || !rep.whitelisted || !rep.allowedForCapitalSeeding) {
      results.push({
        mint: mintStr,
        symbol: sym,
        managedPair: managedPairPda.toBase58(),
        whirlpool: whirlpool.toBase58(),
        status: 'rejected_safety',
        reason: rep.reasons.join(', ') || 'NON_WHITELISTED',
        txSigs: [],
      })
      continue
    }

    if (!wpInfo || wpInfo.data.length < 245) {
      results.push({
        mint: mintStr,
        symbol: sym,
        managedPair: managedPairPda.toBase58(),
        whirlpool: whirlpool.toBase58(),
        status: 'pool_not_initialized',
        reason: 'Asset/toroSOL Whirlpool not yet initialized on 2JFwRaPC',
        txSigs: [],
      })
      continue
    }

    // Resolve backing account, pairKind, and creator
    const lstInfo = snap.launchedLstByMint.get(mintStr)
    const wrapInfo = snap.wrapVaultByWrappedMint.get(mintStr)
    let pairKind: 0 | 1
    let backingAccount: PublicKey
    let creatorPk: PublicKey

    if (lstInfo) {
      pairKind = 0
      backingAccount = lstInfo.stakePool
      creatorPk = PublicKey.default // 100% irreversibly renounced 0-custody!
    } else if (wrapInfo) {
      pairKind = 1
      backingAccount = wrapInfo.address
      const wvAcc = await conn.getAccountInfo(wrapInfo.address, 'confirmed')
      if (!wvAcc || wvAcc.data.length < 232) {
        results.push({
          mint: mintStr,
          symbol: sym,
          managedPair: managedPairPda.toBase58(),
          whirlpool: whirlpool.toBase58(),
          status: 'error',
          reason: 'WrapVault account unreadable',
          txSigs: [],
        })
        continue
      }
      creatorPk = new PublicKey(Buffer.from(wvAcc.data).subarray(200, 232))
      if (!creatorPk.equals(PublicKey.default) && !creatorPk.equals(orcaAuth.publicKey) && !creatorPk.equals(manager.publicKey)) {
        results.push({
          mint: mintStr,
          symbol: sym,
          managedPair: managedPairPda.toBase58(),
          whirlpool: whirlpool.toBase58(),
          status: 'error',
          reason: `WrapVault creator ${creatorPk.toBase58()} is not our signer`,
          txSigs: [],
        })
        continue
      }
    } else {
      continue
    }

    try {
      const wp = parseWhirlpool(Buffer.from(wpInfo.data))
      const assetAta331 = deriveAta(manager.publicKey, assetMint, TOKEN_2022_PROGRAM)
      const toroAta331 = deriveAta(manager.publicKey, TOROSOL_MINT_PK, TOKEN_2022_PROGRAM)
      const pairAssetAta = deriveAta(managedPairPda, assetMint, TOKEN_2022_PROGRAM)
      const pairTorosolAta = deriveAta(managedPairPda, TOROSOL_MINT_PK, TOKEN_2022_PROGRAM)

      const [assetBal, toroBal, cur12NLam, assetFee, toroFee] = await Promise.all([
        readTokenBalance(conn, assetAta331),
        readTokenBalance(conn, toroAta331),
        conn.getBalance(orcaAuth.publicKey, 'confirmed'),
        requireLiveMintTransferFeeBps(conn, assetMint, `managedPair:${sym}`),
        requireLiveMintTransferFeeBps(conn, TOROSOL_MINT_PK, 'managedPair:toroSOL'),
      ])

      if (cur12NLam / LAMPORTS_PER_SOL < rawFloorSol + 0.022) {
        results.push({
          mint: mintStr,
          symbol: sym,
          managedPair: managedPairPda.toBase58(),
          whirlpool: whirlpool.toBase58(),
          status: 'skipped_insufficient_balance',
          reason: `12N SOL ${(cur12NLam / 1e9).toFixed(4)} < ${(rawFloorSol + 0.022).toFixed(4)} rent headroom`,
          txSigs: [],
        })
        continue
      }

      // Compute tiny ~$0.15–$0.30 starter liquidity (capped at 50% of 331n asset dust & 0.002 toroSOL!)
      const assetDec = dec?.decimals ?? 9
      const targetAssetCap = BigInt(Math.max(10_000, Math.floor((0.25 / Math.max(0.01, rep.fairValueUsd ?? 1)) * 10 ** assetDec)))
      const usableAssetRaw = assetBal / 2n < targetAssetCap ? assetBal / 2n : targetAssetCap
      const usableAssetNet = (usableAssetRaw * BigInt(10_000 - assetFee.bps - 100)) / 10_000n
      const usableToroRaw = toroBal > 5_000_000n ? (toroBal - 4_000_000n < 2_000_000n ? toroBal - 4_000_000n : 2_000_000n) : 0n
      const usableToroNet = (usableToroRaw * BigInt(10_000 - toroFee.bps - 100)) / 10_000n

      const tickLower = alignTickFloor(wp.tickCurrentIndex - wp.tickSpacing * 16, wp.tickSpacing)
      const tickUpper = alignTickCeil(wp.tickCurrentIndex + wp.tickSpacing * 16, wp.tickSpacing)
      const assetIsA = wp.tokenMintA.equals(assetMint)
      const availA = assetIsA ? usableAssetNet : usableToroNet
      const availB = assetIsA ? usableToroNet : usableAssetNet

      const liqCalc = computeLiquidityForAmounts(wp.sqrtPrice, tickLower, tickUpper, availA, availB)
      if (liqCalc.liquidity <= 0n) {
        results.push({
          mint: mintStr,
          symbol: sym,
          managedPair: managedPairPda.toBase58(),
          whirlpool: whirlpool.toBase58(),
          status: 'skipped_insufficient_balance',
          reason: `Insufficient starter dust on 331n (assetBal=${assetBal}, toroBal=${toroBal})`,
          txSigs: [],
        })
        continue
      }

      const maxA = grossUpT22(liqCalc.reqA, assetIsA ? assetFee.bps : toroFee.bps, 200)
      const maxB = grossUpT22(liqCalc.reqB, assetIsA ? toroFee.bps : assetFee.bps, 200)

      const posMintKp = Keypair.generate()
      const positionPda = derivePositionPda(posMintKp.publicKey)
      const posAta331 = deriveAta(manager.publicKey, posMintKp.publicKey, TOKEN_2022_PROGRAM)
      const pairPosAta = deriveAta(managedPairPda, posMintKp.publicKey, TOKEN_2022_PROGRAM)

      const taStartLo = getStartTickIndex(tickLower, wp.tickSpacing)
      const taStartHi = getStartTickIndex(tickUpper, wp.tickSpacing)
      const taLoPda = deriveTickArrayPda(whirlpool, taStartLo)
      const taHiPda = deriveTickArrayPda(whirlpool, taStartHi)
      const [taLoAcc, taHiAcc, pAssetAcc, pToroAcc] = await conn.getMultipleAccountsInfo(
        [taLoPda, taHiPda, pairAssetAta, pairTorosolAta],
        'confirmed',
      )

      // Tx 1: Create missing pair ATAs/DTAs + Open Starter Position + Seed tiny 0-custody L > 0
      const tx1Ixs: TransactionInstruction[] = []
      if (!pAssetAcc) {
        tx1Ixs.push(
          createAssociatedTokenAccountIdempotentInstruction(
            orcaAuth.publicKey,
            pairAssetAta,
            managedPairPda,
            assetMint,
            TOKEN_2022_PROGRAM,
          ),
        )
      }
      if (!pToroAcc) {
        tx1Ixs.push(
          createAssociatedTokenAccountIdempotentInstruction(
            orcaAuth.publicKey,
            pairTorosolAta,
            managedPairPda,
            TOROSOL_MINT_PK,
            TOKEN_2022_PROGRAM,
          ),
        )
      }
      if (!taLoAcc) {
        tx1Ixs.push(
          ixInitializeDynamicTickArray({
            whirlpool,
            funder: orcaAuth.publicKey,
            startTickIndex: taStartLo,
            idempotent: true,
          }),
        )
      }
      if (!taHiAcc && taStartHi !== taStartLo) {
        tx1Ixs.push(
          ixInitializeDynamicTickArray({
            whirlpool,
            funder: orcaAuth.publicKey,
            startTickIndex: taStartHi,
            idempotent: true,
          }),
        )
      }
      tx1Ixs.push(
        ixOpenPositionWithTokenExtensions({
          funder: orcaAuth.publicKey,
          owner: manager.publicKey,
          positionMint: posMintKp.publicKey,
          whirlpool,
          tickLowerIndex: tickLower,
          tickUpperIndex: tickUpper,
        }),
        ixIncreaseLiquidityV2({
          whirlpool,
          positionAuthority: manager.publicKey,
          position: positionPda,
          positionTokenAccount: posAta331,
          tokenMintA: wp.tokenMintA,
          tokenMintB: wp.tokenMintB,
          tokenOwnerAccountA: assetIsA ? assetAta331 : toroAta331,
          tokenOwnerAccountB: assetIsA ? toroAta331 : assetAta331,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          tickArrayLower: taLoPda,
          tickArrayUpper: taHiPda,
          tokenProgramA: TOKEN_2022_PROGRAM,
          tokenProgramB: TOKEN_2022_PROGRAM,
          liquidityAmount: liqCalc.liquidity,
          tokenMaxA: maxA,
          tokenMaxB: maxB,
        }),
      )

      const txSigs: string[] = []
      const res1 = await simulateAndMaybeSendV0({
        conn,
        ixs: tx1Ixs,
        payer: orcaAuth,
        extraSigners: [manager, posMintKp],
        cuLimit: 320_000,
        label: `mp-open+seed(${sym}/toroSOL,L=${liqCalc.liquidity})`,
        execute,
        floorSol: rawFloorSol,
        dryRunSolCredit: 0,
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsolAta,
        protectedAccounts,
      })
      if (res1.sig) txSigs.push(res1.sig)

      // Tx 2: Lock Position NFT 100% 0-custody in ManagedPair PDA + Call bootstrap_mandatory_torosol_pool (disc 20)
      const tx2Ixs: TransactionInstruction[] = [
        createAssociatedTokenAccountIdempotentInstruction(
          orcaAuth.publicKey,
          pairPosAta,
          managedPairPda,
          posMintKp.publicKey,
          TOKEN_2022_PROGRAM,
        ),
        createTransferCheckedInstruction(
          posAta331,
          posMintKp.publicKey,
          pairPosAta,
          manager.publicKey,
          1n,
          0,
          [],
          TOKEN_2022_PROGRAM,
        ),
        createCloseAccountInstruction(posAta331, orcaAuth.publicKey, manager.publicKey, [], TOKEN_2022_PROGRAM),
        ixBootstrapMandatoryToroSolPool({
          payer: orcaAuth.publicKey,
          creator: creatorPk,
          torosolStakePool: toroSpPk,
          assetMint,
          backingAccount,
          whirlpool,
          position: positionPda,
          positionTokenAccount: pairPosAta,
          pairAssetAta,
          pairTorosolAta,
          tickSpacing: wp.tickSpacing,
          pairKind,
        }),
      ]
      const tx2Extra: Signer[] = [manager]

      if (execute) {
        const res2 = await simulateAndMaybeSendV0({
          conn,
          ixs: tx2Ixs,
          payer: orcaAuth,
          extraSigners: tx2Extra,
          cuLimit: 260_000,
          label: `mp-bootstrap-disc20(${sym}/toroSOL)`,
          execute: true,
          floorSol: rawFloorSol,
          dryRunSolCredit: 0,
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsolAta,
          protectedAccounts,
        })
        if (res2.sig) txSigs.push(res2.sig)
      } else {
        assertNoCanonicalWsolTouch(tx2Ixs, canonicalWsolAta, `dry-mp-bootstrap:${sym}`)
        assertNoProtectedPoolTouch(tx2Ixs, `dry-mp-bootstrap:${sym}`, protectedAccounts)
        const { blockhash } = await conn.getLatestBlockhash('confirmed')
        const dryMsg = new TransactionMessage({
          payerKey: orcaAuth.publicKey,
          recentBlockhash: blockhash,
          instructions: [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
            ...tx2Ixs,
          ],
        }).compileToV0Message()
        const dryTx = new VersionedTransaction(dryMsg)
        dryTx.sign([orcaAuth, ...tx2Extra])
        const dryBytes = dryTx.serialize().length
        if (dryBytes > 1232) throw new Error(`DRY-RUN WIRE SIZE BLOCK [mp-bootstrap:${sym}]: ${dryBytes} B > 1232 B`)
        log(
          `[mp-bootstrap DRY-RUN PLAN] ${sym}/toroSOL -> ManagedPair=${managedPairPda.toBase58()} | wire=${dryBytes}B<=1232B | kind=${pairKind} | L=${liqCalc.liquidity}`,
        )
      }

      bootstrappedCount++
      results.push({
        mint: mintStr,
        symbol: sym,
        managedPair: managedPairPda.toBase58(),
        whirlpool: whirlpool.toBase58(),
        status: execute ? 'bootstrapped' : 'dry_run_ok',
        position: positionPda.toBase58(),
        txSigs,
      })
    } catch (e) {
      results.push({
        mint: mintStr,
        symbol: sym,
        managedPair: managedPairPda.toBase58(),
        whirlpool: whirlpool.toBase58(),
        status: 'error',
        reason: e instanceof Error ? e.message : String(e),
        txSigs: [],
      })
    }
  }

  const [end331Lam, end12NLam] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getBalance(orcaAuth.publicKey, 'confirmed'),
  ])
  return {
    mode: execute ? 'live' : 'dry_run',
    bootstrappedCount,
    end331nSol: Number((end331Lam / LAMPORTS_PER_SOL).toFixed(6)),
    end12NSol: Number((end12NLam / LAMPORTS_PER_SOL).toFixed(6)),
    results,
  }
}
