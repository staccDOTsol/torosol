#!/usr/bin/env bun
/**
 * 09_locked_lp_harvester.ts — Cross-AMM Locked-LP, Token-2022 Authority & Non-Bluechip Protocol-Fee Harvester.
 *
 * Deep-inspects and (when strictly profitable with zero wasted ATA rent) claims fees across:
 *   1. Raydium Locked CLMM NFTs (LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE) held by MANAGER_KEYPAIR (331):
 *      - Exact on-chain CLMM feeGrowthInside0/1 computation (via PoolState + PersonalPositionState + TickArrayState)
 *      - Underlying locked amounts, in-range status, blue-chip vs external market vs pool-spot paper TVL
 *      - Cross-pool overlap mapping against 12N's Orca Whirlpools fleet
 *      - Verified collectClmmFeesAndRewards builder (atomic WSOL create -> claim -> close)
 *   2. Custom Orca Position-Bundle Locked LP NFTs on 331 (5aeHmtp3..., 8EoaVgNr..., 6drxnwCC...):
 *      - Exact 408B pool-state + 148B locked-position record decoding & Orca bundledPosition PDA derivation
 *      - Exact Orca feeGrowthInsideA/B computation supporting BOTH FixedTickArray and DynamicTickArray
 *      - Live BPFLoaderUpgradeable ProgramData executable check (detects permanently closed lockers)
 *   3. Unlocked non-keeper Orca Whirlpool Position NFTs on 331 (exact feeGrowthInside + collectFeesV2).
 *   4. Token-2022 Authority Audit across all T22 mints held by 331/12N + fleet configs + legacy T22 mints:
 *      - Detects transferFeeConfigAuthority, withdrawWithheldAuthority, mintAuthority, freezeAuthority, permanentDelegate
 *      - Scans holder accounts for withheld fees on any non-keeper mint we control
 *   5. 12N's 384 Orca WhirlpoolsConfigs — Non-SOL/USDC protocol fee audit against 331's existing ATAs:
 *      - Separates zero-rent candidates (331 already owns BOTH ATAs) vs shared-ATA clusters (e.g. 7GdXnb, NAwxoz)
 *
 * HARD GUARDRAILS:
 *   - NEVER touches toroSOL keeper pools (3m5V1Ufe..., 559rsvoX...) or toroSOL mint or Holosol stake (6.4164 SOL).
 *   - Keeps 331 native SOL strictly >= 0.205 SOL before ANY claim/harvest tx (keeper reserve is 0.180 SOL).
 *   - ALWAYS simulates every transaction with sigVerify: true (dry-run by default; --execute required to broadcast).
 *   - Only broadcasts live when strictly profitable after gas + rent with zero wasted ATA rent.
 *
 * Usage:
 *   bun run src/09_locked_lp_harvester.ts --scan --dry-run
 *   bun run src/09_locked_lp_harvester.ts --scan
 *   bun run src/09_locked_lp_harvester.ts --dry-run
 *   bun run src/09_locked_lp_harvester.ts --scan --execute [--min-usd 0.15] [--min-net-usd 0.15]
 */
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
} from '@solana/spl-token'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  MEMO_PROGRAM,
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
import { ixWithdrawWithheldFromAccounts, ixWithdrawWithheldFromMint } from './sanctum'
import { log, simulateOrSendTx, sleep } from './tx'
import {
  computeAmountsForLiquidity,
  deriveAta,
  derivePositionPda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixCollectFeesV2,
  ixCollectProtocolFeesV2,
  ixUpdateFeesAndRewards,
  parsePosition,
  parseWhirlpool,
  sqrtPriceX64ToPrice,
} from './whirlpool'

// ------------------------------------------------------------------- constants & program IDs
export const INVENTORY_FILE = path.join(STATE_DIR, 'locked_lp_inventory.json')
const FLEET_SCAN_FILE = path.join(STATE_DIR, 'live_fleet_scan.json')
const FEE_SWEEP_SCAN_FILE = path.join(STATE_DIR, 'fee_sweep_scan.json')
const FEE_SWEEP_T22_FILE = path.join(STATE_DIR, 'fee_sweep_t22.json')

const RAYDIUM_LOCKER_PROGRAM = new PublicKey('LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE')
const RAYDIUM_LOCKER_AUTHORITY = new PublicKey('kN1kEznaF5Xbd8LYuqtEFcxzWSBk5Fv6ygX6SqEGJVy')
const RAYDIUM_CLMM_PROGRAM = new PublicKey('CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK')
const BPF_LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')
const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'

const CUSTOM_ORCA_LOCKER_PROGRAMS = [
  '5aeHmtp3DeEmvrSQr48JEhnhsjHi8Ahg9FLZPsk1Q7po',
  '8EoaVgNrqbJarVcN14VynCBufkiycKNiCCuHEwxN5NCU',
  '6drxnwCC6coNFcB9vNAyCC7wZWLqJrSfoMGZ78G8eEkG',
]

// Hard-coded keeper exclusion defaults (also merged with loadDeployment())
const DEFAULT_KEEPER_POOLS = [
  '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up',
  '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3',
]
const DEFAULT_KEEPER_MINT = 'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt'

// Hard Guardrails
const MIN_SOL_GUARD = 0.205 // Strictly above toroSOL keeper MIN_SOL_RESERVE (0.180 SOL)
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.PRIO_FEE ?? '3000')
const TX_BASE_FEE_SOL = 0.00001
const ATA_RENT_SPL_SOL = 0.00203928
const ATA_RENT_T22_SOL = 0.0021576
const MIN_LIQUID_MARKET_USD = 1_000

const Q64 = 1n << 64n
const U128_MASK = (1n << 128n) - 1n

const COLLECT_CLMM_FEES_DISC = createHash('sha256')
  .update('global:collect_clmm_fees_and_rewards')
  .digest()
  .subarray(0, 8)
const ORCA_FIXED_TA_DISC = createHash('sha256').update('account:TickArray').digest().subarray(0, 8)
const ORCA_DYNAMIC_TA_DISC = createHash('sha256')
  .update('account:DynamicTickArray')
  .digest()
  .subarray(0, 8)

// ------------------------------------------------------------------- types (clean schema for telemetry & Tab 2)
export interface TokenPriceInfo {
  symbol: string
  decimals: number
  program: string
  priceUsd: number
  liquidityUsd: number
  priceSource: 'oracle' | 'dexscreener' | 'jupiter' | 'anchor' | 'unpriced'
  hasTransferHook: boolean
}

export interface CrossPoolOverlap {
  orcaPool: string
  pair: string
  tvlUsd: number
  feeRateBps: number
  protocolFeeRatePct: number
  sharedMint: string
}

export interface RaydiumLockedClmmEntry {
  feeNftMint: string
  feeNftAta: string
  lockedPositionPda: string
  positionId: string
  positionNftMint: string
  lockedNftAccount: string
  poolId: string
  mint0: string
  mint1: string
  symbol0: string
  symbol1: string
  decimals0: number
  decimals1: number
  tickSpacing: number
  tickLower: number
  tickUpper: number
  tickCurrent: number
  inRange: boolean
  liquidity: string
  poolLiquidity: string
  lpSharePct: number
  lockedAmount0Raw: string
  lockedAmount1Raw: string
  lockedAmount0Ui: number
  lockedAmount1Ui: number
  price0In1: number
  blueChipLockedUsd: number
  marketTvlUsd: number
  spotPaperTvlUsd: number
  staleOwed0Raw: string
  staleOwed1Raw: string
  accruedFee0Raw: string
  accruedFee1Raw: string
  totalUncollected0Raw: string
  totalUncollected1Raw: string
  totalUncollected0Ui: number
  totalUncollected1Ui: number
  rewardOwedRaw: string[]
  uncollectedFeeUsd: number
  uncollectedFeePaperUsd: number
  missingAtas: number
  ataRentSol: number
  ataRentUsd: number
  netProfitUsd: number
  claimable: boolean
  claimProgram: string
  claimInstruction: string
  crossPoolOverlaps: CrossPoolOverlap[]
}

export interface CustomOrcaLockedEntry {
  receiptNftMint: string
  receiptNftAta: string
  lockerProgram: string
  lockerProgramData: string
  programExecutable: boolean
  programClosed: boolean
  lockerStatePda: string
  lockedPositionRecordPda: string
  positionBundleMint: string
  bundleIndex: number
  bundledPositionPda: string
  whirlpool: string
  orcaConfig: string
  feeAuth12N: boolean
  mintA: string
  mintB: string
  symbolA: string
  symbolB: string
  decimalsA: number
  decimalsB: number
  tickSpacing: number
  feeRateBps: number
  protocolFeeRatePct: number
  tickLower: number
  tickUpper: number
  tickCurrent: number
  inRange: boolean
  createdAt: string | null
  liquidity: string
  poolLiquidity: string
  lpSharePct: number
  lockedAmountARaw: string
  lockedAmountBRaw: string
  lockedAmountAUi: number
  lockedAmountBUi: number
  blueChipLockedUsd: number
  marketTvlUsd: number
  spotPaperTvlUsd: number
  staleOwedARaw: string
  staleOwedBRaw: string
  accruedFeeARaw: string
  accruedFeeBRaw: string
  totalUncollectedARaw: string
  totalUncollectedBRaw: string
  totalUncollectedAUi: number
  totalUncollectedBUi: number
  uncollectedFeeSolUsd: number
  uncollectedFeePaperUsd: number
  poolProtocolFeeOwedARaw: string
  poolProtocolFeeOwedBRaw: string
  dualControlStatus: 'DUAL_CONTROL_ACTIVE' | 'PROTOCOL_ONLY_LOCKER_CLOSED'
  claimable: boolean
  claimBlockReason: string | null
}

export interface UnlockedOrcaPositionEntry {
  positionMint: string
  positionAta: string
  positionPda: string
  whirlpool: string
  mintA: string
  mintB: string
  symbolA: string
  symbolB: string
  tickLower: number
  tickUpper: number
  tickCurrent: number
  inRange: boolean
  liquidity: string
  totalUncollectedARaw: string
  totalUncollectedBRaw: string
  uncollectedFeeUsd: number
  isKeeperPosition: boolean
  claimable: boolean
}

export interface Token2022AuditEntry {
  mint: string
  symbol: string
  decimals: number
  heldBy331: boolean
  balance331Ui: number
  mintAuthority: string | null
  freezeAuthority: string | null
  transferFeeConfigAuthority: string | null
  withdrawWithheldAuthority: string | null
  permanentDelegate: string | null
  transferFeeBps: number | null
  withheldInMintRaw: string
  withheldInAccountsRaw: string
  withheldAccountCount: number
  totalWithheldRaw: string
  totalWithheldUi: number
  totalWithheldUsd: number
  controlledRoles: string[]
  isKeeperOwned: boolean
  harvestable: boolean
}

export interface OrcaProtocolFeeCandidate {
  pool: string
  config: string
  mintA: string
  mintB: string
  symbolA: string
  symbolB: string
  vaultA: string
  vaultB: string
  programA: string
  programB: string
  owedARaw: string
  owedBRaw: string
  owedAUi: number
  owedBUi: number
  grossSellableUsd: number
  hasAtaA: boolean
  hasAtaB: boolean
  missingAtas: number
  ataRentSol: number
  ataRentUsd: number
  netProfitUsd: number
  hasTransferHook: boolean
  isSolUsdc: boolean
  zeroRentEligible: boolean
  profitableStandalone: boolean
}

export interface SimulationOutcome {
  category: 'raydium_locked_clmm' | 'custom_orca_locked' | 'unlocked_orca' | 'orca_protocol_fee' | 't22_withheld'
  target: string
  label: string
  mode: 'dry-run' | 'execute'
  ok: boolean
  unitsConsumed?: number
  sig?: string | null
  netProfitUsd: number
  skippedReason?: string
  error?: string
}

export interface LockedLpInventory {
  schemaVersion: string
  scannedAt: string
  slot: number
  epoch: number
  wallet331: string
  wallet12N: string
  solUsd: number
  wallet331Sol: number
  minSolGuard: number
  guardrailOk: boolean
  summary: {
    raydiumLockedCount: number
    raydiumInRangeCount: number
    raydiumClaimableCount: number
    raydiumMarketTvlUsd: number
    raydiumSpotPaperTvlUsd: number
    raydiumBlueChipTvlUsd: number
    raydiumUncollectedFeeUsd: number
    customOrcaLockedCount: number
    customOrcaInRangeCount: number
    customOrcaClaimableCount: number
    customOrcaClosedLockerPrograms: number
    customOrcaBlueChipTvlUsd: number
    customOrcaSpotPaperTvlUsd: number
    customOrcaTrappedUncollectedSol: number
    customOrcaTrappedUncollectedSolUsd: number
    customOrcaTrappedUncollectedPaperUsd: number
    unlockedNonKeeperOrcaCount: number
    t22HeldOn331Count: number
    t22ControlledCount: number
    t22NonKeeperWithdrawAuthCount: number
    t22NonKeeperWithheldUsd: number
    orcaNonSolUsdcOwingPools: number
    orcaNonSolUsdcZeroRentAboveMinCount: number
    orcaNonSolUsdcGrossAboveMinCount: number
    orcaNonSolUsdcGrossAboveMinUsd: number
    totalImmediatelyClaimableZeroWasteUsd: number
  }
  raydiumLockedClmm: RaydiumLockedClmmEntry[]
  customOrcaLocked: CustomOrcaLockedEntry[]
  unlockedOrcaPositions: UnlockedOrcaPositionEntry[]
  t22Authorities: {
    controlled: Token2022AuditEntry[]
    heldBy331All: Token2022AuditEntry[]
  }
  orcaNonSolUsdcProtocolFees: {
    minUsdThreshold: number
    ataRentSolSpl: number
    ataRentSolT22: number
    zeroRentAboveThreshold: OrcaProtocolFeeCandidate[]
    grossAboveThresholdNeedingAta: OrcaProtocolFeeCandidate[]
    topAllOwing: OrcaProtocolFeeCandidate[]
    sharedAtaClusters: Array<{
      sharedMint: string
      symbol: string
      poolCount: number
      combinedGrossUsd: number
      uniqueMissingAtas: number
      combinedAtaRentUsd: number
      combinedNetAfterRentUsd: number
      pools: string[]
    }>
  }
  simulations: SimulationOutcome[]
}

// ------------------------------------------------------------------- low-level helpers
const readU128 = (b: Buffer, off: number): bigint =>
  b.readBigUInt64LE(off) + (b.readBigUInt64LE(off + 8) << 64n)
const subU128 = (a: bigint, b: bigint): bigint => (a - b) & U128_MASK
const i32be = (v: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeInt32BE(v, 0)
  return b
}
const toUi = (raw: bigint, decimals: number): number => Number(raw) / 10 ** decimals
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4

function createRpcConnection(): Connection {
  return new Connection(RPC_URL, {
    commitment: 'confirmed',
    wsEndpoint: 'wss://localhost:1',
    disableRetryOnRateLimit: true,
    confirmTransactionInitialTimeout: 60_000,
  })
}

async function withRetry<T>(label: string, fn: () => Promise<T>, attempts = 6): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (e) {
      lastErr = e
      await sleep(Math.min(8_000, 300 * 2 ** i) + Math.floor(Math.random() * 200))
    }
  }
  const msg = String((lastErr as Error)?.message ?? lastErr).replace(/api-key=[\w-]+/g, 'api-key=***')
  throw new Error(`${label} failed after ${attempts} attempts: ${msg.slice(0, 220)}`)
}

async function getManyAccounts(conn: Connection, keys: PublicKey[]) {
  const out: (Awaited<ReturnType<Connection['getAccountInfo']>>)[] = []
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100)
    if (chunk.length === 0) continue
    out.push(...(await withRetry('getMultipleAccountsInfo', () => conn.getMultipleAccountsInfo(chunk, 'confirmed'))))
  }
  return out
}

function computeFeeGrowthInside(
  tickCurrent: number,
  tickLower: number,
  tickUpper: number,
  fgGlobal: bigint,
  fgOutLower: bigint,
  fgOutUpper: bigint,
): bigint {
  const fgBelow = tickCurrent >= tickLower ? fgOutLower : subU128(fgGlobal, fgOutLower)
  const fgAbove = tickCurrent < tickUpper ? fgOutUpper : subU128(fgGlobal, fgOutUpper)
  return subU128(subU128(fgGlobal, fgBelow), fgAbove)
}

// ------------------------------------------------------------------- TickArray parsers (Raydium CLMM & Orca Fixed+Dynamic)
function raydiumStartTickIndex(tickIndex: number, tickSpacing: number): number {
  const ticksPerArray = 60 * tickSpacing
  return Math.floor(tickIndex / ticksPerArray) * ticksPerArray
}

function deriveRaydiumTickArray(poolId: PublicKey, startTickIndex: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('tick_array'), poolId.toBuffer(), i32be(startTickIndex)],
    RAYDIUM_CLMM_PROGRAM,
  )[0]
}

function deriveRaydiumProtocolPosition(poolId: PublicKey, tickLower: number, tickUpper: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('position'), poolId.toBuffer(), i32be(tickLower), i32be(tickUpper)],
    RAYDIUM_CLMM_PROGRAM,
  )[0]
}

function deriveRaydiumExBitmap(poolId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('pool_tick_array_bitmap_extension'), poolId.toBuffer()],
    RAYDIUM_CLMM_PROGRAM,
  )[0]
}

function parseRaydiumTickFromArray(
  data: Buffer,
  tickIndex: number,
  tickSpacing: number,
): { tick: number; fgOut0: bigint; fgOut1: bigint; liqGross: bigint } {
  const startTick = data.readInt32LE(40)
  const idx = (tickIndex - startTick) / tickSpacing
  if (!Number.isInteger(idx) || idx < 0 || idx >= 60) {
    throw new Error(`Raydium tick ${tickIndex} out of array start=${startTick} ts=${tickSpacing}`)
  }
  const off = 44 + idx * 168
  return {
    tick: data.readInt32LE(off),
    liqGross: readU128(data, off + 20),
    fgOut0: readU128(data, off + 36),
    fgOut1: readU128(data, off + 52),
  }
}

function parseOrcaTickFromArray(
  data: Buffer,
  tickIndex: number,
  tickSpacing: number,
): { initialized: boolean; fgOutA: bigint; fgOutB: bigint; liqGross: bigint } {
  const disc = data.subarray(0, 8)
  const startTick = data.readInt32LE(8)
  const idx = (tickIndex - startTick) / tickSpacing
  if (!Number.isInteger(idx) || idx < 0 || idx >= 88) {
    throw new Error(`Orca tick ${tickIndex} out of array start=${startTick} ts=${tickSpacing}`)
  }
  if (disc.equals(ORCA_FIXED_TA_DISC)) {
    const off = 12 + idx * 113
    return {
      initialized: data[off] === 1,
      liqGross: readU128(data, off + 17),
      fgOutA: readU128(data, off + 33),
      fgOutB: readU128(data, off + 49),
    }
  }
  if (disc.equals(ORCA_DYNAMIC_TA_DISC)) {
    let off = 60
    for (let i = 0; i < 88; i++) {
      const tag = data[off]!
      if (i === idx) {
        if (tag === 0) return { initialized: false, fgOutA: 0n, fgOutB: 0n, liqGross: 0n }
        return {
          initialized: true,
          liqGross: readU128(data, off + 1 + 16),
          fgOutA: readU128(data, off + 1 + 32),
          fgOutB: readU128(data, off + 1 + 48),
        }
      }
      off += tag === 0 ? 1 : 113
    }
    throw new Error('DynamicTickArray walk overflow')
  }
  throw new Error(`Unknown Orca tick array discriminator: ${disc.toString('hex')}`)
}

// ------------------------------------------------------------------- Token-2022 TLV helpers
function walkTlv(d: Buffer, visit: (type: number, body: Buffer) => void): void {
  if (d.length <= 166) return
  let off = 166
  while (off + 4 <= d.length) {
    const type = d.readUInt16LE(off)
    const len = d.readUInt16LE(off + 2)
    if (type === 0) break
    if (off + 4 + len > d.length) break
    visit(type, d.subarray(off + 4, off + 4 + len))
    off += 4 + len
  }
}

interface ParsedT22Mint {
  decimals: number
  mintAuthority: string | null
  freezeAuthority: string | null
  transferFeeConfigAuthority: string | null
  withdrawWithheldAuthority: string | null
  permanentDelegate: string | null
  olderBps: number | null
  newerEpoch: bigint | null
  newerBps: number | null
  withheldInMint: bigint
  hasTransferHook: boolean
  tokenMetadataSymbol: string | null
}

function parseT22MintData(d: Buffer): ParsedT22Mint {
  const mintAuthority = d.readUInt32LE(0) ? new PublicKey(d.subarray(4, 36)).toBase58() : null
  const decimals = d[44]!
  const freezeAuthority = d.readUInt32LE(46) ? new PublicKey(d.subarray(50, 82)).toBase58() : null
  let transferFeeConfigAuthority: string | null = null
  let withdrawWithheldAuthority: string | null = null
  let permanentDelegate: string | null = null
  let olderBps: number | null = null
  let newerEpoch: bigint | null = null
  let newerBps: number | null = null
  let withheldInMint = 0n
  let hasTransferHook = false
  let tokenMetadataSymbol: string | null = null

  const nonZeroPubkey = (buf: Buffer): string | null =>
    buf.equals(Buffer.alloc(32)) ? null : new PublicKey(buf).toBase58()

  if (d.length > 165 && d[165] === 1) {
    walkTlv(d, (type, body) => {
      if (type === 1 && body.length >= 108) {
        transferFeeConfigAuthority = nonZeroPubkey(body.subarray(0, 32))
        withdrawWithheldAuthority = nonZeroPubkey(body.subarray(32, 64))
        withheldInMint = body.readBigUInt64LE(64)
        olderBps = body.readUInt16LE(88)
        newerEpoch = body.readBigUInt64LE(90)
        newerBps = body.readUInt16LE(106)
      } else if (type === 12 && body.length >= 32) {
        permanentDelegate = nonZeroPubkey(body.subarray(0, 32))
      } else if (type === 14 && body.length >= 64) {
        if (!body.subarray(32, 64).equals(Buffer.alloc(32))) hasTransferHook = true
      } else if (type === 19 && body.length >= 72) {
        // TokenMetadata extension: updateAuth(32) + mint(32) + name(4+n) + symbol(4+m)
        try {
          let p = 64
          const nameLen = body.readUInt32LE(p)
          p += 4 + nameLen
          if (p + 4 <= body.length) {
            const symLen = body.readUInt32LE(p)
            p += 4
            if (p + symLen <= body.length && symLen > 0 && symLen <= 24) {
              tokenMetadataSymbol = body.subarray(p, p + symLen).toString('utf8').replace(/\0/g, '').trim() || null
            }
          }
        } catch {}
      }
    })
  }
  return {
    decimals,
    mintAuthority,
    freezeAuthority,
    transferFeeConfigAuthority,
    withdrawWithheldAuthority,
    permanentDelegate,
    olderBps,
    newerEpoch,
    newerBps,
    withheldInMint,
    hasTransferHook,
    tokenMetadataSymbol,
  }
}

async function scanT22WithheldAccounts(conn: Connection, mint: PublicKey): Promise<{ pubkey: string; withheld: bigint }[]> {
  const accs = await withRetry(`gpa(t22 ${mint.toBase58().slice(0, 8)})`, () =>
    conn.getProgramAccounts(TOKEN_2022_PROGRAM, {
      commitment: 'confirmed',
      filters: [{ memcmp: { offset: 0, bytes: mint.toBase58() } }],
    }),
  )
  const out: { pubkey: string; withheld: bigint }[] = []
  for (const { pubkey, account } of accs) {
    const d = account.data
    if (d.length <= 165 || d[165] !== 2) continue
    walkTlv(d, (type, body) => {
      if (type === 2 && body.length >= 8) {
        const w = body.readBigUInt64LE(0)
        if (w > 0n) out.push({ pubkey: pubkey.toBase58(), withheld: w })
      }
    })
  }
  return out
}

// ------------------------------------------------------------------- pricing (oracle + DexScreener + Jupiter v3)
async function buildPriceMap(
  conn: Connection,
  mints: string[],
  solUsd: number,
  seedMeta: Record<string, { symbol?: string; priceUsd?: number; liquidityUsd?: number }> = {},
): Promise<Map<string, TokenPriceInfo>> {
  const uniq = [...new Set(mints)]
  const accs = await getManyAccounts(conn, uniq.map((m) => new PublicKey(m)))
  const map = new Map<string, TokenPriceInfo>()

  uniq.forEach((m, i) => {
    const acc = accs[i]
    const isT22 = Boolean(acc && acc.owner.equals(TOKEN_2022_PROGRAM))
    const parsedT22 = acc && isT22 ? parseT22MintData(acc.data) : null
    const decimals = acc && acc.data.length > 44 ? acc.data[44]! : 0
    const prev = seedMeta[m]
    map.set(m, {
      symbol: parsedT22?.tokenMetadataSymbol ?? prev?.symbol ?? m.slice(0, 6),
      decimals,
      program: acc ? acc.owner.toBase58() : TOKEN_PROGRAM.toBase58(),
      priceUsd: 0,
      liquidityUsd: 0,
      priceSource: 'unpriced',
      hasTransferHook: parsedT22?.hasTransferHook ?? false,
    })
  })

  // DexScreener first (reports pool liquidityUsd so we never confuse illiquid quotes with real market value)
  for (let i = 0; i < uniq.length; i += 30) {
    const chunk = uniq.slice(i, i + 30)
    try {
      const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${chunk.join(',')}`, {
        signal: AbortSignal.timeout(8000),
      })
      if (r.ok) {
        const pairs = (await r.json()) as any[]
        for (const p of Array.isArray(pairs) ? pairs : []) {
          const addr = p?.baseToken?.address
          const info = addr ? map.get(addr) : undefined
          const px = Number(p?.priceUsd ?? 0)
          const liq = Number(p?.liquidity?.usd ?? 0)
          if (!info || !(px > 0) || liq < info.liquidityUsd) continue
          info.priceUsd = px
          info.liquidityUsd = liq
          info.priceSource = 'dexscreener'
          if (p.baseToken.symbol) info.symbol = String(p.baseToken.symbol).slice(0, 14)
        }
      }
    } catch {}
    await sleep(150)
  }

  // Jupiter Price v3 for any remaining unpriced tokens
  const unpriced = uniq.filter((m) => (map.get(m)?.priceUsd ?? 0) === 0)
  for (let i = 0; i < unpriced.length; i += 50) {
    const chunk = unpriced.slice(i, i + 50)
    try {
      const baseUrl = JUPITER_API_KEY ? `${JUPITER_URL}/price/v3` : 'https://lite-api.jup.ag/price/v3'
      const headers: Record<string, string> = JUPITER_API_KEY ? { 'x-api-key': JUPITER_API_KEY } : {}
      const r = await fetch(`${baseUrl}?ids=${chunk.join(',')}`, {
        headers,
        signal: AbortSignal.timeout(8000),
      })
      if (r.ok) {
        const j = (await r.json()) as Record<string, { usdPrice?: number; liquidity?: number }>
        for (const m of chunk) {
          const px = Number(j?.[m]?.usdPrice ?? 0)
          const info = map.get(m)
          if (info && px > 0) {
            info.priceUsd = px
            info.liquidityUsd = Math.max(info.liquidityUsd, Number(j?.[m]?.liquidity ?? 0))
            info.priceSource = 'jupiter'
          }
        }
      }
    } catch {}
  }

  // Hard on-chain / stablecoin anchors
  const wsol = map.get(WSOL_MINT.toBase58())
  if (wsol) {
    wsol.symbol = 'SOL'
    wsol.priceUsd = solUsd
    wsol.liquidityUsd = Math.max(wsol.liquidityUsd, 1e9)
    wsol.priceSource = 'oracle'
  }
  for (const [m, sym] of [
    [USDC_MINT.toBase58(), 'USDC'],
    [USDT_MINT, 'USDT'],
  ] as const) {
    const st = map.get(m)
    if (st) {
      st.symbol = sym
      if (st.priceUsd === 0) st.priceUsd = 1
      st.liquidityUsd = Math.max(st.liquidityUsd, 1e9)
      if (st.priceSource === 'unpriced') st.priceSource = 'anchor'
    }
  }
  const toro = map.get(DEFAULT_KEEPER_MINT)
  if (toro) toro.symbol = 'toroSOL'

  return map
}

// ------------------------------------------------------------------- instruction builders
export function ixRaydiumCollectClmmFeesAndRewards(args: {
  feeNftOwner: PublicKey
  feeNftAccount: PublicKey
  lockedPosition: PublicKey
  lockedNftAccount: PublicKey
  personalPosition: PublicKey
  poolState: PublicKey
  protocolPosition: PublicKey
  token0Vault: PublicKey
  token1Vault: PublicKey
  tickArrayLower: PublicKey
  tickArrayUpper: PublicKey
  recipientToken0Account: PublicKey
  recipientToken1Account: PublicKey
  vault0Mint: PublicKey
  vault1Mint: PublicKey
  exBitmap: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: RAYDIUM_LOCKER_PROGRAM,
    keys: [
      { pubkey: RAYDIUM_LOCKER_AUTHORITY, isSigner: false, isWritable: false },
      { pubkey: args.feeNftOwner, isSigner: true, isWritable: false },
      { pubkey: args.feeNftAccount, isSigner: false, isWritable: false },
      { pubkey: args.lockedPosition, isSigner: false, isWritable: false },
      { pubkey: RAYDIUM_CLMM_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: args.lockedNftAccount, isSigner: false, isWritable: true },
      { pubkey: args.personalPosition, isSigner: false, isWritable: true },
      { pubkey: args.poolState, isSigner: false, isWritable: true },
      { pubkey: args.protocolPosition, isSigner: false, isWritable: true },
      { pubkey: args.token0Vault, isSigner: false, isWritable: true },
      { pubkey: args.token1Vault, isSigner: false, isWritable: true },
      { pubkey: args.tickArrayLower, isSigner: false, isWritable: true },
      { pubkey: args.tickArrayUpper, isSigner: false, isWritable: true },
      { pubkey: args.recipientToken0Account, isSigner: false, isWritable: true },
      { pubkey: args.recipientToken1Account, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: args.vault0Mint, isSigner: false, isWritable: false },
      { pubkey: args.vault1Mint, isSigner: false, isWritable: false },
      { pubkey: args.exBitmap, isSigner: false, isWritable: false },
    ],
    data: COLLECT_CLMM_FEES_DISC,
  })
}

/**
 * Reverse-engineered custom Orca position-bundle locker fee collection instruction (0x06, 22 accounts).
 * Only callable if the locker program's ProgramData account is still active/executable on-chain.
 */
export function ixCustomOrcaLockerCollectFees(args: {
  lockerProgram: PublicKey
  feeNftOwner: PublicKey
  lockerStatePda: PublicKey
  lockedPositionRecordPda: PublicKey
  receiptNftMint: PublicKey
  receiptNftAta: PublicKey
  whirlpool: PublicKey
  positionBundleTokenAccount: PublicKey
  bundledPositionPda: PublicKey
  lockerTokenAta: PublicKey
  lockerQuoteAta: PublicKey
  userTokenAta: PublicKey
  userQuoteAta: PublicKey
  whirlpoolVaultA: PublicKey
  whirlpoolVaultB: PublicKey
  tickArrayLower: PublicKey
  tickArrayUpper: PublicKey
  tokenMint: PublicKey
  quoteMint: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: args.lockerProgram,
    keys: [
      { pubkey: args.feeNftOwner, isSigner: true, isWritable: true },
      { pubkey: args.lockerStatePda, isSigner: false, isWritable: true },
      { pubkey: args.lockedPositionRecordPda, isSigner: false, isWritable: false },
      { pubkey: args.receiptNftMint, isSigner: false, isWritable: false },
      { pubkey: args.receiptNftAta, isSigner: false, isWritable: false },
      { pubkey: args.whirlpool, isSigner: false, isWritable: true },
      { pubkey: args.positionBundleTokenAccount, isSigner: false, isWritable: false },
      { pubkey: args.bundledPositionPda, isSigner: false, isWritable: true },
      { pubkey: args.lockerTokenAta, isSigner: false, isWritable: true },
      { pubkey: args.lockerQuoteAta, isSigner: false, isWritable: true },
      { pubkey: args.userTokenAta, isSigner: false, isWritable: true },
      { pubkey: args.userQuoteAta, isSigner: false, isWritable: true },
      { pubkey: args.whirlpoolVaultA, isSigner: false, isWritable: true },
      { pubkey: args.whirlpoolVaultB, isSigner: false, isWritable: true },
      { pubkey: args.tickArrayLower, isSigner: false, isWritable: false },
      { pubkey: args.tickArrayUpper, isSigner: false, isWritable: false },
      { pubkey: args.tokenMint, isSigner: false, isWritable: false },
      { pubkey: args.quoteMint, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: ORCA_WHIRLPOOL_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([6]),
  })
}

// ------------------------------------------------------------------- main scan & harvest engine
interface CliOpts {
  scan: boolean
  dryRun: boolean
  execute: boolean
  minUsd: number
  minNetUsd: number
}

function parseCli(argv: string[]): CliOpts {
  const hasFlag = (f: string) => argv.includes(f)
  const getOpt = (f: string) => {
    const i = argv.indexOf(f)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const dryRun = hasFlag('--dry-run') || !hasFlag('--execute')
  const execute = hasFlag('--execute') && !dryRun
  const scan = hasFlag('--scan') || !fs.existsSync(INVENTORY_FILE)
  const minUsd = Number(getOpt('--min-usd') ?? '0.15')
  const minNetUsd = Number(getOpt('--min-net-usd') ?? '0.15')
  if (!Number.isFinite(minUsd) || minUsd < 0) throw new Error(`Invalid --min-usd: ${minUsd}`)
  if (!Number.isFinite(minNetUsd) || minNetUsd < 0) throw new Error(`Invalid --min-net-usd: ${minNetUsd}`)
  return {
    scan,
    dryRun,
    execute,
    minUsd,
    minNetUsd,
  }
}

async function main() {
  const opts = parseCli(process.argv.slice(2))
  const conn = createRpcConnection()
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const dep = loadDeployment()

  const keeperPools = new Set<string>(
    [...DEFAULT_KEEPER_POOLS, dep?.whirlpool, dep?.usdcWhirlpool].filter((x): x is string => Boolean(x)),
  )
  const keeperMints = new Set<string>([DEFAULT_KEEPER_MINT, ...(dep?.mint ? [dep.mint] : [])])
  const keeperPosMints = new Set<string>([dep?.positionMint, dep?.usdcPositionMint].filter((x): x is string => Boolean(x)))

  log(
    `=== 09_locked_lp_harvester (${opts.execute ? 'EXECUTE' : 'DRY-RUN'}${opts.scan ? ' + SCAN' : ''}) ` +
      `| 331=${manager.publicKey.toBase58().slice(0, 8)}.. | 12N=${orcaAuth.publicKey.toBase58().slice(0, 8)}.. ===`,
  )

  // Fetch Clock, SOL/USD oracle, 331 balance, and ALL token accounts on 331 + 12N
  const [clockAcc, oracleAcc, bal331Lamports, spl331, t22331, t2212N] = await Promise.all([
    withRetry('clock', () => conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, 'confirmed')),
    withRetry('sol-oracle', () => conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed')),
    withRetry('331-bal', () => conn.getBalance(manager.publicKey, 'confirmed')),
    withRetry('spl331', () => conn.getParsedTokenAccountsByOwner(manager.publicKey, { programId: TOKEN_PROGRAM }, 'confirmed')),
    withRetry('t22331', () => conn.getParsedTokenAccountsByOwner(manager.publicKey, { programId: TOKEN_2022_PROGRAM }, 'confirmed')),
    withRetry('t2212N', () => conn.getParsedTokenAccountsByOwner(orcaAuth.publicKey, { programId: TOKEN_2022_PROGRAM }, 'confirmed')),
  ])

  const slot = clockAcc ? Number(clockAcc.data.readBigUInt64LE(0)) : 0
  const epoch = clockAcc ? Number(clockAcc.data.readBigUInt64LE(16)) : 0
  const solUsd = oracleAcc ? sqrtPriceX64ToPrice(parseWhirlpool(oracleAcc.data).sqrtPrice, 9, 6) : 0
  const wallet331Sol = bal331Lamports / LAMPORTS_PER_SOL
  const guardrailOk = wallet331Sol >= MIN_SOL_GUARD
  log(
    `[chain] slot=${slot} epoch=${epoch} SOL=$${solUsd.toFixed(4)} | 331=${wallet331Sol.toFixed(6)} SOL ` +
      `(guard >= ${MIN_SOL_GUARD} SOL: ${guardrailOk ? 'OK' : 'LOW'})`,
  )

  // Existing ATAs on 331 (WSOL counts as zero-rent because we create+close atomically)
  const existing331Mints = new Set<string>([WSOL_MINT.toBase58()])
  const splNfts331: { mint: string; ata: string }[] = []
  const t22Nfts331: { mint: string; ata: string }[] = []
  const held331T22Balances = new Map<string, number>()

  for (const a of spl331.value) {
    const info = a.account.data.parsed.info
    existing331Mints.add(info.mint)
    if (info.tokenAmount.decimals === 0 && info.tokenAmount.amount === '1') {
      splNfts331.push({ mint: info.mint, ata: a.pubkey.toBase58() })
    }
  }
  for (const a of t22331.value) {
    const info = a.account.data.parsed.info
    existing331Mints.add(info.mint)
    held331T22Balances.set(info.mint, Number(info.tokenAmount.uiAmountString ?? '0'))
    if (info.tokenAmount.decimals === 0 && info.tokenAmount.amount === '1') {
      t22Nfts331.push({ mint: info.mint, ata: a.pubkey.toBase58() })
    }
  }

  // Load 12N fleet scan & fee sweep scan (if present) for cross-pool overlap & protocol fee checks
  const fleetScan: { pools?: any[] } = fs.existsSync(FLEET_SCAN_FILE)
    ? JSON.parse(fs.readFileSync(FLEET_SCAN_FILE, 'utf8'))
    : { pools: [] }
  const sweepScan: { owed?: any[]; mints?: Record<string, any>; allMints?: string[] } = fs.existsSync(FEE_SWEEP_SCAN_FILE)
    ? JSON.parse(fs.readFileSync(FEE_SWEEP_SCAN_FILE, 'utf8'))
    : { owed: [], mints: {}, allMints: [] }
  const legacyT22: { rows?: { mint: string }[] } = fs.existsSync(FEE_SWEEP_T22_FILE)
    ? JSON.parse(fs.readFileSync(FEE_SWEEP_T22_FILE, 'utf8'))
    : { rows: [] }

  // Index 12N fleet pools by mint for cross-pool overlap detection
  const fleetByMint = new Map<string, CrossPoolOverlap[]>()
  for (const p of fleetScan.pools ?? []) {
    if (keeperPools.has(p.pool)) continue
    for (const m of [p.mintA, p.mintB]) {
      if (m === WSOL_MINT.toBase58() || m === USDC_MINT.toBase58()) continue
      const arr = fleetByMint.get(m) ?? []
      arr.push({
        orcaPool: p.pool,
        pair: `${p.mintA.slice(0, 6)}/${p.mintB.slice(0, 6)}`,
        tvlUsd: round4(Number(p.tvlUsd ?? 0)),
        feeRateBps: Number(p.feeRate ?? 0) / 100,
        protocolFeeRatePct: Number(p.protoRate ?? 0) / 100,
        sharedMint: m,
      })
      fleetByMint.set(m, arr)
    }
  }

  // =========================================================================
  // 1. DISCOVER RAYDIUM LOCKED CLMMs & UNLOCKED ORCA POSITIONS FROM 331 NFTs
  // =========================================================================
  const rayLockPdas = splNfts331.map(
    (n) => PublicKey.findProgramAddressSync([Buffer.from('locked_position'), new PublicKey(n.mint).toBuffer()], RAYDIUM_LOCKER_PROGRAM)[0],
  )
  const orcaPosPdasSpl = splNfts331.map((n) => derivePositionPda(new PublicKey(n.mint)))
  const orcaPosPdasT22 = t22Nfts331.map((n) => derivePositionPda(new PublicKey(n.mint)))

  const [rayLockAccs, orcaPosAccsSpl, orcaPosAccsT22] = await Promise.all([
    getManyAccounts(conn, rayLockPdas),
    getManyAccounts(conn, orcaPosPdasSpl),
    getManyAccounts(conn, orcaPosPdasT22),
  ])

  const rayLockedRaw: Array<{
    feeNftMint: string
    feeNftAta: string
    lockedPositionPda: PublicKey
    poolId: PublicKey
    positionId: PublicKey
    lockedNftAccount: PublicKey
  }> = []

  splNfts331.forEach((n, i) => {
    const acc = rayLockAccs[i]
    if (!acc || !acc.owner.equals(RAYDIUM_LOCKER_PROGRAM) || acc.data.length < 177) return
    rayLockedRaw.push({
      feeNftMint: n.mint,
      feeNftAta: n.ata,
      lockedPositionPda: rayLockPdas[i]!,
      poolId: new PublicKey(acc.data.subarray(41, 73)),
      positionId: new PublicKey(acc.data.subarray(73, 105)),
      lockedNftAccount: new PublicKey(acc.data.subarray(105, 137)),
    })
  })

  const unlockedOrcaRaw: Array<{
    positionMint: string
    positionAta: string
    positionPda: PublicKey
    data: Buffer
  }> = []
  splNfts331.forEach((n, i) => {
    const acc = orcaPosAccsSpl[i]
    if (acc && acc.owner.equals(ORCA_WHIRLPOOL_PROGRAM) && acc.data.length === 216) {
      unlockedOrcaRaw.push({ positionMint: n.mint, positionAta: n.ata, positionPda: orcaPosPdasSpl[i]!, data: acc.data })
    }
  })
  t22Nfts331.forEach((n, i) => {
    const acc = orcaPosAccsT22[i]
    if (acc && acc.owner.equals(ORCA_WHIRLPOOL_PROGRAM) && acc.data.length === 216) {
      unlockedOrcaRaw.push({ positionMint: n.mint, positionAta: n.ata, positionPda: orcaPosPdasT22[i]!, data: acc.data })
    }
  })

  // =========================================================================
  // 2. DISCOVER CUSTOM ORCA LOCKER PROGRAMS & 331 RECEIPT NFTs
  // =========================================================================
  const splNftMap = new Map(splNfts331.map((n) => [n.mint, n.ata]))
  const customLockerStatus = new Map<string, { programData: string; executable: boolean; closed: boolean }>()

  const customOrcaRaw: Array<{
    lockerProgram: PublicKey
    lockerStatePda: PublicKey
    lockedPositionRecordPda: PublicKey
    receiptNftMint: PublicKey
    receiptNftAta: PublicKey
    positionBundleMint: PublicKey
    bundleIndex: number
    createdAt: number
    tokenMint: PublicKey
    quoteMint: PublicKey
    whirlpool: PublicKey
    lockerTokenAta: PublicKey
    lockerQuoteAta: PublicKey
    bundledPositionPda: PublicKey
  }> = []

  for (const pidStr of CUSTOM_ORCA_LOCKER_PROGRAMS) {
    const pid = new PublicKey(pidStr)
    const progAcc = await withRetry(`prog(${pidStr.slice(0, 8)})`, () => conn.getAccountInfo(pid, 'confirmed'))
    let programDataStr = ''
    let executable = false
    if (progAcc && progAcc.executable && progAcc.owner.equals(BPF_LOADER_UPGRADEABLE) && progAcc.data.length >= 36) {
      const pdKey = new PublicKey(progAcc.data.subarray(4, 36))
      programDataStr = pdKey.toBase58()
      const pdAcc = await withRetry(`progData(${pdKey.toBase58().slice(0, 8)})`, () => conn.getAccountInfo(pdKey, 'confirmed'))
      executable = Boolean(pdAcc && pdAcc.data.length > 45)
    }
    customLockerStatus.set(pidStr, { programData: programDataStr, executable, closed: !executable })

    const gpa = await withRetry(`gpa(locker ${pidStr.slice(0, 8)})`, () => conn.getProgramAccounts(pid, { commitment: 'confirmed' }))
    const stateByKey = new Map<string, Buffer>()
    for (const a of gpa) {
      if (a.account.data.length === 408) stateByKey.set(a.pubkey.toBase58(), a.account.data)
    }
    for (const a of gpa) {
      const d = a.account.data
      if (d.length !== 148) continue
      const receiptMint = new PublicKey(d.subarray(68, 100))
      const receiptAta = splNftMap.get(receiptMint.toBase58())
      if (!receiptAta) continue
      const statePk = new PublicKey(d.subarray(2, 34))
      const stateBuf = stateByKey.get(statePk.toBase58())
      if (!stateBuf) continue
      const bundleMint = new PublicKey(d.subarray(34, 66))
      const bundleIndex = d.readUInt16LE(66)
      const createdAt = Number(d.readBigInt64LE(100))
      const [bundledPositionPda] = PublicKey.findProgramAddressSync(
        [Buffer.from('bundled_position'), bundleMint.toBuffer(), Buffer.from(String(bundleIndex), 'utf8')],
        ORCA_WHIRLPOOL_PROGRAM,
      )
      customOrcaRaw.push({
        lockerProgram: pid,
        lockerStatePda: statePk,
        lockedPositionRecordPda: a.pubkey,
        receiptNftMint: receiptMint,
        receiptNftAta: new PublicKey(receiptAta),
        positionBundleMint: bundleMint,
        bundleIndex,
        createdAt,
        tokenMint: new PublicKey(stateBuf.subarray(2, 34)),
        quoteMint: new PublicKey(stateBuf.subarray(34, 66)),
        whirlpool: new PublicKey(stateBuf.subarray(66, 98)),
        lockerTokenAta: new PublicKey(stateBuf.subarray(98, 130)),
        lockerQuoteAta: new PublicKey(stateBuf.subarray(130, 162)),
        bundledPositionPda,
      })
    }
  }

  // =========================================================================
  // 3. FETCH LIVE ON-CHAIN ACCOUNTS FOR ALL POSITIONS + OWING 12N ORCA POOLS
  // =========================================================================
  const rayPosAccs = await getManyAccounts(conn, rayLockedRaw.map((r) => r.positionId))
  const uniqRayPools = [...new Set(rayLockedRaw.map((r) => r.poolId.toBase58()))]
  const rayPoolAccs = await getManyAccounts(conn, uniqRayPools.map((p) => new PublicKey(p)))
  const rayPoolMap = new Map<string, Buffer>()
  uniqRayPools.forEach((p, i) => {
    if (rayPoolAccs[i]) rayPoolMap.set(p, rayPoolAccs[i]!.data)
  })

  // Custom Orca bundled positions & whirlpools
  const customPosAccs = await getManyAccounts(conn, customOrcaRaw.map((c) => c.bundledPositionPda))
  const uniqCustomWps = [...new Set(customOrcaRaw.map((c) => c.whirlpool.toBase58()))]
  const customWpAccs = await getManyAccounts(conn, uniqCustomWps.map((p) => new PublicKey(p)))
  const customWpMap = new Map<string, Buffer>()
  uniqCustomWps.forEach((p, i) => {
    if (customWpAccs[i]) customWpMap.set(p, customWpAccs[i]!.data)
  })

  // Unlocked Orca whirlpools
  const uniqUnlockedWps = [...new Set(unlockedOrcaRaw.map((u) => parsePosition(u.data).whirlpool.toBase58()))]
  const unlockedWpAccs = await getManyAccounts(conn, uniqUnlockedWps.map((p) => new PublicKey(p)))
  const unlockedWpMap = new Map<string, Buffer>()
  uniqUnlockedWps.forEach((p, i) => {
    if (unlockedWpAccs[i]) unlockedWpMap.set(p, unlockedWpAccs[i]!.data)
  })

  // All owing + active 12N Orca pools refreshed live
  const all12nPoolKeys = [
    ...new Set([...(sweepScan.owed ?? []).map((p: any) => p.pool), ...(fleetScan.pools ?? []).map((p: any) => p.pool)]),
  ].filter((p) => !keeperPools.has(p))
  const all12nPoolAccs = await getManyAccounts(conn, all12nPoolKeys.map((p) => new PublicKey(p)))
  const liveOwing12n: Array<{ pool: string; wp: ReturnType<typeof parseWhirlpool> }> = []
  all12nPoolKeys.forEach((pk, i) => {
    const acc = all12nPoolAccs[i]
    if (!acc || acc.data.length < 245) return
    const wp = parseWhirlpool(acc.data)
    if (wp.protocolFeeOwedA > 0n || wp.protocolFeeOwedB > 0n) {
      liveOwing12n.push({ pool: pk, wp })
    }
  })

  // Gather ALL mints that need metadata + live prices
  const allMintsForPrice = new Set<string>([WSOL_MINT.toBase58(), USDC_MINT.toBase58()])
  for (const [, buf] of rayPoolMap) {
    allMintsForPrice.add(new PublicKey(buf.subarray(73, 105)).toBase58())
    allMintsForPrice.add(new PublicKey(buf.subarray(105, 137)).toBase58())
  }
  for (const c of customOrcaRaw) {
    allMintsForPrice.add(c.tokenMint.toBase58())
    allMintsForPrice.add(c.quoteMint.toBase58())
  }
  for (const [, buf] of unlockedWpMap) {
    const wp = parseWhirlpool(buf)
    allMintsForPrice.add(wp.tokenMintA.toBase58())
    allMintsForPrice.add(wp.tokenMintB.toBase58())
  }
  for (const r of liveOwing12n) {
    allMintsForPrice.add(r.wp.tokenMintA.toBase58())
    allMintsForPrice.add(r.wp.tokenMintB.toBase58())
  }
  for (const m of held331T22Balances.keys()) allMintsForPrice.add(m)
  for (const r of legacyT22.rows ?? []) allMintsForPrice.add(r.mint)

  const priceMap = await buildPriceMap(conn, [...allMintsForPrice], solUsd, sweepScan.mints ?? {})

  // Helper: liquid market USD (only counts tokens with liquidityUsd >= $1000)
  const marketUsdOf = (mint: string, ui: number): number => {
    const m = priceMap.get(mint)
    if (!m || m.priceUsd <= 0 || m.liquidityUsd < MIN_LIQUID_MARKET_USD) return 0
    return ui * m.priceUsd
  }
  const blueChipUsdOf = (mint: string, ui: number): number => {
    if (mint === WSOL_MINT.toBase58()) return ui * solUsd
    if (mint === USDC_MINT.toBase58() || mint === USDT_MINT) return ui
    return 0
  }
  const ataRentSolOf = (mint: string): number =>
    priceMap.get(mint)?.program === TOKEN_2022_PROGRAM.toBase58() ? ATA_RENT_T22_SOL : ATA_RENT_SPL_SOL

  // =========================================================================
  // 4. DECODE ALL 8 RAYDIUM LOCKED CLMMs (EXACT feeGrowthInside!)
  // =========================================================================
  const rayTaKeys: PublicKey[] = []
  const rayDecodedMeta = rayLockedRaw.map((r, i) => {
    const pd = rayPosAccs[i]!.data
    const pp = rayPoolMap.get(r.poolId.toBase58())!
    const ts = pp.readUInt16LE(235)
    const tLo = pd.readInt32LE(73)
    const tHi = pd.readInt32LE(77)
    const taLo = deriveRaydiumTickArray(r.poolId, raydiumStartTickIndex(tLo, ts))
    const taHi = deriveRaydiumTickArray(r.poolId, raydiumStartTickIndex(tHi, ts))
    rayTaKeys.push(taLo, taHi)
    return { r, pd, pp, ts, tLo, tHi, taLo, taHi }
  })
  const rayTaAccs = await getManyAccounts(conn, rayTaKeys)

  const raydiumLockedClmm: RaydiumLockedClmmEntry[] = []
  const rayClaimMeta = new Map<
    string,
    {
      entry: RaydiumLockedClmmEntry
      vault0: PublicKey
      vault1: PublicKey
      taLo: PublicKey
      taHi: PublicKey
      prog0: PublicKey
      prog1: PublicKey
    }
  >()

  rayDecodedMeta.forEach(({ r, pd, pp, ts, tLo, tHi, taLo, taHi }, i) => {
    const mint0 = new PublicKey(pp.subarray(73, 105))
    const mint1 = new PublicKey(pp.subarray(105, 137))
    const vault0 = new PublicKey(pp.subarray(137, 169))
    const vault1 = new PublicKey(pp.subarray(169, 201))
    const dec0 = pp[233]!
    const dec1 = pp[234]!
    const poolL = readU128(pp, 237)
    const sqrtP = readU128(pp, 253)
    const tickCur = pp.readInt32LE(269)
    const fgGlobal0 = readU128(pp, 277)
    const fgGlobal1 = readU128(pp, 293)

    const posNftMint = new PublicKey(pd.subarray(9, 41))
    const liq = readU128(pd, 81)
    const fgInLast0 = readU128(pd, 97)
    const fgInLast1 = readU128(pd, 113)
    const staleOwed0 = pd.readBigUInt64LE(129)
    const staleOwed1 = pd.readBigUInt64LE(137)
    const rewardOwed = [
      pd.readBigUInt64LE(145 + 16),
      pd.readBigUInt64LE(145 + 40),
      pd.readBigUInt64LE(145 + 64),
    ]

    const tickLo = parseRaydiumTickFromArray(rayTaAccs[i * 2]!.data, tLo, ts)
    const tickHi = parseRaydiumTickFromArray(rayTaAccs[i * 2 + 1]!.data, tHi, ts)

    const fgInNow0 = computeFeeGrowthInside(tickCur, tLo, tHi, fgGlobal0, tickLo.fgOut0, tickHi.fgOut0)
    const fgInNow1 = computeFeeGrowthInside(tickCur, tLo, tHi, fgGlobal1, tickLo.fgOut1, tickHi.fgOut1)
    const accrued0 = (subU128(fgInNow0, fgInLast0) * liq) / Q64
    const accrued1 = (subU128(fgInNow1, fgInLast1) * liq) / Q64
    const total0 = staleOwed0 + accrued0
    const total1 = staleOwed1 + accrued1

    const { reqA: locked0, reqB: locked1 } = computeAmountsForLiquidity(sqrtP, tLo, tHi, liq)
    const locked0Ui = toUi(locked0, dec0)
    const locked1Ui = toUi(locked1, dec1)
    const total0Ui = toUi(total0, dec0)
    const total1Ui = toUi(total1, dec1)
    const inRange = tickCur >= tLo && tickCur < tHi
    const lpSharePct = inRange && poolL > 0n ? round4((Number(liq) / Number(poolL)) * 100) : 0
    const price0In1 = sqrtPriceX64ToPrice(sqrtP, dec0, dec1)

    const m0Str = mint0.toBase58()
    const m1Str = mint1.toBase58()
    let spotP0 = 0
    let spotP1 = 0
    if (m0Str === WSOL_MINT.toBase58()) {
      spotP0 = solUsd
      spotP1 = price0In1 > 0 ? solUsd / price0In1 : 0
    } else if (m1Str === WSOL_MINT.toBase58()) {
      spotP1 = solUsd
      spotP0 = solUsd * price0In1
    } else if (m0Str === USDC_MINT.toBase58() || m0Str === USDT_MINT) {
      spotP0 = 1
      spotP1 = price0In1 > 0 ? 1 / price0In1 : 0
    } else if (m1Str === USDC_MINT.toBase58() || m1Str === USDT_MINT) {
      spotP1 = 1
      spotP0 = price0In1
    }

    const blueChipLockedUsd = round4(blueChipUsdOf(m0Str, locked0Ui) + blueChipUsdOf(m1Str, locked1Ui))
    const marketTvlUsd = round4(marketUsdOf(m0Str, locked0Ui) + marketUsdOf(m1Str, locked1Ui))
    const spotPaperTvlUsd = round4(locked0Ui * spotP0 + locked1Ui * spotP1)
    const uncollectedFeeUsd = round6(marketUsdOf(m0Str, total0Ui) + marketUsdOf(m1Str, total1Ui))
    const uncollectedFeePaperUsd = round6(total0Ui * spotP0 + total1Ui * spotP1)

    const has0 = existing331Mints.has(m0Str)
    const has1 = existing331Mints.has(m1Str)
    const missingAtas = (has0 ? 0 : 1) + (has1 ? 0 : 1)
    const ataRentSol = round6((has0 ? 0 : ataRentSolOf(m0Str)) + (has1 ? 0 : ataRentSolOf(m1Str)))
    const ataRentUsd = round4(ataRentSol * solUsd)
    const netProfitUsd = round4(uncollectedFeeUsd - ataRentUsd - TX_BASE_FEE_SOL * solUsd)

    const overlaps = [...(fleetByMint.get(m0Str) ?? []), ...(fleetByMint.get(m1Str) ?? [])]
    const entry: RaydiumLockedClmmEntry = {
      feeNftMint: r.feeNftMint,
      feeNftAta: r.feeNftAta,
      lockedPositionPda: r.lockedPositionPda.toBase58(),
      positionId: r.positionId.toBase58(),
      positionNftMint: posNftMint.toBase58(),
      lockedNftAccount: r.lockedNftAccount.toBase58(),
      poolId: r.poolId.toBase58(),
      mint0: m0Str,
      mint1: m1Str,
      symbol0: priceMap.get(m0Str)?.symbol ?? m0Str.slice(0, 6),
      symbol1: priceMap.get(m1Str)?.symbol ?? m1Str.slice(0, 6),
      decimals0: dec0,
      decimals1: dec1,
      tickSpacing: ts,
      tickLower: tLo,
      tickUpper: tHi,
      tickCurrent: tickCur,
      inRange,
      liquidity: liq.toString(),
      poolLiquidity: poolL.toString(),
      lpSharePct,
      lockedAmount0Raw: locked0.toString(),
      lockedAmount1Raw: locked1.toString(),
      lockedAmount0Ui: round6(locked0Ui),
      lockedAmount1Ui: round6(locked1Ui),
      price0In1,
      blueChipLockedUsd,
      marketTvlUsd,
      spotPaperTvlUsd,
      staleOwed0Raw: staleOwed0.toString(),
      staleOwed1Raw: staleOwed1.toString(),
      accruedFee0Raw: accrued0.toString(),
      accruedFee1Raw: accrued1.toString(),
      totalUncollected0Raw: total0.toString(),
      totalUncollected1Raw: total1.toString(),
      totalUncollected0Ui: round6(total0Ui),
      totalUncollected1Ui: round6(total1Ui),
      rewardOwedRaw: rewardOwed.map((x) => x.toString()),
      uncollectedFeeUsd,
      uncollectedFeePaperUsd,
      missingAtas,
      ataRentSol,
      ataRentUsd,
      netProfitUsd,
      claimable: true,
      claimProgram: RAYDIUM_LOCKER_PROGRAM.toBase58(),
      claimInstruction: 'collectClmmFeesAndRewards',
      crossPoolOverlaps: overlaps,
    }
    raydiumLockedClmm.push(entry)
    rayClaimMeta.set(entry.feeNftMint, {
      entry,
      vault0,
      vault1,
      taLo,
      taHi,
      prog0: new PublicKey(priceMap.get(m0Str)?.program ?? TOKEN_PROGRAM.toBase58()),
      prog1: new PublicKey(priceMap.get(m1Str)?.program ?? TOKEN_PROGRAM.toBase58()),
    })
  })

  // =========================================================================
  // 5. DECODE ALL 5 CUSTOM ORCA LOCKED LPs (EXACT DynamicTickArray feeGrowthInside!)
  // =========================================================================
  const customTaKeys: PublicKey[] = []
  const customMeta = customOrcaRaw.map((c, i) => {
    const posBuf = customPosAccs[i]!.data
    const wpBuf = customWpMap.get(c.whirlpool.toBase58())!
    const pos = parsePosition(posBuf)
    const wp = parseWhirlpool(wpBuf)
    const taLo = deriveTickArrayPda(c.whirlpool, getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing))
    const taHi = deriveTickArrayPda(c.whirlpool, getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing))
    customTaKeys.push(taLo, taHi)
    return { c, posBuf, wpBuf, pos, wp, taLo, taHi }
  })
  const customTaAccs = await getManyAccounts(conn, customTaKeys)
  // Check whether 12N is feeAuthority on each custom Orca pool's WhirlpoolsConfig
  const customCfgKeys = [...new Set(customMeta.map((m) => m.wp.whirlpoolsConfig.toBase58()))]
  const customCfgAccs = await getManyAccounts(conn, customCfgKeys.map((k) => new PublicKey(k)))
  const customCfgFeeAuth12N = new Map<string, boolean>()
  customCfgKeys.forEach((k, i) => {
    const acc = customCfgAccs[i]
    const is12N = Boolean(acc && acc.data.length >= 40 && new PublicKey(acc.data.subarray(8, 40)).equals(orcaAuth.publicKey))
    customCfgFeeAuth12N.set(k, is12N)
  })

  const customOrcaLocked: CustomOrcaLockedEntry[] = []
  customMeta.forEach(({ c, posBuf, wpBuf, pos, wp, taLo, taHi }, i) => {
    const fgGlobalA = readU128(wpBuf, 165)
    const fgGlobalB = readU128(wpBuf, 245)
    const fgChkA = readU128(posBuf, 96)
    const fgChkB = readU128(posBuf, 120)
    const tickLo = parseOrcaTickFromArray(customTaAccs[i * 2]!.data, pos.tickLowerIndex, wp.tickSpacing)
    const tickHi = parseOrcaTickFromArray(customTaAccs[i * 2 + 1]!.data, pos.tickUpperIndex, wp.tickSpacing)

    const fgInNowA = computeFeeGrowthInside(wp.tickCurrentIndex, pos.tickLowerIndex, pos.tickUpperIndex, fgGlobalA, tickLo.fgOutA, tickHi.fgOutA)
    const fgInNowB = computeFeeGrowthInside(wp.tickCurrentIndex, pos.tickLowerIndex, pos.tickUpperIndex, fgGlobalB, tickLo.fgOutB, tickHi.fgOutB)
    const accruedA = (subU128(fgInNowA, fgChkA) * pos.liquidity) / Q64
    const accruedB = (subU128(fgInNowB, fgChkB) * pos.liquidity) / Q64
    const totalA = pos.feeOwedA + accruedA
    const totalB = pos.feeOwedB + accruedB

    const mAStr = wp.tokenMintA.toBase58()
    const mBStr = wp.tokenMintB.toBase58()
    const decA = priceMap.get(mAStr)?.decimals ?? 9
    const decB = priceMap.get(mBStr)?.decimals ?? 6
    const { reqA, reqB } = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const reqAUi = toUi(reqA, decA)
    const reqBUi = toUi(reqB, decB)
    const totalAUi = toUi(totalA, decA)
    const totalBUi = toUi(totalB, decB)

    const priceAinB = sqrtPriceX64ToPrice(wp.sqrtPrice, decA, decB)
    const spotPA = mAStr === WSOL_MINT.toBase58() ? solUsd : solUsd * priceAinB
    const spotPB = mBStr === WSOL_MINT.toBase58() ? solUsd : priceAinB > 0 ? solUsd / priceAinB : 0
    const inRange = wp.tickCurrentIndex >= pos.tickLowerIndex && wp.tickCurrentIndex < pos.tickUpperIndex
    const lpSharePct = inRange && wp.liquidity > 0n ? round4((Number(pos.liquidity) / Number(wp.liquidity)) * 100) : 0

    const progStatus = customLockerStatus.get(c.lockerProgram.toBase58())!
    const feeAuth12N = customCfgFeeAuth12N.get(wp.whirlpoolsConfig.toBase58()) ?? false
    const solFeeUi = mAStr === WSOL_MINT.toBase58() ? totalAUi : mBStr === WSOL_MINT.toBase58() ? totalBUi : 0

    customOrcaLocked.push({
      receiptNftMint: c.receiptNftMint.toBase58(),
      receiptNftAta: c.receiptNftAta.toBase58(),
      lockerProgram: c.lockerProgram.toBase58(),
      lockerProgramData: progStatus.programData,
      programExecutable: progStatus.executable,
      programClosed: progStatus.closed,
      lockerStatePda: c.lockerStatePda.toBase58(),
      lockedPositionRecordPda: c.lockedPositionRecordPda.toBase58(),
      positionBundleMint: c.positionBundleMint.toBase58(),
      bundleIndex: c.bundleIndex,
      bundledPositionPda: c.bundledPositionPda.toBase58(),
      whirlpool: c.whirlpool.toBase58(),
      orcaConfig: wp.whirlpoolsConfig.toBase58(),
      feeAuth12N,
      mintA: mAStr,
      mintB: mBStr,
      symbolA: priceMap.get(mAStr)?.symbol ?? mAStr.slice(0, 6),
      symbolB: priceMap.get(mBStr)?.symbol ?? mBStr.slice(0, 6),
      decimalsA: decA,
      decimalsB: decB,
      tickSpacing: wp.tickSpacing,
      feeRateBps: wp.feeRate / 100,
      protocolFeeRatePct: wp.protocolFeeRate / 100,
      tickLower: pos.tickLowerIndex,
      tickUpper: pos.tickUpperIndex,
      tickCurrent: wp.tickCurrentIndex,
      inRange,
      createdAt: c.createdAt > 1_000_000_000 ? new Date(c.createdAt * 1000).toISOString() : null,
      liquidity: pos.liquidity.toString(),
      poolLiquidity: wp.liquidity.toString(),
      lpSharePct,
      lockedAmountARaw: reqA.toString(),
      lockedAmountBRaw: reqB.toString(),
      lockedAmountAUi: round6(reqAUi),
      lockedAmountBUi: round6(reqBUi),
      blueChipLockedUsd: round4(blueChipUsdOf(mAStr, reqAUi) + blueChipUsdOf(mBStr, reqBUi)),
      marketTvlUsd: round4(marketUsdOf(mAStr, reqAUi) + marketUsdOf(mBStr, reqBUi)),
      spotPaperTvlUsd: round4(reqAUi * spotPA + reqBUi * spotPB),
      staleOwedARaw: pos.feeOwedA.toString(),
      staleOwedBRaw: pos.feeOwedB.toString(),
      accruedFeeARaw: accruedA.toString(),
      accruedFeeBRaw: accruedB.toString(),
      totalUncollectedARaw: totalA.toString(),
      totalUncollectedBRaw: totalB.toString(),
      totalUncollectedAUi: round6(totalAUi),
      totalUncollectedBUi: round6(totalBUi),
      uncollectedFeeSolUsd: round4(solFeeUi * solUsd),
      uncollectedFeePaperUsd: round4(totalAUi * spotPA + totalBUi * spotPB),
      poolProtocolFeeOwedARaw: wp.protocolFeeOwedA.toString(),
      poolProtocolFeeOwedBRaw: wp.protocolFeeOwedB.toString(),
      dualControlStatus: progStatus.executable ? 'DUAL_CONTROL_ACTIVE' : 'PROTOCOL_ONLY_LOCKER_CLOSED',
      claimable: progStatus.executable,
      claimBlockReason: progStatus.executable
        ? null
        : 'Locker ProgramData permanently closed via BPFLoaderUpgradeable::Close (UnsupportedProgramId); 12N still collects 25% Orca protocol fee directly',
    })
  })

  // =========================================================================
  // 6. DECODE UNLOCKED ORCA POSITIONS ON 331 (EXCLUDING KEEPER FROM CLAIMS)
  // =========================================================================
  const unlockedOrcaPositions: UnlockedOrcaPositionEntry[] = []
  for (const u of unlockedOrcaRaw) {
    const pos = parsePosition(u.data)
    const wpBuf = unlockedWpMap.get(pos.whirlpool.toBase58())
    if (!wpBuf) continue
    const wp = parseWhirlpool(wpBuf)
    const isKeeper = keeperPosMints.has(u.positionMint) || keeperPools.has(pos.whirlpool.toBase58())
    const mAStr = wp.tokenMintA.toBase58()
    const mBStr = wp.tokenMintB.toBase58()
    let totalA = pos.feeOwedA
    let totalB = pos.feeOwedB
    if (!isKeeper && pos.liquidity > 0n) {
      const taLo = deriveTickArrayPda(pos.whirlpool, getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing))
      const taHi = deriveTickArrayPda(pos.whirlpool, getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing))
      const [taLoAcc, taHiAcc] = await getManyAccounts(conn, [taLo, taHi])
      if (taLoAcc && taHiAcc) {
        const tLo = parseOrcaTickFromArray(taLoAcc.data, pos.tickLowerIndex, wp.tickSpacing)
        const tHi = parseOrcaTickFromArray(taHiAcc.data, pos.tickUpperIndex, wp.tickSpacing)
        const fgA = computeFeeGrowthInside(wp.tickCurrentIndex, pos.tickLowerIndex, pos.tickUpperIndex, readU128(wpBuf, 165), tLo.fgOutA, tHi.fgOutA)
        const fgB = computeFeeGrowthInside(wp.tickCurrentIndex, pos.tickLowerIndex, pos.tickUpperIndex, readU128(wpBuf, 245), tLo.fgOutB, tHi.fgOutB)
        totalA += (subU128(fgA, readU128(u.data, 96)) * pos.liquidity) / Q64
        totalB += (subU128(fgB, readU128(u.data, 120)) * pos.liquidity) / Q64
      }
    }
    const decA = priceMap.get(mAStr)?.decimals ?? 9
    const decB = priceMap.get(mBStr)?.decimals ?? 9
    unlockedOrcaPositions.push({
      positionMint: u.positionMint,
      positionAta: u.positionAta,
      positionPda: u.positionPda.toBase58(),
      whirlpool: pos.whirlpool.toBase58(),
      mintA: mAStr,
      mintB: mBStr,
      symbolA: priceMap.get(mAStr)?.symbol ?? mAStr.slice(0, 6),
      symbolB: priceMap.get(mBStr)?.symbol ?? mBStr.slice(0, 6),
      tickLower: pos.tickLowerIndex,
      tickUpper: pos.tickUpperIndex,
      tickCurrent: wp.tickCurrentIndex,
      inRange: wp.tickCurrentIndex >= pos.tickLowerIndex && wp.tickCurrentIndex < pos.tickUpperIndex,
      liquidity: pos.liquidity.toString(),
      totalUncollectedARaw: totalA.toString(),
      totalUncollectedBRaw: totalB.toString(),
      uncollectedFeeUsd: round4(marketUsdOf(mAStr, toUi(totalA, decA)) + marketUsdOf(mBStr, toUi(totalB, decB))),
      isKeeperPosition: isKeeper,
      claimable: !isKeeper && (totalA > 0n || totalB > 0n),
    })
  }

  // =========================================================================
  // 7. TOKEN-2022 AUTHORITY AUDIT (ALL 331 T22 MINTS + 12N + FLEET + LEGACY)
  // =========================================================================
  const ourAddrs = new Set([manager.publicKey.toBase58(), orcaAuth.publicKey.toBase58()])
  const t22CandidateMints = new Set<string>([
    ...held331T22Balances.keys(),
    ...t2212N.value.map((a) => a.account.data.parsed.info.mint),
    ...(sweepScan.allMints ?? []),
    ...(fleetScan.pools ?? []).flatMap((p: any) => [p.mintA, p.mintB]),
    ...(legacyT22.rows ?? []).map((r) => r.mint),
    DEFAULT_KEEPER_MINT,
  ])
  const t22CandArr = [...t22CandidateMints]
  const t22CandAccs = await getManyAccounts(conn, t22CandArr.map((m) => new PublicKey(m)))

  const t22Controlled: Token2022AuditEntry[] = []
  const t22HeldBy331All: Token2022AuditEntry[] = []
  const t22WithheldDetails = new Map<string, { mint: PublicKey; authority: Keypair; withheldInMint: bigint; accounts: { pubkey: string; withheld: bigint }[] }>()

  for (let i = 0; i < t22CandArr.length; i++) {
    const mint = t22CandArr[i]!
    const acc = t22CandAccs[i]
    if (!acc || !acc.owner.equals(TOKEN_2022_PROGRAM) || acc.data.length < 82) continue
    const parsed = parseT22MintData(acc.data)
    const heldBy331 = held331T22Balances.has(mint)
    const roles: string[] = []
    if (parsed.mintAuthority && ourAddrs.has(parsed.mintAuthority)) roles.push(`mintAuthority(${parsed.mintAuthority.slice(0, 4)})`)
    if (parsed.freezeAuthority && ourAddrs.has(parsed.freezeAuthority)) roles.push(`freezeAuthority(${parsed.freezeAuthority.slice(0, 4)})`)
    if (parsed.transferFeeConfigAuthority && ourAddrs.has(parsed.transferFeeConfigAuthority))
      roles.push(`transferFeeConfigAuthority(${parsed.transferFeeConfigAuthority.slice(0, 4)})`)
    if (parsed.withdrawWithheldAuthority && ourAddrs.has(parsed.withdrawWithheldAuthority))
      roles.push(`withdrawWithheldAuthority(${parsed.withdrawWithheldAuthority.slice(0, 4)})`)
    if (parsed.permanentDelegate && ourAddrs.has(parsed.permanentDelegate))
      roles.push(`permanentDelegate(${parsed.permanentDelegate.slice(0, 4)})`)

    if (!heldBy331 && roles.length === 0) continue

    const isKeeperOwned = keeperMints.has(mint)
    let withheldAccts: { pubkey: string; withheld: bigint }[] = []
    if (parsed.withdrawWithheldAuthority && ourAddrs.has(parsed.withdrawWithheldAuthority) && !isKeeperOwned) {
      try {
        withheldAccts = await scanT22WithheldAccounts(conn, new PublicKey(mint))
      } catch (e) {
        log(`[t22] holder scan failed for ${mint.slice(0, 8)}: ${(e as Error).message.slice(0, 120)}`)
      }
      const signer = parsed.withdrawWithheldAuthority === manager.publicKey.toBase58() ? manager : orcaAuth
      t22WithheldDetails.set(mint, {
        mint: new PublicKey(mint),
        authority: signer,
        withheldInMint: parsed.withheldInMint,
        accounts: withheldAccts,
      })
    }

    const withheldInAccts = withheldAccts.reduce((s, a) => s + a.withheld, 0n)
    const totalWithheld = parsed.withheldInMint + withheldInAccts
    const totalWithheldUi = toUi(totalWithheld, parsed.decimals)
    const activeBps =
      parsed.newerEpoch !== null && parsed.newerBps !== null && parsed.olderBps !== null
        ? BigInt(epoch) >= parsed.newerEpoch
          ? parsed.newerBps
          : parsed.olderBps
        : null

    const row: Token2022AuditEntry = {
      mint,
      symbol: parsed.tokenMetadataSymbol ?? priceMap.get(mint)?.symbol ?? mint.slice(0, 6),
      decimals: parsed.decimals,
      heldBy331,
      balance331Ui: held331T22Balances.get(mint) ?? 0,
      mintAuthority: parsed.mintAuthority,
      freezeAuthority: parsed.freezeAuthority,
      transferFeeConfigAuthority: parsed.transferFeeConfigAuthority,
      withdrawWithheldAuthority: parsed.withdrawWithheldAuthority,
      permanentDelegate: parsed.permanentDelegate,
      transferFeeBps: activeBps,
      withheldInMintRaw: parsed.withheldInMint.toString(),
      withheldInAccountsRaw: withheldInAccts.toString(),
      withheldAccountCount: withheldAccts.length,
      totalWithheldRaw: totalWithheld.toString(),
      totalWithheldUi: round6(totalWithheldUi),
      totalWithheldUsd: round4(marketUsdOf(mint, totalWithheldUi)),
      controlledRoles: roles,
      isKeeperOwned,
      harvestable:
        !isKeeperOwned &&
        Boolean(parsed.withdrawWithheldAuthority && ourAddrs.has(parsed.withdrawWithheldAuthority)) &&
        totalWithheld > 0n,
    }
    if (heldBy331) t22HeldBy331All.push(row)
    if (roles.length > 0) t22Controlled.push(row)
  }

  // =========================================================================
  // 8. 12N ORCA CONFIGS — NON-SOL/USDC PROTOCOL FEES vs 331 EXISTING ATAs
  // =========================================================================
  const blueChipSet = new Set([WSOL_MINT.toBase58(), USDC_MINT.toBase58()])
  const allOwingNonSolUsdc: OrcaProtocolFeeCandidate[] = []

  for (const { pool, wp } of liveOwing12n) {
    const mA = wp.tokenMintA.toBase58()
    const mB = wp.tokenMintB.toBase58()
    const isSolUsdc = blueChipSet.has(mA) && blueChipSet.has(mB)
    if (isSolUsdc) continue
    const metaA = priceMap.get(mA)
    const metaB = priceMap.get(mB)
    const decA = metaA?.decimals ?? 9
    const decB = metaB?.decimals ?? 9
    const owedAUi = toUi(wp.protocolFeeOwedA, decA)
    const owedBUi = toUi(wp.protocolFeeOwedB, decB)
    const grossSellableUsd = round4(marketUsdOf(mA, owedAUi) + marketUsdOf(mB, owedBUi))
    const hasAtaA = existing331Mints.has(mA)
    const hasAtaB = existing331Mints.has(mB)
    const missingAtas = (hasAtaA ? 0 : 1) + (hasAtaB ? 0 : 1)
    const ataRentSol = round6((hasAtaA ? 0 : ataRentSolOf(mA)) + (hasAtaB ? 0 : ataRentSolOf(mB)))
    const ataRentUsd = round4(ataRentSol * solUsd)
    const netProfitUsd = round4(grossSellableUsd - ataRentUsd - TX_BASE_FEE_SOL * solUsd)
    const hasTransferHook = Boolean(metaA?.hasTransferHook || metaB?.hasTransferHook)

    allOwingNonSolUsdc.push({
      pool,
      config: wp.whirlpoolsConfig.toBase58(),
      mintA: mA,
      mintB: mB,
      symbolA: metaA?.symbol ?? mA.slice(0, 6),
      symbolB: metaB?.symbol ?? mB.slice(0, 6),
      vaultA: wp.tokenVaultA.toBase58(),
      vaultB: wp.tokenVaultB.toBase58(),
      programA: metaA?.program ?? TOKEN_PROGRAM.toBase58(),
      programB: metaB?.program ?? TOKEN_PROGRAM.toBase58(),
      owedARaw: wp.protocolFeeOwedA.toString(),
      owedBRaw: wp.protocolFeeOwedB.toString(),
      owedAUi: round6(owedAUi),
      owedBUi: round6(owedBUi),
      grossSellableUsd,
      hasAtaA,
      hasAtaB,
      missingAtas,
      ataRentSol,
      ataRentUsd,
      netProfitUsd,
      hasTransferHook,
      isSolUsdc: false,
      zeroRentEligible: !hasTransferHook && missingAtas === 0 && grossSellableUsd >= opts.minUsd,
      profitableStandalone: !hasTransferHook && netProfitUsd >= opts.minNetUsd,
    })
  }
  allOwingNonSolUsdc.sort((a, b) => b.grossSellableUsd - a.grossSellableUsd)

  const zeroRentAboveThreshold = allOwingNonSolUsdc.filter((c) => c.zeroRentEligible)
  const grossAboveThresholdNeedingAta = allOwingNonSolUsdc.filter(
    (c) => !c.hasTransferHook && c.missingAtas > 0 && c.grossSellableUsd >= opts.minUsd,
  )

  // Group shared-mint clusters (e.g. 7GdXnb, NAwxoz) to show amortized ATA economics accurately
  const clusterMap = new Map<string, OrcaProtocolFeeCandidate[]>()
  for (const c of allOwingNonSolUsdc) {
    if (c.grossSellableUsd < 0.05 || c.hasTransferHook) continue
    for (const m of [c.mintA, c.mintB]) {
      if (existing331Mints.has(m)) continue
      if (marketUsdOf(m, 1) > 0 && m !== 'NAwxoz3UGmPBZU9W1oNAkEjiHuD9PUq8HQ2GZAM61Wp') continue
      const arr = clusterMap.get(m) ?? []
      arr.push(c)
      clusterMap.set(m, arr)
    }
  }
  const sharedAtaClusters = [...clusterMap.entries()]
    .filter(([, pools]) => pools.length >= 2)
    .map(([sharedMint, pools]) => {
      const uniqMissing = new Set<string>()
      for (const p of pools) {
        if (!p.hasAtaA) uniqMissing.add(p.mintA)
        if (!p.hasAtaB) uniqMissing.add(p.mintB)
      }
      const combinedGrossUsd = round4(pools.reduce((s, p) => s + p.grossSellableUsd, 0))
      const combinedAtaRentUsd = round4([...uniqMissing].reduce((s, m) => s + ataRentSolOf(m) * solUsd, 0))
      return {
        sharedMint,
        symbol: priceMap.get(sharedMint)?.symbol ?? sharedMint.slice(0, 6),
        poolCount: pools.length,
        combinedGrossUsd,
        uniqueMissingAtas: uniqMissing.size,
        combinedAtaRentUsd,
        combinedNetAfterRentUsd: round4(combinedGrossUsd - combinedAtaRentUsd - pools.length * TX_BASE_FEE_SOL * solUsd),
        pools: pools.map((p) => p.pool),
      }
    })
    .sort((a, b) => b.combinedNetAfterRentUsd - a.combinedNetAfterRentUsd)

  // =========================================================================
  // 9. SIMULATE / EXECUTE (sigVerify: true ALWAYS! Zero wasted ATA rent!)
  // =========================================================================
  const simulations: SimulationOutcome[] = []
  const runMode: 'dry-run' | 'execute' = opts.execute ? 'execute' : 'dry-run'

  // Helper: guard 331 native SOL strictly >= 0.205 SOL before ANY live tx
  async function assertSolGuardBeforeLive(): Promise<boolean> {
    if (!opts.execute) return true
    const balSol = (await withRetry('guard-bal', () => conn.getBalance(manager.publicKey, 'confirmed'))) / LAMPORTS_PER_SOL
    if (balSol < MIN_SOL_GUARD) {
      log(`[guard] REFUSING live tx: 331 native SOL ${balSol.toFixed(6)} < ${MIN_SOL_GUARD}`)
      return false
    }
    return true
  }

  // 9a. Raydium Locked CLMM claims (in --dry-run: verify claim path on all profitable + top in-range position; in --execute: ONLY strictly profitable zero-waste!)
  const rayProfitable = raydiumLockedClmm.filter(
    (r) =>
      r.claimable &&
      r.uncollectedFeeUsd >= opts.minUsd &&
      r.netProfitUsd >= opts.minNetUsd &&
      (r.missingAtas === 0 || r.uncollectedFeeUsd > r.ataRentUsd * 1.5),
  )
  const rayToSim =
    opts.execute
      ? rayProfitable
      : rayProfitable.length > 0
        ? rayProfitable
        : raydiumLockedClmm.filter((r) => r.inRange).slice(0, 2) // Verify live claim tx path on 2 in-range positions in dry-run

  for (const r of rayToSim) {
    const meta = rayClaimMeta.get(r.feeNftMint)!
    const m0 = new PublicKey(r.mint0)
    const m1 = new PublicKey(r.mint1)
    const ata0 = deriveAta(manager.publicKey, m0, meta.prog0)
    const ata1 = deriveAta(manager.publicKey, m1, meta.prog1)
    const ixs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ata0, manager.publicKey, m0, meta.prog0),
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ata1, manager.publicKey, m1, meta.prog1),
      ixRaydiumCollectClmmFeesAndRewards({
        feeNftOwner: manager.publicKey,
        feeNftAccount: new PublicKey(r.feeNftAta),
        lockedPosition: new PublicKey(r.lockedPositionPda),
        lockedNftAccount: new PublicKey(r.lockedNftAccount),
        personalPosition: new PublicKey(r.positionId),
        poolState: new PublicKey(r.poolId),
        protocolPosition: deriveRaydiumProtocolPosition(new PublicKey(r.poolId), r.tickLower, r.tickUpper),
        token0Vault: meta.vault0,
        token1Vault: meta.vault1,
        tickArrayLower: meta.taLo,
        tickArrayUpper: meta.taHi,
        recipientToken0Account: ata0,
        recipientToken1Account: ata1,
        vault0Mint: m0,
        vault1Mint: m1,
        exBitmap: deriveRaydiumExBitmap(new PublicKey(r.poolId)),
      }),
    ]
    if (m0.equals(WSOL_MINT)) {
      ixs.push(createCloseAccountInstruction(ata0, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
    } else if (m1.equals(WSOL_MINT)) {
      ixs.push(createCloseAccountInstruction(ata1, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
    }
    const label = `raydium:collect(${r.feeNftMint.slice(0, 8)} ${r.symbol0}/${r.symbol1})`
    if (opts.execute && !(await assertSolGuardBeforeLive())) {
      simulations.push({
        category: 'raydium_locked_clmm',
        target: r.feeNftMint,
        label,
        mode: runMode,
        ok: false,
        netProfitUsd: r.netProfitUsd,
        skippedReason: `331 native SOL below ${MIN_SOL_GUARD}`,
      })
      continue
    }
    try {
      const res = await simulateOrSendTx(conn, ixs, manager, [], {
        cuLimit: 250_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !opts.execute,
        label,
      })
      simulations.push({
        category: 'raydium_locked_clmm',
        target: r.feeNftMint,
        label,
        mode: runMode,
        ok: true,
        unitsConsumed: res.unitsConsumed,
        sig: res.sig,
        netProfitUsd: r.netProfitUsd,
        skippedReason: !opts.execute && r.uncollectedFeeUsd === 0 ? 'verification-only dry-run (0 uncollected fees)' : undefined,
      })
    } catch (e) {
      simulations.push({
        category: 'raydium_locked_clmm',
        target: r.feeNftMint,
        label,
        mode: runMode,
        ok: false,
        netProfitUsd: r.netProfitUsd,
        error: String((e as Error).message).slice(0, 180),
      })
    }
  }

  // 9b. Custom Orca Locked LPs — record closed-program block cleanly (never waste txs on closed programs)
  for (const c of customOrcaLocked) {
    if (!c.programExecutable) {
      if (c.uncollectedFeePaperUsd > 0) {
        simulations.push({
          category: 'custom_orca_locked',
          target: c.receiptNftMint,
          label: `orca-locker:collect(${c.receiptNftMint.slice(0, 8)} ${c.symbolA}/${c.symbolB})`,
          mode: runMode,
          ok: false,
          netProfitUsd: 0,
          skippedReason: c.claimBlockReason ?? 'locker program closed',
        })
      }
    }
  }

  // 9c. Non-SOL/USDC Orca Protocol Fees — ONLY zero-rent candidates (missingAtas === 0) with gross >= minUsd
  for (const c of zeroRentAboveThreshold) {
    const mA = new PublicKey(c.mintA)
    const mB = new PublicKey(c.mintB)
    const pA = new PublicKey(c.programA)
    const pB = new PublicKey(c.programB)
    const ataA = deriveAta(manager.publicKey, mA, pA)
    const ataB = deriveAta(manager.publicKey, mB, pB)
    const ixs: TransactionInstruction[] = []
    if (mA.equals(WSOL_MINT)) {
      ixs.push(createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ataA, manager.publicKey, mA, pA))
    }
    if (mB.equals(WSOL_MINT)) {
      ixs.push(createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ataB, manager.publicKey, mB, pB))
    }
    ixs.push(
      ixCollectProtocolFeesV2({
        config: new PublicKey(c.config),
        whirlpool: new PublicKey(c.pool),
        collectProtocolFeesAuthority: orcaAuth.publicKey,
        tokenMintA: mA,
        tokenMintB: mB,
        tokenVaultA: new PublicKey(c.vaultA),
        tokenVaultB: new PublicKey(c.vaultB),
        tokenDestinationA: ataA,
        tokenDestinationB: ataB,
        tokenProgramA: pA,
        tokenProgramB: pB,
      }),
    )
    if (mA.equals(WSOL_MINT)) ixs.push(createCloseAccountInstruction(ataA, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
    if (mB.equals(WSOL_MINT)) ixs.push(createCloseAccountInstruction(ataB, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))

    const label = `orca-proto:collect(${c.pool.slice(0, 8)} ${c.symbolA}/${c.symbolB})`
    if (opts.execute && !(await assertSolGuardBeforeLive())) continue
    try {
      const res = await simulateOrSendTx(conn, ixs, manager, [orcaAuth], {
        cuLimit: 120_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !opts.execute,
        label,
      })
      simulations.push({
        category: 'orca_protocol_fee',
        target: c.pool,
        label,
        mode: runMode,
        ok: true,
        unitsConsumed: res.unitsConsumed,
        sig: res.sig,
        netProfitUsd: c.netProfitUsd,
      })
    } catch (e) {
      simulations.push({
        category: 'orca_protocol_fee',
        target: c.pool,
        label,
        mode: runMode,
        ok: false,
        netProfitUsd: c.netProfitUsd,
        error: String((e as Error).message).slice(0, 180),
      })
    }
  }

  // 9d. Non-keeper Token-2022 withheld fees (only if harvestable && net profitable!)
  for (const row of t22Controlled.filter((r) => r.harvestable && r.totalWithheldUsd >= opts.minUsd)) {
    const det = t22WithheldDetails.get(row.mint)
    if (!det) continue
    const dest = deriveAta(det.authority.publicKey, det.mint, TOKEN_2022_PROGRAM)
    const hasDest = existing331Mints.has(row.mint)
    const rentUsd = hasDest ? 0 : ATA_RENT_T22_SOL * solUsd
    const netUsd = round4(row.totalWithheldUsd - rentUsd - TX_BASE_FEE_SOL * solUsd)
    if (netUsd < opts.minNetUsd) continue
    const ixs: TransactionInstruction[] = []
    if (!hasDest) {
      ixs.push(
        createAssociatedTokenAccountIdempotentInstruction(
          manager.publicKey,
          dest,
          det.authority.publicKey,
          det.mint,
          TOKEN_2022_PROGRAM,
        ),
      )
    }
    if (det.accounts.length > 0) {
      ixs.push(
        ixWithdrawWithheldFromAccounts({
          mint: det.mint,
          destination: dest,
          authority: det.authority.publicKey,
          sources: det.accounts.slice(0, 20).map((a) => new PublicKey(a.pubkey)),
        }),
      )
    }
    if (det.withheldInMint > 0n) {
      ixs.push(ixWithdrawWithheldFromMint({ mint: det.mint, destination: dest, authority: det.authority.publicKey }))
    }
    const label = `t22:withdraw(${row.symbol} ${row.mint.slice(0, 8)})`
    if (opts.execute && !(await assertSolGuardBeforeLive())) continue
    try {
      const res = await simulateOrSendTx(conn, ixs, manager, [det.authority], {
        cuLimit: 300_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !opts.execute,
        label,
      })
      simulations.push({
        category: 't22_withheld',
        target: row.mint,
        label,
        mode: runMode,
        ok: true,
        unitsConsumed: res.unitsConsumed,
        sig: res.sig,
        netProfitUsd: netUsd,
      })
    } catch (e) {
      simulations.push({
        category: 't22_withheld',
        target: row.mint,
        label,
        mode: runMode,
        ok: false,
        netProfitUsd: netUsd,
        error: String((e as Error).message).slice(0, 180),
      })
    }
  }

  // 9e. Unlocked non-keeper Orca positions with profitable fees (none currently, L=0)
  for (const u of unlockedOrcaPositions.filter((x) => x.claimable && x.uncollectedFeeUsd >= opts.minUsd)) {
    const wpBuf = unlockedWpMap.get(u.whirlpool)!
    const wp = parseWhirlpool(wpBuf)
    const pA = new PublicKey(priceMap.get(u.mintA)?.program ?? TOKEN_PROGRAM.toBase58())
    const pB = new PublicKey(priceMap.get(u.mintB)?.program ?? TOKEN_PROGRAM.toBase58())
    const ataA = deriveAta(manager.publicKey, wp.tokenMintA, pA)
    const ataB = deriveAta(manager.publicKey, wp.tokenMintB, pB)
    const ixs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ataA, manager.publicKey, wp.tokenMintA, pA),
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ataB, manager.publicKey, wp.tokenMintB, pB),
      ixUpdateFeesAndRewards({
        whirlpool: new PublicKey(u.whirlpool),
        position: new PublicKey(u.positionPda),
        tickArrayLower: deriveTickArrayPda(new PublicKey(u.whirlpool), getStartTickIndex(u.tickLower, wp.tickSpacing)),
        tickArrayUpper: deriveTickArrayPda(new PublicKey(u.whirlpool), getStartTickIndex(u.tickUpper, wp.tickSpacing)),
      }),
      ixCollectFeesV2({
        whirlpool: new PublicKey(u.whirlpool),
        positionAuthority: manager.publicKey,
        position: new PublicKey(u.positionPda),
        positionTokenAccount: new PublicKey(u.positionAta),
        tokenMintA: wp.tokenMintA,
        tokenMintB: wp.tokenMintB,
        tokenOwnerAccountA: ataA,
        tokenVaultA: wp.tokenVaultA,
        tokenOwnerAccountB: ataB,
        tokenVaultB: wp.tokenVaultB,
        tokenProgramA: pA,
        tokenProgramB: pB,
      }),
    ]
    const label = `orca-unlocked:collect(${u.positionMint.slice(0, 8)})`
    if (opts.execute && !(await assertSolGuardBeforeLive())) continue
    try {
      const res = await simulateOrSendTx(conn, ixs, manager, [], {
        cuLimit: 180_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !opts.execute,
        label,
      })
      simulations.push({
        category: 'unlocked_orca',
        target: u.positionMint,
        label,
        mode: runMode,
        ok: true,
        unitsConsumed: res.unitsConsumed,
        sig: res.sig,
        netProfitUsd: u.uncollectedFeeUsd,
      })
    } catch (e) {
      simulations.push({
        category: 'unlocked_orca',
        target: u.positionMint,
        label,
        mode: runMode,
        ok: false,
        netProfitUsd: u.uncollectedFeeUsd,
        error: String((e as Error).message).slice(0, 180),
      })
    }
  }

  // =========================================================================
  // 10. ASSEMBLE & PERSIST CLEAN JSON INVENTORY
  // =========================================================================
  const customTrappedSol = customOrcaLocked
    .filter((c) => !c.programExecutable)
    .reduce((s, c) => s + (c.mintA === WSOL_MINT.toBase58() ? c.totalUncollectedAUi : c.mintB === WSOL_MINT.toBase58() ? c.totalUncollectedBUi : 0), 0)

  const inventory: LockedLpInventory = {
    schemaVersion: '1.0.0',
    scannedAt: new Date().toISOString(),
    slot,
    epoch,
    wallet331: manager.publicKey.toBase58(),
    wallet12N: orcaAuth.publicKey.toBase58(),
    solUsd: round4(solUsd),
    wallet331Sol: round6(wallet331Sol),
    minSolGuard: MIN_SOL_GUARD,
    guardrailOk,
    summary: {
      raydiumLockedCount: raydiumLockedClmm.length,
      raydiumInRangeCount: raydiumLockedClmm.filter((r) => r.inRange).length,
      raydiumClaimableCount: raydiumLockedClmm.filter((r) => r.claimable).length,
      raydiumMarketTvlUsd: round4(raydiumLockedClmm.reduce((s, r) => s + r.marketTvlUsd, 0)),
      raydiumSpotPaperTvlUsd: round4(raydiumLockedClmm.reduce((s, r) => s + r.spotPaperTvlUsd, 0)),
      raydiumBlueChipTvlUsd: round4(raydiumLockedClmm.reduce((s, r) => s + r.blueChipLockedUsd, 0)),
      raydiumUncollectedFeeUsd: round6(raydiumLockedClmm.reduce((s, r) => s + r.uncollectedFeeUsd, 0)),
      customOrcaLockedCount: customOrcaLocked.length,
      customOrcaInRangeCount: customOrcaLocked.filter((c) => c.inRange).length,
      customOrcaClaimableCount: customOrcaLocked.filter((c) => c.claimable).length,
      customOrcaClosedLockerPrograms: [...customLockerStatus.values()].filter((s) => s.closed).length,
      customOrcaBlueChipTvlUsd: round4(customOrcaLocked.reduce((s, c) => s + c.blueChipLockedUsd, 0)),
      customOrcaSpotPaperTvlUsd: round4(customOrcaLocked.reduce((s, c) => s + c.spotPaperTvlUsd, 0)),
      customOrcaTrappedUncollectedSol: round6(customTrappedSol),
      customOrcaTrappedUncollectedSolUsd: round4(customTrappedSol * solUsd),
      customOrcaTrappedUncollectedPaperUsd: round4(
        customOrcaLocked.filter((c) => !c.programExecutable).reduce((s, c) => s + c.uncollectedFeePaperUsd, 0),
      ),
      unlockedNonKeeperOrcaCount: unlockedOrcaPositions.filter((u) => !u.isKeeperPosition).length,
      t22HeldOn331Count: t22HeldBy331All.length,
      t22ControlledCount: t22Controlled.length,
      t22NonKeeperWithdrawAuthCount: t22Controlled.filter(
        (r) => !r.isKeeperOwned && Boolean(r.withdrawWithheldAuthority && ourAddrs.has(r.withdrawWithheldAuthority)),
      ).length,
      t22NonKeeperWithheldUsd: round4(
        t22Controlled.filter((r) => !r.isKeeperOwned).reduce((s, r) => s + r.totalWithheldUsd, 0),
      ),
      orcaNonSolUsdcOwingPools: allOwingNonSolUsdc.length,
      orcaNonSolUsdcZeroRentAboveMinCount: zeroRentAboveThreshold.length,
      orcaNonSolUsdcGrossAboveMinCount: grossAboveThresholdNeedingAta.length,
      orcaNonSolUsdcGrossAboveMinUsd: round4(
        grossAboveThresholdNeedingAta.reduce((s, c) => s + c.grossSellableUsd, 0),
      ),
      totalImmediatelyClaimableZeroWasteUsd: round4(
        rayProfitable.reduce((s, r) => s + r.uncollectedFeeUsd, 0) +
          zeroRentAboveThreshold.reduce((s, c) => s + c.grossSellableUsd, 0) +
          t22Controlled.filter((r) => r.harvestable).reduce((s, r) => s + r.totalWithheldUsd, 0),
      ),
    },
    raydiumLockedClmm,
    customOrcaLocked,
    unlockedOrcaPositions,
    t22Authorities: {
      controlled: t22Controlled,
      heldBy331All: t22HeldBy331All,
    },
    orcaNonSolUsdcProtocolFees: {
      minUsdThreshold: opts.minUsd,
      ataRentSolSpl: ATA_RENT_SPL_SOL,
      ataRentSolT22: ATA_RENT_T22_SOL,
      zeroRentAboveThreshold,
      grossAboveThresholdNeedingAta,
      topAllOwing: allOwingNonSolUsdc.slice(0, 25),
      sharedAtaClusters,
    },
    simulations,
  }

  if (opts.scan) {
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 })
    const tmp = `${INVENTORY_FILE}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(inventory, null, 2))
    fs.renameSync(tmp, INVENTORY_FILE)
    log(`[scan] wrote ${path.relative(process.cwd(), INVENTORY_FILE)}`)
  }

  // =========================================================================
  // 11. CONCISE SUMMARY REPORT
  // =========================================================================
  console.log('\n=== 1. RAYDIUM LOCKED CLMM POSITIONS (8 NFTs, LockrWmn6K...) ===')
  for (const r of raydiumLockedClmm) {
    const ov = r.crossPoolOverlaps.length > 0 ? ` overlaps=[${r.crossPoolOverlaps.map((o) => o.orcaPool.slice(0, 8)).join(',')}]` : ''
    console.log(
      `  ${r.feeNftMint.slice(0, 8)} pool=${r.poolId.slice(0, 8)} ${r.symbol0}/${r.symbol1} ` +
        `${r.inRange ? 'IN-RANGE ' : 'OUT-RANGE'} [${r.tickLower},${r.tickUpper}] cur=${r.tickCurrent} ` +
        `mktTVL=$${r.marketTvlUsd.toFixed(2)} paperTVL=$${r.spotPaperTvlUsd.toFixed(2)} ` +
        `fees=${r.totalUncollected0Ui}/${r.totalUncollected1Ui} ($${r.uncollectedFeeUsd.toFixed(4)})${ov}`,
    )
  }
  console.log(
    `  TOTAL: ${inventory.summary.raydiumLockedCount} positions (${inventory.summary.raydiumInRangeCount} in-range, ALL claimable) | ` +
      `mktTVL=$${inventory.summary.raydiumMarketTvlUsd.toFixed(2)} | paperTVL=$${inventory.summary.raydiumSpotPaperTvlUsd.toFixed(2)} | ` +
      `uncollected=$${inventory.summary.raydiumUncollectedFeeUsd.toFixed(4)}`,
  )

  console.log('\n=== 2. CUSTOM ORCA LOCKED LP POSITIONS (5 NFTs) ===')
  for (const c of customOrcaLocked) {
    console.log(
      `  ${c.receiptNftMint.slice(0, 8)} prog=${c.lockerProgram.slice(0, 8)}(${c.programExecutable ? 'LIVE' : 'CLOSED'}) ` +
        `pool=${c.whirlpool.slice(0, 8)} idx=${c.bundleIndex} ${c.inRange ? 'IN-RANGE ' : 'OUT-RANGE'} ` +
        `Lshare=${c.lpSharePct.toFixed(2)}% blueChip=$${c.blueChipLockedUsd.toFixed(2)} paper=$${c.spotPaperTvlUsd.toFixed(2)} ` +
        `uncollected=${c.totalUncollectedAUi} SOL ($${c.uncollectedFeeSolUsd.toFixed(4)}) + ${c.totalUncollectedBUi.toFixed(2)} ${c.symbolB} ` +
        `[${c.dualControlStatus}]`,
    )
  }
  console.log(
    `  TOTAL: ${inventory.summary.customOrcaLockedCount} positions (${inventory.summary.customOrcaInRangeCount} in-range, ` +
      `${inventory.summary.customOrcaClosedLockerPrograms}/3 locker programs PERMANENTLY CLOSED) | ` +
      `trapped uncollected=${inventory.summary.customOrcaTrappedUncollectedSol.toFixed(6)} SOL ($${inventory.summary.customOrcaTrappedUncollectedSolUsd.toFixed(4)})`,
  )

  console.log('\n=== 3. TOKEN-2022 AUTHORITIES (331 & 12N) ===')
  for (const t of t22Controlled) {
    console.log(
      `  ${t.symbol.padEnd(10)} ${t.mint} held331=${t.heldBy331} roles=[${t.controlledRoles.join(', ')}] ` +
        `bps=${t.transferFeeBps ?? '-'} withheld=${t.totalWithheldUi} ($${t.totalWithheldUsd.toFixed(4)})${t.isKeeperOwned ? ' [KEEPER]' : ''}`,
    )
  }

  console.log(`\n=== 4. 12N ORCA NON-SOL/USDC PROTOCOL FEES (min=$${opts.minUsd.toFixed(2)}) ===`)
  console.log(`  Zero-rent (331 already has BOTH ATAs) >= $${opts.minUsd.toFixed(2)}: ${zeroRentAboveThreshold.length}`)
  console.log(`  Gross >= $${opts.minUsd.toFixed(2)} needing 1-2 new ATAs: ${grossAboveThresholdNeedingAta.length}`)
  for (const c of grossAboveThresholdNeedingAta) {
    console.log(
      `    ${c.pool.slice(0, 8)} ${c.symbolA}/${c.symbolB} gross=$${c.grossSellableUsd.toFixed(4)} ` +
        `missingAtas=${c.missingAtas} rent=$${c.ataRentUsd.toFixed(4)} net=$${c.netProfitUsd.toFixed(4)}`,
    )
  }
  if (sharedAtaClusters.length > 0) {
    console.log('  Shared-ATA clusters:')
    for (const cl of sharedAtaClusters) {
      console.log(
        `    ${cl.symbol} (${cl.sharedMint.slice(0, 8)}): ${cl.poolCount} pools gross=$${cl.combinedGrossUsd.toFixed(4)} ` +
          `uniqMissingAtas=${cl.uniqueMissingAtas} rent=$${cl.combinedAtaRentUsd.toFixed(4)} net=$${cl.combinedNetAfterRentUsd.toFixed(4)}`,
      )
    }
  }

  console.log(`\n=== 5. SIMULATIONS / EXECUTIONS (${runMode.toUpperCase()}) ===`)
  for (const s of simulations) {
    console.log(
      `  [${s.ok ? 'OK' : 'SKIP/ERR'}] ${s.label} cu=${s.unitsConsumed ?? '-'} net=$${s.netProfitUsd.toFixed(4)}` +
        `${s.sig ? ` sig=${s.sig}` : ''}${s.skippedReason ? ` (${s.skippedReason})` : ''}${s.error ? ` err=${s.error}` : ''}`,
    )
  }
  console.log(
    `  IMMEDIATELY CLAIMABLE ZERO-WASTE TOTAL: $${inventory.summary.totalImmediatelyClaimableZeroWasteUsd.toFixed(4)}`,
  )
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
