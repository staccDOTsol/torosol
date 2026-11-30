#!/usr/bin/env bun
/**
 * 31_lst_nav_dislocation_arb.ts — Atomic 1-TX Risk-Free `8wZuSE` LST-vs-NAV Dislocation Arb
 * + Read-Only `FLY` (`7C95pQ`) Closed-TransferHook Closure Audit.
 *
 * Route (ONE single atomic Solana Transaction `v1`, `<= 4,096 B`, zero ALT, zero stranded ATA rent):
 *   1. Open temp WSOL, `100xbroker` (T22), and `8wZuSE` (T22) ATAs for `331n` (if absent)
 *   2. Wrap `maxSolIn` -> WSOL
 *   3. Leg 1 (PumpSwap `UQ72Gxev`, `331n` coin_creator): `buy(exactBrokerOut, maxSolIn)`
 *   4. Leg 2 (Orca `12N` `cmjPwV9U`, `3bp`): `swapV2(aToB=false, exactIn=exactBrokerOut)` -> `8wZuSE`
 *      + IMMEDIATELY close temp `100xbroker` ATA back to `331n` (`0` dust, `0` stranded rent!)
 *   5. Leg 3 (Sanctum `5gQ7vYww`, `3.21 SOL` liquid reserve, `15bp` wd):
 *      - Epoch crank (`UpdateValidatorListBalance` + `UpdateStakePoolBalance`) if `lastUpdateEpoch < epoch`
 *      - `WithdrawSol(exactSpendable8w)` -> native SOL straight into `331n`
 *      - Permissionless `Token-2022::HarvestWithheldTokensToMint([ataLst])` + close temp `8wZuSE` ATA -> `331n`!
 *   6. Close temp WSOL ATA -> refunds unused WSOL + rent straight back to `331n`!
 *
 * Hard Guardrails:
 *   - Strictly fail-closed DRY-RUN by default; LIVE requires BOTH `DRY_RUN=0` AND `--execute`
 *     (`--dry-run` or `DRY_RUN=1` ALWAYS overrides `--execute`!).
 *   - `feePayer = 331n` (`~/hooked.json`), `sigVerify: true`, `replaceRecentBlockhash: false`.
 *   - Tight `preBefore -> simulateTransaction -> preAfter` bracket (`CONCURRENT_BALANCE_MOVED` retry/gate).
 *   - Strictly requires `post331Sol - pre331Sol >= +100_000 lamports`, `post331Sol >= 0.205 SOL`,
 *     and ALL temporary ATAs (`WSOL`, `100xbroker`, `8wZuSE`) CLOSED post-tx (`0` stranded rent!).
 *
 * Usage:
 *   DRY_RUN=1 bun run src/31_lst_nav_dislocation_arb.ts
 *   DRY_RUN=0 bun run src/31_lst_nav_dislocation_arb.ts --execute
 */
import fs from 'node:fs'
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
  createSyncNativeInstruction,
} from '@solana/spl-token'
import {
  ATA_PROGRAM,
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  WSOL_MINT,
  loadManagerKeypair,
} from './config'
import { confirmByPolling, createConnection, log, sleep } from './tx'
import {
  deriveAta,
  deriveOraclePda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixSwapV2,
  parseWhirlpool,
  tickIndexToSqrtPriceX64,
} from './whirlpool'
import {
  ixUpdateStakePoolBalance,
  ixUpdateValidatorListBalance,
  ixWithdrawSol,
  parseMintTransferFeeData,
  parseStakePoolData,
  parseValidatorListData,
  validatorStakePairs,
} from './sanctum'
import {
  SAFE_RECIPIENT_331,
  V1_MAX_TX_BYTES,
  buildV1Transaction,
  inspectV1TransactionWire,
  verifyV1Signature,
} from './lib_v1_atomic_claim'
import {
  buildAtomicProceedsSplitIx,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  recordAtomicProceedsSplit,
} from './lib_proceeds_split'

// ------------------------------------------------------------------- constants & addresses
export const LST_ARB_VERSION = '1.0.0'
export const LST_ARB_STATE_FILE = path.join(STATE_DIR, 'lst_nav_dislocation_arb_state.json')

export const LST_8W_MINT = new PublicKey('8wZuSE7bRc43QLR1eWEtK7HtqYjTEUxwMmqqNoZciyrB')
export const LST_8W_STAKE_POOL = new PublicKey('5gQ7vYwwFm4Jy6uBtnuiQnCXNWD66baqetnwCKq4fWGo')
export const ORCA_CMJPW_POOL = new PublicKey('cmjPwV9UZ2NetwqzLybsmQkNMCMUktnNnEP3t4YQaNU')
export const BROKER_MINT = new PublicKey('Fr28jEWz2msSCKLaHzus2nCKrwqbpTx2EyDYtsVVpump')
export const PSWAP_UQ72_POOL = new PublicKey('UQ72Gxevtr85KPeQQw8isvMqxR2k627T5rZbRD57NnJ')

// FLY read-only audit addresses
export const FLY_MINT = new PublicKey('7C95pQAtX8M2U97Txut8JSKUp7VLJVyPVEL7xknUAWFy')
export const FLY_SOL_POOL = new PublicKey('B9jiKecd7RnG5k2Z4oC459p5k7e1G2fJ1j2P6k3b5a7c') // overridden dynamically if needed
export const FLY_HOOK_PROGRAM_EXPECTED = new PublicKey('8h5bqpsBSMPzUZaLbcKakzAQrvPsd6LrGioPBYEA9t8B')

export const PUMPSWAP_PROGRAM = new PublicKey('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA')
export const PFEE_PROGRAM = new PublicKey('pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ')

const DISC_PSWAP_BUY = Buffer.from([102, 6, 61, 18, 1, 218, 235, 234])
const [PSWAP_GLOBAL_CONFIG] = PublicKey.findProgramAddressSync([Buffer.from('global_config')], PUMPSWAP_PROGRAM)
const [PSWAP_EVENT_AUTH] = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], PUMPSWAP_PROGRAM)
const [PSWAP_GLOBAL_VOL_ACC] = PublicKey.findProgramAddressSync(
  [Buffer.from('global_volume_accumulator')],
  PUMPSWAP_PROGRAM,
)
const [PSWAP_FEE_CONFIG] = PublicKey.findProgramAddressSync(
  [
    Buffer.from('fee_config'),
    Buffer.from([
      12, 20, 222, 252, 130, 94, 198, 118, 148, 37, 8, 24, 187, 101, 64, 101,
      244, 41, 141, 49, 86, 213, 113, 180, 212, 248, 9, 12, 24, 233, 168, 99,
    ]),
  ],
  PFEE_PROGRAM,
)

export const MIN_NET_PROFIT_LAMPORTS = 100_000 // +0.0001 SOL strictly net profitable AFTER tx fee
export const MIN_POST_331_SOL_DRY = 0.185
export const MIN_POST_331_SOL_LIVE = 0.205
export const DEFAULT_PRIO_FEE_LAMPORTS = 5_000
export const DEFAULT_CU_LIMIT = 350_000
export const MAX_RANGE_FILL_BPS = 9_950 // drain up to 99.5% of active tick range (stays strictly < upperTick!)

// ------------------------------------------------------------------- types
export interface FlyReadOnlyAudit {
  mint: string
  hookAuthority: string | null
  hookProgram: string | null
  hookAuthorityOnCurve: boolean
  hookProgramExecutable: boolean
  hookProgramDataAddress: string | null
  hookProgramDataExists: boolean
  swappable: boolean
  unbrickable: boolean
  verdict: string
}

export interface LstArbPlan {
  eligible: boolean
  reason: string
  epoch: number
  stakePoolLastUpdateEpoch: number
  needsEpochCrank: boolean
  navSolPerLst: number
  reserveLiquidSol: number
  lstT22FeeBps: number
  solWithdrawalFeeBps: number
  orcaTickCurrent: number
  orcaUpperTick: number
  orcaLiquidity: string
  orcaFeeRateBps: number
  pswapBaseReserves: string
  pswapQuoteReserves: string
  exactBrokerOutAtoms: string
  maxSolInLamports: string
  estSolIn: number
  estGross8wAtoms: string
  estSpendable8wAtoms: string
  estSolOut: number
  estNetProfitSol: number
}

export interface LstArbExecutionReport {
  version: string
  updatedAt: string
  dryRun: boolean
  slot: number
  feePayer: string
  status: 'simulated_pass' | 'confirmed_live' | 'skipped' | 'failed'
  reason: string
  txVersion: 1
  txBytes: number
  cu: number
  sigVerify: boolean
  concurrentBalanceMoved: boolean
  pre331Sol: number
  post331Sol: number
  net331SolDeltaLamports: number
  net331SolDelta: number
  tempAtasAllClosed: boolean
  allHardGatesPassed: boolean
  gateFailures: string[]
  sig: string | null
  plan: LstArbPlan
  flyReadOnlyAudit: FlyReadOnlyAudit
}

// ------------------------------------------------------------------- helpers
function round(v: number, dp = 6): number {
  if (!Number.isFinite(v)) return 0
  const m = 10 ** dp
  return Math.round(v * m) / m
}

function u64le(v: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v, 0)
  return b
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

function calcT22FeeCeil(amount: bigint, bps: number): bigint {
  if (bps <= 0 || amount <= 0n) return 0n
  return (amount * BigInt(bps) + 9_999n) / 10_000n
}

// ------------------------------------------------------------------- instruction builders
/** Permissionless Token-2022 TransferFeeExtension (26) sub-ix 4 = HarvestWithheldTokensToMint */
function ixHarvestWithheldToMint2022(mint: PublicKey, sources: PublicKey[]): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      ...sources.map((s) => ({ pubkey: s, isSigner: false, isWritable: true })),
    ],
    data: Buffer.from([26, 4]),
  })
}

function ixPumpSwapBuy(args: {
  pool: PublicKey
  user: PublicKey
  baseMint: PublicKey
  quoteMint: PublicKey
  userBaseAta: PublicKey
  userQuoteAta: PublicKey
  poolBaseVault: PublicKey
  poolQuoteVault: PublicKey
  protocolFeeRecipient: PublicKey
  buybackFeeRecipient: PublicKey
  baseTokenProgram: PublicKey
  quoteTokenProgram: PublicKey
  coinCreator: PublicKey
  baseAmountOut: bigint
  maxQuoteAmountIn: bigint
}): TransactionInstruction {
  const protocolFeeRecipientAta = deriveAta(
    args.protocolFeeRecipient,
    args.quoteMint,
    args.quoteTokenProgram,
  )
  const buybackFeeRecipientAta = deriveAta(
    args.buybackFeeRecipient,
    args.quoteMint,
    args.quoteTokenProgram,
  )
  const [coinCreatorVaultAuth] = PublicKey.findProgramAddressSync(
    [Buffer.from('creator_vault'), args.coinCreator.toBuffer()],
    PUMPSWAP_PROGRAM,
  )
  const coinCreatorVaultAta = deriveAta(
    coinCreatorVaultAuth,
    args.quoteMint,
    args.quoteTokenProgram,
  )
  const [userVolAcc] = PublicKey.findProgramAddressSync(
    [Buffer.from('user_volume_accumulator'), args.user.toBuffer()],
    PUMPSWAP_PROGRAM,
  )
  const [poolV2Pda] = PublicKey.findProgramAddressSync(
    [Buffer.from('pool-v2'), args.baseMint.toBuffer()],
    PUMPSWAP_PROGRAM,
  )
  // data = [disc(8), base_amount_out(u64), max_quote_amount_in(u64), track_volume(OptionBool: 0=false)]
  const data = Buffer.concat([
    DISC_PSWAP_BUY,
    u64le(args.baseAmountOut),
    u64le(args.maxQuoteAmountIn),
    Buffer.from([0]),
  ])
  return new TransactionInstruction({
    programId: PUMPSWAP_PROGRAM,
    keys: [
      { pubkey: args.pool, isSigner: false, isWritable: true },
      { pubkey: args.user, isSigner: true, isWritable: true },
      { pubkey: PSWAP_GLOBAL_CONFIG, isSigner: false, isWritable: false },
      { pubkey: args.baseMint, isSigner: false, isWritable: false },
      { pubkey: args.quoteMint, isSigner: false, isWritable: false },
      { pubkey: args.userBaseAta, isSigner: false, isWritable: true },
      { pubkey: args.userQuoteAta, isSigner: false, isWritable: true },
      { pubkey: args.poolBaseVault, isSigner: false, isWritable: true },
      { pubkey: args.poolQuoteVault, isSigner: false, isWritable: true },
      { pubkey: args.protocolFeeRecipient, isSigner: false, isWritable: false },
      { pubkey: protocolFeeRecipientAta, isSigner: false, isWritable: true },
      { pubkey: args.baseTokenProgram, isSigner: false, isWritable: false },
      { pubkey: args.quoteTokenProgram, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: PSWAP_EVENT_AUTH, isSigner: false, isWritable: false },
      { pubkey: PUMPSWAP_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: coinCreatorVaultAta, isSigner: false, isWritable: true },
      { pubkey: coinCreatorVaultAuth, isSigner: false, isWritable: false },
      { pubkey: PSWAP_GLOBAL_VOL_ACC, isSigner: false, isWritable: false },
      { pubkey: userVolAcc, isSigner: false, isWritable: true },
      { pubkey: PSWAP_FEE_CONFIG, isSigner: false, isWritable: false },
      { pubkey: PFEE_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: poolV2Pda, isSigner: false, isWritable: false },
      { pubkey: args.buybackFeeRecipient, isSigner: false, isWritable: false },
      { pubkey: buybackFeeRecipientAta, isSigner: false, isWritable: true },
    ],
    data,
  })
}

// ------------------------------------------------------------------- FLY read-only closure audit
async function auditFlyTransferHookReadOnly(conn: Connection): Promise<FlyReadOnlyAudit> {
  const mintAcc = await conn.getAccountInfo(FLY_MINT, 'confirmed')
  let hookAuthority: string | null = null
  let hookProgram: string | null = null
  if (mintAcc && mintAcc.data.length > 166) {
    let off = 166
    while (off + 4 <= mintAcc.data.length) {
      const t = mintAcc.data.readUInt16LE(off)
      const l = mintAcc.data.readUInt16LE(off + 2)
      if (t === 0) break
      if (t === 14 && off + 68 <= mintAcc.data.length) {
        hookAuthority = new PublicKey(mintAcc.data.subarray(off + 4, off + 36)).toBase58()
        hookProgram = new PublicKey(mintAcc.data.subarray(off + 36, off + 68)).toBase58()
        break
      }
      off += 4 + l
    }
  }
  const hookAuthOnCurve = hookAuthority ? PublicKey.isOnCurve(new PublicKey(hookAuthority).toBytes()) : false
  const hookProgAcc = hookProgram ? await conn.getAccountInfo(new PublicKey(hookProgram), 'confirmed') : null
  const pdAddr =
    hookProgAcc && hookProgAcc.data.length >= 36
      ? new PublicKey(hookProgAcc.data.subarray(4, 36))
      : null
  const pdAcc = pdAddr ? await conn.getAccountInfo(pdAddr, 'confirmed') : null
  const pdExists = Boolean(pdAcc && pdAcc.data.length > 0)
  const swappable = !hookProgram || (Boolean(hookProgAcc?.executable) && pdExists)
  const unbrickable = hookAuthOnCurve
  const verdict = !swappable
    ? `PERMANENTLY_BRICKED: TransferHook program ${hookProgram?.slice(0, 8)}... ProgramData (${pdAddr?.toBase58().slice(0, 8)}...) is CLOSED (len=0) -> any TransferChecked/SwapV2 fails Custom 6050 / UnsupportedProgramId; hookAuthority ${hookAuthority?.slice(0, 8)}... is off-curve PDA (un-unbrickable).`
    : 'LIVE_HOOK'

  return {
    mint: FLY_MINT.toBase58(),
    hookAuthority,
    hookProgram,
    hookAuthorityOnCurve: hookAuthOnCurve,
    hookProgramExecutable: Boolean(hookProgAcc?.executable),
    hookProgramDataAddress: pdAddr?.toBase58() ?? null,
    hookProgramDataExists: pdExists,
    swappable,
    unbrickable,
    verdict,
  }
}

// ------------------------------------------------------------------- CLI parsing
export function parseLstArbCli(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): { dryRun: boolean; fillBps: number } {
  const hasExecute = argv.includes('--execute')
  const flagDry = argv.includes('--dry-run')
  const envExplicitLive = env.DRY_RUN === '0' || env.DRY_RUN === 'false'
  const envDry = env.DRY_RUN === '1' || env.DRY_RUN === 'true'
  // Strict fail-closed: LIVE requires BOTH DRY_RUN=0 AND --execute; --dry-run / DRY_RUN=1 ALWAYS wins!
  const dryRun = flagDry || envDry || !hasExecute || !envExplicitLive

  let fillBps = MAX_RANGE_FILL_BPS
  for (const a of argv) {
    if (a.startsWith('--fill-bps=')) {
      const n = Number(a.slice('--fill-bps='.length))
      if (Number.isFinite(n) && n >= 500 && n <= 9_990) fillBps = Math.trunc(n)
    }
  }
  return { dryRun, fillBps }
}

// ------------------------------------------------------------------- core planner & executor
export async function runLstNavDislocationArb(opts: {
  dryRun?: boolean
  fillBps?: number
} = {}): Promise<LstArbExecutionReport> {
  const dryRun = opts.dryRun ?? true
  const fillBps = opts.fillBps ?? MAX_RANGE_FILL_BPS
  const conn = createConnection()
  const manager = loadManagerKeypair()
  if (!manager.publicKey.equals(SAFE_RECIPIENT_331)) {
    throw new Error('MANAGER_KEYPAIR does not match expected 331nEBz4...')
  }
  const payer = manager.publicKey

  // Parallel live on-chain state fetch + FLY read-only audit
  const [
    spAcc,
    lstMintAcc,
    orcaAcc,
    pswapAcc,
    gcAcc,
    epochInfo,
    flyAudit,
  ] = await Promise.all([
    conn.getAccountInfo(LST_8W_STAKE_POOL, 'confirmed'),
    conn.getAccountInfo(LST_8W_MINT, 'confirmed'),
    conn.getAccountInfo(ORCA_CMJPW_POOL, 'confirmed'),
    conn.getAccountInfo(PSWAP_UQ72_POOL, 'confirmed'),
    conn.getAccountInfo(PSWAP_GLOBAL_CONFIG, 'confirmed'),
    conn.getEpochInfo('confirmed'),
    auditFlyTransferHookReadOnly(conn),
  ])

  if (!spAcc || !lstMintAcc || !orcaAcc || !pswapAcc || !gcAcc) {
    throw new Error('Missing required on-chain account(s) for 8wZuSE arb')
  }

  const sp = parseStakePoolData(spAcc.data)
  const lstFee = parseMintTransferFeeData(lstMintAcc.data, epochInfo.epoch)
  const wp = parseWhirlpool(orcaAcc.data)
  const psBaseVault = new PublicKey(pswapAcc.data.subarray(139, 171))
  const psQuoteVault = new PublicKey(pswapAcc.data.subarray(171, 203))
  const psCoinCreator = new PublicKey(pswapAcc.data.subarray(211, 243))

  // Pick valid PumpSwap protocol fee recipient from GlobalConfig (offset 57..57+8*32)
  const protoRecipients: PublicKey[] = []
  for (let i = 0; i < 8 && 57 + (i + 1) * 32 <= gcAcc.data.length; i++) {
    const pk = new PublicKey(gcAcc.data.subarray(57 + i * 32, 57 + (i + 1) * 32))
    if (!pk.equals(PublicKey.default)) protoRecipients.push(pk)
  }
  const protoFeeRecipient = protoRecipients[0]
  if (!protoFeeRecipient) throw new Error('No protocol_fee_recipient found in PumpSwap GlobalConfig')
  // buyback_fee_recipients[0] lives at byte offset 643 in PumpSwap GlobalConfig
  const buybackFeeRecipient =
    gcAcc.data.length >= 675
      ? new PublicKey(gcAcc.data.subarray(643, 675))
      : protoFeeRecipient

  const startTick0 = getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing)
  const ta0Pda = deriveTickArrayPda(ORCA_CMJPW_POOL, startTick0)
  const ta1Pda = deriveTickArrayPda(ORCA_CMJPW_POOL, startTick0 + 88 * wp.tickSpacing)
  const ta2Pda = deriveTickArrayPda(ORCA_CMJPW_POOL, startTick0 + 2 * 88 * wp.tickSpacing)

  const ataWsol = deriveAta(payer, WSOL_MINT, TOKEN_PROGRAM)
  const ataBroker = deriveAta(payer, BROKER_MINT, TOKEN_2022_PROGRAM)
  const ataLst = deriveAta(payer, LST_8W_MINT, TOKEN_2022_PROGRAM)

  const [
    vlAcc,
    resAcc,
    ta0Acc,
    psBaseAcc,
    psQuoteAcc,
    ataWsolAcc,
    ataBrokerAcc,
    ataLstAcc,
  ] = await conn.getMultipleAccountsInfo(
    [sp.validatorList, sp.reserveStake, ta0Pda, psBaseVault, psQuoteVault, ataWsol, ataBroker, ataLst],
    'confirmed',
  )
  if (!vlAcc || !resAcc || !ta0Acc || !psBaseAcc || !psQuoteAcc) {
    throw new Error('Missing validatorList, reserveStake, tickArray, or PumpSwap vault account')
  }

  const validators = parseValidatorListData(vlAcc.data)
  const valPairs = validatorStakePairs(LST_8W_STAKE_POOL, validators)
  const needsEpochCrank = Number(sp.lastUpdateEpoch) < epochInfo.epoch
  const hasTransient = validators.some((v) => v.transientStakeLamports > 0n)
  const reserveLiquidSol = resAcc.lamports / LAMPORTS_PER_SOL
  const solWdFeeBps =
    sp.solWithdrawalFee.denominator > 0n
      ? (Number(sp.solWithdrawalFee.numerator) * 10_000) / Number(sp.solWithdrawalFee.denominator)
      : 0

  // Decode exact initialized upper tick inside cmjPwV9U DynamicTickArray
  const taBuf = ta0Acc.data
  const taStart = taBuf.readInt32LE(8)
  const bitmap = taBuf.readBigUInt64LE(44) | (taBuf.readBigUInt64LE(52) << 64n)
  let upperTick = taStart + 88 * wp.tickSpacing
  for (let i = 0; i < 88; i++) {
    if (((bitmap >> BigInt(i)) & 1n) === 1n) {
      const t = taStart + i * wp.tickSpacing
      if (t > wp.tickCurrentIndex) {
        upperTick = t
        break
      }
    }
  }

  const Q64 = 1n << 64n
  const sqrtCur = wp.sqrtPrice
  const sqrtUpper = tickIndexToSqrtPriceX64(upperTick)
  const L = wp.liquidity
  const psBaseRes = psBaseAcc.data.readBigUInt64LE(64)
  const psQuoteVaultRes = psQuoteAcc.data.readBigUInt64LE(64)
  // PumpSwap graduated pools carry virtual_quote_reserves (u64le) at offset 245 in Pool account data!
  const psVirtualQuoteRes = pswapAcc.data.length >= 253 ? pswapAcc.data.readBigUInt64LE(245) : 0n
  const psQuoteRes = psQuoteVaultRes + psVirtualQuoteRes
  const PSWAP_TOTAL_FEE_BPS = 125 // 2bp LP + 93bp protocol + 30bp coin_creator (verified via GetFeesWithQuoteMint)

  // Optimize exact broker input across [2%..fillBps%] of single-tick range against TRUE effective PumpSwap reserves
  const maxBrokerNet = L > 0n && sqrtUpper > sqrtCur ? (L * (sqrtUpper - sqrtCur)) / Q64 : 0n
  const maxBrokerGross =
    maxBrokerNet > 0n ? (maxBrokerNet * 1_000_000n) / BigInt(1_000_000 - wp.feeRate) : 0n

  let bestProfit = -Infinity
  let bestBrokerAtoms = 0n
  let bestSolIn = 0
  let bestGross8wAtoms = 0n
  let bestSpendable8wAtoms = 0n
  let bestSolOut = 0

  const stepBps = 100
  for (let bps = 200; bps <= fillBps; bps += stepBps) {
    const bIn = (maxBrokerGross * BigInt(bps)) / 10_000n
    if (bIn <= 0n || bIn >= psBaseRes) continue
    const solInNet = Number((psQuoteRes * bIn) / (psBaseRes - bIn)) / 1e9
    const solIn = solInNet * (1 + PSWAP_TOTAL_FEE_BPS / 10_000)
    // Exact Orca SwapV2 exactIn = bIn (aToB=false)
    const bNet = (bIn * BigInt(1_000_000 - wp.feeRate)) / 1_000_000n
    const sqrtNext = sqrtCur + (bNet * Q64) / L
    const sqrtEff = sqrtNext >= sqrtUpper ? sqrtUpper - 1n : sqrtNext
    const gross8w = (L * (sqrtEff - sqrtCur) * Q64) / (sqrtCur * sqrtEff)
    const t22Fee = calcT22FeeCeil(gross8w, lstFee.bps)
    const spendable8w = gross8w - t22Fee
    const solOut =
      (Number(spendable8w) / 1e9) * sp.navSolPerToken * (1 - solWdFeeBps / 10_000)
    const profit = solOut - solIn
    if (profit > bestProfit) {
      bestProfit = profit
      bestBrokerAtoms = bIn
      bestSolIn = solIn
      bestGross8wAtoms = gross8w
      bestSpendable8wAtoms = spendable8w
      bestSolOut = solOut
    }
  }

  // Exact safety cushion on maxQuoteAmountIn (5% above estSolIn; excess immediately unwrapped back to 331n!)
  const maxSolInLamports = BigInt(Math.ceil(bestSolIn * 1.05 * LAMPORTS_PER_SOL))

  const plan: LstArbPlan = {
    eligible: bestProfit > MIN_NET_PROFIT_LAMPORTS / LAMPORTS_PER_SOL && bestSpendable8wAtoms > 0n && reserveLiquidSol > bestSolOut + 0.05,
    reason:
      bestProfit > MIN_NET_PROFIT_LAMPORTS / LAMPORTS_PER_SOL
        ? `Risk-free +${(bestProfit * 1e3).toFixed(2)} mSOL edge (${round((bestSolOut / Math.max(1e-9, bestSolIn) - 1) * 100, 1)}% instant ROI)`
        : `Dislocation closed or unprofitable (estProfit=${bestProfit.toFixed(6)} SOL)`,
    epoch: epochInfo.epoch,
    stakePoolLastUpdateEpoch: Number(sp.lastUpdateEpoch),
    needsEpochCrank,
    navSolPerLst: round(sp.navSolPerToken, 6),
    reserveLiquidSol: round(reserveLiquidSol, 6),
    lstT22FeeBps: lstFee.bps,
    solWithdrawalFeeBps: round(solWdFeeBps, 2),
    orcaTickCurrent: wp.tickCurrentIndex,
    orcaUpperTick: upperTick,
    orcaLiquidity: L.toString(),
    orcaFeeRateBps: wp.feeRate / 100,
    pswapBaseReserves: psBaseRes.toString(),
    pswapQuoteReserves: psQuoteRes.toString(),
    exactBrokerOutAtoms: bestBrokerAtoms.toString(),
    maxSolInLamports: maxSolInLamports.toString(),
    estSolIn: round(bestSolIn, 6),
    estGross8wAtoms: bestGross8wAtoms.toString(),
    estSpendable8wAtoms: bestSpendable8wAtoms.toString(),
    estSolOut: round(bestSolOut, 6),
    estNetProfitSol: round(Math.max(0, bestProfit), 6),
  }

  if (!plan.eligible) {
    const rep: LstArbExecutionReport = {
      version: LST_ARB_VERSION,
      updatedAt: new Date().toISOString(),
      dryRun,
      slot: epochInfo.absoluteSlot,
      feePayer: payer.toBase58(),
      status: 'skipped',
      reason: plan.reason,
      txVersion: 1,
      txBytes: 0,
      cu: 0,
      sigVerify: true,
      concurrentBalanceMoved: false,
      pre331Sol: 0,
      post331Sol: 0,
      net331SolDeltaLamports: 0,
      net331SolDelta: 0,
      tempAtasAllClosed: true,
      allHardGatesPassed: false,
      gateFailures: [plan.reason],
      sig: null,
      plan,
      flyReadOnlyAudit: flyAudit,
    }
    writeJsonAtomic(LST_ARB_STATE_FILE, rep)
    return rep
  }

  // First do a fast read-only probe of Leg 1 + Leg 2 so we get the EXACT on-chain spendable 8wZuSE atoms
  // (immune to 1-2 atom concentrated-liquidity integer rounding between JS BigInt and Rust u128!)
  const wsolPreExists = Boolean(ataWsolAcc)
  const brokerPreExists = Boolean(ataBrokerAcc)
  const lstPreExists = Boolean(ataLstAcc)

  const buildLegs1And2 = (): TransactionInstruction[] => {
    const out: TransactionInstruction[] = []
    if (!wsolPreExists) {
      out.push(createAssociatedTokenAccountIdempotentInstruction(payer, ataWsol, payer, WSOL_MINT, TOKEN_PROGRAM, ATA_PROGRAM))
    }
    if (!brokerPreExists) {
      out.push(createAssociatedTokenAccountIdempotentInstruction(payer, ataBroker, payer, BROKER_MINT, TOKEN_2022_PROGRAM, ATA_PROGRAM))
    }
    if (!lstPreExists) {
      out.push(createAssociatedTokenAccountIdempotentInstruction(payer, ataLst, payer, LST_8W_MINT, TOKEN_2022_PROGRAM, ATA_PROGRAM))
    }
    out.push(
      SystemProgram.transfer({ fromPubkey: payer, toPubkey: ataWsol, lamports: maxSolInLamports }),
      createSyncNativeInstruction(ataWsol, TOKEN_PROGRAM),
      ixPumpSwapBuy({
        pool: PSWAP_UQ72_POOL,
        user: payer,
        baseMint: BROKER_MINT,
        quoteMint: WSOL_MINT,
        userBaseAta: ataBroker,
        userQuoteAta: ataWsol,
        poolBaseVault: psBaseVault,
        poolQuoteVault: psQuoteVault,
        protocolFeeRecipient: protoFeeRecipient,
        buybackFeeRecipient,
        baseTokenProgram: TOKEN_2022_PROGRAM,
        quoteTokenProgram: TOKEN_PROGRAM,
        coinCreator: psCoinCreator,
        baseAmountOut: bestBrokerAtoms,
        maxQuoteAmountIn: maxSolInLamports,
      }),
      ixSwapV2({
        whirlpool: ORCA_CMJPW_POOL,
        tokenAuthority: payer,
        tokenMintA: LST_8W_MINT,
        tokenMintB: BROKER_MINT,
        tokenProgramA: TOKEN_2022_PROGRAM,
        tokenProgramB: TOKEN_2022_PROGRAM,
        tokenOwnerAccountA: ataLst,
        tokenVaultA: wp.tokenVaultA,
        tokenOwnerAccountB: ataBroker,
        tokenVaultB: wp.tokenVaultB,
        tickArray0: ta0Pda,
        tickArray1: ta1Pda,
        tickArray2: ta2Pda,
        oracle: deriveOraclePda(ORCA_CMJPW_POOL),
        amount: bestBrokerAtoms,
        otherAmountThreshold: (bestSpendable8wAtoms * 98n) / 100n,
        sqrtPriceLimit: sqrtUpper,
        amountSpecifiedIsInput: true,
        aToB: false,
      }),
    )
    return out
  }

  // Probe exact Leg 2 spendable 8wZuSE atoms from live RPC simulation!
  const probeBh = await rpcCall<{ value: { blockhash: string } }>('getLatestBlockhash', [{ commitment: 'confirmed' }])
  const probeCompiled = buildV1Transaction({
    feePayer: payer,
    recentBlockhash: probeBh.value.blockhash,
    instructions: buildLegs1And2(),
    config: { priorityFeeLamports: DEFAULT_PRIO_FEE_LAMPORTS, computeUnitLimit: 250_000 },
    signers: [manager],
  })
  const probeSim = await rpcCall<{
    value: { err: unknown; logs?: string[]; accounts?: Array<{ data: [string, string] } | null> }
  }>('simulateTransaction', [
    Buffer.from(probeCompiled.serializedTx).toString('base64'),
    {
      encoding: 'base64',
      sigVerify: true,
      replaceRecentBlockhash: false,
      commitment: 'confirmed',
      accounts: { encoding: 'base64', addresses: [ataLst.toBase58(), ataBroker.toBase58()] },
    },
  ])
  if (probeSim.value.err || !probeSim.value.accounts?.[0]?.data?.[0]) {
    const errMsg = `Leg 1+2 probe failed: ${JSON.stringify(probeSim.value.err)}`
    log(`[lst-arb] ${errMsg}`)
    for (const l of (probeSim.value.logs ?? []).slice(-10)) log(`  | ${l}`)
    throw new Error(errMsg)
  }
  const lstAfterLeg2Buf = Buffer.from(probeSim.value.accounts[0].data[0], 'base64')
  // In Token-2022, TransferChecked already deducts transfer fee into the extension's withheld_amount;
  // therefore data[64..72] (`amount`) IS the exact spendable balance to redeem 100% via WithdrawSol!
  const exactSpendable8w = lstAfterLeg2Buf.readBigUInt64LE(64)
  let lstWithheldAfterLeg2 = 0n
  if (lstAfterLeg2Buf.length > 166 && lstAfterLeg2Buf[165] === 2) {
    let off = 166
    while (off + 4 <= lstAfterLeg2Buf.length) {
      const t = lstAfterLeg2Buf.readUInt16LE(off)
      const l = lstAfterLeg2Buf.readUInt16LE(off + 2)
      if (t === 0) break
      if (t === 2) {
        lstWithheldAfterLeg2 = lstAfterLeg2Buf.readBigUInt64LE(off + 4)
        break
      }
      off += 4 + l
    }
  }
  plan.estGross8wAtoms = (exactSpendable8w + lstWithheldAfterLeg2).toString()
  plan.estSpendable8wAtoms = exactSpendable8w.toString()

  // Assemble the COMPLETE 1-TX atomic v1 transaction (Legs 1 + 2 + 3 + full zero-rent ATA cleanup!)
  const fullIxs: TransactionInstruction[] = [...buildLegs1And2()]
  const tempAtasToVerifyClosed: PublicKey[] = []

  // Immediately close temp 100xbroker ATA (0 balance left!)
  if (!brokerPreExists) {
    fullIxs.push(createCloseAccountInstruction(ataBroker, payer, payer, [], TOKEN_2022_PROGRAM))
    tempAtasToVerifyClosed.push(ataBroker)
  }

  // Leg 3: Epoch crank (if needed) + SP12tWFx::WithdrawSol -> native SOL directly into 331n!
  if (needsEpochCrank) {
    fullIxs.push(
      ixUpdateValidatorListBalance({
        stakePool: LST_8W_STAKE_POOL,
        validatorList: sp.validatorList,
        reserveStake: sp.reserveStake,
        validatorPairs: valPairs,
        noMerge: hasTransient,
      }),
      ixUpdateStakePoolBalance({
        stakePool: LST_8W_STAKE_POOL,
        validatorList: sp.validatorList,
        reserveStake: sp.reserveStake,
        managerFeeAccount: sp.managerFeeAccount,
        poolMint: LST_8W_MINT,
      }),
    )
  }
  fullIxs.push(
    ixWithdrawSol({
      stakePool: LST_8W_STAKE_POOL,
      reserveStake: sp.reserveStake,
      burner: payer,
      burnerTokenAccount: ataLst,
      recipientSol: payer,
      managerFeeAccount: sp.managerFeeAccount,
      poolMint: LST_8W_MINT,
      poolTokens: exactSpendable8w,
    }),
  )

  // Flush withheld T22 fee from temp 8wZuSE ATA to mint & close temp 8wZuSE ATA -> 0 stranded rent!
  if (!lstPreExists) {
    fullIxs.push(
      ixHarvestWithheldToMint2022(LST_8W_MINT, [ataLst]),
      createCloseAccountInstruction(ataLst, payer, payer, [], TOKEN_2022_PROGRAM),
    )
    tempAtasToVerifyClosed.push(ataLst)
  }

  // Unwrap remaining WSOL + recover WSOL ATA rent straight back to 331n!
  if (!wsolPreExists) {
    fullIxs.push(createCloseAccountInstruction(ataWsol, payer, payer, [], TOKEN_PROGRAM))
    tempAtasToVerifyClosed.push(ataWsol)
  }

  // Atomic 1% SOL proceeds split -> Fy61NW... on realized risk-free arb profit inside the same v1 tx!
  const estGrossProfitLamports = BigInt(Math.max(0, Math.round(plan.estNetProfitSol * LAMPORTS_PER_SOL)))
  const proceedsSplitPlan = buildAtomicProceedsSplitIx(payer, estGrossProfitLamports, {
    source: 'lst_arb',
    includePending: true,
    maxSendLamports: estGrossProfitLamports / 2n,
  })
  if (proceedsSplitPlan.ix) {
    fullIxs.push(proceedsSplitPlan.ix)
  }

  // Tight preBefore -> simulateTransaction(sigVerify: true) -> preAfter bracket (up to 2 attempts on concurrent Keeper wave!)
  const inspectAddrs = [payer.toBase58(), ...tempAtasToVerifyClosed.map((p) => p.toBase58())]
  let pre331Lamports = 0
  let bhResp!: { value: { blockhash: string; lastValidBlockHeight: number } }
  let compiled!: ReturnType<typeof buildV1Transaction>
  let wire!: ReturnType<typeof inspectV1TransactionWire>
  let sigLocalOk = false
  let txBase64 = ''
  let simVal!: {
    err: unknown
    unitsConsumed?: number
    logs?: string[]
    accounts?: Array<{ lamports: number; data: [string, string] } | null>
  }
  let concurrentBalanceMoved = false

  for (let attempt = 0; attempt < 2; attempt++) {
    const [preBefore, bh] = await Promise.all([
      rpcCall<{ value: Array<{ lamports: number } | null> }>('getMultipleAccounts', [
        inspectAddrs,
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
      rpcCall<{ value: { blockhash: string; lastValidBlockHeight: number } }>('getLatestBlockhash', [
        { commitment: 'confirmed' },
      ]),
    ])
    bhResp = bh
    pre331Lamports = Number(preBefore.value[0]?.lamports ?? 0)

    compiled = buildV1Transaction({
      feePayer: payer,
      recentBlockhash: bhResp.value.blockhash,
      instructions: fullIxs,
      config: {
        priorityFeeLamports: DEFAULT_PRIO_FEE_LAMPORTS,
        computeUnitLimit: DEFAULT_CU_LIMIT,
        loadedAccountsDataSizeLimit: 67_108_864,
      },
      signers: [manager],
    })
    wire = inspectV1TransactionWire(compiled.serializedTx)
    sigLocalOk =
      compiled.signatures.length === 1 &&
      verifyV1Signature(compiled.messageBytes, compiled.signatures[0]!, payer)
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
        accounts: { encoding: 'base64', addresses: inspectAddrs },
      },
    ])
    simVal = simResp.value

    const preAfter = await rpcCall<{ value: Array<{ lamports: number } | null> }>('getMultipleAccounts', [
      inspectAddrs,
      { encoding: 'base64', commitment: 'confirmed' },
    ])
    concurrentBalanceMoved = Number(preAfter.value[0]?.lamports ?? 0) !== pre331Lamports
    if (!concurrentBalanceMoved) break
    if (attempt === 0) {
      log('[lst-arb] concurrent 331n balance move during sim — retrying cleanly...')
      await sleep(750)
    }
  }

  const postAccs = simVal.accounts ?? []
  const post331Lamports = Number(postAccs[0]?.lamports ?? pre331Lamports)
  const netDeltaLamports = post331Lamports - pre331Lamports
  const tempAtasAllClosed = tempAtasToVerifyClosed.every((_, idx) => {
    const a = postAccs[idx + 1]
    return a === null || a === undefined || a.lamports === 0
  })

  const minPostSol = dryRun ? MIN_POST_331_SOL_DRY : MIN_POST_331_SOL_LIVE
  const gateFailures: string[] = []
  if (concurrentBalanceMoved) gateFailures.push('CONCURRENT_BALANCE_MOVED')
  if (wire.version !== 1) gateFailures.push('txVersion !== 1')
  if (compiled.txBytesLength > V1_MAX_TX_BYTES) gateFailures.push(`txBytes ${compiled.txBytesLength} > ${V1_MAX_TX_BYTES}`)
  if (wire.feePayer !== payer.toBase58()) gateFailures.push('feePayer !== 331n')
  if (!sigLocalOk) gateFailures.push('local Ed25519 signature check failed')
  if (simVal.err !== null) gateFailures.push(`RPC sigVerify sim error: ${JSON.stringify(simVal.err)}`)
  if (!tempAtasAllClosed) gateFailures.push('temp ATA(s) not closed post-tx')
  if (netDeltaLamports < MIN_NET_PROFIT_LAMPORTS) {
    gateFailures.push(`net331Delta=${netDeltaLamports} lam < min +${MIN_NET_PROFIT_LAMPORTS} lam`)
  }
  if (post331Lamports / LAMPORTS_PER_SOL < minPostSol) {
    gateFailures.push(`post331Sol=${(post331Lamports / LAMPORTS_PER_SOL).toFixed(4)} < ${minPostSol}`)
  }

  const allHardGatesPassed = gateFailures.length === 0
  const cu = Number(simVal.unitsConsumed ?? 0)

  if (!allHardGatesPassed) {
    log(`[lst-arb] GATE FAILED: ${gateFailures.join('; ')}`)
    for (const l of (simVal.logs ?? []).slice(-12)) log(`  | ${l}`)
    const rep: LstArbExecutionReport = {
      version: LST_ARB_VERSION,
      updatedAt: new Date().toISOString(),
      dryRun,
      slot: epochInfo.absoluteSlot,
      feePayer: payer.toBase58(),
      status: 'failed',
      reason: gateFailures.join('; '),
      txVersion: 1,
      txBytes: compiled.txBytesLength,
      cu,
      sigVerify: true,
      concurrentBalanceMoved,
      pre331Sol: round(pre331Lamports / LAMPORTS_PER_SOL, 6),
      post331Sol: round(post331Lamports / LAMPORTS_PER_SOL, 6),
      net331SolDeltaLamports: netDeltaLamports,
      net331SolDelta: round(netDeltaLamports / LAMPORTS_PER_SOL, 6),
      tempAtasAllClosed,
      allHardGatesPassed: false,
      gateFailures,
      sig: null,
      plan,
      flyReadOnlyAudit: flyAudit,
    }
    writeJsonAtomic(LST_ARB_STATE_FILE, rep)
    return rep
  }

  log(
    `[lst-arb] v1 SIM OK (sigVerify=true, ${dryRun ? 'DRY-RUN' : 'BROADCASTING'}) ` +
      `bytes=${compiled.txBytesLength} cu=${cu} 331n=${(pre331Lamports / 1e9).toFixed(6)}->${(post331Lamports / 1e9).toFixed(6)} ` +
      `NET=+${(netDeltaLamports / 1e9).toFixed(6)} SOL (+${netDeltaLamports} lam) tempAtasClosed=${tempAtasAllClosed}`,
  )

  if (dryRun) {
    const rep: LstArbExecutionReport = {
      version: LST_ARB_VERSION,
      updatedAt: new Date().toISOString(),
      dryRun: true,
      slot: epochInfo.absoluteSlot,
      feePayer: payer.toBase58(),
      status: 'simulated_pass',
      reason: `v1 SIM OK (sigVerify=true): risk-free +${(netDeltaLamports / 1e9).toFixed(6)} SOL net profit, 0 stranded ATA rent`,
      txVersion: 1,
      txBytes: compiled.txBytesLength,
      cu,
      sigVerify: true,
      concurrentBalanceMoved: false,
      pre331Sol: round(pre331Lamports / LAMPORTS_PER_SOL, 6),
      post331Sol: round(post331Lamports / LAMPORTS_PER_SOL, 6),
      net331SolDeltaLamports: netDeltaLamports,
      net331SolDelta: round(netDeltaLamports / LAMPORTS_PER_SOL, 6),
      tempAtasAllClosed: true,
      allHardGatesPassed: true,
      gateFailures: [],
      sig: null,
      plan,
      flyReadOnlyAudit: flyAudit,
    }
    writeJsonAtomic(LST_ARB_STATE_FILE, rep)
    return rep
  }

  // LIVE BROADCAST of verified Solana Transaction v1
  const sig = await rpcCall<string>('sendTransaction', [
    txBase64,
    { encoding: 'base64', skipPreflight: true, maxRetries: 0 },
  ])
  log(`[lst-arb] SENT v1 tx ${sig}`)
  const conf = await confirmByPolling(
    conn,
    sig,
    bhResp.value.lastValidBlockHeight,
    90_000,
    Buffer.from(compiled.serializedTx),
  )
  if (conf.err) {
    throw new Error(`LST arb tx failed (${sig}): ${JSON.stringify(conf.err)}`)
  }
  log(`[lst-arb] CONFIRMED ${sig} (+${(netDeltaLamports / 1e9).toFixed(6)} SOL pure risk-free profit -> 331n!)`)
  if (proceedsSplitPlan.sendLamports > 0n || proceedsSplitPlan.splitLamports > 0n) {
    recordAtomicProceedsSplit({
      source: 'lst_arb',
      grossLamports: BigInt(Math.max(0, netDeltaLamports)) + proceedsSplitPlan.sendLamports,
      sentLamports: proceedsSplitPlan.sendLamports,
      splitLamports: proceedsSplitPlan.splitLamports,
      signature: sig,
      label: 'lst-nav-dislocation-arb',
      idempotencyKey: sig,
      dryRun: false,
    })
    log(
      `[lst-arb] PROCEEDS SPLIT 1%: sent=${(Number(proceedsSplitPlan.sendLamports) / 1e9).toFixed(6)} SOL -> ${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 8)}.. (atomic in ${sig.slice(0, 12)}..)`,
    )
  }

  const rep: LstArbExecutionReport = {
    version: LST_ARB_VERSION,
    updatedAt: new Date().toISOString(),
    dryRun: false,
    slot: epochInfo.absoluteSlot,
    feePayer: payer.toBase58(),
    status: 'confirmed_live',
    reason: `CONFIRMED ${sig}: +${(netDeltaLamports / 1e9).toFixed(6)} SOL net risk-free profit, 0 stranded ATA rent`,
    txVersion: 1,
    txBytes: compiled.txBytesLength,
    cu,
    sigVerify: true,
    concurrentBalanceMoved: false,
    pre331Sol: round(pre331Lamports / LAMPORTS_PER_SOL, 6),
    post331Sol: round(post331Lamports / LAMPORTS_PER_SOL, 6),
    net331SolDeltaLamports: netDeltaLamports,
    net331SolDelta: round(netDeltaLamports / LAMPORTS_PER_SOL, 6),
    tempAtasAllClosed: true,
    allHardGatesPassed: true,
    gateFailures: [],
    sig,
    plan,
    flyReadOnlyAudit: flyAudit,
  }
  writeJsonAtomic(LST_ARB_STATE_FILE, rep)
  return rep
}

// ------------------------------------------------------------------- CLI entrypoint
async function cliMain() {
  const { dryRun, fillBps } = parseLstArbCli(process.argv.slice(2))
  log(`=== 31_lst_nav_dislocation_arb v${LST_ARB_VERSION} (${dryRun ? 'DRY-RUN' : 'LIVE'}, fillBps=${fillBps}) ===`)
  const rep = await runLstNavDislocationArb({ dryRun, fillBps })
  log(`[fly-audit] ${rep.flyReadOnlyAudit.verdict}`)
  log(
    `[result] status=${rep.status} txV=${rep.txVersion} bytes=${rep.txBytes} cu=${rep.cu} ` +
      `net331=+${rep.net331SolDelta.toFixed(6)} SOL (+${rep.net331SolDeltaLamports} lam) ` +
      `tempAtasClosed=${rep.tempAtasAllClosed} gates=${rep.allHardGatesPassed} | ${rep.reason}`,
  )
  if (rep.status === 'failed') process.exitCode = 1
}

if (import.meta.main) {
  cliMain().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
