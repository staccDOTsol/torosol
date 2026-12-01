/**
 * underlying_safety.ts — Explicit-Whitelist Underlying Safety Gate (Fail-Closed)
 *
 * Iron-law policy (#842):
 *   - ZERO heuristic meme auto-enrollment for capital seeding, swaps, or 2bp flash detonation.
 *   - ONLY base `root_underlying` mints explicitly listed in `explicit_underlying_whitelist.json`
 *     (plus canonical `toroWtvp...` SPoo1/SP12t SOL-backed StakePool `LaunchedLst`s, and recursive
 *     canonical `toroWtvp...` `WrapVault`s whose base `root_underlying` is on the explicit WL)
 *     are eligible for automated capital-backed Kingmaking or 2bp flash detonation.
 *   - Any non-whitelisted underlying is HARD REJECTED with `NON_WHITELISTED_UNDERLYING` and
 *     restricted strictly to zero-capital, simulation-gated permissionless cranking.
 *   - Even whitelisted assets undergo strict on-chain integrity checks (canonical PDA verification,
 *     StakePool program/authority/NAV checks, hostile T22 extension screening, Attack C reference
 *     round-trip depth < 1.5% circuit breaker, and mandatory pre-spend sigVerify simulation).
 */

import crypto from 'node:crypto'
import {
  Connection,
  PublicKey,
  Transaction,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
} from '../config'
import { parseStakePoolData } from '../sanctum'
import whitelistJson from './explicit_underlying_whitelist.json'

// =============================================================================
// Constants & Explicit Whitelist Registry
// =============================================================================

export const TORO_PROTOCOL_PROGRAM_ID = new PublicKey('toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG')
export const TOROSOL_MINT_PK = new PublicKey('Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt')

export const CANONICAL_STAKE_POOL_PROGRAMS = new Set<string>([
  'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
  'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY',
])

export const MAX_WRAP_DEPTH = 8
export const MAX_ROUND_TRIP_LOSS_PCT = 1.5
export const MAX_SWAP_SLIPPAGE_BPS = 50
export const FLASH_DEFENSE_FEE_RATE = 25_000 // 250bp defense wall when oracle/depth circuit breaks

export type WhitelistCategory = 'native' | 'torosol' | 'stable' | 'regulated_t22_stable' | 'lst' | 'major_wrapped'

export interface ExplicitWhitelistEntry {
  symbol: string
  mint: string
  category: WhitelistCategory
  decimals: number
}

export const EXPLICIT_UNDERLYING_WHITELIST_ENTRIES: readonly ExplicitWhitelistEntry[] =
  whitelistJson.mints as ExplicitWhitelistEntry[]

export const EXPLICIT_UNDERLYING_WHITELIST = new Map<string, ExplicitWhitelistEntry>(
  EXPLICIT_UNDERLYING_WHITELIST_ENTRIES.map((entry) => [entry.mint, entry]),
)

export function isExplicitlyWhitelistedRoot(mint: string | PublicKey): boolean {
  const key = typeof mint === 'string' ? mint : mint.toBase58()
  return EXPLICIT_UNDERLYING_WHITELIST.has(key)
}

const ZERO_PUBKEY_STR = '11111111111111111111111111111111'

// =============================================================================
// Anchor Discriminators & Canonical PDA Derivations (Bit-Exact with toro-protocol)
// =============================================================================

function anchorAccountDisc(name: string): Buffer {
  return crypto.createHash('sha256').update(`account:${name}`).digest().subarray(0, 8)
}

export const DISC_WRAP_VAULT = anchorAccountDisc('WrapVault')
export const DISC_LAUNCHED_LST = anchorAccountDisc('LaunchedLst')
export const DISC_MANAGED_PAIR = anchorAccountDisc('ManagedPair')

const SEED_LAUNCHED_LST = Buffer.from('launched-lst')
const SEED_WRAP_VAULT = Buffer.from('wrap-vault')
const SEED_WRAP_MINT = Buffer.from('wrapped-mint')
const SEED_WRAP_ESCROW = Buffer.from('wrap-escrow')
const SEED_WRAP_FEE_VAULT = Buffer.from('wrap-fee-vault')
const SEED_WRAP_TREASURY = Buffer.from('wrap-treasury')

export function hasDisc(data: Uint8Array, expected: Uint8Array): boolean {
  if (data.length < expected.length) return false
  for (let i = 0; i < expected.length; i++) {
    if (data[i] !== expected[i]) return false
  }
  return true
}

export function deriveLaunchedLstPda(
  mint: PublicKey,
  programId = TORO_PROTOCOL_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([SEED_LAUNCHED_LST, mint.toBuffer()], programId)
}

export function deriveWrapVaultPda(
  unwrappedMint: PublicKey,
  vaultId: bigint,
  programId = TORO_PROTOCOL_PROGRAM_ID,
): [PublicKey, number] {
  const idBuf = Buffer.alloc(8)
  idBuf.writeBigUInt64LE(vaultId, 0)
  return PublicKey.findProgramAddressSync([SEED_WRAP_VAULT, unwrappedMint.toBuffer(), idBuf], programId)
}

export function deriveWrapSubPdas(
  unwrappedMint: PublicKey,
  vaultId: bigint,
  programId = TORO_PROTOCOL_PROGRAM_ID,
) {
  const [wrapVault] = deriveWrapVaultPda(unwrappedMint, vaultId, programId)
  const [wrappedMint] = PublicKey.findProgramAddressSync([SEED_WRAP_MINT, wrapVault.toBuffer()], programId)
  const [escrow] = PublicKey.findProgramAddressSync([SEED_WRAP_ESCROW, wrapVault.toBuffer()], programId)
  const [feeVault] = PublicKey.findProgramAddressSync([SEED_WRAP_FEE_VAULT, wrapVault.toBuffer()], programId)
  const [protocolFeeTreasury] = PublicKey.findProgramAddressSync(
    [SEED_WRAP_TREASURY, wrapVault.toBuffer()],
    programId,
  )
  return { wrapVault, wrappedMint, escrow, feeVault, protocolFeeTreasury }
}

export function deriveStakePoolWithdrawAuthority(
  stakePool: PublicKey,
  stakePoolProgram: PublicKey,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([stakePool.toBuffer(), Buffer.from('withdraw')], stakePoolProgram)
}

// =============================================================================
// Types
// =============================================================================

export interface DecodedWrapVaultInfo {
  address: PublicKey
  unwrappedMint: PublicKey
  unwrappedTokenProgram: PublicKey
  wrappedMint: PublicKey
  escrow: PublicKey
  feeVault: PublicKey
  protocolFeeTreasury: PublicKey
  managedPair: PublicKey
  vaultId: bigint
  unwrappedDecimals: number
  wrapDepth: number
}

export interface DecodedLaunchedLstInfo {
  address: PublicKey
  mint: PublicKey
  stakePool: PublicKey
  stakePoolProgram: PublicKey
  withdrawAuthority: PublicKey
  reserveStake: PublicKey
  managerFeeAccount: PublicKey
  managedPairPda: PublicKey
  transferFeeBps: number
  decimals: number
}

export interface DecodedManagedPairInfo {
  address: PublicKey
  assetMint: PublicKey
  whirlpool: PublicKey
  whirlpoolsConfig: PublicKey
  position: PublicKey
}

export interface ProtocolDiscoverySnapshot {
  wrapVaultByWrappedMint: Map<string, DecodedWrapVaultInfo>
  launchedLstByMint: Map<string, DecodedLaunchedLstInfo>
  managedPairByAssetMint: Map<string, DecodedManagedPairInfo>
  fetchedAtMs: number
}

export interface ParsedMintSafetyInfo {
  isToken2022: boolean
  isInitialized: boolean
  decimals: number
  supply: bigint
  mintAuthority: string | null
  freezeAuthority: string | null
  t22TransferFeeBps: number
  t22TransferFeeAuthority: string | null
  t22WithdrawWithheldAuthority: string | null
  t22PermanentDelegate: string | null
  t22TransferHookProgramId: string | null
  t22TransferHookAuthority: string | null
  t22DefaultAccountStateFrozen: boolean
  t22NonTransferable: boolean
  t22MintCloseAuthority: string | null
  t22Pausable: boolean
  t22ConfidentialTransfer: boolean
  t22MalformedTlv: boolean
  hostileT22Extensions: string[]
}

export interface WrapChainLink {
  wrapVault: string
  wrappedMint: string
  unwrappedMint: string
  escrow: string
  vaultId: string
  wrapDepth: number
  layerNav: number
}

export interface JupQuoteResult {
  ok: boolean
  outAmount: bigint
  priceImpactPct?: number
}

export interface UnderlyingSafetyMetrics {
  roundTrip500Pct: number | null
  mintAuthority: string | null
  freezeAuthority: string | null
  hostileT22Extensions: string[]
}

export interface UnderlyingSafetyReport {
  inputMint: string
  rootUnderlying: string
  rootSymbol: string | null
  whitelistCategory: WhitelistCategory | null
  whitelisted: boolean
  assetKind: 'WRAP_VAULT' | 'LAUNCHED_LST' | 'BASE_TOKEN'
  wrapChain: WrapChainLink[]
  stackedFloorMultiplier: number
  stakePool?: string
  stakePoolProgram?: string
  stakePoolNavSol?: number
  tier: 'EXPLICIT_WHITELIST' | 'CRANK_ONLY_UNSAFE'
  safe: boolean
  allowedForCapitalSeeding: boolean
  allowedForFlashDetonation: boolean
  allowedForZeroCapitalCrank: boolean
  oracleTrusted: boolean
  referenceRoundTripLossPct: number | null
  rootUsdPrice: number | null
  fairValueUsd: number | null
  reasons: string[]
  metrics: UnderlyingSafetyMetrics
  checkedAtUtc: string
}

export interface SafetyDeps {
  /** Pre-fetched protocol snapshot (avoids repeated getProgramAccounts calls). */
  protocolSnapshot?: ProtocolDiscoverySnapshot
  /** Live SOL/USD reference price (used to size $500 reference depth probe). */
  solUsdPrice?: number
  /** Optional custom whitelist override (for unit tests only; defaults to EXPLICIT_UNDERLYING_WHITELIST). */
  whitelistOverride?: Map<string, ExplicitWhitelistEntry>
  /** Current wall clock in ms (injectable for deterministic tests). */
  nowMs?: () => number
  /** Custom account reader (injectable for deterministic tests). */
  getAccountInfo?: (pk: PublicKey) => Promise<{ data: Buffer; owner: PublicKey } | null>
  /** Custom multi-account reader (injectable for deterministic tests). */
  getMultipleAccountsInfo?: (pks: PublicKey[]) => Promise<Array<{ data: Buffer; owner: PublicKey } | null>>
  /** Custom Jupiter quote fetcher (injectable for deterministic tests). */
  fetchJupQuote?: (inputMint: string, outputMint: string, amountAtoms: bigint) => Promise<JupQuoteResult>
}

// =============================================================================
// Bit-Exact Decoders
// =============================================================================

function readPk(buf: Buffer, off: number): PublicKey {
  return new PublicKey(buf.subarray(off, off + 32))
}

function readNonZeroPkStr(buf: Buffer, off: number): string | null {
  if (off + 32 > buf.length) return null
  const pk = new PublicKey(buf.subarray(off, off + 32)).toBase58()
  return pk === ZERO_PUBKEY_STR ? null : pk
}

export function decodeWrapVaultRaw(address: PublicKey, raw: Buffer): DecodedWrapVaultInfo | null {
  if (raw.length < 1744 || !hasDisc(raw, DISC_WRAP_VAULT)) return null
  return {
    address,
    unwrappedMint: readPk(raw, 8),
    unwrappedTokenProgram: readPk(raw, 40),
    wrappedMint: readPk(raw, 72),
    escrow: readPk(raw, 104),
    feeVault: readPk(raw, 136),
    protocolFeeTreasury: readPk(raw, 168),
    managedPair: readPk(raw, 264),
    vaultId: raw.readBigUInt64LE(296),
    unwrappedDecimals: raw.readUInt8(1730),
    wrapDepth: raw.readUInt8(1736) || 1,
  }
}

export function decodeLaunchedLstRaw(address: PublicKey, raw: Buffer): DecodedLaunchedLstInfo | null {
  if (raw.length < 432 || !hasDisc(raw, DISC_LAUNCHED_LST)) return null
  return {
    address,
    mint: readPk(raw, 8),
    stakePool: readPk(raw, 40),
    stakePoolProgram: readPk(raw, 72),
    withdrawAuthority: readPk(raw, 104),
    reserveStake: readPk(raw, 136),
    managerFeeAccount: readPk(raw, 200),
    managedPairPda: readPk(raw, 264),
    transferFeeBps: raw.readUInt16LE(412),
    decimals: raw.readUInt8(423),
  }
}

export function decodeManagedPairRaw(address: PublicKey, raw: Buffer): DecodedManagedPairInfo | null {
  if (raw.length < 1984 || !hasDisc(raw, DISC_MANAGED_PAIR)) return null
  return {
    address,
    assetMint: readPk(raw, 1464),
    whirlpool: readPk(raw, 1592),
    whirlpoolsConfig: readPk(raw, 1624),
    position: readPk(raw, 1720),
  }
}

/**
 * Discovers all live WrapVault, LaunchedLst, and ManagedPair accounts under toroWtvp...
 * in ONE getProgramAccounts RPC call.
 */
export async function discoverProtocolSnapshot(
  conn: Connection,
  programId = TORO_PROTOCOL_PROGRAM_ID,
): Promise<ProtocolDiscoverySnapshot> {
  const wrapVaultByWrappedMint = new Map<string, DecodedWrapVaultInfo>()
  const launchedLstByMint = new Map<string, DecodedLaunchedLstInfo>()
  const managedPairByAssetMint = new Map<string, DecodedManagedPairInfo>()

  const accs = await conn.getProgramAccounts(programId, { commitment: 'confirmed' })
  for (const item of accs) {
    const raw = Buffer.from(item.account.data)
    if (raw.length >= 1744 && hasDisc(raw, DISC_WRAP_VAULT)) {
      const wv = decodeWrapVaultRaw(item.pubkey, raw)
      if (wv) wrapVaultByWrappedMint.set(wv.wrappedMint.toBase58(), wv)
    } else if (raw.length >= 432 && hasDisc(raw, DISC_LAUNCHED_LST)) {
      const lst = decodeLaunchedLstRaw(item.pubkey, raw)
      if (lst) launchedLstByMint.set(lst.mint.toBase58(), lst)
    } else if (raw.length >= 1984 && hasDisc(raw, DISC_MANAGED_PAIR)) {
      const mp = decodeManagedPairRaw(item.pubkey, raw)
      if (mp) managedPairByAssetMint.set(mp.assetMint.toBase58(), mp)
    }
  }

  return {
    wrapVaultByWrappedMint,
    launchedLstByMint,
    managedPairByAssetMint,
    fetchedAtMs: Date.now(),
  }
}

/**
 * Parses an SPL Token or Token-2022 Mint account and extracts all security-critical
 * authorities and Token-2022 TLV extensions. Strictly fail-closed on malformed TLV.
 */
export function parseSplMintAndT22Extensions(
  data: Buffer,
  owner: PublicKey,
): ParsedMintSafetyInfo {
  const isToken2022 = owner.equals(TOKEN_2022_PROGRAM)
  if (data.length < 82 || (!isToken2022 && !owner.equals(TOKEN_PROGRAM))) {
    return {
      isToken2022,
      isInitialized: false,
      decimals: 0,
      supply: 0n,
      mintAuthority: null,
      freezeAuthority: null,
      t22TransferFeeBps: 0,
      t22TransferFeeAuthority: null,
      t22WithdrawWithheldAuthority: null,
      t22PermanentDelegate: null,
      t22TransferHookProgramId: null,
      t22TransferHookAuthority: null,
      t22DefaultAccountStateFrozen: false,
      t22NonTransferable: false,
      t22MintCloseAuthority: null,
      t22Pausable: false,
      t22ConfidentialTransfer: false,
      t22MalformedTlv: true,
      hostileT22Extensions: ['INVALID_MINT_ACCOUNT'],
    }
  }

  const mintAuthOpt = data.readUInt32LE(0)
  const mintAuthority = mintAuthOpt === 1 ? readPk(data, 4).toBase58() : null
  const supply = data.readBigUInt64LE(36)
  const decimals = data.readUInt8(44)
  const isInitialized = data.readUInt8(45) === 1
  const freezeAuthOpt = data.readUInt32LE(46)
  const freezeAuthority = freezeAuthOpt === 1 ? readPk(data, 50).toBase58() : null

  let t22TransferFeeBps = 0
  let t22TransferFeeAuthority: string | null = null
  let t22WithdrawWithheldAuthority: string | null = null
  let t22PermanentDelegate: string | null = null
  let t22TransferHookProgramId: string | null = null
  let t22TransferHookAuthority: string | null = null
  let t22DefaultAccountStateFrozen = false
  let t22NonTransferable = false
  let t22MintCloseAuthority: string | null = null
  let t22Pausable = false
  let t22ConfidentialTransfer = false
  let t22MalformedTlv = false
  const hostileT22Extensions: string[] = []

  if (isToken2022 && data.length > 82) {
    if (data.length < 166 || data[165] !== 1) {
      t22MalformedTlv = true
      hostileT22Extensions.push('MALFORMED_T22_HEADER')
    } else {
      let off = 166
      while (off < data.length) {
        if (off + 4 > data.length) {
          let allZero = true
          for (let j = off; j < data.length; j++) {
            if (data[j] !== 0) allZero = false
          }
          if (!allZero) {
            t22MalformedTlv = true
            hostileT22Extensions.push('MALFORMED_T22_TAIL')
          }
          break
        }
        const extType = data.readUInt16LE(off)
        const extLen = data.readUInt16LE(off + 2)
        if (extType === 0 && extLen === 0) break
        const valStart = off + 4
        const valEnd = valStart + extLen
        if (valEnd > data.length) {
          t22MalformedTlv = true
          hostileT22Extensions.push(`MALFORMED_T22_EXT_${extType}`)
          break
        }

        switch (extType) {
          case 1: {
            if (extLen < 108) {
              t22MalformedTlv = true
              hostileT22Extensions.push('MALFORMED_TRANSFER_FEE_CONFIG')
            } else {
              t22TransferFeeAuthority = readNonZeroPkStr(data, valStart)
              t22WithdrawWithheldAuthority = readNonZeroPkStr(data, valStart + 32)
              const olderBps = data.readUInt16LE(valStart + 88)
              const newerBps = data.readUInt16LE(valStart + 106)
              t22TransferFeeBps = Math.max(olderBps, newerBps)
              if (t22TransferFeeBps > 0 || t22TransferFeeAuthority !== null || t22WithdrawWithheldAuthority !== null) {
                hostileT22Extensions.push(`TRANSFER_FEE_CONFIG(${t22TransferFeeBps}bp)`)
              }
            }
            break
          }
          case 3: {
            if (extLen >= 32) {
              t22MintCloseAuthority = readNonZeroPkStr(data, valStart)
              if (t22MintCloseAuthority !== null) {
                hostileT22Extensions.push('MINT_CLOSE_AUTHORITY')
              }
            }
            break
          }
          case 4: {
            t22ConfidentialTransfer = true
            hostileT22Extensions.push('CONFIDENTIAL_TRANSFER_MINT')
            break
          }
          case 6: {
            if (extLen >= 1 && data[valStart] === 2) {
              t22DefaultAccountStateFrozen = true
              hostileT22Extensions.push('DEFAULT_ACCOUNT_STATE_FROZEN')
            }
            break
          }
          case 9: {
            t22NonTransferable = true
            hostileT22Extensions.push('NON_TRANSFERABLE')
            break
          }
          case 12: {
            if (extLen >= 32) {
              t22PermanentDelegate = readNonZeroPkStr(data, valStart)
              if (t22PermanentDelegate !== null) {
                hostileT22Extensions.push('PERMANENT_DELEGATE')
              }
            }
            break
          }
          case 14: {
            if (extLen < 64) {
              t22MalformedTlv = true
              hostileT22Extensions.push('MALFORMED_TRANSFER_HOOK')
            } else {
              t22TransferHookAuthority = readNonZeroPkStr(data, valStart)
              t22TransferHookProgramId = readNonZeroPkStr(data, valStart + 32)
              if (t22TransferHookProgramId !== null) {
                hostileT22Extensions.push(`TRANSFER_HOOK_PROGRAM(${t22TransferHookProgramId})`)
              } else if (t22TransferHookAuthority !== null) {
                hostileT22Extensions.push('TRANSFER_HOOK_AUTHORITY')
              }
            }
            break
          }
          case 26: {
            t22Pausable = true
            hostileT22Extensions.push('PAUSABLE')
            break
          }
          default:
            break
        }
        off = valEnd
      }
    }
  }

  return {
    isToken2022,
    isInitialized,
    decimals,
    supply,
    mintAuthority,
    freezeAuthority,
    t22TransferFeeBps,
    t22TransferFeeAuthority,
    t22WithdrawWithheldAuthority,
    t22PermanentDelegate,
    t22TransferHookProgramId,
    t22TransferHookAuthority,
    t22DefaultAccountStateFrozen,
    t22NonTransferable,
    t22MintCloseAuthority,
    t22Pausable,
    t22ConfidentialTransfer,
    t22MalformedTlv,
    hostileT22Extensions,
  }
}

function parseTokenAccountAmount(data: Buffer): bigint {
  if (data.length < 72) return 0n
  return data.readBigUInt64LE(64)
}

// =============================================================================
// Default Live Jupiter Reference Quote Fetcher (Attack C Reference Sanity)
// =============================================================================

const REF_DEPTH_CACHE_TTL_MS = 10_000 // strictly < 15s staleness bound (#844)
const refDepthCache = new Map<
  string,
  { atMs: number; lossPct: number; rootUsdPrice: number | null; solUsdPrice: number }
>()

async function defaultFetchJupQuote(
  inputMint: string,
  outputMint: string,
  amountAtoms: bigint,
): Promise<JupQuoteResult> {
  if (amountAtoms <= 0n) return { ok: false, outAmount: 0n }
  const headers: Record<string, string> = { accept: 'application/json' }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  const base = JUPITER_URL.replace(/\/+$/, '')
  const quotePath = base.endsWith('/swap/v1') ? `${base}/quote` : `${base}/swap/v1/quote`
  const url =
    `${quotePath}?inputMint=${inputMint}&outputMint=${outputMint}` +
    `&amount=${amountAtoms.toString()}&slippageBps=${MAX_SWAP_SLIPPAGE_BPS}`
  const backoffsMs = [600, 1200]
  for (let attempt = 0; attempt <= backoffsMs.length; attempt++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(8_000) })
      if (res.status === 429 && attempt < backoffsMs.length) {
        await new Promise((r) => setTimeout(r, backoffsMs[attempt]!))
        continue
      }
      if (!res.ok) return { ok: false, outAmount: 0n }
      const body = (await res.json()) as { outAmount?: string; priceImpactPct?: string }
      const out = BigInt(body.outAmount ?? '0')
      const impact = body.priceImpactPct !== undefined ? Math.abs(Number(body.priceImpactPct)) * 100 : undefined
      return { ok: out > 0n, outAmount: out, priceImpactPct: impact }
    } catch {
      if (attempt < backoffsMs.length) {
        await new Promise((r) => setTimeout(r, 350))
        continue
      }
      return { ok: false, outAmount: 0n }
    }
  }
  return { ok: false, outAmount: 0n }
}

// =============================================================================
// Core Fail-Closed Explicit-Whitelist Gate: checkUnderlyingSafety()
// =============================================================================

export async function checkUnderlyingSafety(
  conn: Connection,
  mintInput: PublicKey | string,
  deps: SafetyDeps = {},
): Promise<UnderlyingSafetyReport> {
  const inputMintPk = typeof mintInput === 'string' ? new PublicKey(mintInput) : mintInput
  const inputMint = inputMintPk.toBase58()
  const nowMs = deps.nowMs ? deps.nowMs() : Date.now()
  const checkedAtUtc = new Date(nowMs).toISOString()
  const whitelist = deps.whitelistOverride ?? EXPLICIT_UNDERLYING_WHITELIST

  const getAcc =
    deps.getAccountInfo ??
    (async (pk: PublicKey) => {
      const info = await conn.getAccountInfo(pk, 'confirmed')
      return info ? { data: Buffer.from(info.data), owner: info.owner } : null
    })
  const getMulti =
    deps.getMultipleAccountsInfo ??
    (async (pks: PublicKey[]) => {
      if (pks.length === 0) return []
      const out: Array<{ data: Buffer; owner: PublicKey } | null> = []
      for (let i = 0; i < pks.length; i += 99) {
        const chunk = await conn.getMultipleAccountsInfo(pks.slice(i, i + 99), 'confirmed')
        for (const info of chunk) {
          out.push(info ? { data: Buffer.from(info.data), owner: info.owner } : null)
        }
      }
      return out
    })
  const fetchQuote = deps.fetchJupQuote ?? defaultFetchJupQuote

  const reasons: string[] = []
  const wrapChain: WrapChainLink[] = []
  let stackedFloorMultiplier = 1.0
  let assetKind: 'WRAP_VAULT' | 'LAUNCHED_LST' | 'BASE_TOKEN' = 'BASE_TOKEN'
  let stakePoolStr: string | undefined
  let stakePoolProgramStr: string | undefined
  let stakePoolNavSol: number | undefined

  const emptyMetrics: UnderlyingSafetyMetrics = {
    roundTrip500Pct: null,
    mintAuthority: null,
    freezeAuthority: null,
    hostileT22Extensions: [],
  }

  const reject = (
    rootUnderlying: string,
    rejectReasons: string[],
    metrics: UnderlyingSafetyMetrics = emptyMetrics,
    wlEntry: ExplicitWhitelistEntry | null = null,
    refLossPct: number | null = null,
    rootUsdPrice: number | null = null,
  ): UnderlyingSafetyReport => ({
    inputMint,
    rootUnderlying,
    rootSymbol: wlEntry?.symbol ?? null,
    whitelistCategory: wlEntry?.category ?? null,
    whitelisted: wlEntry !== null,
    assetKind,
    wrapChain,
    stackedFloorMultiplier,
    stakePool: stakePoolStr,
    stakePoolProgram: stakePoolProgramStr,
    stakePoolNavSol,
    tier: 'CRANK_ONLY_UNSAFE',
    safe: false,
    allowedForCapitalSeeding: false,
    allowedForFlashDetonation: false,
    allowedForZeroCapitalCrank: true,
    oracleTrusted: false,
    referenceRoundTripLossPct: refLossPct,
    rootUsdPrice,
    fairValueUsd: rootUsdPrice !== null ? rootUsdPrice * stackedFloorMultiplier : null,
    reasons: rejectReasons,
    metrics,
    checkedAtUtc,
  })

  // Resolve protocol snapshot (fail-closed if RPC throws)
  let snapshot: ProtocolDiscoverySnapshot
  try {
    snapshot = deps.protocolSnapshot ?? (await discoverProtocolSnapshot(conn))
  } catch {
    return reject(inputMint, ['SAFETY_REJECTED:PROTOCOL_DISCOVERY_RPC_ERROR'])
  }

  // 1. Recursive WrapVault Unwrap (maxDepth <= 8, cycle rejection, canonical PDA verification)
  let currentMint = inputMint
  const visited = new Set<string>()
  let depth = 0

  while (snapshot.wrapVaultByWrappedMint.has(currentMint)) {
    assetKind = 'WRAP_VAULT'
    if (visited.has(currentMint)) {
      reasons.push('SAFETY_REJECTED:WRAP_CYCLE_DETECTED')
      break
    }
    visited.add(currentMint)
    depth += 1
    if (depth > MAX_WRAP_DEPTH) {
      reasons.push(`SAFETY_REJECTED:WRAP_DEPTH_EXCEEDS_MAX_${MAX_WRAP_DEPTH}`)
      break
    }

    const wv = snapshot.wrapVaultByWrappedMint.get(currentMint)!
    const subPdas = deriveWrapSubPdas(wv.unwrappedMint, wv.vaultId, TORO_PROTOCOL_PROGRAM_ID)
    if (
      !subPdas.wrapVault.equals(wv.address) ||
      !subPdas.wrappedMint.equals(wv.wrappedMint) ||
      !subPdas.escrow.equals(wv.escrow)
    ) {
      reasons.push(`SAFETY_REJECTED:NON_CANONICAL_WRAP_VAULT_PDA(${wv.address.toBase58()})`)
      break
    }

    const [wrappedMintAcc, escrowAcc] = await getMulti([wv.wrappedMint, wv.escrow])
    if (!wrappedMintAcc || !escrowAcc) {
      reasons.push(`SAFETY_REJECTED:MISSING_WRAP_VAULT_ACCOUNTS(${currentMint})`)
      break
    }
    const parsedWrapped = parseSplMintAndT22Extensions(wrappedMintAcc.data, wrappedMintAcc.owner)
    if (!parsedWrapped.isInitialized || parsedWrapped.supply <= 0n) {
      reasons.push(`SAFETY_REJECTED:WRAP_ZERO_SUPPLY(${currentMint})`)
      break
    }
    if (parsedWrapped.freezeAuthority !== null) {
      reasons.push(`SAFETY_REJECTED:WRAP_MINT_FREEZE_AUTHORITY(${currentMint})`)
      break
    }
    if (parsedWrapped.mintAuthority !== wv.address.toBase58()) {
      reasons.push(`SAFETY_REJECTED:WRAP_MINT_BAD_AUTHORITY(${currentMint})`)
      break
    }
    if (parsedWrapped.t22TransferHookProgramId !== null) {
      reasons.push(`SAFETY_REJECTED:WRAP_MINT_TRANSFER_HOOK(${parsedWrapped.t22TransferHookProgramId})`)
      break
    }
    if (parsedWrapped.t22PermanentDelegate !== null) {
      reasons.push(`SAFETY_REJECTED:WRAP_MINT_PERMANENT_DELEGATE(${currentMint})`)
      break
    }
    const escrowAmount = parseTokenAccountAmount(escrowAcc.data)
    const layerNav = Number(escrowAmount) / Number(parsedWrapped.supply)
    if (!Number.isFinite(layerNav) || layerNav < 0.9999) {
      reasons.push(`SAFETY_REJECTED:WRAP_INSOLVENT_ESCROW(${currentMint},nav=${layerNav.toFixed(6)})`)
      break
    }

    stackedFloorMultiplier *= layerNav
    wrapChain.push({
      wrapVault: wv.address.toBase58(),
      wrappedMint: wv.wrappedMint.toBase58(),
      unwrappedMint: wv.unwrappedMint.toBase58(),
      escrow: wv.escrow.toBase58(),
      vaultId: wv.vaultId.toString(),
      wrapDepth: wv.wrapDepth,
      layerNav,
    })

    currentMint = wv.unwrappedMint.toBase58()
  }

  if (reasons.length > 0) {
    return reject(currentMint, reasons)
  }

  // 2. Canonical StakePool Verification (for LaunchedLst — directly or wrapped inside a WrapVault!)
  let rootUnderlying = currentMint
  if (snapshot.launchedLstByMint.has(currentMint)) {
    if (assetKind === 'BASE_TOKEN') assetKind = 'LAUNCHED_LST'
    const lst = snapshot.launchedLstByMint.get(currentMint)!
    const [expectedPda] = deriveLaunchedLstPda(lst.mint, TORO_PROTOCOL_PROGRAM_ID)
    if (!expectedPda.equals(lst.address)) {
      reasons.push(`SAFETY_REJECTED:NON_CANONICAL_LAUNCHED_LST_PDA(${lst.address.toBase58()})`)
    } else if (!CANONICAL_STAKE_POOL_PROGRAMS.has(lst.stakePoolProgram.toBase58())) {
      reasons.push(`SAFETY_REJECTED:NON_CANONICAL_STAKE_POOL_PROGRAM(${lst.stakePoolProgram.toBase58()})`)
    } else {
      const [spAcc, lstMintAcc] = await getMulti([lst.stakePool, lst.mint])
      if (!spAcc || !lstMintAcc) {
        reasons.push(`SAFETY_REJECTED:MISSING_STAKE_POOL_OR_MINT(${currentMint})`)
      } else if (!CANONICAL_STAKE_POOL_PROGRAMS.has(spAcc.owner.toBase58())) {
        reasons.push(`SAFETY_REJECTED:STAKE_POOL_OWNER_MISMATCH(${spAcc.owner.toBase58()})`)
      } else {
        const sp = parseStakePoolData(spAcc.data)
        const parsedLstMint = parseSplMintAndT22Extensions(lstMintAcc.data, lstMintAcc.owner)
        const [expectedWa] = deriveStakePoolWithdrawAuthority(lst.stakePool, spAcc.owner)
        if (!sp.poolMint.equals(lst.mint)) {
          reasons.push('SAFETY_REJECTED:STAKE_POOL_MINT_MISMATCH')
        }
        if (parsedLstMint.freezeAuthority !== null) {
          reasons.push('SAFETY_REJECTED:LST_FREEZE_AUTHORITY_SET')
        }
        if (parsedLstMint.mintAuthority !== expectedWa.toBase58()) {
          reasons.push('SAFETY_REJECTED:LST_MINT_AUTHORITY_NOT_WITHDRAW_AUTH')
        }
        if (parsedLstMint.t22TransferHookProgramId !== null) {
          reasons.push(`SAFETY_REJECTED:LST_TRANSFER_HOOK(${parsedLstMint.t22TransferHookProgramId})`)
        }
        if (parsedLstMint.t22PermanentDelegate !== null) {
          reasons.push('SAFETY_REJECTED:LST_PERMANENT_DELEGATE')
        }
        if (sp.poolTokenSupply <= 0n || sp.totalLamports <= 0n) {
          reasons.push('SAFETY_REJECTED:STAKE_POOL_ZERO_SUPPLY')
        } else {
          const navSol = Number(sp.totalLamports) / Number(sp.poolTokenSupply)
          if (!Number.isFinite(navSol) || navSol < 1.0) {
            reasons.push(`SAFETY_REJECTED:STAKE_POOL_NAV_LT_1(${navSol.toFixed(6)})`)
          } else {
            stakePoolStr = lst.stakePool.toBase58()
            stakePoolProgramStr = spAcc.owner.toBase58()
            stakePoolNavSol = navSol
            stackedFloorMultiplier *= navSol
            // Canonical SOL-backed StakePool resolves to native WSOL as its root underlying!
            rootUnderlying = WSOL_MINT.toBase58()
          }
        }
      }
    }

    if (reasons.length > 0) {
      return reject(rootUnderlying, reasons)
    }
  }

  // 3. IRON-LAW EXPLICIT WHITELIST GATE (#842): ZERO heuristic meme enrollment!
  const wlEntry = whitelist.get(rootUnderlying) ?? null
  if (!wlEntry) {
    return reject(rootUnderlying, [`NON_WHITELISTED_UNDERLYING(${rootUnderlying})`])
  }

  // 4. On-Chain Integrity Checks EVEN on Explicitly Whitelisted Assets
  const rootPk = new PublicKey(rootUnderlying)
  const rootAcc = await getAcc(rootPk)
  if (!rootAcc) {
    return reject(rootUnderlying, [`SAFETY_REJECTED:ROOT_MINT_NOT_FOUND(${rootUnderlying})`], emptyMetrics, wlEntry)
  }

  const parsedRoot = parseSplMintAndT22Extensions(rootAcc.data, rootAcc.owner)
  const metrics: UnderlyingSafetyMetrics = {
    roundTrip500Pct: null,
    mintAuthority: parsedRoot.mintAuthority,
    freezeAuthority: parsedRoot.freezeAuthority,
    hostileT22Extensions: [...parsedRoot.hostileT22Extensions],
  }

  if (!parsedRoot.isInitialized) {
    reasons.push('SAFETY_REJECTED:ROOT_MINT_UNINITIALIZED')
  }
  if (parsedRoot.decimals !== wlEntry.decimals) {
    reasons.push(`SAFETY_REJECTED:WL_DECIMALS_MISMATCH(${parsedRoot.decimals}!=${wlEntry.decimals})`)
  }
  if (rootUnderlying !== WSOL_MINT.toBase58() && parsedRoot.supply <= 0n) {
    reasons.push('SAFETY_REJECTED:ROOT_MINT_ZERO_SUPPLY')
  }
  if (parsedRoot.t22MalformedTlv) {
    reasons.push('SAFETY_REJECTED:ROOT_MALFORMED_T22_TLV')
  }
  if (parsedRoot.t22DefaultAccountStateFrozen) {
    reasons.push('SAFETY_REJECTED:ROOT_DEFAULT_FROZEN')
  }
  if (parsedRoot.t22NonTransferable) {
    reasons.push('SAFETY_REJECTED:ROOT_NON_TRANSFERABLE')
  }
  if (parsedRoot.t22TransferHookProgramId !== null) {
    reasons.push(`SAFETY_REJECTED:ROOT_ACTIVE_TRANSFER_HOOK(${parsedRoot.t22TransferHookProgramId})`)
  }
  if (wlEntry.category !== 'regulated_t22_stable' && parsedRoot.t22PermanentDelegate !== null) {
    reasons.push(`SAFETY_REJECTED:ROOT_UNEXPECTED_PERMANENT_DELEGATE(${parsedRoot.t22PermanentDelegate})`)
  }
  if (wlEntry.category !== 'torosol' && parsedRoot.t22TransferFeeBps > 0) {
    reasons.push(`SAFETY_REJECTED:ROOT_UNEXPECTED_TRANSFER_FEE(${parsedRoot.t22TransferFeeBps}bp)`)
  }

  // 5. Attack C Oracle Reference-Depth Circuit Breaker ($500 Jupiter round-trip < 1.5%)
  const useLiveCache = !deps.fetchJupQuote
  const cachedRef = useLiveCache ? refDepthCache.get(rootUnderlying) : undefined
  const cacheHit = cachedRef && nowMs - cachedRef.atMs < REF_DEPTH_CACHE_TTL_MS ? cachedRef : null

  let solUsdPrice = deps.solUsdPrice && deps.solUsdPrice > 1 ? deps.solUsdPrice : cacheHit?.solUsdPrice ?? 0
  if (solUsdPrice <= 0 && rootUnderlying !== USDC_MINT.toBase58()) {
    const qSolUsdc = await fetchQuote(WSOL_MINT.toBase58(), USDC_MINT.toBase58(), 1_000_000_000n)
    if (qSolUsdc.ok && qSolUsdc.outAmount > 0n) {
      solUsdPrice = Number(qSolUsdc.outAmount) / 1e6
    }
  }
  const effectiveSolUsd = solUsdPrice > 1 ? solUsdPrice : 75

  let refLossPct: number | null = 0
  let rootUsdPrice: number | null =
    rootUnderlying === WSOL_MINT.toBase58()
      ? solUsdPrice > 1
        ? solUsdPrice
        : null
      : rootUnderlying === USDC_MINT.toBase58()
        ? 1.0
        : null

  if (rootUnderlying !== WSOL_MINT.toBase58() && rootUnderlying !== TOROSOL_MINT_PK.toBase58()) {
    if (cacheHit) {
      refLossPct = cacheHit.lossPct
      metrics.roundTrip500Pct = cacheHit.lossPct
      if (rootUsdPrice === null && cacheHit.rootUsdPrice !== null) {
        rootUsdPrice = cacheHit.rootUsdPrice
      }
    } else {
      const inLamports = BigInt(Math.max(10_000_000, Math.round((500 / effectiveSolUsd) * 1e9)))
      const qBuy = await fetchQuote(WSOL_MINT.toBase58(), rootUnderlying, inLamports)
      if (!qBuy.ok || qBuy.outAmount <= 0n) {
        refLossPct = null
        reasons.push('SAFETY_REJECTED:REFERENCE_LIQUIDITY_COLLAPSED')
      } else {
        if (rootUnderlying === USDC_MINT.toBase58() && solUsdPrice <= 0) {
          solUsdPrice = (Number(qBuy.outAmount) / 1e6) / (Number(inLamports) / 1e9)
        }
        const qSell = await fetchQuote(rootUnderlying, WSOL_MINT.toBase58(), qBuy.outAmount)
        if (!qSell.ok || qSell.outAmount <= 0n) {
          refLossPct = null
          reasons.push('SAFETY_REJECTED:REFERENCE_SELL_ROUTE_COLLAPSED')
        } else {
          const lossPct = ((Number(inLamports) - Number(qSell.outAmount)) / Number(inLamports)) * 100
          refLossPct = Number.isFinite(lossPct) ? Number(lossPct.toFixed(4)) : null
          metrics.roundTrip500Pct = refLossPct
          const rootUi = Number(qBuy.outAmount) / 10 ** parsedRoot.decimals
          if (rootUi > 0 && solUsdPrice > 1 && rootUsdPrice === null) {
            rootUsdPrice = ((Number(inLamports) / 1e9) * solUsdPrice) / rootUi
          }
          if (refLossPct === null || refLossPct >= MAX_ROUND_TRIP_LOSS_PCT) {
            reasons.push(
              `SAFETY_REJECTED:ORACLE_DEPTH_SPREAD_WIDENED(${refLossPct ?? 'nan'}%>=${MAX_ROUND_TRIP_LOSS_PCT}%)`,
            )
          } else if (useLiveCache) {
            refDepthCache.set(rootUnderlying, {
              atMs: nowMs,
              lossPct: refLossPct,
              rootUsdPrice,
              solUsdPrice,
            })
          }
        }
      }
    }
  }

  if (reasons.length > 0) {
    return reject(rootUnderlying, reasons, metrics, wlEntry, refLossPct, rootUsdPrice)
  }

  const fairValueUsd = rootUsdPrice !== null ? rootUsdPrice * stackedFloorMultiplier : null
  return {
    inputMint,
    rootUnderlying,
    rootSymbol: wlEntry.symbol,
    whitelistCategory: wlEntry.category,
    whitelisted: true,
    assetKind,
    wrapChain,
    stackedFloorMultiplier,
    stakePool: stakePoolStr,
    stakePoolProgram: stakePoolProgramStr,
    stakePoolNavSol,
    tier: 'EXPLICIT_WHITELIST',
    safe: true,
    allowedForCapitalSeeding: true,
    allowedForFlashDetonation: refLossPct !== null && refLossPct < MAX_ROUND_TRIP_LOSS_PCT,
    allowedForZeroCapitalCrank: true,
    oracleTrusted: true,
    referenceRoundTripLossPct: refLossPct,
    rootUsdPrice,
    fairValueUsd,
    reasons: [],
    metrics,
    checkedAtUtc,
  }
}

// =============================================================================
// Mandatory Pre-Spend Strict Simulation Gate
// =============================================================================

export interface SimGateResult {
  ok: boolean
  unitsConsumed: number
  err: unknown
  logs: string[]
}

export async function simulatePathStrict(
  conn: Connection,
  tx: Transaction | VersionedTransaction,
): Promise<SimGateResult> {
  try {
    const sim =
      tx instanceof VersionedTransaction
        ? await conn.simulateTransaction(tx, {
            sigVerify: true,
            replaceRecentBlockhash: false,
            commitment: 'confirmed',
          })
        : await conn.simulateTransaction(tx, undefined, true)
    return {
      ok: sim.value.err === null,
      unitsConsumed: sim.value.unitsConsumed ?? 0,
      err: sim.value.err,
      logs: sim.value.logs ?? [],
    }
  } catch (e) {
    return {
      ok: false,
      unitsConsumed: 0,
      err: e instanceof Error ? e.message : String(e),
      logs: [],
    }
  }
}
