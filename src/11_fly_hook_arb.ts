#!/usr/bin/env bun
/**
 * 11_fly_hook_arb.ts — FLY (7C95pQAt) TransferHook Audit & Atomic 0%-Fee Triangular Arb Tool.
 *
 * Inspects the Token-2022 extensions and TransferHook program of FLY (7C95pQAt...) across our
 * 12N-controlled Orca Whirlpools:
 *   - B9jiKecdvVtfBC4kkMnokKKhKXZrPrZA4eQpWVTtPduZ  (SOL / FLY, Splash ts=32896)
 *   - FqQesD6AyRCQz9bpdHyaKbfg7sbQeEMnwkwwp9hPy273  (FLY / USDC, Splash ts=32896)
 *   - BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ  (SOL / USDC, Splash ts=32896)
 *   - Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE  (Orca canonical SOL / USDC, 4bp)
 *
 * HARD GUARDRAILS:
 *   - DRY-RUN SIMULATION ONLY by default (`sigVerify: true`). `--dry-run` ALWAYS wins over `--execute`.
 *   - Fails CLOSED before any live broadcast if:
 *       1. TransferHook ProgramData is closed/unexecutable or mint has unsafe extensions
 *          (FreezeAuthority, PermanentDelegate, MintCloseAuthority, unexpected TransferFee).
 *       2. Operator wallet (331) native SOL would drop below 0.205 SOL (accounting for input,
 *          WSOL + Token-2022 FLY ATA rent, and tx fees).
 *       3. Projected net profit after ATA rent & fees is below `minNetProfitLamports`.
 *       4. Atomic V0 transaction exceeds 1,232 bytes or fails `sigVerify: true` simulation.
 *   - Atomic fee restore: `setFeeRate(0)` and `setFeeRate(origFeeRate)` ALWAYS live inside the
 *     exact same atomic transaction so pool fees can NEVER be left at 0.
 *
 * Usage:
 *   bun run src/11_fly_hook_arb.ts --dry-run
 *   bun run src/11_fly_hook_arb.ts --dry-run --route canonical --amount-sol 0.50
 *   bun run src/11_fly_hook_arb.ts --dry-run --route bsdd --min-profit-sol 0.05 --json
 *   bun run src/11_fly_hook_arb.ts --execute --alt <ALT_PUBKEY> --min-profit-sol 0.05
 */
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Signer,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
  createTransferCheckedInstruction,
} from '@solana/spl-token'
import {
  MEMO_PROGRAM,
  ORCA_WHIRLPOOL_PROGRAM,
  SOL_USDC_ORACLE_POOL,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
} from './config'
import { confirmByPolling, createConnection, log } from './tx'
import {
  DISC,
  ParsedWhirlpool,
  Q64,
  deriveAta,
  deriveOraclePda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixSetFeeRate,
  parseWhirlpool,
  sqrtPriceX64ToPrice,
} from './whirlpool'

// ------------------------------------------------------------------- on-chain constants
export const POOL_SOL_FLY = new PublicKey('B9jiKecdvVtfBC4kkMnokKKhKXZrPrZA4eQpWVTtPduZ')
export const POOL_FLY_USDC = new PublicKey('FqQesD6AyRCQz9bpdHyaKbfg7sbQeEMnwkwwp9hPy273')
export const POOL_SOL_USDC_12N = new PublicKey('BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ')
export const POOL_SOL_USDC_CANONICAL = SOL_USDC_ORACLE_POOL
export const FLY_MINT = new PublicKey('7C95pQAtX8M2U97Txut8JSKUp7VLJVyPVEL7xknUAWFy')
const BPF_LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')

// Orca Whirlpool sqrtPrice limits
const MIN_SQRT_PRICE = 4295048016n
const MAX_SQRT_PRICE = 79226673515401279992447579055n

// Hard guardrails
const MIN_SOL_RESERVE_LAMPORTS = 205_000_000n // Strictly >= 0.205 SOL on 331 (keeper reserve 0.180 SOL)
const RENT_WSOL_ATA_LAMPORTS = 2_039_280n // 165-byte SPL Token account
const RENT_FLY_ATA_LAMPORTS = 2_074_080n // 170-byte Token-2022 ATA (ImmutableOwner + TransferHookAccount)
const BASE_TX_FEE_BUFFER_LAMPORTS = 500_000n // Conservative base + priority fee reserve
const MAX_TX_BYTES = 1232
const DEFAULT_MIN_NET_PROFIT_LAMPORTS = 50_000_000n // 0.05 SOL default strict floor
const DEFAULT_PRIO_FEE_MICRO_LAMPORTS = Number(process.env.PRIO_FEE ?? '5000')
const DEFAULT_CU_LIMIT = 500_000
const MAX_HEAP_FRAME_BYTES = 256 * 1024 // 256 KB Solana max

// Orca AccountsType enum for RemainingAccountsInfo
const ACCOUNTS_TYPE_TRANSFER_HOOK_A = 0
const ACCOUNTS_TYPE_TRANSFER_HOOK_B = 1

// Token-2022 TLV extension type IDs
const T22_EXT_TRANSFER_FEE_CONFIG = 1
const T22_EXT_MINT_CLOSE_AUTHORITY = 3
const T22_EXT_DEFAULT_ACCOUNT_STATE = 6
const T22_EXT_NON_TRANSFERABLE = 9
const T22_EXT_PERMANENT_DELEGATE = 12
const T22_EXT_TRANSFER_HOOK = 14
const T22_EXT_METADATA_POINTER = 18
const T22_EXT_TOKEN_METADATA = 19

// ------------------------------------------------------------------- encoding helpers
function u32le(v: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(v, 0)
  return b
}
function u64le(v: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v, 0)
  return b
}
function u128le(v: bigint): Buffer {
  const b = Buffer.alloc(16)
  b.writeBigUInt64LE(v & 0xffffffffffffffffn, 0)
  b.writeBigUInt64LE(v >> 64n, 8)
  return b
}

function fmtSol(lamports: bigint, digits = 6): string {
  const sign = lamports < 0n ? '-' : ''
  const abs = lamports < 0n ? -lamports : lamports
  return `${sign}${(Number(abs) / LAMPORTS_PER_SOL).toFixed(digits)}`
}

// ------------------------------------------------------------------- CLI parser
type RouteKind = 'canonical' | 'bsdd'

interface CliOpts {
  dryRun: boolean
  execute: boolean
  route: RouteKind
  amountSol: number | null
  minNetProfitLamports: bigint
  alt: PublicKey | null
  json: boolean
}

function parseCli(argv: string[]): CliOpts {
  const hasFlag = (f: string) => argv.includes(f)
  const getOpt = (f: string) => {
    const i = argv.indexOf(f)
    return i >= 0 ? argv[i + 1] : undefined
  }

  // Safety invariant: --dry-run ALWAYS wins over --execute (even if both are passed)
  const dryRun = hasFlag('--dry-run') || !hasFlag('--execute')
  const execute = hasFlag('--execute') && !dryRun

  const routeRaw = (getOpt('--route') ?? 'canonical').toLowerCase()
  if (routeRaw !== 'canonical' && routeRaw !== 'bsdd') {
    throw new Error(`Invalid --route "${routeRaw}" (expected "canonical" or "bsdd")`)
  }

  const amountRaw = getOpt('--amount-sol')
  let amountSol: number | null = null
  if (amountRaw !== undefined) {
    amountSol = Number(amountRaw)
    if (!Number.isFinite(amountSol) || amountSol <= 0) {
      throw new Error(`Invalid --amount-sol: ${amountRaw}`)
    }
  }

  let minNetProfitLamports = DEFAULT_MIN_NET_PROFIT_LAMPORTS
  const minLamportsRaw = getOpt('--min-profit-lamports')
  const minSolRaw = getOpt('--min-profit-sol')
  if (minLamportsRaw !== undefined) {
    if (!/^\d+$/.test(minLamportsRaw)) {
      throw new Error(`Invalid --min-profit-lamports: ${minLamportsRaw}`)
    }
    minNetProfitLamports = BigInt(minLamportsRaw)
  } else if (minSolRaw !== undefined) {
    const v = Number(minSolRaw)
    if (!Number.isFinite(v) || v < 0) {
      throw new Error(`Invalid --min-profit-sol: ${minSolRaw}`)
    }
    minNetProfitLamports = BigInt(Math.round(v * LAMPORTS_PER_SOL))
  }

  const altRaw = getOpt('--alt')
  const alt = altRaw ? new PublicKey(altRaw) : null

  return {
    dryRun,
    execute,
    route: routeRaw,
    amountSol,
    minNetProfitLamports,
    alt,
    json: hasFlag('--json'),
  }
}

// ------------------------------------------------------------------- on-chain parsers
interface ParsedWhirlpoolsConfig {
  feeAuthority: PublicKey
  collectProtocolFeesAuthority: PublicKey
  rewardEmissionsSuperAuthority: PublicKey
  defaultProtocolFeeRate: number
}

function parseWhirlpoolsConfig(data: Buffer): ParsedWhirlpoolsConfig {
  if (data.length < 106) throw new Error(`Invalid WhirlpoolsConfig length: ${data.length}`)
  return {
    feeAuthority: new PublicKey(data.subarray(8, 40)),
    collectProtocolFeesAuthority: new PublicKey(data.subarray(40, 72)),
    rewardEmissionsSuperAuthority: new PublicKey(data.subarray(72, 104)),
    defaultProtocolFeeRate: data.readUInt16LE(104),
  }
}

interface ExtraAccountMetaEntry {
  index: number
  discriminator: number
  pubkey: PublicKey
  isSigner: boolean
  isWritable: boolean
  owner: string | null
  executable: boolean
  dataLen: number
}

interface FlyMintAudit {
  mint: string
  ownerProgram: string
  decimals: number
  supply: string
  mintAuthority: string | null
  freezeAuthority: string | null
  extensionTypes: number[]
  transferFeeBps: number
  permanentDelegate: string | null
  mintCloseAuthority: string | null
  defaultAccountState: number | null
  nonTransferable: boolean
  metadataName: string | null
  metadataSymbol: string | null
  metadataUpdateAuth: string | null
  transferHookAuthority: string | null
  transferHookProgramId: string | null
  hookProgramExecutable: boolean
  hookProgramDataAddress: string | null
  hookProgramDataExists: boolean
  hookUpgradeAuthority: string | null
  hookCloseTxSignature: string | null
  hookCloseSlot: number | null
  hookCloseTimeUtc: string | null
  extraAccountMetaListPda: string | null
  extraAccountMetaListExists: boolean
  hookAuthorityIsExtraMetaPda: boolean
  extraAccountMetas: ExtraAccountMetaEntry[]
  blockers: string[]
  warnings: string[]
}

function deriveExtraAccountMetaListPda(mint: PublicKey, hookProgramId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('extra-account-metas'), mint.toBuffer()],
    hookProgramId,
  )[0]
}

async function auditFlyMintAndHook(conn: Connection): Promise<FlyMintAudit> {
  const acc = await conn.getAccountInfo(FLY_MINT, 'confirmed')
  if (!acc || acc.data.length < 82) {
    throw new Error(`FLY mint account missing or malformed: ${FLY_MINT.toBase58()}`)
  }

  const data = acc.data
  const mintAuthOpt = data.readUInt32LE(0)
  const mintAuthority = mintAuthOpt === 1 ? new PublicKey(data.subarray(4, 36)).toBase58() : null
  const supply = data.readBigUInt64LE(36)
  const decimals = data[44]
  const freezeAuthOpt = data.readUInt32LE(46)
  const freezeAuthority = freezeAuthOpt === 1 ? new PublicKey(data.subarray(50, 82)).toBase58() : null

  const extensionTypes: number[] = []
  let transferFeeBps = 0
  let permanentDelegate: string | null = null
  let mintCloseAuthority: string | null = null
  let defaultAccountState: number | null = null
  let nonTransferable = false
  let metadataName: string | null = null
  let metadataSymbol: string | null = null
  let metadataUpdateAuth: string | null = null
  let transferHookAuthority: PublicKey | null = null
  let transferHookProgramId: PublicKey | null = null

  const ZERO_KEY = PublicKey.default
  if (data.length > 165 && data[165] === 1) {
    let off = 166
    while (off + 4 <= data.length) {
      const extType = data.readUInt16LE(off)
      const extLen = data.readUInt16LE(off + 2)
      if (extType === 0 && extLen === 0) break
      if (off + 4 + extLen > data.length) break
      const val = data.subarray(off + 4, off + 4 + extLen)
      extensionTypes.push(extType)

      if (extType === T22_EXT_TRANSFER_FEE_CONFIG && extLen >= 108) {
        // Newer TransferFee is at offset 90 (epoch: u64, maxFee: u64, bps: u16 => bps at 90+16=106)
        transferFeeBps = val.readUInt16LE(106)
      } else if (extType === T22_EXT_MINT_CLOSE_AUTHORITY && extLen >= 32) {
        const pk = new PublicKey(val.subarray(0, 32))
        if (!pk.equals(ZERO_KEY)) mintCloseAuthority = pk.toBase58()
      } else if (extType === T22_EXT_DEFAULT_ACCOUNT_STATE && extLen >= 1) {
        defaultAccountState = val[0]
      } else if (extType === T22_EXT_NON_TRANSFERABLE) {
        nonTransferable = true
      } else if (extType === T22_EXT_PERMANENT_DELEGATE && extLen >= 32) {
        const pk = new PublicKey(val.subarray(0, 32))
        if (!pk.equals(ZERO_KEY)) permanentDelegate = pk.toBase58()
      } else if (extType === T22_EXT_TRANSFER_HOOK && extLen >= 64) {
        const auth = new PublicKey(val.subarray(0, 32))
        const prog = new PublicKey(val.subarray(32, 64))
        if (!auth.equals(ZERO_KEY)) transferHookAuthority = auth
        if (!prog.equals(ZERO_KEY)) transferHookProgramId = prog
      } else if (extType === T22_EXT_TOKEN_METADATA && extLen >= 72) {
        const ua = new PublicKey(val.subarray(0, 32))
        metadataUpdateAuth = ua.equals(ZERO_KEY) ? null : ua.toBase58()
        let p = 64
        const readStr = () => {
          if (p + 4 > val.length) return ''
          const sl = val.readUInt32LE(p)
          p += 4
          if (p + sl > val.length) return ''
          const s = val.subarray(p, p + sl).toString('utf8')
          p += sl
          return s
        }
        metadataName = readStr()
        metadataSymbol = readStr()
      }

      off += 4 + extLen
    }
  }

  const blockers: string[] = []
  const warnings: string[] = []

  if (freezeAuthority) blockers.push(`UNSAFE_FREEZE_AUTHORITY: ${freezeAuthority}`)
  if (permanentDelegate) blockers.push(`UNSAFE_PERMANENT_DELEGATE: ${permanentDelegate}`)
  if (mintCloseAuthority) warnings.push(`MINT_CLOSE_AUTHORITY_PRESENT: ${mintCloseAuthority}`)
  if (nonTransferable) blockers.push('NON_TRANSFERABLE_MINT')
  if (defaultAccountState === 2) blockers.push('DEFAULT_ACCOUNT_STATE_FROZEN')
  if (transferFeeBps > 0) warnings.push(`T22_TRANSFER_FEE_BPS=${transferFeeBps}`)

  let hookProgramExecutable = false
  let hookProgramDataAddress: PublicKey | null = null
  let hookProgramDataExists = false
  let hookUpgradeAuthority: string | null = null
  let hookCloseTxSignature: string | null = null
  let hookCloseSlot: number | null = null
  let hookCloseTimeUtc: string | null = null
  let extraAccountMetaListPda: PublicKey | null = null
  let extraAccountMetaListExists = false
  let hookAuthorityIsExtraMetaPda = false
  const extraAccountMetas: ExtraAccountMetaEntry[] = []

  if (transferHookProgramId) {
    extraAccountMetaListPda = deriveExtraAccountMetaListPda(FLY_MINT, transferHookProgramId)
    hookAuthorityIsExtraMetaPda = Boolean(
      transferHookAuthority && transferHookAuthority.equals(extraAccountMetaListPda),
    )

    const [progAcc, extraAcc] = await conn.getMultipleAccountsInfo(
      [transferHookProgramId, extraAccountMetaListPda],
      'confirmed',
    )

    if (!progAcc || !progAcc.executable) {
      blockers.push(`HOOK_PROGRAM_NOT_EXECUTABLE: ${transferHookProgramId.toBase58()}`)
    } else {
      hookProgramExecutable = progAcc.executable
      if (progAcc.owner.equals(BPF_LOADER_UPGRADEABLE) && progAcc.data.length >= 36) {
        const loaderTag = progAcc.data.readUInt32LE(0)
        if (loaderTag === 2) {
          hookProgramDataAddress = new PublicKey(progAcc.data.subarray(4, 36))
          const pdAcc = await conn.getAccountInfo(hookProgramDataAddress, 'confirmed')
          if (!pdAcc) {
            hookProgramDataExists = false
            blockers.push(
              `HOOK_PROGRAMDATA_CLOSED: program=${transferHookProgramId.toBase58()} programData=${hookProgramDataAddress.toBase58()} is NULL (permanently closed -> UnsupportedProgramId)`,
            )
            // Fetch latest tx on ProgramData to document close slot & signature
            try {
              const sigs = await conn.getSignaturesForAddress(
                hookProgramDataAddress,
                { limit: 1 },
                'confirmed',
              )
              if (sigs.length > 0) {
                hookCloseTxSignature = sigs[0].signature
                hookCloseSlot = sigs[0].slot
                hookCloseTimeUtc = sigs[0].blockTime
                  ? new Date(sigs[0].blockTime * 1000).toISOString()
                  : null
              }
            } catch {
              /* non-fatal audit enrichment */
            }
          } else {
            hookProgramDataExists = true
            if (pdAcc.data.length >= 45 && pdAcc.data[12] === 1) {
              hookUpgradeAuthority = new PublicKey(pdAcc.data.subarray(13, 45)).toBase58()
              warnings.push(`HOOK_UPGRADE_AUTHORITY_MUTABLE: ${hookUpgradeAuthority}`)
            }
          }
        }
      }
    }

    if (hookAuthorityIsExtraMetaPda && !hookProgramDataExists) {
      blockers.push(
        `HOOK_AUTHORITY_BRICKED: TransferHook.authority (${transferHookAuthority!.toBase58()}) is the ExtraAccountMetaList PDA owned by the closed hook program — hook can never be updated or disabled`,
      )
    }

    if (extraAcc && extraAcc.data.length >= 16) {
      extraAccountMetaListExists = true
      const count = extraAcc.data.readUInt32LE(12)
      const parsedPks: {
        index: number
        discriminator: number
        pubkey: PublicKey
        isSigner: boolean
        isWritable: boolean
      }[] = []
      for (let i = 0; i < count; i++) {
        const base = 16 + i * 35
        if (base + 35 > extraAcc.data.length) break
        const discriminator = extraAcc.data[base]
        const addrBytes = extraAcc.data.subarray(base + 1, base + 33)
        const isSigner = extraAcc.data[base + 33] !== 0
        const isWritable = extraAcc.data[base + 34] !== 0
        if (discriminator !== 0) {
          blockers.push(`UNSUPPORTED_DYNAMIC_EXTRA_META_DISC=${discriminator} at index ${i}`)
        }
        parsedPks.push({
          index: i,
          discriminator,
          pubkey: new PublicKey(addrBytes),
          isSigner,
          isWritable,
        })
      }
      const infos =
        parsedPks.length > 0
          ? await conn.getMultipleAccountsInfo(
              parsedPks.map((x) => x.pubkey),
              'confirmed',
            )
          : []
      for (let i = 0; i < parsedPks.length; i++) {
        const p = parsedPks[i]
        const info = infos[i]
        extraAccountMetas.push({
          ...p,
          owner: info ? info.owner.toBase58() : null,
          executable: info ? info.executable : false,
          dataLen: info ? info.data.length : 0,
        })
      }
    } else {
      blockers.push(`EXTRA_ACCOUNT_META_LIST_MISSING: ${extraAccountMetaListPda.toBase58()}`)
    }
  }

  return {
    mint: FLY_MINT.toBase58(),
    ownerProgram: acc.owner.toBase58(),
    decimals,
    supply: supply.toString(),
    mintAuthority,
    freezeAuthority,
    extensionTypes,
    transferFeeBps,
    permanentDelegate,
    mintCloseAuthority,
    defaultAccountState,
    nonTransferable,
    metadataName,
    metadataSymbol,
    metadataUpdateAuth,
    transferHookAuthority: transferHookAuthority?.toBase58() ?? null,
    transferHookProgramId: transferHookProgramId?.toBase58() ?? null,
    hookProgramExecutable,
    hookProgramDataAddress: hookProgramDataAddress?.toBase58() ?? null,
    hookProgramDataExists,
    hookUpgradeAuthority,
    hookCloseTxSignature,
    hookCloseSlot,
    hookCloseTimeUtc,
    extraAccountMetaListPda: extraAccountMetaListPda?.toBase58() ?? null,
    extraAccountMetaListExists,
    hookAuthorityIsExtraMetaPda,
    extraAccountMetas,
    blockers,
    warnings,
  }
}

// ------------------------------------------------------------------- CLMM single-range quote math
/**
 * Exact constant-L single-tick-range CLMM exact-input swap quote (BigInt Q64).
 * Valid for full-range Orca Splash pools ([-427648, 427648]) and canonical pools when trade stays
 * inside the active tick range. Uses conservative rounding in favor of the pool.
 */
function quoteSingleRangeExactIn(
  L: bigint,
  sqrtP: bigint,
  amountIn: bigint,
  aToB: boolean,
  feeRateHundredthsBp: number,
): { amountOut: bigint; nextSqrtP: bigint } {
  if (amountIn <= 0n || L <= 0n || sqrtP <= 0n) {
    return { amountOut: 0n, nextSqrtP: sqrtP }
  }
  const feeDenom = 1_000_000n
  const feeNum = feeDenom - BigInt(feeRateHundredthsBp)
  const netIn = (amountIn * feeNum) / feeDenom
  if (netIn <= 0n) return { amountOut: 0n, nextSqrtP: sqrtP }

  if (aToB) {
    // 1/sqrtP' = 1/sqrtP + netIn/L => sqrtP' = ceil(L * Q64 * sqrtP / (L * Q64 + netIn * sqrtP))
    const denom = L * Q64 + netIn * sqrtP
    const num = L * Q64 * sqrtP
    const nextSqrtP = (num + denom - 1n) / denom
    const amountOut = (L * (sqrtP - nextSqrtP)) / Q64
    return { amountOut, nextSqrtP }
  } else {
    // sqrtP' = sqrtP + floor(netIn * Q64 / L)
    const deltaSqrtP = (netIn * Q64) / L
    const nextSqrtP = sqrtP + deltaSqrtP
    const amountOut = (L * deltaSqrtP * Q64) / (sqrtP * nextSqrtP)
    return { amountOut, nextSqrtP }
  }
}

interface TriQuote {
  route: RouteKind
  solInLamports: bigint
  flyMidAtoms: bigint
  usdcMidAtoms: bigint
  solOutLamports: bigint
  grossProfitLamports: bigint
  flyAtaRentLamports: bigint
  estGasLamports: bigint
  netProfitLamports: bigint
  roiPct: number
  minSolOutThreshold: bigint
}

function evaluateTriRoute(args: {
  route: RouteKind
  solInLamports: bigint
  pSolFly: ParsedWhirlpool
  pFlyUsdc: ParsedWhirlpool
  pLeg3: ParsedWhirlpool
  leg3FeeRate: number
  flyAtaExists: boolean
  minNetProfitLamports: bigint
}): TriQuote {
  // Leg 1: B9jiKecd (mintA=SOL, mintB=FLY), 0% atomic fee -> aToB=true (SOL -> FLY)
  const leg1 = quoteSingleRangeExactIn(
    args.pSolFly.liquidity,
    args.pSolFly.sqrtPrice,
    args.solInLamports,
    true,
    0,
  )
  // Leg 2: FqQesD6A (mintA=FLY, mintB=USDC), 0% atomic fee -> aToB=true (FLY -> USDC)
  const leg2 = quoteSingleRangeExactIn(
    args.pFlyUsdc.liquidity,
    args.pFlyUsdc.sqrtPrice,
    leg1.amountOut,
    true,
    0,
  )
  // Leg 3: SOL/USDC (mintA=SOL, mintB=USDC) -> aToB=false (USDC -> SOL)
  const leg3 = quoteSingleRangeExactIn(
    args.pLeg3.liquidity,
    args.pLeg3.sqrtPrice,
    leg2.amountOut,
    false,
    args.leg3FeeRate,
  )

  const grossProfitLamports = leg3.amountOut - args.solInLamports
  const flyAtaRentLamports = args.flyAtaExists ? 0n : RENT_FLY_ATA_LAMPORTS
  // WSOL ATA is closed atomically at end of tx so its rent is reclaimed; base + priority fee ~15k lamports
  const estGasLamports = 15_000n
  const netProfitLamports = grossProfitLamports - flyAtaRentLamports - estGasLamports
  const roiPct =
    args.solInLamports > 0n
      ? (Number(netProfitLamports) / Number(args.solInLamports)) * 100
      : 0
  const minSolOutThreshold =
    args.solInLamports + args.minNetProfitLamports + flyAtaRentLamports + estGasLamports

  return {
    route: args.route,
    solInLamports: args.solInLamports,
    flyMidAtoms: leg1.amountOut,
    usdcMidAtoms: leg2.amountOut,
    solOutLamports: leg3.amountOut,
    grossProfitLamports,
    flyAtaRentLamports,
    estGasLamports,
    netProfitLamports,
    roiPct,
    minSolOutThreshold,
  }
}

function findOptimalInput(args: {
  route: RouteKind
  maxInputLamports: bigint
  pSolFly: ParsedWhirlpool
  pFlyUsdc: ParsedWhirlpool
  pLeg3: ParsedWhirlpool
  leg3FeeRate: number
  flyAtaExists: boolean
  minNetProfitLamports: bigint
}): TriQuote {
  const maxMilliSol = Math.min(750, Math.floor(Number(args.maxInputLamports) / 1_000_000))
  let best: TriQuote | null = null
  for (let m = 5; m <= maxMilliSol; m += 1) {
    const q = evaluateTriRoute({
      ...args,
      solInLamports: BigInt(m) * 1_000_000n,
    })
    if (!best || q.netProfitLamports > best.netProfitLamports) {
      best = q
    }
  }
  return (
    best ??
    evaluateTriRoute({
      ...args,
      solInLamports: 0n,
    })
  )
}

// ------------------------------------------------------------------- swapV2 with RemainingAccountsInfo builder
interface HookAccountMeta {
  pubkey: PublicKey
  isSigner: boolean
  isWritable: boolean
}

function buildSwapV2WithTransferHookIx(args: {
  tokenProgramA: PublicKey
  tokenProgramB: PublicKey
  tokenAuthority: PublicKey
  whirlpool: PublicKey
  tokenMintA: PublicKey
  tokenMintB: PublicKey
  tokenOwnerAccountA: PublicKey
  tokenVaultA: PublicKey
  tokenOwnerAccountB: PublicKey
  tokenVaultB: PublicKey
  tickArray0: PublicKey
  tickArray1: PublicKey
  tickArray2: PublicKey
  oracle: PublicKey
  amount: bigint
  otherAmountThreshold: bigint
  sqrtPriceLimit: bigint
  amountSpecifiedIsInput: boolean
  aToB: boolean
  hookSlice?: {
    accountsType: number // 0 = TransferHookA, 1 = TransferHookB
    accounts: HookAccountMeta[]
  }
}): TransactionInstruction {
  const keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] = [
    { pubkey: args.tokenProgramA, isSigner: false, isWritable: false },
    { pubkey: args.tokenProgramB, isSigner: false, isWritable: false },
    { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: args.tokenAuthority, isSigner: true, isWritable: false },
    { pubkey: args.whirlpool, isSigner: false, isWritable: true },
    { pubkey: args.tokenMintA, isSigner: false, isWritable: false },
    { pubkey: args.tokenMintB, isSigner: false, isWritable: false },
    { pubkey: args.tokenOwnerAccountA, isSigner: false, isWritable: true },
    { pubkey: args.tokenVaultA, isSigner: false, isWritable: true },
    { pubkey: args.tokenOwnerAccountB, isSigner: false, isWritable: true },
    { pubkey: args.tokenVaultB, isSigner: false, isWritable: true },
    { pubkey: args.tickArray0, isSigner: false, isWritable: true },
    { pubkey: args.tickArray1, isSigner: false, isWritable: true },
    { pubkey: args.tickArray2, isSigner: false, isWritable: true },
    { pubkey: args.oracle, isSigner: false, isWritable: true },
  ]

  let remainingInfoBuf: Buffer
  if (args.hookSlice && args.hookSlice.accounts.length > 0) {
    for (const m of args.hookSlice.accounts) keys.push(m)
    remainingInfoBuf = Buffer.concat([
      Buffer.from([1]), // Option::Some
      u32le(1), // slices.len() = 1
      Buffer.from([args.hookSlice.accountsType, args.hookSlice.accounts.length]),
    ])
  } else {
    remainingInfoBuf = Buffer.from([0]) // Option::None
  }

  return new TransactionInstruction({
    programId: ORCA_WHIRLPOOL_PROGRAM,
    keys,
    data: Buffer.concat([
      DISC.swapV2,
      u64le(args.amount),
      u64le(args.otherAmountThreshold),
      u128le(args.sqrtPriceLimit),
      Buffer.from([args.amountSpecifiedIsInput ? 1 : 0]),
      Buffer.from([args.aToB ? 1 : 0]),
      remainingInfoBuf,
    ]),
  })
}

// ------------------------------------------------------------------- V0 simulation helper (sigVerify=true)
interface SimOutcome {
  label: string
  txBytes: number
  staticKeyCount: number
  err: unknown
  unitsConsumed: number | null
  logs: string[]
  keyLogSummary: string
}

function compactU16Len(n: number): number {
  if (n < 0x80) return 1
  if (n < 0x4000) return 2
  return 3
}

function estimateV0TxBytes(vtx: VersionedTransaction): number {
  const msg = vtx.message
  const numSigs = vtx.signatures.length
  let bytes = compactU16Len(numSigs) + numSigs * 64
  bytes += 1 // version prefix byte 0x80
  bytes += 3 // message header
  const numKeys = msg.staticAccountKeys.length
  bytes += compactU16Len(numKeys) + numKeys * 32
  bytes += 32 // recentBlockhash
  const ixs = msg.compiledInstructions
  bytes += compactU16Len(ixs.length)
  for (const ix of ixs) {
    bytes += 1 // programIdIndex
    bytes += compactU16Len(ix.accountKeyIndexes.length) + ix.accountKeyIndexes.length
    bytes += compactU16Len(ix.data.length) + ix.data.length
  }
  const lookups = msg.addressTableLookups
  bytes += compactU16Len(lookups.length)
  for (const l of lookups) {
    bytes += 32
    bytes += compactU16Len(l.writableIndexes.length) + l.writableIndexes.length
    bytes += compactU16Len(l.readonlyIndexes.length) + l.readonlyIndexes.length
  }
  return bytes
}

async function simulateV0Tx(
  conn: Connection,
  label: string,
  ixs: TransactionInstruction[],
  feePayer: Keypair,
  extraSigners: Signer[] = [],
  alts: AddressLookupTableAccount[] = [],
): Promise<{ outcome: SimOutcome; vtx: VersionedTransaction; lastValidBlockHeight: number }> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  const msg = new TransactionMessage({
    payerKey: feePayer.publicKey,
    recentBlockhash: blockhash,
    instructions: ixs,
  }).compileToV0Message(alts)

  const vtx = new VersionedTransaction(msg)
  const staticKeyCount = msg.staticAccountKeys.length
  const estBytes = estimateV0TxBytes(vtx)

  if (estBytes > MAX_TX_BYTES) {
    return {
      outcome: {
        label,
        txBytes: estBytes,
        staticKeyCount,
        err: `TX_TOO_LARGE (${estBytes} > ${MAX_TX_BYTES} bytes; Address Lookup Table required)`,
        unitsConsumed: null,
        logs: [],
        keyLogSummary: `V0 tx requires ${estBytes} bytes (> ${MAX_TX_BYTES}B Solana packet cap; ${staticKeyCount} static keys; pass --alt <PUBKEY>)`,
      },
      vtx,
      lastValidBlockHeight,
    }
  }

  const signers: Signer[] = [feePayer]
  const seen = new Set([feePayer.publicKey.toBase58()])
  for (const s of extraSigners) {
    if (!seen.has(s.publicKey.toBase58())) {
      seen.add(s.publicKey.toBase58())
      signers.push(s)
    }
  }
  vtx.sign(signers)

  const raw = vtx.serialize()
  const txBytes = raw.length

  const sim = await conn.simulateTransaction(vtx, {
    sigVerify: true,
    commitment: 'confirmed',
  })
  const logs = sim.value.logs ?? []
  const errorLines = logs.filter(
    (l) =>
      l.includes('failed') ||
      l.includes('Error:') ||
      l.includes('not cached') ||
      l.includes('panicked') ||
      l.includes('Custom('),
  )
  const keyLogSummary = sim.value.err
    ? errorLines.slice(-3).join(' | ') || JSON.stringify(sim.value.err)
    : `SIM OK (err=null, cu=${sim.value.unitsConsumed ?? '?'})`

  return {
    outcome: {
      label,
      txBytes,
      staticKeyCount,
      err: sim.value.err,
      unitsConsumed: sim.value.unitsConsumed ?? null,
      logs,
      keyLogSummary,
    },
    vtx,
    lastValidBlockHeight,
  }
}

// ------------------------------------------------------------------- full atomic 3-leg builder
function buildAtomicTriArbInstructions(args: {
  manager: PublicKey
  orcaAuth: PublicKey
  route: RouteKind
  quote: TriQuote
  pSolFly: ParsedWhirlpool
  pFlyUsdc: ParsedWhirlpool
  pSolUsdc12N: ParsedWhirlpool
  pSolUsdcCanon: ParsedWhirlpool
  hookSliceAccounts: HookAccountMeta[]
  wsolAtaExists: boolean
  usdcAtaExists: boolean
  flyAtaExists: boolean
  prioFeeMicroLamports: number
}): TransactionInstruction[] {
  const ataWsol = deriveAta(args.manager, WSOL_MINT, TOKEN_PROGRAM)
  const ataUsdc = deriveAta(args.manager, USDC_MINT, TOKEN_PROGRAM)
  const ataFly = deriveAta(args.manager, FLY_MINT, TOKEN_2022_PROGRAM)

  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.requestHeapFrame({ bytes: MAX_HEAP_FRAME_BYTES }),
    ComputeBudgetProgram.setComputeUnitLimit({ units: DEFAULT_CU_LIMIT }),
  ]
  if (args.prioFeeMicroLamports > 0) {
    ixs.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: args.prioFeeMicroLamports }))
  }

  // 1. Atomically drop feeRate -> 0 on controlled pools we swap through
  const feeDropPools: { pool: PublicKey; config: PublicKey; origFeeRate: number }[] = [
    { pool: POOL_SOL_FLY, config: args.pSolFly.whirlpoolsConfig, origFeeRate: args.pSolFly.feeRate },
    { pool: POOL_FLY_USDC, config: args.pFlyUsdc.whirlpoolsConfig, origFeeRate: args.pFlyUsdc.feeRate },
  ]
  if (args.route === 'bsdd') {
    feeDropPools.push({
      pool: POOL_SOL_USDC_12N,
      config: args.pSolUsdc12N.whirlpoolsConfig,
      origFeeRate: args.pSolUsdc12N.feeRate,
    })
  }
  for (const fp of feeDropPools) {
    if (fp.origFeeRate !== 0) {
      ixs.push(
        ixSetFeeRate({
          config: fp.config,
          whirlpool: fp.pool,
          feeAuthority: args.orcaAuth,
          feeRate: 0,
        }),
      )
    }
  }

  // 2. Ensure WSOL / USDC / FLY ATAs and wrap exact input SOL
  ixs.push(
    createAssociatedTokenAccountIdempotentInstruction(
      args.manager,
      ataWsol,
      args.manager,
      WSOL_MINT,
      TOKEN_PROGRAM,
    ),
  )
  ixs.push(
    SystemProgram.transfer({
      fromPubkey: args.manager,
      toPubkey: ataWsol,
      lamports: Number(args.quote.solInLamports),
    }),
  )
  ixs.push(createSyncNativeInstruction(ataWsol, TOKEN_PROGRAM))

  if (!args.usdcAtaExists) {
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        args.manager,
        ataUsdc,
        args.manager,
        USDC_MINT,
        TOKEN_PROGRAM,
      ),
    )
  }
  if (!args.flyAtaExists) {
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        args.manager,
        ataFly,
        args.manager,
        FLY_MINT,
        TOKEN_2022_PROGRAM,
      ),
    )
  }

  // 3. Leg 1: B9jiKecd (SOL -> FLY, aToB=true, TransferHookB)
  const ta1_0 = deriveTickArrayPda(
    POOL_SOL_FLY,
    getStartTickIndex(args.pSolFly.tickCurrentIndex, args.pSolFly.tickSpacing, 0),
  )
  const ta1_prev = deriveTickArrayPda(
    POOL_SOL_FLY,
    getStartTickIndex(args.pSolFly.tickCurrentIndex, args.pSolFly.tickSpacing, -1),
  )
  ixs.push(
    buildSwapV2WithTransferHookIx({
      tokenProgramA: TOKEN_PROGRAM,
      tokenProgramB: TOKEN_2022_PROGRAM,
      tokenAuthority: args.manager,
      whirlpool: POOL_SOL_FLY,
      tokenMintA: WSOL_MINT,
      tokenMintB: FLY_MINT,
      tokenOwnerAccountA: ataWsol,
      tokenVaultA: args.pSolFly.tokenVaultA,
      tokenOwnerAccountB: ataFly,
      tokenVaultB: args.pSolFly.tokenVaultB,
      tickArray0: ta1_0,
      tickArray1: ta1_prev,
      tickArray2: ta1_prev,
      oracle: deriveOraclePda(POOL_SOL_FLY),
      amount: args.quote.solInLamports,
      otherAmountThreshold: (args.quote.flyMidAtoms * 995n) / 1000n,
      sqrtPriceLimit: MIN_SQRT_PRICE,
      amountSpecifiedIsInput: true,
      aToB: true,
      hookSlice: {
        accountsType: ACCOUNTS_TYPE_TRANSFER_HOOK_B,
        accounts: args.hookSliceAccounts,
      },
    }),
  )

  // 4. Leg 2: FqQesD6A (FLY -> USDC, aToB=true, TransferHookA; full-range min tick -427648 is inside ta2_0)
  const ta2_0 = deriveTickArrayPda(
    POOL_FLY_USDC,
    getStartTickIndex(args.pFlyUsdc.tickCurrentIndex, args.pFlyUsdc.tickSpacing, 0),
  )
  ixs.push(
    buildSwapV2WithTransferHookIx({
      tokenProgramA: TOKEN_2022_PROGRAM,
      tokenProgramB: TOKEN_PROGRAM,
      tokenAuthority: args.manager,
      whirlpool: POOL_FLY_USDC,
      tokenMintA: FLY_MINT,
      tokenMintB: USDC_MINT,
      tokenOwnerAccountA: ataFly,
      tokenVaultA: args.pFlyUsdc.tokenVaultA,
      tokenOwnerAccountB: ataUsdc,
      tokenVaultB: args.pFlyUsdc.tokenVaultB,
      tickArray0: ta2_0,
      tickArray1: ta2_0,
      tickArray2: ta2_0,
      oracle: deriveOraclePda(POOL_FLY_USDC),
      amount: args.quote.flyMidAtoms,
      otherAmountThreshold: (args.quote.usdcMidAtoms * 995n) / 1000n,
      sqrtPriceLimit: MIN_SQRT_PRICE,
      amountSpecifiedIsInput: true,
      aToB: true,
      hookSlice: {
        accountsType: ACCOUNTS_TYPE_TRANSFER_HOOK_A,
        accounts: args.hookSliceAccounts,
      },
    }),
  )

  // 5. Leg 3: USDC -> SOL (aToB=false) with strict on-chain profit floor `otherAmountThreshold`
  const leg3PoolKey = args.route === 'bsdd' ? POOL_SOL_USDC_12N : POOL_SOL_USDC_CANONICAL
  const pLeg3 = args.route === 'bsdd' ? args.pSolUsdc12N : args.pSolUsdcCanon
  const ta3_0 = deriveTickArrayPda(
    leg3PoolKey,
    getStartTickIndex(pLeg3.tickCurrentIndex, pLeg3.tickSpacing, 0),
  )
  const ta3_next = deriveTickArrayPda(
    leg3PoolKey,
    getStartTickIndex(pLeg3.tickCurrentIndex, pLeg3.tickSpacing, 1),
  )
  ixs.push(
    buildSwapV2WithTransferHookIx({
      tokenProgramA: TOKEN_PROGRAM,
      tokenProgramB: TOKEN_PROGRAM,
      tokenAuthority: args.manager,
      whirlpool: leg3PoolKey,
      tokenMintA: WSOL_MINT,
      tokenMintB: USDC_MINT,
      tokenOwnerAccountA: ataWsol,
      tokenVaultA: pLeg3.tokenVaultA,
      tokenOwnerAccountB: ataUsdc,
      tokenVaultB: pLeg3.tokenVaultB,
      tickArray0: ta3_0,
      tickArray1: ta3_next,
      tickArray2: ta3_next,
      oracle: deriveOraclePda(leg3PoolKey),
      amount: args.quote.usdcMidAtoms,
      otherAmountThreshold: args.quote.minSolOutThreshold,
      sqrtPriceLimit: MAX_SQRT_PRICE,
      amountSpecifiedIsInput: true,
      aToB: false,
    }),
  )

  // 6. Unwrap WSOL back into native SOL on 331 (reclaims WSOL ATA rent + collects profit)
  if (!args.wsolAtaExists) {
    ixs.push(createCloseAccountInstruction(ataWsol, args.manager, args.manager, [], TOKEN_PROGRAM))
  }

  // 7. Atomically restore exact original feeRate on every controlled pool (NEVER leave at 0!)
  for (const fp of feeDropPools) {
    if (fp.origFeeRate !== 0) {
      ixs.push(
        ixSetFeeRate({
          config: fp.config,
          whirlpool: fp.pool,
          feeAuthority: args.orcaAuth,
          feeRate: fp.origFeeRate,
        }),
      )
    }
  }

  return ixs
}

// ------------------------------------------------------------------- main
async function main() {
  const opts = parseCli(process.argv.slice(2))
  const conn = createConnection()
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()

  log(
    `=== 11_fly_hook_arb (${opts.execute ? 'EXECUTE' : 'DRY-RUN'}) ` +
      `| route=${opts.route} | minProfit=${fmtSol(opts.minNetProfitLamports)} SOL ` +
      `| 331=${manager.publicKey.toBase58().slice(0, 8)}.. | 12N=${orcaAuth.publicKey.toBase58().slice(0, 8)}.. ===`,
  )

  // ----------------------------------------------------------------- Phase 1: Mint & TransferHook Audit
  log('\n--- [Phase 1] FLY Token-2022 Extension & TransferHook Audit ---')
  const mintAudit = await auditFlyMintAndHook(conn)
  log(
    `FLY Mint: ${mintAudit.mint} (${mintAudit.metadataName ?? '?'} / ${mintAudit.metadataSymbol ?? '?'}, dec=${mintAudit.decimals}, supply=${(Number(mintAudit.supply) / 10 ** mintAudit.decimals).toFixed(2)})`,
  )
  log(
    `  Extensions: [${mintAudit.extensionTypes.join(', ')}] | TransferFee=${mintAudit.transferFeeBps}bp ` +
      `| FreezeAuth=${mintAudit.freezeAuthority ?? 'null'} | PermDelegate=${mintAudit.permanentDelegate ?? 'null'} ` +
      `| CloseAuth=${mintAudit.mintCloseAuthority ?? 'null'} | MintAuth=${mintAudit.mintAuthority ?? 'null'}`,
  )
  log(
    `  TransferHook: programId=${mintAudit.transferHookProgramId ?? 'null'} ` +
      `| authority=${mintAudit.transferHookAuthority ?? 'null'} ` +
      `| authority===ExtraMetaPDA=${mintAudit.hookAuthorityIsExtraMetaPda}`,
  )
  log(
    `  Hook Program: executable=${mintAudit.hookProgramExecutable} ` +
      `| ProgramData=${mintAudit.hookProgramDataAddress ?? 'null'} ` +
      `| ProgramDataExists=${mintAudit.hookProgramDataExists}` +
      (mintAudit.hookCloseSlot
        ? ` | CLOSED slot=${mintAudit.hookCloseSlot} (${mintAudit.hookCloseTimeUtc ?? '?'}) tx=${mintAudit.hookCloseTxSignature?.slice(0, 16)}..`
        : ''),
  )
  log(
    `  ExtraAccountMetaList: ${mintAudit.extraAccountMetaListPda ?? 'null'} ` +
      `(exists=${mintAudit.extraAccountMetaListExists}, count=${mintAudit.extraAccountMetas.length})`,
  )
  for (const m of mintAudit.extraAccountMetas) {
    log(
      `    [${String(m.index).padStart(2, '0')}] ${m.pubkey.toBase58()} ` +
        `w=${m.isWritable ? 1 : 0} s=${m.isSigner ? 1 : 0} owner=${m.owner?.slice(0, 8) ?? 'NULL'}.. len=${m.dataLen}`,
    )
  }
  if (mintAudit.blockers.length > 0) {
    for (const b of mintAudit.blockers) log(`  [BLOCKER] ${b}`)
  }
  if (mintAudit.warnings.length > 0) {
    for (const w of mintAudit.warnings) log(`  [WARN]    ${w}`)
  }

  // ----------------------------------------------------------------- Phase 2: Pools, Configs & Balances
  log('\n--- [Phase 2] Live Pool States, Fee Authorities & Wallet Guardrails ---')
  const ataWsol = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)
  const ataUsdc = deriveAta(manager.publicKey, USDC_MINT, TOKEN_PROGRAM)
  const ataFly = deriveAta(manager.publicKey, FLY_MINT, TOKEN_2022_PROGRAM)

  const [bal331Lamports, poolAccs, ataAccs] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getMultipleAccountsInfo(
      [POOL_SOL_FLY, POOL_FLY_USDC, POOL_SOL_USDC_12N, POOL_SOL_USDC_CANONICAL],
      'confirmed',
    ),
    conn.getMultipleAccountsInfo([ataWsol, ataUsdc, ataFly], 'confirmed'),
  ])
  if (poolAccs.some((a) => !a)) {
    throw new Error('Failed to fetch one or more required Whirlpool accounts')
  }

  const pSolFly = parseWhirlpool(poolAccs[0]!.data)
  const pFlyUsdc = parseWhirlpool(poolAccs[1]!.data)
  const pSolUsdc12N = parseWhirlpool(poolAccs[2]!.data)
  const pSolUsdcCanon = parseWhirlpool(poolAccs[3]!.data)

  const [cfgAccs, vaultAccs] = await Promise.all([
    conn.getMultipleAccountsInfo(
      [pSolFly.whirlpoolsConfig, pFlyUsdc.whirlpoolsConfig, pSolUsdc12N.whirlpoolsConfig],
      'confirmed',
    ),
    conn.getMultipleAccountsInfo(
      [
        pSolFly.tokenVaultA,
        pSolFly.tokenVaultB,
        pFlyUsdc.tokenVaultA,
        pFlyUsdc.tokenVaultB,
        pSolUsdc12N.tokenVaultA,
        pSolUsdc12N.tokenVaultB,
      ],
      'confirmed',
    ),
  ])

  const cfgSolFly = parseWhirlpoolsConfig(cfgAccs[0]!.data)
  const cfgFlyUsdc = parseWhirlpoolsConfig(cfgAccs[1]!.data)
  const cfgSolUsdc12N = parseWhirlpoolsConfig(cfgAccs[2]!.data)

  const allThreeControlledBy12N =
    cfgSolFly.feeAuthority.equals(orcaAuth.publicKey) &&
    cfgFlyUsdc.feeAuthority.equals(orcaAuth.publicKey) &&
    cfgSolUsdc12N.feeAuthority.equals(orcaAuth.publicKey)

  const solUsdPrice = sqrtPriceX64ToPrice(pSolUsdcCanon.sqrtPrice, 9, 6)
  const bsddSolUsd = sqrtPriceX64ToPrice(pSolUsdc12N.sqrtPrice, 9, 6)
  const flyPerSol = sqrtPriceX64ToPrice(pSolFly.sqrtPrice, 9, 6)
  const usdcPerFly = sqrtPriceX64ToPrice(pFlyUsdc.sqrtPrice, 6, 6)
  const impliedSolUsd = flyPerSol * usdcPerFly
  const triGapBps = (impliedSolUsd / solUsdPrice - 1) * 10_000

  const b9jiSol = Number(vaultAccs[0]!.data.readBigUInt64LE(64)) / 1e9
  const b9jiFly = Number(vaultAccs[1]!.data.readBigUInt64LE(64)) / 1e6
  const fqqeFly = Number(vaultAccs[2]!.data.readBigUInt64LE(64)) / 1e6
  const fqqeUsdc = Number(vaultAccs[3]!.data.readBigUInt64LE(64)) / 1e6
  const bsddSol = Number(vaultAccs[4]!.data.readBigUInt64LE(64)) / 1e9
  const bsddUsdc = Number(vaultAccs[5]!.data.readBigUInt64LE(64)) / 1e6

  log(
    `  B9jiKecd (SOL/FLY):  fee=${(pSolFly.feeRate / 100).toFixed(2)}bp proto=${pSolFly.protocolFeeRate / 100}% ` +
      `tick=${pSolFly.tickCurrentIndex} L=${pSolFly.liquidity} vaults=${b9jiSol.toFixed(4)} SOL / ${b9jiFly.toFixed(2)} FLY ` +
      `feeAuth12N=${cfgSolFly.feeAuthority.equals(orcaAuth.publicKey)}`,
  )
  log(
    `  FqQesD6A (FLY/USDC): fee=${(pFlyUsdc.feeRate / 100).toFixed(2)}bp proto=${pFlyUsdc.protocolFeeRate / 100}% ` +
      `tick=${pFlyUsdc.tickCurrentIndex} L=${pFlyUsdc.liquidity} vaults=${fqqeFly.toFixed(2)} FLY / ${fqqeUsdc.toFixed(2)} USDC ` +
      `feeAuth12N=${cfgFlyUsdc.feeAuthority.equals(orcaAuth.publicKey)}`,
  )
  log(
    `  BSddxwYW (SOL/USDC): fee=${(pSolUsdc12N.feeRate / 100).toFixed(2)}bp proto=${pSolUsdc12N.protocolFeeRate / 100}% ` +
      `tick=${pSolUsdc12N.tickCurrentIndex} L=${pSolUsdc12N.liquidity} vaults=${bsddSol.toFixed(4)} SOL / ${bsddUsdc.toFixed(2)} USDC ` +
      `price=$${bsddSolUsd.toFixed(4)} feeAuth12N=${cfgSolUsdc12N.feeAuthority.equals(orcaAuth.publicKey)}`,
  )
  log(
    `  Czfq3xZZ (Canon):    fee=${(pSolUsdcCanon.feeRate / 100).toFixed(2)}bp price=$${solUsdPrice.toFixed(4)} ` +
      `| Implied SOL/USDC via FLY=$${impliedSolUsd.toFixed(4)} | Live Dislocation=+${triGapBps.toFixed(1)} bp`,
  )

  const wsolAtaExists = Boolean(ataAccs[0])
  const usdcAtaExists = Boolean(ataAccs[1])
  const flyAtaExists = Boolean(ataAccs[2])
  const usdcBalAtoms = ataAccs[1] ? ataAccs[1].data.readBigUInt64LE(64) : 0n
  const bal331Big = BigInt(bal331Lamports)

  const upfrontRentLamports =
    (wsolAtaExists ? 0n : RENT_WSOL_ATA_LAMPORTS) +
    (usdcAtaExists ? 0n : RENT_WSOL_ATA_LAMPORTS) +
    (flyAtaExists ? 0n : RENT_FLY_ATA_LAMPORTS)
  const maxSafeInputLamports =
    bal331Big > MIN_SOL_RESERVE_LAMPORTS + upfrontRentLamports + BASE_TX_FEE_BUFFER_LAMPORTS
      ? bal331Big - MIN_SOL_RESERVE_LAMPORTS - upfrontRentLamports - BASE_TX_FEE_BUFFER_LAMPORTS
      : 0n

  log(
    `  331 Balance: ${fmtSol(bal331Big)} SOL (minGuard=${fmtSol(MIN_SOL_RESERVE_LAMPORTS, 3)} SOL) ` +
      `| ATAs: WSOL=${wsolAtaExists} USDC=${usdcAtaExists}(${(Number(usdcBalAtoms) / 1e6).toFixed(4)}) FLY=${flyAtaExists} ` +
      `| maxSafeInput=${fmtSol(maxSafeInputLamports)} SOL`,
  )

  // ----------------------------------------------------------------- Phase 3: Theoretical CLMM Optimization
  log('\n--- [Phase 3] Exact BigInt Q64 CLMM Sizing & Route Comparison (Assuming Live Hook) ---')
  const optCanonUnconstrained = findOptimalInput({
    route: 'canonical',
    maxInputLamports: 750_000_000n,
    pSolFly,
    pFlyUsdc,
    pLeg3: pSolUsdcCanon,
    leg3FeeRate: pSolUsdcCanon.feeRate,
    flyAtaExists,
    minNetProfitLamports: opts.minNetProfitLamports,
  })
  const optBsddUnconstrained = findOptimalInput({
    route: 'bsdd',
    maxInputLamports: 750_000_000n,
    pSolFly,
    pFlyUsdc,
    pLeg3: pSolUsdc12N,
    leg3FeeRate: 0,
    flyAtaExists,
    minNetProfitLamports: opts.minNetProfitLamports,
  })

  log(
    `  Route A (3x 12N 0%-fee via BSddxwYW):     peak @ ${fmtSol(optBsddUnconstrained.solInLamports, 3)} SOL in -> ` +
      `${(Number(optBsddUnconstrained.flyMidAtoms) / 1e6).toFixed(2)} FLY -> ${(Number(optBsddUnconstrained.usdcMidAtoms) / 1e6).toFixed(2)} USDC -> ` +
      `${fmtSol(optBsddUnconstrained.solOutLamports)} SOL out | net=+${fmtSol(optBsddUnconstrained.netProfitLamports)} SOL ` +
      `(+$${((Number(optBsddUnconstrained.netProfitLamports) / 1e9) * solUsdPrice).toFixed(2)}, +${optBsddUnconstrained.roiPct.toFixed(1)}% ROI)`,
  )
  log(
    `  Route B (2x 12N 0% + Czfq3xZZ 4bp canon): peak @ ${fmtSol(optCanonUnconstrained.solInLamports, 3)} SOL in -> ` +
      `${(Number(optCanonUnconstrained.flyMidAtoms) / 1e6).toFixed(2)} FLY -> ${(Number(optCanonUnconstrained.usdcMidAtoms) / 1e6).toFixed(2)} USDC -> ` +
      `${fmtSol(optCanonUnconstrained.solOutLamports)} SOL out | net=+${fmtSol(optCanonUnconstrained.netProfitLamports)} SOL ` +
      `(+$${((Number(optCanonUnconstrained.netProfitLamports) / 1e9) * solUsdPrice).toFixed(2)}, +${optCanonUnconstrained.roiPct.toFixed(1)}% ROI)`,
  )

  // Print size grid across 0.15..0.55 SOL for selected route
  const selectedLeg3Pool = opts.route === 'bsdd' ? pSolUsdc12N : pSolUsdcCanon
  const selectedLeg3Fee = opts.route === 'bsdd' ? 0 : pSolUsdcCanon.feeRate
  log(`  Size Grid (${opts.route === 'bsdd' ? 'BSddxwYW 0%' : 'Czfq3xZZ 4bp'} Leg 3):`)
  for (const s of [0.15, 0.25, 0.3, 0.4, 0.5, 0.57]) {
    const q = evaluateTriRoute({
      route: opts.route,
      solInLamports: BigInt(Math.round(s * LAMPORTS_PER_SOL)),
      pSolFly,
      pFlyUsdc,
      pLeg3: selectedLeg3Pool,
      leg3FeeRate: selectedLeg3Fee,
      flyAtaExists,
      minNetProfitLamports: opts.minNetProfitLamports,
    })
    const fits331 = q.solInLamports <= maxSafeInputLamports
    log(
      `    in=${s.toFixed(2)} SOL -> out=${fmtSol(q.solOutLamports)} SOL ` +
        `| net=${q.netProfitLamports >= 0n ? '+' : ''}${fmtSol(q.netProfitLamports)} SOL ` +
        `($${((Number(q.netProfitLamports) / 1e9) * solUsdPrice).toFixed(2)}, ${q.roiPct.toFixed(1)}%) ` +
        `| fits331Now=${fits331}`,
    )
  }

  // Pick chosen quote for assembly
  const chosenInLamports =
    opts.amountSol !== null
      ? BigInt(Math.round(opts.amountSol * LAMPORTS_PER_SOL))
      : maxSafeInputLamports >= 50_000_000n
        ? findOptimalInput({
            route: opts.route,
            maxInputLamports: maxSafeInputLamports,
            pSolFly,
            pFlyUsdc,
            pLeg3: selectedLeg3Pool,
            leg3FeeRate: selectedLeg3Fee,
            flyAtaExists,
            minNetProfitLamports: opts.minNetProfitLamports,
          }).solInLamports
        : opts.route === 'bsdd'
          ? optBsddUnconstrained.solInLamports
          : optCanonUnconstrained.solInLamports

  const chosenQuote = evaluateTriRoute({
    route: opts.route,
    solInLamports: chosenInLamports,
    pSolFly,
    pFlyUsdc,
    pLeg3: selectedLeg3Pool,
    leg3FeeRate: selectedLeg3Fee,
    flyAtaExists,
    minNetProfitLamports: opts.minNetProfitLamports,
  })
  const balanceGuardOk = chosenInLamports > 0n && chosenInLamports <= maxSafeInputLamports
  const profitGuardOk = chosenQuote.netProfitLamports >= opts.minNetProfitLamports

  // ----------------------------------------------------------------- Phase 4: Live Mainnet sigVerify=true Simulations
  log('\n--- [Phase 4] Live Mainnet Simulations (sigVerify: true) ---')
  const hookProgPk = mintAudit.transferHookProgramId
    ? new PublicKey(mintAudit.transferHookProgramId)
    : null
  const extraMetaPdaPk = mintAudit.extraAccountMetaListPda
    ? new PublicKey(mintAudit.extraAccountMetaListPda)
    : null

  const hookSliceAccounts: HookAccountMeta[] =
    hookProgPk && extraMetaPdaPk
      ? [
          { pubkey: hookProgPk, isSigner: false, isWritable: false },
          { pubkey: extraMetaPdaPk, isSigner: false, isWritable: false },
          ...mintAudit.extraAccountMetas.map((m) => ({
            pubkey: m.pubkey,
            isSigner: m.isSigner,
            isWritable: m.isWritable,
          })),
        ]
      : []

  const simResults: SimOutcome[] = []

  // Sim 1: Direct Token-2022 TransferChecked (non-self 331 -> 12N, amount=0) w/ all 16 hook accounts
  if (hookProgPk && extraMetaPdaPk) {
    const ataFly12N = deriveAta(orcaAuth.publicKey, FLY_MINT, TOKEN_2022_PROGRAM)
    const ixT22 = createTransferCheckedInstruction(
      ataFly,
      FLY_MINT,
      ataFly12N,
      manager.publicKey,
      0n,
      mintAudit.decimals,
      [],
      TOKEN_2022_PROGRAM,
    )
    for (const m of mintAudit.extraAccountMetas) {
      ixT22.keys.push({ pubkey: m.pubkey, isSigner: m.isSigner, isWritable: m.isWritable })
    }
    ixT22.keys.push({ pubkey: hookProgPk, isSigner: false, isWritable: false })
    ixT22.keys.push({ pubkey: extraMetaPdaPk, isSigner: false, isWritable: false })

    const s1 = await simulateV0Tx(
      conn,
      'SIM-1: Direct Token-2022 TransferChecked (331->12N, 16 hook accts)',
      [
        ComputeBudgetProgram.requestHeapFrame({ bytes: MAX_HEAP_FRAME_BYTES }),
        createAssociatedTokenAccountIdempotentInstruction(
          manager.publicKey,
          ataFly,
          manager.publicKey,
          FLY_MINT,
          TOKEN_2022_PROGRAM,
        ),
        createAssociatedTokenAccountIdempotentInstruction(
          manager.publicKey,
          ataFly12N,
          orcaAuth.publicKey,
          FLY_MINT,
          TOKEN_2022_PROGRAM,
        ),
        ixT22,
      ],
      manager,
    )
    simResults.push(s1.outcome)
    log(
      `  [${s1.outcome.label}]\n` +
        `    bytes=${s1.outcome.txBytes}B cu=${s1.outcome.unitsConsumed ?? '?'} err=${JSON.stringify(s1.outcome.err)}\n` +
        `    summary: ${s1.outcome.keyLogSummary}`,
    )
  }

  // Sim 2: Orca swapV2 on FqQesD6A (USDC -> FLY) with RemainingAccountsInfo (16 TransferHookA accounts) + 256KB heap
  if (hookSliceAccounts.length > 0 && usdcAtaExists && usdcBalAtoms >= 50_000n) {
    const taCur = deriveTickArrayPda(
      POOL_FLY_USDC,
      getStartTickIndex(pFlyUsdc.tickCurrentIndex, pFlyUsdc.tickSpacing, 0),
    )
    const taNext = deriveTickArrayPda(
      POOL_FLY_USDC,
      getStartTickIndex(pFlyUsdc.tickCurrentIndex, pFlyUsdc.tickSpacing, 1),
    )
    const ixOrcaHookProbe = buildSwapV2WithTransferHookIx({
      tokenProgramA: TOKEN_2022_PROGRAM,
      tokenProgramB: TOKEN_PROGRAM,
      tokenAuthority: manager.publicKey,
      whirlpool: POOL_FLY_USDC,
      tokenMintA: FLY_MINT,
      tokenMintB: USDC_MINT,
      tokenOwnerAccountA: ataFly,
      tokenVaultA: pFlyUsdc.tokenVaultA,
      tokenOwnerAccountB: ataUsdc,
      tokenVaultB: pFlyUsdc.tokenVaultB,
      tickArray0: taCur,
      tickArray1: taNext,
      tickArray2: taNext,
      oracle: deriveOraclePda(POOL_FLY_USDC),
      amount: 50_000n, // 0.05 USDC diagnostic probe
      otherAmountThreshold: 0n,
      sqrtPriceLimit: MAX_SQRT_PRICE,
      amountSpecifiedIsInput: true,
      aToB: false,
      hookSlice: {
        accountsType: ACCOUNTS_TYPE_TRANSFER_HOOK_A,
        accounts: hookSliceAccounts,
      },
    })
    const s2 = await simulateV0Tx(
      conn,
      'SIM-2: Orca swapV2 (FqQesD6A USDC->FLY) + RemainingAccountsInfo (16 accts, 256KB heap)',
      [
        ComputeBudgetProgram.requestHeapFrame({ bytes: MAX_HEAP_FRAME_BYTES }),
        createAssociatedTokenAccountIdempotentInstruction(
          manager.publicKey,
          ataFly,
          manager.publicKey,
          FLY_MINT,
          TOKEN_2022_PROGRAM,
        ),
        ixOrcaHookProbe,
      ],
      manager,
    )
    simResults.push(s2.outcome)
    log(
      `  [${s2.outcome.label}]\n` +
        `    bytes=${s2.outcome.txBytes}B cu=${s2.outcome.unitsConsumed ?? '?'} err=${JSON.stringify(s2.outcome.err)}\n` +
        `    summary: ${s2.outcome.keyLogSummary}`,
    )
  }

  // Sim 3: Atomic 12N fee drop (0) + immediate restore (origFeeRate) across all 3 controlled pools
  if (allThreeControlledBy12N) {
    const feeProbeIxs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 100_000 }),
      ixSetFeeRate({
        config: pSolFly.whirlpoolsConfig,
        whirlpool: POOL_SOL_FLY,
        feeAuthority: orcaAuth.publicKey,
        feeRate: 0,
      }),
      ixSetFeeRate({
        config: pFlyUsdc.whirlpoolsConfig,
        whirlpool: POOL_FLY_USDC,
        feeAuthority: orcaAuth.publicKey,
        feeRate: 0,
      }),
      ixSetFeeRate({
        config: pSolUsdc12N.whirlpoolsConfig,
        whirlpool: POOL_SOL_USDC_12N,
        feeAuthority: orcaAuth.publicKey,
        feeRate: 0,
      }),
      ixSetFeeRate({
        config: pSolFly.whirlpoolsConfig,
        whirlpool: POOL_SOL_FLY,
        feeAuthority: orcaAuth.publicKey,
        feeRate: pSolFly.feeRate,
      }),
      ixSetFeeRate({
        config: pFlyUsdc.whirlpoolsConfig,
        whirlpool: POOL_FLY_USDC,
        feeAuthority: orcaAuth.publicKey,
        feeRate: pFlyUsdc.feeRate,
      }),
      ixSetFeeRate({
        config: pSolUsdc12N.whirlpoolsConfig,
        whirlpool: POOL_SOL_USDC_12N,
        feeAuthority: orcaAuth.publicKey,
        feeRate: pSolUsdc12N.feeRate,
      }),
    ]
    const s3 = await simulateV0Tx(
      conn,
      'SIM-3: Atomic 12N setFeeRate(0) + restore(orig) on B9jiKecd + FqQesD6A + BSddxwYW',
      feeProbeIxs,
      manager,
      [orcaAuth],
    )
    simResults.push(s3.outcome)
    log(
      `  [${s3.outcome.label}]\n` +
        `    bytes=${s3.outcome.txBytes}B cu=${s3.outcome.unitsConsumed ?? '?'} err=${JSON.stringify(s3.outcome.err)}\n` +
        `    summary: ${s3.outcome.keyLogSummary}`,
    )
  }

  // Sim 4: Full Atomic 3-Leg Triangular Arb Assembly (with optional ALT)
  const alts: AddressLookupTableAccount[] = []
  if (opts.alt) {
    const altRes = await conn.getAddressLookupTable(opts.alt)
    if (!altRes.value) throw new Error(`ALT not found on-chain: ${opts.alt.toBase58()}`)
    alts.push(altRes.value)
  }

  const fullTriIxs = buildAtomicTriArbInstructions({
    manager: manager.publicKey,
    orcaAuth: orcaAuth.publicKey,
    route: opts.route,
    quote: chosenQuote,
    pSolFly,
    pFlyUsdc,
    pSolUsdc12N,
    pSolUsdcCanon,
    hookSliceAccounts,
    wsolAtaExists,
    usdcAtaExists,
    flyAtaExists,
    prioFeeMicroLamports: DEFAULT_PRIO_FEE_MICRO_LAMPORTS,
  })
  const s4 = await simulateV0Tx(
    conn,
    `SIM-4: Full Atomic 3-Leg Arb (${opts.route}, in=${fmtSol(chosenQuote.solInLamports, 4)} SOL, restore fees)`,
    fullTriIxs,
    manager,
    [orcaAuth],
    alts,
  )
  simResults.push(s4.outcome)
  log(
    `  [${s4.outcome.label}]\n` +
      `    bytes=${s4.outcome.txBytes}B (keys=${s4.outcome.staticKeyCount}, alts=${alts.length}) ` +
      `cu=${s4.outcome.unitsConsumed ?? '?'} err=${JSON.stringify(s4.outcome.err)}\n` +
      `    summary: ${s4.outcome.keyLogSummary}`,
  )

  // ----------------------------------------------------------------- Verdict & Execution Gate
  const executableBlockers: string[] = [...mintAudit.blockers]
  if (!allThreeControlledBy12N) {
    executableBlockers.push('FEE_AUTHORITY_MISMATCH: 12N does not control all 3 pools')
  }
  if (!balanceGuardOk) {
    executableBlockers.push(
      `BALANCE_GUARD_331: chosenInput=${fmtSol(chosenInLamports)} SOL exceeds maxSafeInput=${fmtSol(maxSafeInputLamports)} SOL (must preserve 331 >= 0.205 SOL)`,
    )
  }
  if (!profitGuardOk) {
    executableBlockers.push(
      `MIN_PROFIT_GUARD: projectedNet=${fmtSol(chosenQuote.netProfitLamports)} SOL < minRequired=${fmtSol(opts.minNetProfitLamports)} SOL`,
    )
  }
  if (s4.outcome.err) {
    executableBlockers.push(`FULL_TX_SIM_FAILED: ${s4.outcome.keyLogSummary}`)
  }

  const verdict = executableBlockers.length === 0 ? 'READY_FOR_APPROVED_EXECUTION' : 'BLOCKED_DO_NOT_EXECUTE'

  log('\n=== SUMMARY VERDICT ===')
  log(`  Verdict: ${verdict}`)
  log(
    `  Theoretical Best (if hook alive): Route B (Czfq3xZZ)=+${fmtSol(optCanonUnconstrained.netProfitLamports)} SOL (+$${((Number(optCanonUnconstrained.netProfitLamports) / 1e9) * solUsdPrice).toFixed(2)}) @ ${fmtSol(optCanonUnconstrained.solInLamports, 3)} SOL in ` +
      `| Route A (BSddxwYW)=+${fmtSol(optBsddUnconstrained.netProfitLamports)} SOL (+$${((Number(optBsddUnconstrained.netProfitLamports) / 1e9) * solUsdPrice).toFixed(2)}) @ ${fmtSol(optBsddUnconstrained.solInLamports, 3)} SOL in`,
  )
  log(`  Actual Executable On-Chain Profit: ${verdict === 'READY_FOR_APPROVED_EXECUTION' ? `+${fmtSol(chosenQuote.netProfitLamports)} SOL` : '0.000000 SOL ($0.00 — permanently blocked by closed hook + Orca heap OOM)'}`)
  if (executableBlockers.length > 0) {
    for (const b of executableBlockers) log(`  - ${b}`)
  }

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          verdict,
          mode: opts.execute ? 'EXECUTE' : 'DRY-RUN',
          route: opts.route,
          solUsdPrice,
          impliedSolUsd,
          triangularGapBps: Number(triGapBps.toFixed(2)),
          wallet331Sol: Number(bal331Lamports) / LAMPORTS_PER_SOL,
          minSolGuard: Number(MIN_SOL_RESERVE_LAMPORTS) / LAMPORTS_PER_SOL,
          maxSafeInputSol: Number(maxSafeInputLamports) / LAMPORTS_PER_SOL,
          allThreeControlledBy12N,
          mintAudit: {
            ...mintAudit,
            extraAccountMetas: mintAudit.extraAccountMetas.map((m) => ({
              ...m,
              pubkey: m.pubkey.toBase58(),
            })),
          },
          theoreticalBestCanonical: {
            solIn: Number(optCanonUnconstrained.solInLamports) / 1e9,
            solOut: Number(optCanonUnconstrained.solOutLamports) / 1e9,
            netProfitSol: Number(optCanonUnconstrained.netProfitLamports) / 1e9,
            netProfitUsd: (Number(optCanonUnconstrained.netProfitLamports) / 1e9) * solUsdPrice,
          },
          theoreticalBestBsdd: {
            solIn: Number(optBsddUnconstrained.solInLamports) / 1e9,
            solOut: Number(optBsddUnconstrained.solOutLamports) / 1e9,
            netProfitSol: Number(optBsddUnconstrained.netProfitLamports) / 1e9,
            netProfitUsd: (Number(optBsddUnconstrained.netProfitLamports) / 1e9) * solUsdPrice,
          },
          simulations: simResults.map((s) => ({
            label: s.label,
            txBytes: s.txBytes,
            unitsConsumed: s.unitsConsumed,
            err: s.err,
            keyLogSummary: s.keyLogSummary,
          })),
          blockers: executableBlockers,
        },
        null,
        2,
      ),
    )
  }

  if (opts.execute) {
    if (executableBlockers.length > 0) {
      throw new Error(
        `REFUSING LIVE EXECUTION (${executableBlockers.length} blockers): ${executableBlockers[0]}`,
      )
    }
    const rawTx = Buffer.from(s4.vtx.serialize())
    const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true })
    log(`SENT [11_fly_hook_arb] ${sig}`)
    const conf = await confirmByPolling(conn, sig, s4.lastValidBlockHeight, 90_000, rawTx)
    if (conf.err) {
      throw new Error(`TX FAILED [11_fly_hook_arb] ${sig}: ${JSON.stringify(conf.err)}`)
    }
    log(`CONFIRMED [11_fly_hook_arb] ${sig}`)
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
