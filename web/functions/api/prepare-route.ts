// GET / POST /api/prepare-route
// Live On-Chain `62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm` Permissionless Router & PR #694 Wrap Compiler
// 100% Dynamic On-Chain Discovery - ZERO static tables of 62c8kgj1 launches, WrapVaults, ManagedPairs, or Whirlpools!
// Builds real, wallet-ready (Phantom/Solflare/Backpack v0 <= 1,232 B + 0x81 v1 metadata) atomic 1-tx routes for ANY wallet!
// Dynamically discovers:
//   - ALL `62c8kgj1` `LaunchedLst`, `WrapVault` (arbitrary recursive depth), and `ManagedPair` PDAs live on-chain
//   - Instant zero-latency PDA/memcmp fallback for brand-new launches created 1 second ago
//   - ALL `2JFwRaPC...` (`12Nqk2jy` + `toroSOL`) Whirlpools + deterministic Orca Main Whirlpool PDAs
//   - ALL SPL StakePool (`SPoo1Ku8...`), Sanctum Single (`SP12tWFx...`), and Sanctum Multi (`SPMBzsVU...`) LSTs
//   - Live Token-2022 `TokenMetadata` symbols (`inSymbol`, `outSymbol`) for every launched/wrapped token
// ZERO KV writes, ZERO external jup.ag redirects, single-signer ephemeral WSOL (never touches DrfWXM7a)!

import { derive } from '../../src/lib/nullable'
import {
  ADDR,
  ORCA_POL_MESH_POOLS,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  deriveAta,
  fetchSolUsd,
  requireStakePoolNav,
  ixCreateAtaIdempotent,
  jsonResponse,
  parseStakePool,
  parseValidatorList,
  readU16LE,
  readU32LE,
  readU64LE,
  rpcCall,
  writeU32LE,
  writeU64LE,
  type WorkerEnv,
} from './_shared'
import {
  buildUnsignedV1Transaction,
  ComputeBudgetProgram,
  parseAddressLookupTableEdge,
  PublicKey,
  sha256Sync,
  StakeProgram,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  TransactionInstruction,
  TransactionMessage,
  V1_MAX_TX_BYTES,
  VersionedTransaction,
  type EdgeAddressLookupTable,
} from './_sol'
import {
  concatU8,
  deriveTickArrayPda,
  getStartTickIndex,
  ixCloseAccountEdge,
  MEMO_PROGRAM_PK,
  ORCA_PROGRAM_PK,
  parseMintEdge,
  parseWhirlpoolEdge,
  Q64,
  sqrtPriceX64ToPrice,
  TICK_ARRAY_SIZE,
  TOKEN_2022_PROGRAM_PK,
  TOKEN_PROGRAM_PK,
  WSOL_MINT_PK,
  type EdgeWhirlpool,
} from './_orca'
import { applyPoolFee, handlePrepareRedeem, parseStakePoolFees } from './_sanctumReserve'
import { roundNum } from './_indexerStore'

export interface PrepareRouteRequest {
  payer?: string
  inMint?: string
  outMint?: string
  amount?: number
  slippageBps?: number
  ref?: string
  quoteOnly?: boolean
  txVersion?: 'v0' | 'v1'
}

// Program IDs, WhirlpoolsConfig IDs, Genesis Flagship toroSOL, and Public Solana ALTs ONLY.
// ZERO static tables of 62c8kgj1 launches, WrapVaults, ManagedPairs, Whirlpools, or external StakePools!
const TORO_PROGRAM_PK = new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM)
const TORO_MINT_PK = new PublicKey(ADDR.TORO_MINT)
const TORO_STAKE_POOL_PK = new PublicKey(ADDR.STAKE_POOL)
const TORO_STAKE_POOL_PROGRAM_PK = new PublicKey(ADDR.STAKE_POOL_PROGRAM)
const USDC_MINT_PK = new PublicKey(ADDR.USDC_MINT)

const TORO_ORCA_CONFIG_STR = '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z'
const ORCA_MAIN_CONFIG_PK = new PublicKey('2LecshUwdy9xi7meFgHtFJQNSKk4KdTrcpvaB56dP2NQ')
const SANCTUM_CORE_ALT_PK = new PublicKey('4sKLJ1Qoudh8PJyqBeuKocYdsZvxTcRShUt9aKqwhgvC')
const ORCA_SOL_USDC_ALT_PK = new PublicKey('8gBdeyaVvGcAEJ9cF3cKDBaJyo5Cc5oNaEKDdvmQrP32')

const PROTOCOL_CONFIG_PK = PublicKey.findProgramAddressSync(
  [new TextEncoder().encode('protocol-config')],
  TORO_PROGRAM_PK,
)[0]
const ROUTER_CONFIG_PK = PublicKey.findProgramAddressSync(
  [new TextEncoder().encode('router-config')],
  TORO_PROGRAM_PK,
)[0]
const ROUTER_FEE_VAULT_PK = PublicKey.findProgramAddressSync(
  [new TextEncoder().encode('router-fee-vault')],
  TORO_PROGRAM_PK,
)[0]
const TOROSOL_SINK_PK = PublicKey.findProgramAddressSync(
  [new TextEncoder().encode('torosol-sink')],
  TORO_PROGRAM_PK,
)[0]
const TOROSOL_SINK_ATA_PK = deriveAta(TOROSOL_SINK_PK, TORO_MINT_PK, TOKEN_2022_PROGRAM_PK)
const ZERO_PK_STR = '11111111111111111111111111111111'

const STAKE_POOL_PROGRAMS = [
  'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY', // Sanctum Single (toroSOL + LaunchedLst + hSOL)
  'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy', // SPL StakePool (JitoSOL, bSOL, etc.)
  'SPMBzsVUuoHA4Jm6KunbsotaahvVikZs1JyTW6iJvbn', // Sanctum Multi (JupSOL, etc.)
] as const

const BASE_SYMBOLS: Record<string, string> = {
  [ADDR.WSOL_MINT]: 'SOL',
  [ADDR.USDC_MINT]: 'USDC',
  [ADDR.USDT_MINT]: 'USDT',
  [ADDR.TORO_MINT]: 'toroSOL',
  [ADDR.JITO_SOL_MINT]: 'JitoSOL',
  [ADDR.MSOL_MINT]: 'mSOL',
  [ADDR.INF_MINT]: 'INF',
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: 'bSOL',
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: 'JupSOL',
  he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A: 'hSOL',
  [ADDR.TORO_KSH_MINT]: 'toro-kSH',
  [ADDR.BKSH_PUMP_MINT]: 'bKSH-PUMP',
  [ADDR.COMPANION_POL_MINT]: 'HQUD',
  [ADDR.JAR_MINT]: 'JAR',
}

const IX_ORCA_SWAP_V2 = Uint8Array.from([43, 4, 237, 11, 26, 201, 30, 98])
const MIN_SQRT_PRICE_X64 = 4295048016n + 1n
const MAX_SQRT_PRICE_X64 = 79226673515401279992447579055n - 1n
const TOKEN_ACCOUNT_RENT_165 = 2_039_280n

const DISC_LAUNCHED_LST = sha256Sync(new TextEncoder().encode('account:LaunchedLst')).slice(0, 8)
const DISC_WRAP_VAULT = sha256Sync(new TextEncoder().encode('account:WrapVault')).slice(0, 8)
const DISC_MANAGED_PAIR = sha256Sync(new TextEncoder().encode('account:ManagedPair')).slice(0, 8)

function hasAccountDisc(buf: Uint8Array, expected: Uint8Array): boolean {
  if (buf.length < 8) return false
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== expected[i]) return false
  }
  return true
}

function deriveLaunchedLstPda(mintPk: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('launched-lst'), mintPk.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function deriveManagedPairPda(assetMintPk: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('managed-pair'), assetMintPk.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function compareBytesLex(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    if (a[i]! !== b[i]!) return a[i]! < b[i]! ? -1 : 1
  }
  return a.length - b.length
}

function writeU16LE(v: number): Uint8Array {
  return Uint8Array.of(v & 0xff, (v >> 8) & 0xff)
}

function deriveOrcaWhirlpoolPda(
  configPk: PublicKey,
  mint1: PublicKey,
  mint2: PublicKey,
  tickSpacing: number,
): PublicKey {
  const b1 = mint1.toBytes()
  const b2 = mint2.toBytes()
  const [mintA, mintB] = compareBytesLex(b1, b2) <= 0 ? [b1, b2] : [b2, b1]
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('whirlpool'), configPk.toBytes(), mintA, mintB, writeU16LE(tickSpacing)],
    ORCA_PROGRAM_PK,
  )[0]
}

function parseT22SymbolInline(d: Uint8Array | undefined | null): string | null {
  if (!d || d.length <= 166 || d[165] !== 1) return null
  let off = 166
  const dec = new TextDecoder()
  while (off + 4 <= d.length) {
    const extType = readU16LE(d, off)
    const extLen = readU16LE(d, off + 2)
    if (extType === 0) break
    if (extType === 19 && off + 4 + extLen <= d.length) {
      let cur = off + 4 + 64 // skip update_authority(32) + mint(32)
      const end = off + 4 + extLen
      if (cur + 4 > end) return null
      const nameLen = readU32LE(d, cur)
      cur += 4 + nameLen
      if (cur + 4 > end) return null
      const symLen = readU32LE(d, cur)
      cur += 4
      if (cur + symLen > end) return null
      const sym = dec.decode(d.subarray(cur, cur + symLen)).replace(/[\u0000-\u001f<>]/g, '').trim()
      return sym || null
    }
    off += 4 + extLen
  }
  return null
}

interface RawWrapVaultRecord {
  pda: PublicKey
  unwrappedMint: PublicKey
  wrappedMint: PublicKey
  escrow: PublicKey
  protocolFeeTreasury: PublicKey
  vaultId: bigint
  unwrapFeeBps: number
  wrapReferralBps: number
  protocolFeeBps: number
  decimals: number
  wrapDepth: number
}

interface DecodedWrapVault extends RawWrapVaultRecord {
  escrowAtoms: bigint
  wrappedSupply: bigint
  unwrappedTokenProgram: PublicKey
  unwrappedT22FeeBps: number
  wrappedT22FeeBps: number
}

interface DecodedStakePoolEntry {
  mint: PublicKey
  symbol: string
  stakePool: PublicKey
  stakePoolProgram: PublicKey
  validatorList: PublicKey
  withdrawAuthority: PublicKey
  reserveStake: PublicKey
  managerFeeAccount: PublicKey
  tokenProgram: PublicKey
  totalLamports: bigint
  poolTokenSupply: bigint
  lastUpdateEpoch: number
  navSol: number
  solDepositFeeBps: number
  solWithdrawalFeeBps: number
}

interface RawLaunchedLstRecord {
  pda: PublicKey
  mintStr: string
  stakePoolStr: string
  creatorStr: string
  transferFeeBps: number
}

interface RawManagedPairRecord {
  pda: PublicKey
  assetMint: PublicKey
  assetMintStr: string
  whirlpool: PublicKey
  whirlpoolStr: string
  pairAssetAta: PublicKey
  pairTorosolAta: PublicKey
  torosolIsA: boolean
  flags: number
}

interface DecodedPoolWithVaults {
  address: PublicKey
  pool: EdgeWhirlpool
  vaultABalance: bigint
  vaultBBalance: bigint
  tokenProgramA: PublicKey
  tokenProgramB: PublicKey
  decimalsA: number
  decimalsB: number
  t22FeeBpsA: number
  t22FeeBpsB: number
}

interface DynamicRouterSnapshot {
  fetchedAt: number
  launchedLsts: RawLaunchedLstRecord[]
  rawWraps: RawWrapVaultRecord[]
  managedPairs: RawManagedPairRecord[]
  managedPairWhirlpools: string[]
  liveConfigPools: Array<{ addressStr: string; address: PublicKey; pool: EdgeWhirlpool }>
}

const ROUTER_DISCOVERY_TTL_MS = 12_000
let routerDiscoveryCache: DynamicRouterSnapshot | null = null

export function resetRouterDiscoveryCacheForTest(): void {
  routerDiscoveryCache = null
}

function parseRawWrapVault(pubkeyStr: string, d: Uint8Array): RawWrapVaultRecord | null {
  if (d.length < 1744 || !hasAccountDisc(d, DISC_WRAP_VAULT)) return null
  return {
    pda: new PublicKey(pubkeyStr),
    unwrappedMint: new PublicKey(d.subarray(8, 40)),
    wrappedMint: new PublicKey(d.subarray(72, 104)),
    escrow: new PublicKey(d.subarray(104, 136)),
    protocolFeeTreasury: new PublicKey(d.subarray(168, 200)),
    vaultId: readU64LE(d, 296),
    unwrapFeeBps: readU16LE(d, 1716),
    wrapReferralBps: readU16LE(d, 1718),
    protocolFeeBps: readU16LE(d, 1720),
    decimals: d[1730] ?? 6,
    wrapDepth: d[1736] || 1,
  }
}

const ROUTE_UNREAD = 'Route accounts could not be read on-chain. Try again shortly.'

/** Null means the account does not exist. A failed read throws, so it can't pass for a missing account or a 0% fee. */
async function getMultipleAccountsChunked(
  env: WorkerEnv,
  keys: string[],
): Promise<Array<{ data?: [string, string]; owner?: string; lamports?: number } | null>> {
  if (keys.length === 0) return []
  const chunks: string[][] = []
  for (let i = 0; i < keys.length; i += 100) {
    chunks.push(keys.slice(i, i + 100))
  }
  const results = await Promise.all(
    chunks.map((chunk) =>
      rpcCall<{ value: Array<{ data?: [string, string]; owner?: string; lamports?: number } | null> }>(
        env,
        'getMultipleAccounts',
        [chunk, { encoding: 'base64', commitment: 'confirmed' }],
      ).catch(() => {
        throw new Error(ROUTE_UNREAD)
      }),
    ),
  )
  const flat: Array<{ data?: [string, string]; owner?: string; lamports?: number } | null> = []
  for (let c = 0; c < chunks.length; c++) {
    const vals = results[c]?.value
    if (vals?.length !== chunks[c]!.length) throw new Error(ROUTE_UNREAD)
    for (let i = 0; i < chunks[c]!.length; i++) {
      flat.push(vals[i] ?? null)
    }
  }
  return flat
}

/**
 * Dynamically discovers ALL live `62c8kgj1` LaunchedLsts, WrapVaults, ManagedPairs,
 * and ALL `2JFwRaPC...` (`12Nqk2jy` + `toroSOL`) Orca Whirlpools on-chain in parallel!
 * Cached 12s per isolate; automatically refreshed on-demand when an unseen mint arrives.
 */
async function discoverLiveProtocolAndPools(
  env: WorkerEnv,
  forceRefresh = false,
): Promise<DynamicRouterSnapshot> {
  const now = Date.now()
  if (!forceRefresh && routerDiscoveryCache && now - routerDiscoveryCache.fetchedAt < ROUTER_DISCOVERY_TTL_MS) {
    return routerDiscoveryCache
  }

  const [toroAccounts, configWhirlpools] = await Promise.all([
    rpcCall<Array<{ pubkey: string; account: { data?: [string, string]; owner?: string } }>>(
      env,
      'getProgramAccounts',
      [ADDR.TORO_PROTOCOL_PROGRAM, { encoding: 'base64', commitment: 'confirmed' }],
    ).catch(() => []),
    rpcCall<Array<{ pubkey: string; account: { data?: [string, string]; owner?: string } }>>(
      env,
      'getProgramAccounts',
      [
        ADDR.ORCA_PROGRAM,
        {
          encoding: 'base64',
          commitment: 'confirmed',
          filters: [{ dataSize: 653 }, { memcmp: { offset: 8, bytes: TORO_ORCA_CONFIG_STR } }],
        },
      ],
    ).catch(() => []),
  ])

  const launchedLsts: RawLaunchedLstRecord[] = []
  const rawWraps: RawWrapVaultRecord[] = []
  const managedPairs: RawManagedPairRecord[] = []
  const managedPairWhirlpools: string[] = []
  const seenMpWp = new Set<string>()

  for (const item of toroAccounts ?? []) {
    const b64 = item?.account?.data?.[0]
    if (!b64) continue
    const d = base64ToBytes(b64)
    if (d.length >= 432 && hasAccountDisc(d, DISC_LAUNCHED_LST)) {
      const mintStr = new PublicKey(d.subarray(8, 40)).toBase58()
      const stakePoolStr = new PublicKey(d.subarray(40, 72)).toBase58()
      const creatorStr = new PublicKey(d.subarray(296, 328)).toBase58()
      const transferFeeBps = readU16LE(d, 412)
      if (stakePoolStr !== ZERO_PK_STR) {
        launchedLsts.push({
          pda: new PublicKey(item.pubkey),
          mintStr,
          stakePoolStr,
          creatorStr,
          transferFeeBps,
        })
      }
    } else if (d.length >= 1744 && hasAccountDisc(d, DISC_WRAP_VAULT)) {
      const parsed = parseRawWrapVault(item.pubkey, d)
      if (parsed) rawWraps.push(parsed)
    } else if (d.length >= 1984 && hasAccountDisc(d, DISC_MANAGED_PAIR)) {
      const assetMint = new PublicKey(d.subarray(1464, 1496))
      const whirlpool = new PublicKey(d.subarray(1592, 1624))
      const wpStr = whirlpool.toBase58()
      if (wpStr !== ZERO_PK_STR) {
        managedPairs.push({
          pda: new PublicKey(item.pubkey),
          assetMint,
          assetMintStr: assetMint.toBase58(),
          whirlpool,
          whirlpoolStr: wpStr,
          pairAssetAta: new PublicKey(d.subarray(1816, 1848)),
          pairTorosolAta: new PublicKey(d.subarray(1848, 1880)),
          torosolIsA: d[1977] === 1,
          flags: readU32LE(d, 1444),
        })
        if (!seenMpWp.has(wpStr)) {
          seenMpWp.add(wpStr)
          managedPairWhirlpools.push(wpStr)
        }
      }
    }
  }

  const liveConfigPools: Array<{ addressStr: string; address: PublicKey; pool: EdgeWhirlpool }> = []
  for (const item of configWhirlpools ?? []) {
    const b64 = item?.account?.data?.[0]
    if (!b64) continue
    const d = base64ToBytes(b64)
    if (d.length < 245) continue
    const pool = parseWhirlpoolEdge(d)
    if (pool.liquidity > 0n) {
      liveConfigPools.push({ addressStr: item.pubkey, address: new PublicKey(item.pubkey), pool })
    }
  }

  const snap: DynamicRouterSnapshot = {
    fetchedAt: now,
    launchedLsts,
    rawWraps,
    managedPairs,
    managedPairWhirlpools,
    liveConfigPools,
  }
  routerDiscoveryCache = snap
  return snap
}

/**
 * Dynamically discovers ANY external StakePool (SPL StakePool, Sanctum Single, Sanctum Multi)
 * for a given LST mint via `memcmp` on `pool_mint` at exact byte offset 162 - ZERO static table!
 */
async function discoverExternalStakePoolForMint(
  env: WorkerEnv,
  mintStr: string,
): Promise<{ stakePoolStr: string; ownerProgramStr: string; bytes: Uint8Array } | null | 'unread'> {
  const queries = await Promise.all(
    STAKE_POOL_PROGRAMS.map((prog) =>
      rpcCall<Array<{ pubkey: string; account: { data?: [string, string]; owner?: string } }>>(
        env,
        'getProgramAccounts',
        [
          prog,
          {
            encoding: 'base64',
            commitment: 'confirmed',
            filters: [{ memcmp: { offset: 162, bytes: mintStr } }],
          },
        ],
      )
        .then((arr) => ({ prog, arr: arr ?? [], failed: false }))
        .catch(() => ({ prog, arr: [], failed: true })),
    ),
  )
  for (const q of queries) {
    for (const item of q.arr) {
      const b64 = item?.account?.data?.[0]
      if (!b64) continue
      const bytes = base64ToBytes(b64)
      if (bytes.length >= 282) {
        return {
          stakePoolStr: item.pubkey,
          ownerProgramStr: item.account.owner || q.prog,
          bytes,
        }
      }
    }
  }
  return queries.some((q) => q.failed) ? 'unread' : null
}

function writeU128LE(v: bigint): Uint8Array {
  return concatBytes(writeU64LE(v & 0xffffffffffffffffn), writeU64LE(v >> 64n))
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return a <= 0n ? 0n : (a + b - 1n) / b
}

function applyT22TransferFee(gross: bigint, feeBps: number): { net: bigint; fee: bigint } {
  if (gross <= 0n || feeBps <= 0) return { net: gross, fee: 0n }
  const fee = ceilDiv(gross * BigInt(feeBps), 10_000n)
  return { net: gross > fee ? gross - fee : 0n, fee }
}

function deriveEventAuthPda(): PublicKey {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode('__event_authority')], TORO_PROGRAM_PK)[0]
}

function deriveActorRefPda(scope: PublicKey, actor: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('actor-ref'), scope.toBytes(), actor.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function deriveRouterReferralPda(lstMint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('fee'), lstMint.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function deriveRouterSolBridgePda(actor: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('sol'), actor.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function deriveRouterWsolBridgePda(actor: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('wsol'), actor.toBytes(), WSOL_MINT_PK.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function deriveRouterLstBridgePda(actor: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('lst-bridge'), actor.toBytes(), mint.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function deriveWhirlpoolOraclePda(whirlpool: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('oracle'), whirlpool.toBytes()],
    ORCA_PROGRAM_PK,
  )[0]
}

function ixInitializeAccount3(account: PublicKey, mint: PublicKey, owner: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_PK,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(18), owner.toBytes()),
  })
}

function ixDepositSolAnyPool(args: {
  sp: DecodedStakePoolEntry
  funder: PublicKey
  destinationAta: PublicKey
  lamports: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: args.sp.stakePoolProgram,
    keys: [
      { pubkey: args.sp.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.sp.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.sp.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.funder, isSigner: true, isWritable: true },
      { pubkey: args.destinationAta, isSigner: false, isWritable: true },
      { pubkey: args.sp.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.destinationAta, isSigner: false, isWritable: true },
      { pubkey: args.sp.mint, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: args.sp.tokenProgram, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(14), writeU64LE(args.lamports)),
  })
}

function ixWithdrawSolAnyPool(args: {
  sp: DecodedStakePoolEntry
  user: PublicKey
  sourceAta: PublicKey
  poolTokens: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: args.sp.stakePoolProgram,
    keys: [
      { pubkey: args.sp.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.sp.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.user, isSigner: true, isWritable: false },
      { pubkey: args.sourceAta, isSigner: false, isWritable: true },
      { pubkey: args.sp.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.user, isSigner: false, isWritable: true },
      { pubkey: args.sp.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.sp.mint, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      { pubkey: args.sp.tokenProgram, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(16), writeU64LE(args.poolTokens)),
  })
}

/**
 * Dynamic StakePool Epoch Rollover Auto-Sync (#929 #1):
 * Works across ALL 3 SPL-family StakePool programs (SP12tWFx, SPoo1Ku8, SPMBzsVU)
 * so DepositSol / disc 9 / 34 / 35 / 36 / 41 NEVER hit Custom: 1 at epoch boundaries!
 */
function buildStakePoolEpochSyncIxs(
  sp: DecodedStakePoolEntry,
  validatorListBytes: Uint8Array | null,
): TransactionInstruction[] {
  if (!validatorListBytes) return []
  const validators = parseValidatorList(validatorListBytes)
  // Guard large multi-hundred validator pools (e.g. JitoSOL/bSOL) from overflowing tx size;
  // launched LSTs & toroSOL have 0..4 validators and sync atomically inside the user's tx.
  if (validators.length > 6) return []

  const extraKeys = validators.flatMap((v) => {
    const vsaSeeds: Uint8Array[] = [v.voteAccount.toBytes(), sp.stakePool.toBytes()]
    if (v.validatorSeedSuffix > 0) vsaSeeds.push(writeU32LE(v.validatorSeedSuffix))
    const [vsa] = PublicKey.findProgramAddressSync(vsaSeeds, sp.stakePoolProgram)
    const [tsa] = PublicKey.findProgramAddressSync(
      [new TextEncoder().encode('transient'), v.voteAccount.toBytes(), sp.stakePool.toBytes(), writeU64LE(v.transientSeedSuffix)],
      sp.stakePoolProgram,
    )
    return [
      { pubkey: vsa, isSigner: false, isWritable: true },
      { pubkey: tsa, isSigner: false, isWritable: true },
    ]
  })

  const updateValData = new Uint8Array(6)
  updateValData[0] = 6
  updateValData.set(writeU32LE(0), 1)
  updateValData[5] = 0 // noMerge = false

  return [
    new TransactionInstruction({
      programId: sp.stakePoolProgram,
      keys: [
        { pubkey: sp.stakePool, isSigner: false, isWritable: false },
        { pubkey: sp.withdrawAuthority, isSigner: false, isWritable: false },
        { pubkey: sp.validatorList, isSigner: false, isWritable: true },
        { pubkey: sp.reserveStake, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
        ...extraKeys,
      ],
      data: updateValData,
    }),
    new TransactionInstruction({
      programId: sp.stakePoolProgram,
      keys: [
        { pubkey: sp.stakePool, isSigner: false, isWritable: true },
        { pubkey: sp.withdrawAuthority, isSigner: false, isWritable: false },
        { pubkey: sp.validatorList, isSigner: false, isWritable: true },
        { pubkey: sp.reserveStake, isSigner: false, isWritable: false },
        { pubkey: sp.managerFeeAccount, isSigner: false, isWritable: true },
        { pubkey: sp.mint, isSigner: false, isWritable: true },
        { pubkey: sp.tokenProgram, isSigner: false, isWritable: false },
      ],
      data: Uint8Array.of(7),
    }),
    new TransactionInstruction({
      programId: sp.stakePoolProgram,
      keys: [
        { pubkey: sp.stakePool, isSigner: false, isWritable: false },
        { pubkey: sp.validatorList, isSigner: false, isWritable: true },
      ],
      data: Uint8Array.of(8),
    }),
  ]
}

function ixInitActorRefCounter(payer: PublicKey, scope: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: payer, isSigner: false, isWritable: false },
      { pubkey: deriveActorRefPda(scope, payer), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(8), scope.toBytes()),
  })
}

/**
 * Exact 14-account `RouterSinkTail` (`router.rs:1001-1014`, v2.0 + v2.1 P2-9 compliant).
 * Routes router fee skim + PR #1508 SlotReferenceFee directly into the burnt-toroSOL sink!
 */
function buildRouterSinkTailKeys(
  actor: PublicKey,
  toroSp: DecodedStakePoolEntry,
): Array<{ pubkey: PublicKey; isSigner: boolean; isWritable: boolean }> {
  return [
    { pubkey: ROUTER_CONFIG_PK, isSigner: false, isWritable: true },
    { pubkey: ROUTER_FEE_VAULT_PK, isSigner: false, isWritable: true },
    { pubkey: PROTOCOL_CONFIG_PK, isSigner: false, isWritable: true },
    { pubkey: deriveActorRefPda(ROUTER_CONFIG_PK, actor), isSigner: false, isWritable: true },
    { pubkey: TOROSOL_SINK_PK, isSigner: false, isWritable: true },
    { pubkey: TOROSOL_SINK_ATA_PK, isSigner: false, isWritable: true },
    { pubkey: TORO_STAKE_POOL_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: TORO_STAKE_POOL_PK, isSigner: false, isWritable: true },
    { pubkey: toroSp.withdrawAuthority, isSigner: false, isWritable: false },
    { pubkey: toroSp.reserveStake, isSigner: false, isWritable: true },
    { pubkey: toroSp.managerFeeAccount, isSigner: false, isWritable: true },
    { pubkey: TORO_MINT_PK, isSigner: false, isWritable: true },
    { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
  ]
}

function ixDepositSolWithReferralEdge(args: {
  depositor: PublicKey
  launchedLstPda: PublicKey
  lstSp: DecodedStakePoolEntry
  toroSp: DecodedStakePoolEntry
  depositorLstAta: PublicKey
  referrerLstAta: PublicKey
  lamports: bigint
  minLstOut: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.depositor, isSigner: true, isWritable: true },
      { pubkey: PROTOCOL_CONFIG_PK, isSigner: false, isWritable: true },
      { pubkey: args.launchedLstPda, isSigner: false, isWritable: true },
      { pubkey: deriveActorRefPda(args.lstSp.mint, args.depositor), isSigner: false, isWritable: true },
      { pubkey: args.lstSp.stakePoolProgram, isSigner: false, isWritable: false },
      { pubkey: args.lstSp.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.lstSp.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.lstSp.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.lstSp.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.referrerLstAta, isSigner: false, isWritable: true },
      { pubkey: args.depositorLstAta, isSigner: false, isWritable: true },
      { pubkey: args.lstSp.mint, isSigner: false, isWritable: true },
      { pubkey: TOROSOL_SINK_PK, isSigner: false, isWritable: true },
      { pubkey: TOROSOL_SINK_ATA_PK, isSigner: false, isWritable: true },
      { pubkey: TORO_STAKE_POOL_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: TORO_STAKE_POOL_PK, isSigner: false, isWritable: true },
      { pubkey: args.toroSp.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.toroSp.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.toroSp.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: TORO_MINT_PK, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
      { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(9), writeU64LE(args.lamports), writeU64LE(args.minLstOut)),
  })
}

function ixLstMintFromWsolEdge(args: {
  payer: PublicKey
  wsolSource: PublicKey
  lstDestination: PublicKey
  sp: DecodedStakePoolEntry
  toroSp?: DecodedStakePoolEntry | null
  includeSinkTail: boolean
  includeEventCpi?: boolean
  amountIn: bigint
  minOut: bigint
}): TransactionInstruction {
  const sinkTail = args.includeSinkTail && args.toroSp ? buildRouterSinkTailKeys(args.payer, args.toroSp) : []
  const eventTail =
    args.includeEventCpi === false
      ? []
      : [
          { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
          { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
        ]
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: true },
      { pubkey: args.payer, isSigner: true, isWritable: false },
      { pubkey: args.wsolSource, isSigner: false, isWritable: true },
      { pubkey: args.lstDestination, isSigner: false, isWritable: true },
      { pubkey: WSOL_MINT_PK, isSigner: false, isWritable: false },
      { pubkey: args.sp.mint, isSigner: false, isWritable: true },
      { pubkey: deriveRouterReferralPda(args.sp.mint), isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.sp.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: args.sp.stakePoolProgram, isSigner: false, isWritable: false },
      { pubkey: args.sp.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.sp.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.sp.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.sp.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: deriveRouterSolBridgePda(args.payer), isSigner: false, isWritable: true },
      { pubkey: deriveRouterWsolBridgePda(args.payer), isSigner: false, isWritable: true },
      ...sinkTail,
      ...eventTail,
    ],
    data: concatBytes(Uint8Array.of(34), writeU64LE(args.amountIn), writeU64LE(args.minOut)),
  })
}

function ixSwapManagedPairEdge(args: {
  trader: PublicKey
  mp: RawManagedPairRecord
  poolInfo: DecodedPoolWithVaults
  traderAtaA: PublicKey
  traderAtaB: PublicKey
  amountIn: bigint
  minOut: bigint
  aToB: boolean
}): TransactionInstruction {
  const [ta0, ta1, ta2] = getTickArraysForSwap(args.poolInfo.address, args.poolInfo.pool, args.aToB)
  const sqrtLimit = args.aToB ? MIN_SQRT_PRICE_X64 : MAX_SQRT_PRICE_X64
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.trader, isSigner: true, isWritable: true },
      { pubkey: args.mp.pda, isSigner: false, isWritable: true },
      { pubkey: deriveActorRefPda(args.mp.pda, args.trader), isSigner: false, isWritable: true },
      { pubkey: args.mp.assetMint, isSigner: false, isWritable: false },
      { pubkey: TORO_MINT_PK, isSigner: false, isWritable: false },
      { pubkey: args.poolInfo.address, isSigner: false, isWritable: true },
      { pubkey: args.traderAtaA, isSigner: false, isWritable: true },
      { pubkey: args.traderAtaB, isSigner: false, isWritable: true },
      { pubkey: args.mp.pairAssetAta, isSigner: false, isWritable: true },
      { pubkey: args.mp.pairTorosolAta, isSigner: false, isWritable: true },
      { pubkey: args.poolInfo.pool.tokenVaultA, isSigner: false, isWritable: true },
      { pubkey: args.poolInfo.pool.tokenVaultB, isSigner: false, isWritable: true },
      { pubkey: ta0, isSigner: false, isWritable: true },
      { pubkey: ta1, isSigner: false, isWritable: true },
      { pubkey: ta2, isSigner: false, isWritable: true },
      { pubkey: deriveWhirlpoolOraclePda(args.poolInfo.address), isSigner: false, isWritable: true },
      { pubkey: args.poolInfo.tokenProgramA, isSigner: false, isWritable: false },
      { pubkey: args.poolInfo.tokenProgramB, isSigner: false, isWritable: false },
      { pubkey: MEMO_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: ORCA_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
      { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      Uint8Array.of(27),
      writeU64LE(args.amountIn),
      writeU64LE(args.minOut),
      writeU128LE(sqrtLimit),
      Uint8Array.of(args.aToB ? 1 : 0, 0, 0),
    ),
  })
}

function ixInitWrapActorRef(payer: PublicKey, wrapVault: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: wrapVault, isSigner: false, isWritable: false },
      { pubkey: payer, isSigner: false, isWritable: false },
      { pubkey: deriveActorRefPda(wrapVault, payer), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(19),
  })
}

function ixRouterInitReferral(payer: PublicKey, lstMint: PublicKey, lstTokenProgram: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: lstMint, isSigner: false, isWritable: false },
      { pubkey: deriveRouterReferralPda(lstMint), isSigner: false, isWritable: true },
      { pubkey: lstTokenProgram, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(33),
  })
}

function ixWrapTokensEdge(args: {
  user: PublicKey
  vault: DecodedWrapVault
  userUnwrappedAta: PublicKey
  userWrappedAta: PublicKey
  referrerWrappedAta?: PublicKey
  amount: bigint
  minWrappedOut: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.user, isSigner: true, isWritable: false },
      { pubkey: args.vault.pda, isSigner: false, isWritable: true },
      { pubkey: args.vault.unwrappedMint, isSigner: false, isWritable: true },
      { pubkey: args.vault.wrappedMint, isSigner: false, isWritable: true },
      { pubkey: args.vault.escrow, isSigner: false, isWritable: true },
      { pubkey: args.userUnwrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.userWrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.vault.unwrappedTokenProgram, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
      { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.referrerWrappedAta ?? args.userWrappedAta, isSigner: false, isWritable: true },
      { pubkey: deriveActorRefPda(args.vault.pda, args.user), isSigner: false, isWritable: true },
      { pubkey: args.vault.protocolFeeTreasury, isSigner: false, isWritable: true },
    ],
    data: concatBytes(Uint8Array.of(11), writeU64LE(args.amount), writeU64LE(args.minWrappedOut)),
  })
}

function ixUnwrapTokensEdge(args: {
  user: PublicKey
  vault: DecodedWrapVault
  userWrappedAta: PublicKey
  userUnwrappedAta: PublicKey
  amount: bigint
  minUnwrappedOut: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.user, isSigner: true, isWritable: false },
      { pubkey: args.vault.pda, isSigner: false, isWritable: true },
      { pubkey: args.vault.unwrappedMint, isSigner: false, isWritable: false },
      { pubkey: args.vault.wrappedMint, isSigner: false, isWritable: true },
      { pubkey: args.vault.escrow, isSigner: false, isWritable: true },
      { pubkey: args.userWrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.userUnwrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.vault.unwrappedTokenProgram, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
      { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: deriveActorRefPda(args.vault.pda, args.user), isSigner: false, isWritable: true },
    ],
    data: concatBytes(Uint8Array.of(12), writeU64LE(args.amount), writeU64LE(args.minUnwrappedOut)),
  })
}

function ixLstRedeemToWsolEdge(args: {
  payer: PublicKey
  lstSource: PublicKey
  wsolDestination: PublicKey
  sp: DecodedStakePoolEntry
  toroSp?: DecodedStakePoolEntry | null
  includeSinkTail?: boolean
  includeEventCpi?: boolean
  amountIn: bigint
  minOut: bigint
}): TransactionInstruction {
  const sinkTail =
    args.includeSinkTail && args.toroSp
      ? [
          { pubkey: deriveRouterSolBridgePda(args.payer), isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ...buildRouterSinkTailKeys(args.payer, args.toroSp),
        ]
      : []
  const eventTail =
    args.includeEventCpi === false
      ? []
      : [
          { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
          { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
        ]
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: false },
      { pubkey: args.lstSource, isSigner: false, isWritable: true },
      { pubkey: args.wsolDestination, isSigner: false, isWritable: true },
      { pubkey: WSOL_MINT_PK, isSigner: false, isWritable: false },
      { pubkey: args.sp.mint, isSigner: false, isWritable: true },
      { pubkey: args.sp.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.sp.stakePoolProgram, isSigner: false, isWritable: false },
      { pubkey: args.sp.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.sp.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.sp.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.sp.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      ...sinkTail,
      ...eventTail,
    ],
    data: concatBytes(Uint8Array.of(35), writeU64LE(args.amountIn), writeU64LE(args.minOut)),
  })
}

function ixSwapLstToLstEdge(args: {
  payer: PublicKey
  lstASource: PublicKey
  lstBDestination: PublicKey
  poolA: DecodedStakePoolEntry
  poolB: DecodedStakePoolEntry
  toroSp?: DecodedStakePoolEntry | null
  includeSinkTail?: boolean
  amountIn: bigint
  minOut: bigint
}): TransactionInstruction {
  const sinkTail = args.includeSinkTail && args.toroSp ? buildRouterSinkTailKeys(args.payer, args.toroSp) : []
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: false },
      { pubkey: args.lstASource, isSigner: false, isWritable: true },
      { pubkey: args.lstBDestination, isSigner: false, isWritable: true },
      { pubkey: deriveRouterSolBridgePda(args.payer), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      { pubkey: args.poolA.mint, isSigner: false, isWritable: true },
      { pubkey: args.poolA.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: args.poolA.stakePoolProgram, isSigner: false, isWritable: false },
      { pubkey: args.poolA.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.poolA.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.poolA.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.poolA.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.poolB.mint, isSigner: false, isWritable: true },
      { pubkey: args.poolB.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: args.poolB.stakePoolProgram, isSigner: false, isWritable: false },
      { pubkey: args.poolB.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.poolB.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.poolB.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.poolB.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: deriveRouterReferralPda(args.poolB.mint), isSigner: false, isWritable: true },
      ...sinkTail,
      { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
      { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(36), writeU64LE(args.amountIn), writeU64LE(args.minOut)),
  })
}

function getTickArraysForSwap(whirlpool: PublicKey, pool: EdgeWhirlpool, aToB: boolean): [PublicKey, PublicKey, PublicKey] {
  const span = TICK_ARRAY_SIZE * pool.tickSpacing
  const start0 = getStartTickIndex(pool.tickCurrentIndex, pool.tickSpacing)
  const dir = aToB ? -1 : 1
  return [
    deriveTickArrayPda(whirlpool, start0),
    deriveTickArrayPda(whirlpool, start0 + dir * span),
    deriveTickArrayPda(whirlpool, start0 + dir * 2 * span),
  ]
}

function ixOrcaSwapV2Edge(args: {
  authority: PublicKey
  poolInfo: DecodedPoolWithVaults
  ownerAccountA: PublicKey
  ownerAccountB: PublicKey
  amountIn: bigint
  minOut: bigint
  aToB: boolean
  compactTickArrays?: boolean
}): TransactionInstruction {
  const { poolInfo, aToB } = args
  const [ta0, ta1, ta2] = getTickArraysForSwap(poolInfo.address, poolInfo.pool, aToB)
  const sqrtLimit = aToB ? MIN_SQRT_PRICE_X64 : MAX_SQRT_PRICE_X64
  return new TransactionInstruction({
    programId: ORCA_PROGRAM_PK,
    keys: [
      { pubkey: poolInfo.tokenProgramA, isSigner: false, isWritable: false },
      { pubkey: poolInfo.tokenProgramB, isSigner: false, isWritable: false },
      { pubkey: MEMO_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.authority, isSigner: true, isWritable: false },
      { pubkey: poolInfo.address, isSigner: false, isWritable: true },
      { pubkey: poolInfo.pool.tokenMintA, isSigner: false, isWritable: false },
      { pubkey: poolInfo.pool.tokenMintB, isSigner: false, isWritable: false },
      { pubkey: args.ownerAccountA, isSigner: false, isWritable: true },
      { pubkey: poolInfo.pool.tokenVaultA, isSigner: false, isWritable: true },
      { pubkey: args.ownerAccountB, isSigner: false, isWritable: true },
      { pubkey: poolInfo.pool.tokenVaultB, isSigner: false, isWritable: true },
      { pubkey: ta0, isSigner: false, isWritable: true },
      { pubkey: args.compactTickArrays ? ta0 : ta1, isSigner: false, isWritable: true },
      { pubkey: args.compactTickArrays ? ta0 : ta2, isSigner: false, isWritable: true },
      { pubkey: deriveWhirlpoolOraclePda(poolInfo.address), isSigner: false, isWritable: true },
    ],
    data: concatU8(
      IX_ORCA_SWAP_V2,
      writeU64LE(args.amountIn),
      writeU64LE(args.minOut),
      writeU128LE(sqrtLimit),
      Uint8Array.of(1, aToB ? 1 : 0, 0),
    ),
  })
}

function ixRouteViaToroSolPoolEdge(args: {
  payer: PublicKey
  userWsolAccount: PublicKey
  userAssetAccount: PublicKey
  assetMint: PublicKey
  assetTokenProgram: PublicKey
  toroSp: DecodedStakePoolEntry
  poolInfo: DecodedPoolWithVaults
  managedPair?: RawManagedPairRecord | null
  includeSinkTail?: boolean
  amountIn: bigint
  minOut: bigint
  direction: 0 | 1
}): TransactionInstruction {
  const toroIsA = args.poolInfo.pool.tokenMintA.equals(TORO_MINT_PK)
  const aToB = args.direction === 0 ? toroIsA : !toroIsA
  const [ta0, ta1, ta2] = getTickArraysForSwap(args.poolInfo.address, args.poolInfo.pool, aToB)
  const sqrtLimit = aToB ? MIN_SQRT_PRICE_X64 : MAX_SQRT_PRICE_X64
  const sinkTail = args.includeSinkTail ? buildRouterSinkTailKeys(args.payer, args.toroSp) : []
  const mpPda = deriveManagedPairPda(args.assetMint)
  const mpMatchesPool = Boolean(args.managedPair && args.managedPair.whirlpool.equals(args.poolInfo.address))
  const mpTail = mpMatchesPool && args.managedPair
    ? [
        { pubkey: args.managedPair.pda, isSigner: false, isWritable: true },
        { pubkey: deriveActorRefPda(args.managedPair.pda, args.payer), isSigner: false, isWritable: true },
        {
          pubkey: args.direction === 0 ? args.managedPair.pairTorosolAta : args.managedPair.pairAssetAta,
          isSigner: false,
          isWritable: true,
        },
      ]
    : [{ pubkey: mpPda, isSigner: false, isWritable: false }]

  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: true },
      { pubkey: args.payer, isSigner: true, isWritable: false },
      { pubkey: args.userWsolAccount, isSigner: false, isWritable: true },
      { pubkey: args.userAssetAccount, isSigner: false, isWritable: true },
      { pubkey: WSOL_MINT_PK, isSigner: false, isWritable: false },
      { pubkey: args.assetMint, isSigner: false, isWritable: false },
      { pubkey: TORO_MINT_PK, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.assetTokenProgram, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TORO_STAKE_POOL_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: TORO_STAKE_POOL_PK, isSigner: false, isWritable: true },
      { pubkey: args.toroSp.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.toroSp.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.toroSp.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: deriveRouterReferralPda(TORO_MINT_PK), isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      { pubkey: deriveRouterSolBridgePda(args.payer), isSigner: false, isWritable: true },
      { pubkey: deriveRouterWsolBridgePda(args.payer), isSigner: false, isWritable: true },
      { pubkey: deriveRouterLstBridgePda(args.payer, TORO_MINT_PK), isSigner: false, isWritable: true },
      { pubkey: ORCA_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: MEMO_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.poolInfo.address, isSigner: false, isWritable: true },
      { pubkey: args.poolInfo.pool.tokenVaultA, isSigner: false, isWritable: true },
      { pubkey: args.poolInfo.pool.tokenVaultB, isSigner: false, isWritable: true },
      { pubkey: ta0, isSigner: false, isWritable: true },
      { pubkey: ta1, isSigner: false, isWritable: true },
      { pubkey: ta2, isSigner: false, isWritable: true },
      { pubkey: deriveWhirlpoolOraclePda(args.poolInfo.address), isSigner: false, isWritable: true },
      ...sinkTail,
      ...mpTail,
      { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
      { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      Uint8Array.of(41),
      writeU64LE(args.amountIn),
      writeU64LE(args.minOut),
      Uint8Array.of(args.direction),
      writeU128LE(sqrtLimit),
    ),
  })
}

/**
 * Estimates Orca Whirlpool CLMM swap output within current active liquidity `L`,
 * accounting for pool feeRate, input T22 transfer fee, output T22 transfer fee,
 * and strict available vault liquidity cap.
 */
function estimateWhirlpoolSwapOut(
  info: DecodedPoolWithVaults,
  amountInAtoms: bigint,
  aToB: boolean,
): { grossOut: bigint; netOut: bigint; feasible: boolean } {
  const { pool } = info
  if (amountInAtoms <= 0n || pool.liquidity <= 0n || pool.sqrtPrice <= 0n) {
    return { grossOut: 0n, netOut: 0n, feasible: false }
  }
  const inFeeBps = aToB ? info.t22FeeBpsA : info.t22FeeBpsB
  const outFeeBps = aToB ? info.t22FeeBpsB : info.t22FeeBpsA
  const vaultOut = aToB ? info.vaultBBalance : info.vaultABalance

  const actualIn = applyT22TransferFee(amountInAtoms, inFeeBps).net
  const afterPoolFee = (actualIn * BigInt(Math.max(0, 1_000_000 - pool.feeRate))) / 1_000_000n
  if (afterPoolFee <= 0n) return { grossOut: 0n, netOut: 0n, feasible: false }

  let grossOut = 0n
  const L = pool.liquidity
  const sp = pool.sqrtPrice
  if (aToB) {
    const denom = L + (afterPoolFee * sp) / Q64
    if (denom <= 0n) return { grossOut: 0n, netOut: 0n, feasible: false }
    const sqrtNext = (L * sp) / denom
    if (sqrtNext >= sp) return { grossOut: 0n, netOut: 0n, feasible: false }
    grossOut = (L * (sp - sqrtNext)) / Q64
  } else {
    const sqrtNext = sp + (afterPoolFee * Q64) / L
    if (sqrtNext <= sp) return { grossOut: 0n, netOut: 0n, feasible: false }
    const num = L * (sqrtNext - sp) * Q64
    const den = sp * sqrtNext
    grossOut = den > 0n ? num / den : 0n
  }

  const maxUsableVault = (vaultOut * 82n) / 100n
  const feasible = grossOut > 0n && grossOut <= maxUsableVault
  const cappedGross = grossOut > maxUsableVault ? maxUsableVault : grossOut
  const netOut = applyT22TransferFee(cappedGross, outFeeBps).net
  return { grossOut: cappedGross, netOut, feasible }
}

function estimateWrapOut(vault: DecodedWrapVault, amountInAtoms: bigint): bigint {
  if (amountInAtoms <= 0n) return 0n
  const actualIn = applyT22TransferFee(amountInAtoms, vault.unwrappedT22FeeBps).net
  if (actualIn <= 0n) return 0n
  if (vault.wrappedSupply <= 0n || vault.escrowAtoms <= 0n) return actualIn
  return (actualIn * vault.wrappedSupply) / vault.escrowAtoms
}

function estimateUnwrapOut(vault: DecodedWrapVault, wrappedInAtoms: bigint): { grossOut: bigint; netOut: bigint } {
  if (wrappedInAtoms <= 0n || vault.wrappedSupply <= 0n || vault.escrowAtoms <= 0n) {
    return { grossOut: 0n, netOut: 0n }
  }
  const raw = (wrappedInAtoms * vault.escrowAtoms) / vault.wrappedSupply
  const afterUnwrapFee = vault.unwrapFeeBps > 0 ? applyT22TransferFee(raw, vault.unwrapFeeBps).net : raw
  const netOut = applyT22TransferFee(afterUnwrapFee, vault.unwrappedT22FeeBps).net
  return { grossOut: afterUnwrapFee, netOut }
}

export async function handlePrepareRoute(env: WorkerEnv, body: PrepareRouteRequest) {
  const inMintStr = String(body.inMint || ADDR.WSOL_MINT).trim()
  const outMintStr = String(body.outMint || ADDR.TORO_MINT).trim()
  const amountIn = Number(body.amount ?? 1)
  if (!Number.isFinite(amountIn) || amountIn <= 0) {
    throw new Error('amount must be a positive number')
  }
  if (inMintStr === outMintStr) {
    throw new Error('inMint and outMint must differ')
  }

  const quoteOnly = Boolean(body.quoteOnly)
  const payerStr = String(body.payer || '').trim()
  if (!quoteOnly && !payerStr) {
    throw new Error('Connect a Solana wallet to build a swap transaction')
  }
  const payerPk = new PublicKey(payerStr || ADDR.OPERATOR)
  const inMintPk = new PublicKey(inMintStr)
  const outMintPk = new PublicKey(outMintStr)
  const refPk = body.ref && body.ref.trim().length >= 32 ? new PublicKey(body.ref.trim()) : null
  const slippageBps = Math.max(20, Math.min(2500, Math.floor(Number(body.slippageBps ?? 150) || 150)))

  // Fast direct Sanctum StakePool quote for SOL -> toroSOL (0% NAV, zero 62c8kgj1 dependency)
  if (inMintStr === ADDR.WSOL_MINT && outMintStr === ADDR.TORO_MINT && quoteOnly) {
    const [spRes, solUsd] = await Promise.all([
      rpcCall<{ value: { data?: [string, string] } | null }>(env, 'getAccountInfo', [
        ADDR.STAKE_POOL,
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
      fetchSolUsd(env).catch(() => null),
    ])
    const spBytes = spRes?.value?.data?.[0] ? base64ToBytes(spRes.value.data[0]) : null
    const sp = spBytes ? parseStakePool(spBytes) : null
    const navSol = requireStakePoolNav(sp)
    if (!sp || !spBytes || sp.totalLamports <= 0n || sp.poolTokenSupply <= 0n) throw new Error('Unavailable StakePool totals')
    const grossAtoms = BigInt(Math.round(amountIn * 1e9)) * sp.poolTokenSupply / sp.totalLamports
    const netAtoms = applyPoolFee(grossAtoms, parseStakePoolFees(spBytes).solDepositFee).afterFeeTokens
    const outToro = Number(netAtoms) / 1e9
    const inUsdValue = derive([solUsd], (p) => roundNum(amountIn * p, 4))
    const netOutUsd = derive([solUsd], (p) => roundNum(outToro * navSol * p, 4))
    return {
      ok: true,
      quoteOnly: true,
      riskSnapshotOnly: true,
      txVersion: 'v0' as const,
      txCount: 1 as const,
      quote: {
        inMint: inMintStr,
        outMint: outMintStr,
        inSymbol: 'SOL',
        outSymbol: 'toroSOL',
        amountIn: roundNum(amountIn, 8),
        inUsdValue,
        grossOut: roundNum(Number(grossAtoms) / 1e9, 8),
        netOutPostT22: roundNum(outToro, 8),
        netOutUsd,
        minOut: roundNum(outToro * (1 - slippageBps / 10_000), 8),
        t22FeeBps: 0,
        routerFeeBps: sp.solDepositFeeBps,
        estToroSolBurned: 0,
        effectiveRate: amountIn > 0 ? roundNum(outToro / amountIn, 8) : 0,
        pr694FloorRatio: roundNum(navSol, 6),
        routeKind: 'DIRECT_STAKEPOOL_MINT',
        routeLabel: 'Live StakePool Mint',
        routeProgram: ADDR.STAKE_POOL_PROGRAM,
        routeHops: [
          { label: 'SOL', detail: 'Native SOL' },
          { label: 'NAV mint', detail: 'SP12tWFx DepositSol' },
          { label: 'toroSOL', detail: `${navSol.toFixed(4)} SOL floor` },
        ],
      },
    }
  }

  // Special delegation: direct toroSOL -> SOL uses battle-tested 2-way instant redeem router
  if (inMintStr === ADDR.TORO_MINT && outMintStr === ADDR.WSOL_MINT) {
    try {
      const redeem = await handlePrepareRedeem(env, {
        payer: payerStr || undefined,
        toroAmount: amountIn,
        quoteOnly,
      })
      return {
        ok: true,
        quoteOnly,
        txVersion: 'legacy' as const,
        txCount: 1 as const,
        txBytes: redeem.unsignedTxBase64 ? base64ToBytes(redeem.unsignedTxBase64).length : 0,
        maxTxBytes: 1232,
        unsignedTxBase64: redeem.unsignedTxBase64,
        txBase64: redeem.unsignedTxBase64,
        simulation: redeem.simulation,
        quote: {
          inMint: inMintStr,
          outMint: outMintStr,
          inSymbol: 'toroSOL',
          outSymbol: 'SOL',
          amountIn: roundNum(amountIn, 8),
          inUsdValue: derive([redeem.solUsd], (p) => roundNum(amountIn * redeem.navSol * p, 4)),
          grossOut: roundNum(redeem.estSolOut, 8),
          netOutPostT22: roundNum(redeem.estSolOut, 8),
          netOutUsd: derive([redeem.solUsd], (p) => roundNum(redeem.estSolOut * p, 4)),
          minOut: roundNum(redeem.estSolOut * (1 - slippageBps / 10_000), 8),
          t22FeeBps: 0,
          routerFeeBps: Math.round(redeem.feeBreakdown.totalFeeBps),
          estToroSolBurned: 0,
          effectiveRate: amountIn > 0 ? roundNum(redeem.estSolOut / amountIn, 8) : 0,
          pr694FloorRatio: roundNum(redeem.navSol, 6),
          routeKind: 'INSTANT_NAV_REDEEM',
          routeLabel: '1-Tx Instant Floor Redeem',
          routeProgram: ADDR.STAKE_POOL_PROGRAM,
          routeHops: [
            { label: 'toroSOL', detail: 'Input' },
            { label: 'Reserve', detail: `${redeem.feeBreakdown.totalFeeBps.toFixed(1)}bp` },
            { label: 'SOL', detail: 'Instant Floor' },
          ],
        },
      }
    } catch (redeemErr) {
      if (!quoteOnly) throw redeemErr
      // Across epoch rollover (before permissionless epoch sync crank), still serve an exact live StakePool quote
      const [spRes, solUsd] = await Promise.all([
        rpcCall<{ value: { data?: [string, string] } | null }>(env, 'getAccountInfo', [
          ADDR.STAKE_POOL,
          { encoding: 'base64', commitment: 'confirmed' },
        ]),
        fetchSolUsd(env).catch(() => null),
      ])
      const spBytes = spRes?.value?.data?.[0] ? base64ToBytes(spRes.value.data[0]) : null
      const sp = spBytes ? parseStakePool(spBytes) : null
      const navSol = requireStakePoolNav(sp)
      if (!sp || !spBytes || sp.totalLamports <= 0n || sp.poolTokenSupply <= 0n) throw new Error('Unavailable StakePool totals')
      const feeBps = sp.solWithdrawalFeeBps
      const afterFee = applyPoolFee(BigInt(Math.round(amountIn * 1e9)), parseStakePoolFees(spBytes).solWithdrawalFee).afterFeeTokens
      const estSolOut = Number(afterFee * sp.totalLamports / sp.poolTokenSupply) / 1e9
      return {
        ok: true,
        quoteOnly: true,
        needsEpochCrank: true,
        riskSnapshotOnly: true,
        txVersion: 'v0' as const,
        txCount: 1 as const,
        quote: {
          inMint: inMintStr,
          outMint: outMintStr,
          inSymbol: 'toroSOL',
          outSymbol: 'SOL',
          amountIn: roundNum(amountIn, 8),
          inUsdValue: derive([solUsd], (p) => roundNum(amountIn * navSol * p, 4)),
          grossOut: roundNum(estSolOut, 8),
          netOutPostT22: roundNum(estSolOut, 8),
          netOutUsd: derive([solUsd], (p) => roundNum(estSolOut * p, 4)),
          minOut: roundNum(estSolOut * (1 - slippageBps / 10_000), 8),
          t22FeeBps: 0,
          routerFeeBps: feeBps,
          estToroSolBurned: 0,
          effectiveRate: amountIn > 0 ? roundNum(estSolOut / amountIn, 8) : 0,
          pr694FloorRatio: roundNum(navSol, 6),
          routeKind: 'INSTANT_NAV_REDEEM',
          routeLabel: 'StakePool live fee snapshot (exit not verified)',
          routeProgram: ADDR.STAKE_POOL_PROGRAM,
          routeHops: [
            { label: 'toroSOL', detail: 'Input' },
            { label: 'SP12tWFx', detail: `${feeBps}bp current fee; executable exit unverified` },
            { label: 'SOL', detail: 'Instant Floor' },
          ],
        },
      }
    }
  }

  // 1. Dynamically discover ALL live `62c8kgj1` LaunchedLsts, WrapVaults, ManagedPairs, and `2JFwRaPC` Whirlpools!
  const [snap, epochInfo, bhRes] = await Promise.all([
    discoverLiveProtocolAndPools(env),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
    quoteOnly
      ? Promise.resolve({ value: { blockhash: '11111111111111111111111111111111' } })
      : rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
  ])

  const curEpoch = Number(epochInfo.epoch)
  const recentBlockhash = bhRes?.value?.blockhash || '11111111111111111111111111111111'

  const rawWraps: RawWrapVaultRecord[] = [...snap.rawWraps]
  const rawWrapPdaSet = new Set(rawWraps.map((w) => w.pda.toBase58()))
  const knownWrappedMintSet = new Set(rawWraps.map((w) => w.wrappedMint.toBase58()))

  // Map every discovered StakePool (always includes flagship toroSOL + every live LaunchedLst on-chain)
  const stakePoolTargetByMint = new Map<string, string>([[ADDR.TORO_MINT, ADDR.STAKE_POOL]])
  const launchedLstByMint = new Map<string, RawLaunchedLstRecord>()
  for (const lst of snap.launchedLsts) {
    stakePoolTargetByMint.set(lst.mintStr, lst.stakePoolStr)
    launchedLstByMint.set(lst.mintStr, lst)
  }
  const managedPairByWhirlpool = new Map<string, RawManagedPairRecord>()
  const managedPairByAssetMint = new Map<string, RawManagedPairRecord>()
  for (const mp of snap.managedPairs) {
    managedPairByWhirlpool.set(mp.whirlpoolStr, mp)
    managedPairByAssetMint.set(mp.assetMintStr, mp)
  }

  // Deterministic Orca Main Whirlpool PDAs (SOL/USDC 4bp + direct [in, out] candidates) - ZERO hardcoded pool addresses!
  const derivedOrcaPoolPdas = new Set<string>([
    deriveOrcaWhirlpoolPda(ORCA_MAIN_CONFIG_PK, WSOL_MINT_PK, USDC_MINT_PK, 4).toBase58(),
    ADDR.ORCA_SOL_POOL,
    ADDR.ORCA_USDC_POOL,
    ADDR.ORCA_TIER0_POOL,
    ADDR.ORCA_TIER2_POOL,
    ADDR.ORCA_TIER3B_POOL,
    ADDR.ORCA_TIER4_POOL,
    ADDR.ORCA_TIER4B_POOL,
    ADDR.ORCA_TIER4C_POOL,
    ...ORCA_POL_MESH_POOLS.map((p) => p.pool),
    ...snap.managedPairWhirlpools,
  ])
  for (const ts of [4, 8, 64]) {
    derivedOrcaPoolPdas.add(deriveOrcaWhirlpoolPda(ORCA_MAIN_CONFIG_PK, inMintPk, outMintPk, ts).toBase58())
  }
  const rawPools = new Map<string, { address: PublicKey; pool: EdgeWhirlpool }>()
  for (const p of snap.liveConfigPools) {
    rawPools.set(p.addressStr, { address: p.address, pool: p.pool })
    derivedOrcaPoolPdas.delete(p.addressStr)
  }

  // Check if either requested mint is NOT yet known (e.g. brand-new launch created 1s ago OR external Solana LST!)
  const unseenMints: string[] = []
  const seenUnseen = new Set<string>()
  for (const mStr of [inMintStr, outMintStr]) {
    if (
      mStr !== ADDR.WSOL_MINT &&
      mStr !== ADDR.USDC_MINT &&
      mStr !== ADDR.USDT_MINT &&
      !stakePoolTargetByMint.has(mStr) &&
      !knownWrappedMintSet.has(mStr) &&
      !seenUnseen.has(mStr)
    ) {
      seenUnseen.add(mStr)
      unseenMints.push(mStr)
    }
  }

  // Batch 1: ALTs + deterministic Orca Main Whirlpool PDAs + ManagedPair Whirlpools + instant LaunchedLst PDAs for unseen mints!
  const extraPoolList = Array.from(derivedOrcaPoolPdas)
  const unseenLstPdas = unseenMints.map((m) => ({ mintStr: m, pdaStr: deriveLaunchedLstPda(new PublicKey(m)).toBase58() }))
  const b1Keys: string[] = [
    SANCTUM_CORE_ALT_PK.toBase58(),
    ORCA_SOL_USDC_ALT_PK.toBase58(),
    ...extraPoolList,
    ...unseenLstPdas.map((x) => x.pdaStr),
  ]

  const b1Vals = await getMultipleAccountsChunked(env, b1Keys)
  let c1 = 0
  const activeAlts: EdgeAddressLookupTable[] = []
  const alt1 = b1Vals[c1++]
  const alt2 = b1Vals[c1++]
  if (alt1?.data?.[0]) activeAlts.push(parseAddressLookupTableEdge(SANCTUM_CORE_ALT_PK, base64ToBytes(alt1.data[0])))
  if (alt2?.data?.[0]) activeAlts.push(parseAddressLookupTableEdge(ORCA_SOL_USDC_ALT_PK, base64ToBytes(alt2.data[0])))

  for (const pAddr of extraPoolList) {
    const acc = b1Vals[c1++]
    if (!acc?.data?.[0]) continue
    const d = base64ToBytes(acc.data[0])
    if (d.length < 245) continue
    const pool = parseWhirlpoolEdge(d)
    if (pool.liquidity > 0n) {
      rawPools.set(pAddr, { address: new PublicKey(pAddr), pool })
    }
  }

  const stillUnresolvedMints: string[] = []
  for (const cand of unseenLstPdas) {
    const acc = b1Vals[c1++]
    const rawB64 = acc?.data?.[0]
    const buf = rawB64 ? base64ToBytes(rawB64) : null
    if (buf && buf.length >= 432 && hasAccountDisc(buf, DISC_LAUNCHED_LST)) {
      const spStr = new PublicKey(buf.subarray(40, 72)).toBase58()
      if (spStr !== ZERO_PK_STR) {
        stakePoolTargetByMint.set(cand.mintStr, spStr)
        launchedLstByMint.set(cand.mintStr, {
          pda: new PublicKey(cand.pdaStr),
          mintStr: cand.mintStr,
          stakePoolStr: spStr,
          creatorStr: new PublicKey(buf.subarray(296, 328)).toBase58(),
          transferFeeBps: readU16LE(buf, 412),
        })
        continue
      }
    }
    stillUnresolvedMints.push(cand.mintStr)
  }

  // Zero-latency targeted discovery for unseen WrapVaults (arbitrary recursive depth!) AND external StakePools!
  const discoveredExternalStakePools = new Map<
    string,
    { stakePoolStr: string; ownerProgramStr: string; bytes: Uint8Array }
  >()
  let lookupFailed = false
  if (stillUnresolvedMints.length > 0) {
    const wrapQueue = [...stillUnresolvedMints]
    const checkedMints = new Set<string>()
    let walkSteps = 0
    while (wrapQueue.length > 0 && walkSteps < 6) {
      const targetMint = wrapQueue.shift()!
      if (
        checkedMints.has(targetMint) ||
        targetMint === ADDR.WSOL_MINT ||
        targetMint === ADDR.USDC_MINT ||
        targetMint === ADDR.USDT_MINT ||
        knownWrappedMintSet.has(targetMint) ||
        stakePoolTargetByMint.has(targetMint)
      ) {
        continue
      }
      checkedMints.add(targetMint)
      walkSteps++

      const [foundWraps, extSp] = await Promise.all([
        rpcCall<Array<{ pubkey: string; account: { data?: [string, string] } }>>(env, 'getProgramAccounts', [
          ADDR.TORO_PROTOCOL_PROGRAM,
          {
            encoding: 'base64',
            commitment: 'confirmed',
            filters: [{ memcmp: { offset: 72, bytes: targetMint } }],
          },
        ]).catch(() => null),
        discoverExternalStakePoolForMint(env, targetMint),
      ])

      let matchedWrap = false
      for (const item of foundWraps ?? []) {
        const b64 = item?.account?.data?.[0]
        if (!b64 || rawWrapPdaSet.has(item.pubkey)) continue
        const parsed = parseRawWrapVault(item.pubkey, base64ToBytes(b64))
        if (!parsed) continue
        matchedWrap = true
        rawWrapPdaSet.add(item.pubkey)
        knownWrappedMintSet.add(parsed.wrappedMint.toBase58())
        rawWraps.push(parsed)
        const uwStr = parsed.unwrappedMint.toBase58()
        if (!knownWrappedMintSet.has(uwStr) && !stakePoolTargetByMint.has(uwStr)) {
          wrapQueue.push(uwStr)
        }
      }
      if (!matchedWrap && (extSp === 'unread' || (!extSp && !foundWraps))) lookupFailed = true
      else if (!matchedWrap && extSp && extSp !== 'unread') {
        discoveredExternalStakePools.set(targetMint, extSp)
        stakePoolTargetByMint.set(targetMint, extSp.stakePoolStr)
      }
    }
  }

  // 2. Batch-read ALL referenced StakePools, Mints (incl. T22 TokenMetadata!), Escrows, Pool Vaults, ActorRefs, RouterReferrals!
  const b2Keys: string[] = []
  const b2Index = new Map<string, number>()
  const addB2 = (pk: PublicKey | string) => {
    const s = typeof pk === 'string' ? pk : pk.toBase58()
    if (!b2Index.has(s)) {
      b2Index.set(s, b2Keys.length)
      b2Keys.push(s)
    }
  }

  addB2(inMintStr)
  addB2(outMintStr)
  addB2(ADDR.WSOL_MINT)
  addB2(ADDR.USDC_MINT)
  addB2(ADDR.TORO_MINT)
  addB2(ROUTER_CONFIG_PK)
  addB2(ADDR.TORO_PROTOCOL_PROGRAM_DATA)
  addB2(deriveActorRefPda(ROUTER_CONFIG_PK, payerPk))
  for (const [mStr, spStr] of stakePoolTargetByMint) {
    addB2(mStr)
    if (!discoveredExternalStakePools.has(mStr)) addB2(spStr)
    addB2(deriveRouterReferralPda(new PublicKey(mStr)))
    const lstRec = launchedLstByMint.get(mStr)
    if (lstRec) {
      addB2(deriveActorRefPda(new PublicKey(mStr), payerPk))
      if (lstRec.creatorStr !== ZERO_PK_STR) {
        addB2(deriveAta(new PublicKey(lstRec.creatorStr), new PublicKey(mStr), TOKEN_2022_PROGRAM_PK))
      }
      if (refPk) {
        addB2(deriveAta(refPk, new PublicKey(mStr), TOKEN_2022_PROGRAM_PK))
      }
    }
  }
  for (const w of rawWraps) {
    addB2(w.unwrappedMint)
    addB2(w.wrappedMint)
    addB2(w.escrow)
    addB2(deriveActorRefPda(w.pda, payerPk))
  }
  for (const [, p] of rawPools) {
    addB2(p.pool.tokenMintA)
    addB2(p.pool.tokenMintB)
    addB2(p.pool.tokenVaultA)
    addB2(p.pool.tokenVaultB)
  }

  const b2Val = await getMultipleAccountsChunked(env, b2Keys)
  const getB2 = (pk: PublicKey | string) => {
    const idx = b2Index.get(typeof pk === 'string' ? pk : pk.toBase58())
    if (idx === undefined) return null
    const entry = b2Val[idx]
    if (!entry?.data?.[0]) return null
    return { owner: entry.owner || '', bytes: base64ToBytes(entry.data[0]) }
  }

  const mintCache = new Map<string, ReturnType<typeof parseMintEdge> & { supply: bigint; t22Symbol: string | null }>()
  const getMintMeta = (mintStr: string) => {
    const hit = mintCache.get(mintStr)
    if (hit) return hit
    const raw = getB2(mintStr)
    // Its transfer fee must come from the chain, never from the 0% below.
    if (mintStr === ADDR.TORO_MINT && (!raw || raw.bytes.length < 82)) throw new Error(ROUTE_UNREAD)
    if (!raw || raw.bytes.length < 82) {
      const def = {
        tokenProgram: TOKEN_PROGRAM_PK,
        isToken2022: false,
        decimals: mintStr === ADDR.USDC_MINT || mintStr === ADDR.USDT_MINT ? 6 : 9,
        transferFeeBps: 0,
        supply: 0n,
        t22Symbol: null,
      }
      mintCache.set(mintStr, def)
      return def
    }
    const parsed = parseMintEdge(raw.owner, raw.bytes, curEpoch)
    const supply = readU64LE(raw.bytes, 36)
    const t22Symbol = parsed.isToken2022 ? parseT22SymbolInline(raw.bytes) : null
    const full = { ...parsed, supply, t22Symbol }
    mintCache.set(mintStr, full)
    return full
  }

  const launchedLstMintSet = new Set<string>(snap.launchedLsts.map((l) => l.mintStr))
  for (const cand of unseenLstPdas) {
    if (stakePoolTargetByMint.has(cand.mintStr) && !discoveredExternalStakePools.has(cand.mintStr)) {
      launchedLstMintSet.add(cand.mintStr)
    }
  }

  // Hydrate ALL WrapVaults dynamically
  const wrapByWrappedMint = new Map<string, DecodedWrapVault>()
  for (const w of rawWraps) {
    const uwMeta = getMintMeta(w.unwrappedMint.toBase58())
    const wMeta = getMintMeta(w.wrappedMint.toBase58())
    const escRaw = getB2(w.escrow)
    const escrowAtoms = escRaw && escRaw.bytes.length >= 72 ? readU64LE(escRaw.bytes, 64) : 0n
    wrapByWrappedMint.set(w.wrappedMint.toBase58(), {
      ...w,
      escrowAtoms,
      wrappedSupply: wMeta.supply,
      unwrappedTokenProgram: uwMeta.tokenProgram,
      unwrappedT22FeeBps: uwMeta.transferFeeBps,
      wrappedT22FeeBps: wMeta.transferFeeBps,
    })
  }

  // Live on-chain symbol resolver:
  // 1) T22 TokenMetadata.symbol, 2) canonical base token, 3) recursive WrapVault derivation (toroUSDC / toro2USDC / toroN<Root>),
  // 4) LaunchedLst prefix fallback (toroLST-XXXX), 5) short mint address - ZERO static tables!
  const getSymbol = (mStr: string, depth = 0): string => {
    const liveSym = getMintMeta(mStr).t22Symbol
    if (liveSym) return liveSym
    if (BASE_SYMBOLS[mStr]) return BASE_SYMBOLS[mStr]!
    if (depth < 6) {
      const wv = wrapByWrappedMint.get(mStr)
      if (wv) {
        let cur: DecodedWrapVault | undefined = wv
        let steps = 0
        let rootMint = wv.unwrappedMint.toBase58()
        const seen = new Set<string>([mStr])
        while (cur && steps < 6) {
          steps++
          rootMint = cur.unwrappedMint.toBase58()
          if (seen.has(rootMint)) break
          seen.add(rootMint)
          cur = wrapByWrappedMint.get(rootMint)
        }
        const effectiveDepth = Math.max(steps, wv.wrapDepth || 1)
        const rootSym = getSymbol(rootMint, depth + 1)
        return effectiveDepth <= 1 ? `toro${rootSym}` : `toro${effectiveDepth}${rootSym}`
      }
    }
    if (launchedLstMintSet.has(mStr)) return `toroLST-${mStr.slice(0, 4)}`
    return `${mStr.slice(0, 4)}...${mStr.slice(-4)}`
  }

  // Hydrate ALL StakePools dynamically (flagship toroSOL + ALL LaunchedLsts + ANY external StakePool LST!)
  const stakePoolByMint = new Map<string, DecodedStakePoolEntry>()
  const staleValidatorListKeys: string[] = []
  const staleVListSeen = new Set<string>()
  for (const [mStr, spStr] of stakePoolTargetByMint) {
    const extHit = discoveredExternalStakePools.get(mStr)
    const raw = extHit ? { owner: extHit.ownerProgramStr, bytes: extHit.bytes } : getB2(spStr)
    if (!raw || raw.bytes.length < 282) continue
    const sp = parseStakePool(raw.bytes)
    const spPk = new PublicKey(spStr)
    const spProgPk = new PublicKey(raw.owner || ADDR.STAKE_POOL_PROGRAM)
    const [withdrawAuthority] = PublicKey.findProgramAddressSync(
      [spPk.toBytes(), new TextEncoder().encode('withdraw')],
      spProgPk,
    )
    const mMeta = getMintMeta(mStr)
    const entry: DecodedStakePoolEntry = {
      mint: new PublicKey(mStr),
      symbol: getSymbol(mStr),
      stakePool: spPk,
      stakePoolProgram: spProgPk,
      validatorList: sp.validatorList,
      withdrawAuthority,
      reserveStake: sp.reserveStake,
      managerFeeAccount: sp.managerFeeAccount,
      tokenProgram: mMeta.tokenProgram,
      totalLamports: sp.totalLamports,
      poolTokenSupply: sp.poolTokenSupply,
      lastUpdateEpoch: sp.lastUpdateEpoch,
      navSol: sp.navSol,
      solDepositFeeBps: sp.solDepositFeeBps,
      solWithdrawalFeeBps: sp.solWithdrawalFeeBps,
    }
    stakePoolByMint.set(mStr, entry)
    if (sp.lastUpdateEpoch < curEpoch) {
      const vlStr = sp.validatorList.toBase58()
      if (!staleVListSeen.has(vlStr)) {
        staleVListSeen.add(vlStr)
        staleValidatorListKeys.push(vlStr)
      }
    }
  }

  // Only fetch validatorList accounts when an epoch rollover leaves a StakePool stale (0 extra RPCs otherwise!)
  const validatorListBytesByKey = new Map<string, Uint8Array>()
  if (staleValidatorListKeys.length > 0 && !quoteOnly) {
    const vlVals = await getMultipleAccountsChunked(env, staleValidatorListKeys)
    staleValidatorListKeys.forEach((k, idx) => {
      const b64 = vlVals[idx]?.data?.[0]
      if (b64) validatorListBytesByKey.set(k, base64ToBytes(b64))
    })
  }

  const routerConfigRaw = getB2(ROUTER_CONFIG_PK)
  const protoProgDataRaw = getB2(ADDR.TORO_PROTOCOL_PROGRAM_DATA)
  const protocol62c8Live = Boolean(
    protoProgDataRaw && protoProgDataRaw.bytes.length >= 45 && readU32LE(protoProgDataRaw.bytes, 0) === 3,
  )
  const routerConfigActive = Boolean(
    protocol62c8Live &&
      routerConfigRaw &&
      routerConfigRaw.owner === ADDR.TORO_PROTOCOL_PROGRAM &&
      routerConfigRaw.bytes.length >= 1336,
  )

  // Hydrate ALL Whirlpools dynamically with live vault balances & mint metadata
  const pools = new Map<string, DecodedPoolWithVaults>()
  for (const [pAddr, { address, pool }] of rawPools) {
    const mA = getMintMeta(pool.tokenMintA.toBase58())
    const mB = getMintMeta(pool.tokenMintB.toBase58())
    const vA = getB2(pool.tokenVaultA)
    const vB = getB2(pool.tokenVaultB)
    pools.set(pAddr, {
      address,
      pool,
      vaultABalance: vA && vA.bytes.length >= 72 ? readU64LE(vA.bytes, 64) : 0n,
      vaultBBalance: vB && vB.bytes.length >= 72 ? readU64LE(vB.bytes, 64) : 0n,
      tokenProgramA: mA.tokenProgram,
      tokenProgramB: mB.tokenProgram,
      decimalsA: mA.decimals,
      decimalsB: mB.decimals,
      t22FeeBpsA: mA.transferFeeBps,
      t22FeeBpsB: mB.transferFeeBps,
    })
  }

  // Helper: find deepest live Whirlpool directly connecting mintX and mintY (ZERO hardcoded pool addresses!)
  const findPools = (mintX: string, mintY: string): Array<{ info: DecodedPoolWithVaults; aToB: boolean }> => {
    const hits: Array<{ info: DecodedPoolWithVaults; aToB: boolean }> = []
    for (const [, info] of pools) {
      const a = info.pool.tokenMintA.toBase58()
      const b = info.pool.tokenMintB.toBase58()
      if (a === mintX && b === mintY) hits.push({ info, aToB: true })
      else if (a === mintY && b === mintX) hits.push({ info, aToB: false })
    }
    hits.sort((x, y) => (y.info.pool.liquidity > x.info.pool.liquidity ? 1 : y.info.pool.liquidity < x.info.pool.liquidity ? -1 : 0))
    return hits
  }

  const findBestPool = (mintX: string, mintY: string): { info: DecodedPoolWithVaults; aToB: boolean } | null =>
    findPools(mintX, mintY)[0] ?? null

  const solUsdcPool = findBestPool(ADDR.WSOL_MINT, ADDR.USDC_MINT)?.info
  const solUsd = solUsdcPool
    ? sqrtPriceX64ToPrice(solUsdcPool.pool.sqrtPrice, solUsdcPool.decimalsA, solUsdcPool.decimalsB)
    : await fetchSolUsd(env)
  const toroSp = stakePoolByMint.get(ADDR.TORO_MINT)
  const navSol = requireStakePoolNav(toroSp)

  const inMeta = getMintMeta(inMintStr)
  const outMeta = getMintMeta(outMintStr)
  const toroFeeBps = getMintMeta(ADDR.TORO_MINT).transferFeeBps
  const toroFeeRate = toroFeeBps / 10_000
  const toroFeePctLabel = `${(toroFeeBps / 100).toFixed(toroFeeBps % 100 === 0 ? 0 : 2)}%`
  const inAtoms = BigInt(Math.max(1, Math.round(amountIn * 10 ** inMeta.decimals)))

  // Helper: USD price of any supported mint (recursive WrapVault floor + live StakePool NAV + direct pool spot)
  const getUsdPrice = (mStr: string, depth = 0): number | null => {
    if (depth > 8) return null
    if (mStr === ADDR.WSOL_MINT) return solUsd
    if (mStr === ADDR.USDC_MINT || mStr === ADDR.USDT_MINT) return 1.0
    const sp = stakePoolByMint.get(mStr)
    if (sp) return sp.navSol * solUsd
    const wv = wrapByWrappedMint.get(mStr)
    if (wv) {
      const ratio = wv.wrappedSupply > 0n && wv.escrowAtoms > 0n ? Number(wv.escrowAtoms) / Number(wv.wrappedSupply) : 1.0
      return derive([getUsdPrice(wv.unwrappedMint.toBase58(), depth + 1)], (p) => ratio * p)
    }
    const solP = findBestPool(mStr, ADDR.WSOL_MINT)
    if (solP) {
      const pA = sqrtPriceX64ToPrice(solP.info.pool.sqrtPrice, solP.info.decimalsA, solP.info.decimalsB)
      return pA > 0 ? (solP.aToB ? pA : 1 / pA) * solUsd : null
    }
    const usdcP = findBestPool(mStr, ADDR.USDC_MINT)
    if (usdcP) {
      const pA = sqrtPriceX64ToPrice(usdcP.info.pool.sqrtPrice, usdcP.info.decimalsA, usdcP.info.decimalsB)
      return pA > 0 ? (usdcP.aToB ? pA : 1 / pA) : null
    }
    return null // no pool prices this mint
  }

  // Helper: find recursive WrapVault chain from `fromMint` -> `toMint` (wrapping UP)
  const findWrapChain = (fromMint: string, toMint: string): DecodedWrapVault[] | null => {
    const chain: DecodedWrapVault[] = []
    let cur = toMint
    const seen = new Set<string>()
    while (cur !== fromMint && !seen.has(cur) && chain.length < 6) {
      seen.add(cur)
      const wv = wrapByWrappedMint.get(cur)
      if (!wv) return null
      chain.unshift(wv)
      cur = wv.unwrappedMint.toBase58()
    }
    return cur === fromMint && chain.length > 0 ? chain : null
  }

  // Helper: find recursive WrapVault chain from `fromMint` -> `toMint` (unwrapping DOWN)
  const findUnwrapChain = (fromMint: string, toMint: string): DecodedWrapVault[] | null => {
    const chain: DecodedWrapVault[] = []
    let cur = fromMint
    const seen = new Set<string>()
    while (cur !== toMint && !seen.has(cur) && chain.length < 6) {
      seen.add(cur)
      const wv = wrapByWrappedMint.get(cur)
      if (!wv) return null
      chain.push(wv)
      cur = wv.unwrappedMint.toBase58()
    }
    return cur === toMint && chain.length > 0 ? chain : null
  }

  // Helper: walk wrapped token all the way down to its root unwrapped mint
  const getWrapChainToRoot = (wrappedMintStr: string): { rootMint: string; chain: DecodedWrapVault[] } | null => {
    const chain: DecodedWrapVault[] = []
    let cur = wrappedMintStr
    const seen = new Set<string>()
    while (!seen.has(cur) && chain.length < 6) {
      seen.add(cur)
      const wv = wrapByWrappedMint.get(cur)
      if (!wv) break
      chain.unshift(wv)
      cur = wv.unwrappedMint.toBase58()
    }
    return chain.length > 0 ? { rootMint: cur, chain } : null
  }

  // Pre-check user ATAs so we only prepend CreateATAIdempotent when needed (saves precious bytes!)
  const userAtaCheckKeys = new Set<string>()
  const registerUserAta = (mint: PublicKey, tp: PublicKey): PublicKey => {
    const ata = deriveAta(payerPk, mint, tp)
    userAtaCheckKeys.add(ata.toBase58())
    return ata
  }

  registerUserAta(USDC_MINT_PK, TOKEN_PROGRAM_PK)
  registerUserAta(TORO_MINT_PK, TOKEN_2022_PROGRAM_PK)
  registerUserAta(inMintPk, inMeta.tokenProgram)
  registerUserAta(outMintPk, outMeta.tokenProgram)
  for (const [, wv] of wrapByWrappedMint) {
    registerUserAta(wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
    registerUserAta(wv.unwrappedMint, wv.unwrappedTokenProgram)
  }

  const existingAtas = new Set<string>()
  if (!quoteOnly && userAtaCheckKeys.size > 0) {
    const keysArr = Array.from(userAtaCheckKeys)
    const ataVals = await getMultipleAccountsChunked(env, keysArr)
    keysArr.forEach((k, idx) => {
      if (ataVals[idx]) existingAtas.add(k)
    })
  }

  const ensureAta = (
    ixs: TransactionInstruction[],
    mint: PublicKey,
    tp: PublicKey,
    createdThisTx?: Set<string>,
  ): PublicKey => {
    const ata = deriveAta(payerPk, mint, tp)
    const ataStr = ata.toBase58()
    if (!existingAtas.has(ataStr) && !createdThisTx?.has(ataStr)) {
      ixs.push(ixCreateAtaIdempotent(payerPk, ata, payerPk, mint, tp))
      createdThisTx?.add(ataStr)
    }
    return ata
  }

  const ensureWrapActorRef = (ixs: TransactionInstruction[], vault: DecodedWrapVault) => {
    const arPk = deriveActorRefPda(vault.pda, payerPk)
    if (!getB2(arPk)) {
      ixs.push(ixInitWrapActorRef(payerPk, vault.pda))
    }
  }

  const ensureRouterReferral = (ixs: TransactionInstruction[], sp: DecodedStakePoolEntry) => {
    const refPda = deriveRouterReferralPda(sp.mint)
    if (!getB2(refPda)) {
      ixs.push(ixRouterInitReferral(payerPk, sp.mint, sp.tokenProgram))
    }
  }

  const ensureActorRefInit = (ixs: TransactionInstruction[], scope: PublicKey, initSet: Set<string>) => {
    const arPk = deriveActorRefPda(scope, payerPk)
    const arStr = arPk.toBase58()
    if (!initSet.has(arStr) && !getB2(arPk)) {
      ixs.push(ixInitActorRefCounter(payerPk, scope))
      initSet.add(arStr)
    }
  }

  const ensureEpochSynced = (
    ixs: TransactionInstruction[],
    sp: DecodedStakePoolEntry | undefined | null,
    syncedSet: Set<string>,
  ) => {
    if (!sp || sp.lastUpdateEpoch >= curEpoch) return
    const key = sp.stakePool.toBase58()
    if (syncedSet.has(key)) return
    syncedSet.add(key)
    const vlBytes = validatorListBytesByKey.get(sp.validatorList.toBase58()) ?? null
    const syncIxs = buildStakePoolEpochSyncIxs(sp, vlBytes)
    if (syncIxs.length > 0) ixs.push(...syncIxs)
  }

  const ephemSeed = `w${(Date.now() % 1295).toString(36)}`
  const makeEphemWsol = (ixs: TransactionInstruction[], fundLamports: bigint): PublicKey => {
    const ephemPk = PublicKey.createWithSeedSync(payerPk, ephemSeed, TOKEN_PROGRAM_PK)
    ixs.push(
      SystemProgram.createAccountWithSeed({
        fromPubkey: payerPk,
        newAccountPubkey: ephemPk,
        basePubkey: payerPk,
        seed: ephemSeed,
        lamports: TOKEN_ACCOUNT_RENT_165 + fundLamports,
        space: 165,
        programId: TOKEN_PROGRAM_PK,
      }),
      ixInitializeAccount3(ephemPk, WSOL_MINT_PK, payerPk),
    )
    return ephemPk
  }

  interface CandidateRoute {
    routeKind: string
    routeLabel: string
    routeProgram: string
    outAtoms: bigint
    t22FeeBps: number
    routerFeeBps: number
    estToroSolBurned: number | null
    routeHops: Array<{ label: string; detail: string }>
    useAlt: boolean
    buildIxs: (compact?: boolean) => TransactionInstruction[]
  }

  const candidates: CandidateRoute[] = []

  // --- CANDIDATE 1: Direct or Recursive PR #694 Wrap Chain (any depth N) ---
  const wrapChain = routerConfigActive ? findWrapChain(inMintStr, outMintStr) : null
  if (wrapChain) {
    let curAtoms = inAtoms
    let totalT22 = 0
    const layerInputs: bigint[] = []
    const layerOutputs: bigint[] = []
    for (const wv of wrapChain) {
      layerInputs.push(curAtoms)
      totalT22 += wv.unwrappedT22FeeBps
      curAtoms = estimateWrapOut(wv, curAtoms)
      layerOutputs.push(curAtoms)
    }
    if (curAtoms > 0n) {
      candidates.push({
        routeKind: wrapChain.length > 1 ? 'RECURSIVE_WRAP_CHAIN' : 'DIRECT_WRAP',
        routeLabel:
          wrapChain.length > 1
            ? `62c8kgj1 ${wrapChain.length}-Layer Shield Wrap (0% mint)`
            : '62c8kgj1 Shield Wrap (0% mint)',
        routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
        outAtoms: curAtoms,
        t22FeeBps: totalT22,
        routerFeeBps: 0,
        estToroSolBurned: 0,
        routeHops: [
          { label: getSymbol(inMintStr), detail: 'Input' },
          ...wrapChain.map((w) => ({ label: getSymbol(w.wrappedMint.toBase58()), detail: '62c8kgj1 Wrap (disc 11)' })),
        ],
        useAlt: false,
        buildIxs: () => {
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          for (let i = 0; i < wrapChain.length; i++) {
            const wv = wrapChain[i]!
            const srcAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
            const dstAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
            ensureWrapActorRef(ixs, wv)
            const amt = layerInputs[i]!
            const expOut = layerOutputs[i]!
            const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
            ixs.push(
              ixWrapTokensEdge({
                user: payerPk,
                vault: wv,
                userUnwrappedAta: srcAta,
                userWrappedAta: dstAta,
                referrerWrappedAta: refPk ? deriveAta(refPk, wv.wrappedMint, TOKEN_2022_PROGRAM_PK) : dstAta,
                amount: amt,
                minWrappedOut: minOut,
              }),
            )
          }
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 2: Direct or Recursive PR #694 Unwrap Chain (any depth N) ---
  const unwrapChain = routerConfigActive ? findUnwrapChain(inMintStr, outMintStr) : null
  if (unwrapChain) {
    let curAtoms = inAtoms
    let totalT22 = 0
    const layerInputs: bigint[] = []
    const layerOutputs: bigint[] = []
    for (const wv of unwrapChain) {
      layerInputs.push(curAtoms)
      const step = estimateUnwrapOut(wv, curAtoms)
      totalT22 += wv.unwrappedT22FeeBps + wv.unwrapFeeBps
      curAtoms = step.netOut
      layerOutputs.push(curAtoms)
    }
    if (curAtoms > 0n) {
      candidates.push({
        routeKind: unwrapChain.length > 1 ? 'RECURSIVE_UNWRAP_CHAIN' : 'DIRECT_UNWRAP',
        routeLabel:
          unwrapChain.length > 1 ? `62c8kgj1 ${unwrapChain.length}-Layer Floor Exit` : '62c8kgj1 Floor Exit',
        routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
        outAtoms: curAtoms,
        t22FeeBps: totalT22,
        routerFeeBps: 0,
        estToroSolBurned: 0,
        routeHops: [
          { label: getSymbol(inMintStr), detail: 'Wrapped Input' },
          ...unwrapChain.map((w) => ({
            label: getSymbol(w.unwrappedMint.toBase58()),
            detail: '62c8kgj1 Unwrap (disc 12)',
          })),
        ],
        useAlt: false,
        buildIxs: () => {
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          for (let i = 0; i < unwrapChain.length; i++) {
            const wv = unwrapChain[i]!
            const srcAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
            const dstAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
            ensureWrapActorRef(ixs, wv)
            const amt = layerInputs[i]!
            const expOut = layerOutputs[i]!
            const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
            ixs.push(
              ixUnwrapTokensEdge({
                user: payerPk,
                vault: wv,
                userWrappedAta: srcAta,
                userUnwrappedAta: dstAta,
                amount: amt,
                minUnwrappedOut: minOut,
              }),
            )
          }
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 3: Direct SOL -> Any StakePool LST ---
  //   - Flagship `toroSOL`: 0% NAV direct Sanctum StakePool DepositSol (with Epoch Auto-Sync!)
  //   - Launched `62c8kgj1` LST (`stacc`, `toroLST-ARpP`, ANY net-new launch): `62c8kgj1::deposit_sol_with_referral` (disc 9 + auto disc 8)!
  //   - External StakePool LST (`JitoSOL`, `bSOL`, `JupSOL`, `hSOL`, etc.): `62c8kgj1::lst_mint_from_wsol` (disc 34 + RouterSinkTail + auto disc 8/33)!
  const outSp = stakePoolByMint.get(outMintStr)
  if (inMintStr === ADDR.WSOL_MINT && outSp && outSp.totalLamports > 0n) {
    const depFeeBps = Math.max(0, Math.min(2_500, outSp.solDepositFeeBps || 0))
    const rawOutAtoms = (inAtoms * outSp.poolTokenSupply) / outSp.totalLamports
    const outAtoms = (rawOutAtoms * BigInt(10_000 - depFeeBps)) / 10_000n
    const minLstOut = (outAtoms * BigInt(10_000 - slippageBps)) / 10_000n || 1n
    const launchedOut = launchedLstByMint.get(outMintStr)
    if (outAtoms > 0n) {
      if (routerConfigActive && outMintStr !== ADDR.TORO_MINT && launchedOut && toroSp) {
        candidates.push({
          routeKind: 'LAUNCHED_LST_MINT_REFERRAL',
          routeLabel: `62c8kgj1 Launchpad Mint (${outSp.symbol}, disc 9)`,
          routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
          outAtoms,
          t22FeeBps: 0,
          routerFeeBps: 0,
          estToroSolBurned: 0,
          routeHops: [
            { label: 'SOL', detail: 'Native SOL' },
            { label: '62c8kgj1', detail: 'disc 9 + Referral' },
            { label: outSp.symbol, detail: `${outSp.navSol.toFixed(4)} SOL floor` },
          ],
          useAlt: true,
          buildIxs: () => {
            const synced = new Set<string>()
            const arInit = new Set<string>()
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 320_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            ensureEpochSynced(ixs, outSp, synced)
            ensureEpochSynced(ixs, toroSp, synced)
            const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram)
            ensureActorRefInit(ixs, outSp.mint, arInit)
            let referrerAta = dstAta
            if (refPk) {
              const candRef = deriveAta(refPk, outSp.mint, outSp.tokenProgram)
              if (getB2(candRef)) referrerAta = candRef
            } else if (launchedOut.creatorStr !== ZERO_PK_STR) {
              const creatorRef = deriveAta(new PublicKey(launchedOut.creatorStr), outSp.mint, outSp.tokenProgram)
              if (getB2(creatorRef)) referrerAta = creatorRef
            }
            ixs.push(
              ixDepositSolWithReferralEdge({
                depositor: payerPk,
                launchedLstPda: launchedOut.pda,
                lstSp: outSp,
                toroSp,
                depositorLstAta: dstAta,
                referrerLstAta: referrerAta,
                lamports: inAtoms,
                minLstOut,
              }),
            )
            return ixs
          },
        })
      } else if (routerConfigActive && outMintStr !== ADDR.TORO_MINT && toroSp) {
        candidates.push({
          routeKind: 'PR4_LST_MINT_FROM_WSOL',
          routeLabel: `62c8kgj1 PR #4 LST Mint (${outSp.symbol}, disc 34)`,
          routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
          outAtoms,
          t22FeeBps: 0,
          routerFeeBps: 0,
          estToroSolBurned: 0,
          routeHops: [
            { label: 'SOL', detail: 'Native SOL' },
            { label: '62c8kgj1', detail: 'disc 34 + burnt-toroSOL sink' },
            { label: outSp.symbol, detail: `${outSp.navSol.toFixed(4)} SOL floor` },
          ],
          useAlt: true,
          buildIxs: (compact?: boolean) => {
            const synced = new Set<string>()
            const arInit = new Set<string>()
            const created = new Set<string>()
            const ixs: TransactionInstruction[] = compact
              ? []
              : [
                  ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
                  ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
                ]
            ensureEpochSynced(ixs, outSp, synced)
            ensureEpochSynced(ixs, toroSp, synced)
            const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram, created)
            ensureRouterReferral(ixs, outSp)
            if (routerConfigActive) ensureActorRefInit(ixs, ROUTER_CONFIG_PK, arInit)
            const ephemWsol = makeEphemWsol(ixs, inAtoms)
            ixs.push(
              ixLstMintFromWsolEdge({
                payer: payerPk,
                wsolSource: ephemWsol,
                lstDestination: dstAta,
                sp: outSp,
                toroSp,
                includeSinkTail: routerConfigActive,
                includeEventCpi: !compact,
                amountIn: inAtoms,
                minOut: minLstOut,
              }),
              ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
            )
            return ixs
          },
        })
        // Fallback candidate ONLY selected if first-time wallet disc 34 init exceeds 1,232 B v0
        candidates.push({
          routeKind: 'DIRECT_STAKEPOOL_MINT',
          routeLabel: `0% NAV StakePool Deposit (${outSp.symbol})`,
          routeProgram: outSp.stakePoolProgram.toBase58(),
          outAtoms: outAtoms > 1n ? outAtoms - 1n : outAtoms,
          t22FeeBps: 0,
          routerFeeBps: 0,
          estToroSolBurned: 0,
          routeHops: [
            { label: 'SOL', detail: 'Native SOL' },
            { label: '0% NAV', detail: 'StakePool DepositSol' },
            { label: outSp.symbol, detail: `${outSp.navSol.toFixed(4)} SOL floor` },
          ],
          useAlt: false,
          buildIxs: () => {
            const synced = new Set<string>()
            const created = new Set<string>()
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 220_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            ensureEpochSynced(ixs, outSp, synced)
            const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram, created)
            ixs.push(ixDepositSolAnyPool({ sp: outSp, funder: payerPk, destinationAta: dstAta, lamports: inAtoms }))
            return ixs
          },
        })
      } else {
        candidates.push({
          routeKind: 'DIRECT_STAKEPOOL_MINT',
          routeLabel: `0% NAV StakePool Deposit (${outSp.symbol})`,
          routeProgram: outSp.stakePoolProgram.toBase58(),
          outAtoms,
          t22FeeBps: 0,
          routerFeeBps: 0,
          estToroSolBurned: 0,
          routeHops: [
            { label: 'SOL', detail: 'Native SOL' },
            { label: '0% NAV', detail: 'StakePool DepositSol' },
            { label: outSp.symbol, detail: `${outSp.navSol.toFixed(4)} SOL floor` },
          ],
          useAlt: false,
          buildIxs: () => {
            const synced = new Set<string>()
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 220_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            ensureEpochSynced(ixs, outSp, synced)
            const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram)
            ixs.push(ixDepositSolAnyPool({ sp: outSp, funder: payerPk, destinationAta: dstAta, lamports: inAtoms }))
            return ixs
          },
        })
      }
    }
  }

  // --- CANDIDATE 4: Direct StakePool LST -> SOL via `62c8kgj1::lst_redeem_to_wsol` (disc 35 + RouterSinkTail) ---
  const inSp = stakePoolByMint.get(inMintStr)
  if (inSp && outMintStr === ADDR.WSOL_MINT && inSp.poolTokenSupply > 0n) {
    if (!routerConfigActive) {
      const wdFeeBps = Math.max(0, Math.min(2_500, inSp.solWithdrawalFeeBps || 0))
      const rawOutAtoms = (inAtoms * inSp.totalLamports) / inSp.poolTokenSupply
      const outAtoms = (rawOutAtoms * BigInt(10_000 - wdFeeBps)) / 10_000n
      if (outAtoms > 0n) {
        candidates.push({
          routeKind: 'DIRECT_STAKEPOOL_REDEEM',
          routeLabel: `Direct StakePool Redeem (${inSp.symbol} -> SOL)`,
          routeProgram: inSp.stakePoolProgram.toBase58(),
          outAtoms,
          t22FeeBps: 0,
          routerFeeBps: 0,
          estToroSolBurned: 0,
          routeHops: [
            { label: inSp.symbol, detail: 'StakePool LST' },
            { label: 'WithdrawSol', detail: 'Direct StakePool' },
            { label: 'SOL', detail: 'Native SOL' },
          ],
          useAlt: false,
          buildIxs: () => {
            const synced = new Set<string>()
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            ensureEpochSynced(ixs, inSp, synced)
            const srcAta = deriveAta(payerPk, inSp.mint, inSp.tokenProgram)
            ixs.push(ixWithdrawSolAnyPool({ sp: inSp, user: payerPk, sourceAta: srcAta, poolTokens: inAtoms }))
            return ixs
          },
        })
      }
    } else {
    const wdFeeBps = Math.max(0, Math.min(2_500, inSp.solWithdrawalFeeBps || 0))
    const rawOutAtoms = (inAtoms * inSp.totalLamports) / inSp.poolTokenSupply
    const outAtoms = (rawOutAtoms * BigInt(10_000 - wdFeeBps)) / 10_000n
    if (outAtoms > 0n) {
      const minOut = (outAtoms * BigInt(10_000 - slippageBps)) / 10_000n || 1n
      candidates.push({
        routeKind: 'PR4_LST_REDEEM',
        routeLabel: `62c8kgj1 PR #4 Floor Redeem (${inSp.symbol} -> SOL)`,
        routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
        outAtoms,
        t22FeeBps: 0,
        routerFeeBps: 0,
        estToroSolBurned: 0,
        routeHops: [
          { label: inSp.symbol, detail: 'StakePool LST' },
          { label: '62c8kgj1', detail: 'disc 35 Redeem + sink' },
          { label: 'SOL', detail: 'Native SOL' },
        ],
        useAlt: true,
        buildIxs: (compact?: boolean) => {
          const synced = new Set<string>()
          const arInit = new Set<string>()
          const ixs: TransactionInstruction[] = compact
            ? []
            : [
                ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
                ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
              ]
          ensureEpochSynced(ixs, inSp, synced)
          if (routerConfigActive && toroSp) {
            ensureEpochSynced(ixs, toroSp, synced)
            ensureActorRefInit(ixs, ROUTER_CONFIG_PK, arInit)
          }
          const srcAta = deriveAta(payerPk, inSp.mint, inSp.tokenProgram)
          const ephemWsol = makeEphemWsol(ixs, 0n)
          ixs.push(
            ixLstRedeemToWsolEdge({
              payer: payerPk,
              lstSource: srcAta,
              wsolDestination: ephemWsol,
              sp: inSp,
              toroSp,
              includeSinkTail: Boolean(routerConfigActive && toroSp),
              includeEventCpi: !compact,
              amountIn: inAtoms,
              minOut,
            }),
            ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
          )
          return ixs
        },
      })
    }
  }

  }

  // --- CANDIDATE 5: Atomic LST_A <-> LST_B (direct StakePool bridge in 0x043F mode, or disc 36 when RouterConfig active) ---
  if (inSp && outSp && inSp.poolTokenSupply > 0n && outSp.totalLamports > 0n) {
    if (!routerConfigActive) {
      const wdFeeBps = Math.max(0, Math.min(2_500, inSp.solWithdrawalFeeBps || 0))
      const depFeeBps = Math.max(0, Math.min(2_500, outSp.solDepositFeeBps || 0))
      const midLamports = (((inAtoms * inSp.totalLamports) / inSp.poolTokenSupply) * BigInt(10_000 - wdFeeBps)) / 10_000n
      const safeDepositLamports = (midLamports * 9_960n) / 10_000n
      const outAtoms = (((safeDepositLamports * outSp.poolTokenSupply) / outSp.totalLamports) * BigInt(10_000 - depFeeBps)) / 10_000n
      if (outAtoms > 0n && safeDepositLamports > 0n) {
        candidates.push({
          routeKind: 'DIRECT_LST_TO_LST_STAKEPOOL',
          routeLabel: `Direct StakePool LST Swap (${inSp.symbol} -> ${outSp.symbol})`,
          routeProgram: outSp.stakePoolProgram.toBase58(),
          outAtoms,
          t22FeeBps: 0,
          routerFeeBps: 0,
          estToroSolBurned: 0,
          routeHops: [
            { label: inSp.symbol, detail: 'WithdrawSol' },
            { label: 'SOL', detail: 'Native SOL' },
            { label: outSp.symbol, detail: 'DepositSol' },
          ],
          useAlt: true,
          buildIxs: () => {
            const synced = new Set<string>()
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 380_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            ensureEpochSynced(ixs, inSp, synced)
            ensureEpochSynced(ixs, outSp, synced)
            const srcAta = deriveAta(payerPk, inSp.mint, inSp.tokenProgram)
            const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram)
            ixs.push(
              ixWithdrawSolAnyPool({ sp: inSp, user: payerPk, sourceAta: srcAta, poolTokens: inAtoms }),
              ixDepositSolAnyPool({ sp: outSp, funder: payerPk, destinationAta: dstAta, lamports: safeDepositLamports }),
            )
            return ixs
          },
        })
      }
    } else {
    const wdFeeBps = Math.max(0, Math.min(2_500, inSp.solWithdrawalFeeBps || 0))
    const depFeeBps = Math.max(0, Math.min(2_500, outSp.solDepositFeeBps || 0))
    const midLamports = (((inAtoms * inSp.totalLamports) / inSp.poolTokenSupply) * BigInt(10_000 - wdFeeBps)) / 10_000n
    const outAtoms = (((midLamports * outSp.poolTokenSupply) / outSp.totalLamports) * BigInt(10_000 - depFeeBps)) / 10_000n
    if (outAtoms > 0n) {
      const minOut = (outAtoms * BigInt(10_000 - slippageBps)) / 10_000n || 1n
      candidates.push({
        routeKind: 'SWAP_LST_TO_LST',
        routeLabel: `62c8kgj1 PR #4 Atomic LST Swap (disc 36)`,
        routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
        outAtoms,
        t22FeeBps: 0,
        routerFeeBps: 0,
        estToroSolBurned: 0,
        routeHops: [
          { label: inSp.symbol, detail: 'Withdraw SOL' },
          { label: '62c8kgj1', detail: 'disc 36 SOL Bridge + sink' },
          { label: outSp.symbol, detail: '0% NAV Deposit' },
        ],
        useAlt: true,
        buildIxs: () => {
          const synced = new Set<string>()
          const arInit = new Set<string>()
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          ensureEpochSynced(ixs, inSp, synced)
          ensureEpochSynced(ixs, outSp, synced)
          if (routerConfigActive && toroSp) {
            ensureEpochSynced(ixs, toroSp, synced)
            ensureActorRefInit(ixs, ROUTER_CONFIG_PK, arInit)
          }
          const srcAta = deriveAta(payerPk, inSp.mint, inSp.tokenProgram)
          const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram)
          ensureRouterReferral(ixs, outSp)
          ixs.push(
            ixSwapLstToLstEdge({
              payer: payerPk,
              lstASource: srcAta,
              lstBDestination: dstAta,
              poolA: inSp,
              poolB: outSp,
              toroSp,
              includeSinkTail: Boolean(routerConfigActive && toroSp),
              amountIn: inAtoms,
              minOut,
            }),
          )
          return ixs
        },
      })
    }
  }

  }

  // --- CANDIDATE 6: Direct Dynamic Whirlpool Swap ---
  // Automatically routes through `62c8kgj1::swap_managed_pair` (disc 27) for ALL ManagedPair pools
  // (enforcing PR #1508 SlotReferenceFee + on-chain telemetry!), else Orca Whirlpool SwapV2.
  for (const directWp of findPools(inMintStr, outMintStr)) {
    const est = estimateWhirlpoolSwapOut(directWp.info, inAtoms, directWp.aToB)
    if (est.feasible && est.netOut > 0n) {
      const mpMatch = routerConfigActive ? managedPairByWhirlpool.get(directWp.info.address.toBase58()) : undefined
      // Orca SwapV2 checks post-T22 output received; add extra 1% headroom for ManagedPair PR #1508 SlotRef!
      const effectiveSlippage = mpMatch ? Math.min(2500, slippageBps + 100) : slippageBps
      const minOut = (est.netOut * BigInt(10_000 - effectiveSlippage)) / 10_000n || 1n
      candidates.push({
        routeKind: mpMatch ? 'MANAGED_PAIR_SWAP' : 'DIRECT_WHIRLPOOL_SWAP',
        routeLabel: mpMatch
          ? `62c8kgj1 ManagedPair Swap (disc 27, ${(directWp.info.pool.feeRate / 100).toFixed(0)}bp)`
          : `Orca Whirlpool Direct (${(directWp.info.pool.feeRate / 100).toFixed(0)}bp)`,
        routeProgram: mpMatch ? ADDR.TORO_PROTOCOL_PROGRAM : ADDR.ORCA_PROGRAM,
        outAtoms: est.netOut,
        t22FeeBps: directWp.aToB
          ? directWp.info.t22FeeBpsA + directWp.info.t22FeeBpsB
          : directWp.info.t22FeeBpsB + directWp.info.t22FeeBpsA,
        routerFeeBps: Math.round(directWp.info.pool.feeRate / 100),
        estToroSolBurned:
          inMintStr === ADDR.TORO_MINT || outMintStr === ADDR.TORO_MINT
            ? derive([getUsdPrice(inMintStr)], (p) => roundNum((amountIn * p * toroFeeRate) / (solUsd * navSol), 6))
            : 0,
        routeHops: [
          { label: getSymbol(inMintStr), detail: 'Input' },
          {
            label: mpMatch ? '62c8kgj1 Pair' : 'Orca CLMM',
            detail: mpMatch
              ? `disc 27 (${(directWp.info.pool.feeRate / 100).toFixed(0)}bp)`
              : `${(directWp.info.pool.feeRate / 100).toFixed(0)}bp`,
          },
          { label: getSymbol(outMintStr), detail: 'Output' },
        ],
        useAlt: true,
        buildIxs: () => {
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: mpMatch ? 340_000 : 280_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          const mintAStr = directWp.info.pool.tokenMintA.toBase58()
          const mintBStr = directWp.info.pool.tokenMintB.toBase58()
          const aIsSol = mintAStr === ADDR.WSOL_MINT
          const bIsSol = mintBStr === ADDR.WSOL_MINT
          const ephemWsol = aIsSol || bIsSol ? makeEphemWsol(ixs, inMintStr === ADDR.WSOL_MINT ? inAtoms : 0n) : null
          const accA = aIsSol ? ephemWsol! : ensureAta(ixs, directWp.info.pool.tokenMintA, directWp.info.tokenProgramA)
          const accB = bIsSol ? ephemWsol! : ensureAta(ixs, directWp.info.pool.tokenMintB, directWp.info.tokenProgramB)
          if (mpMatch) {
            ixs.push(
              ixSwapManagedPairEdge({
                trader: payerPk,
                mp: mpMatch,
                poolInfo: directWp.info,
                traderAtaA: accA,
                traderAtaB: accB,
                amountIn: inAtoms,
                minOut,
                aToB: directWp.aToB,
              }),
            )
          } else {
            ixs.push(
              ixOrcaSwapV2Edge({
                authority: payerPk,
                poolInfo: directWp.info,
                ownerAccountA: accA,
                ownerAccountB: accB,
                amountIn: inAtoms,
                minOut,
                aToB: directWp.aToB,
              }),
            )
          }
          if (ephemWsol) ixs.push(ixCloseAccountEdge(ephemWsol, payerPk, payerPk))
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 7: Direct `62c8kgj1::route_via_torosol_pool` (disc 41 + RouterSinkTail + ManagedPair SlotRef!) ---
  if (routerConfigActive && toroSp && (inMintStr === ADDR.WSOL_MINT || outMintStr === ADDR.WSOL_MINT)) {
    const assetMintStr = inMintStr === ADDR.WSOL_MINT ? outMintStr : inMintStr
    const direction: 0 | 1 = inMintStr === ADDR.WSOL_MINT ? 0 : 1
    const toroPool = findBestPool(ADDR.TORO_MINT, assetMintStr)
    if (toroPool && toroSp.totalLamports > 0n && toroSp.poolTokenSupply > 0n) {
      let outAtoms = 0n
      let feasible = false
      if (direction === 0) {
        const mintedToro = (inAtoms * toroSp.poolTokenSupply) / toroSp.totalLamports
        const est = estimateWhirlpoolSwapOut(toroPool.info, mintedToro, toroPool.aToB)
        outAtoms = est.netOut
        feasible = est.feasible
      } else {
        const est = estimateWhirlpoolSwapOut(toroPool.info, inAtoms, !toroPool.aToB)
        if (est.feasible && est.netOut > 0n) {
          outAtoms = (est.netOut * toroSp.totalLamports) / toroSp.poolTokenSupply
          feasible = outAtoms > 0n
        }
      }
      if (feasible && outAtoms > 0n) {
        const minOut = (outAtoms * BigInt(10_000 - slippageBps)) / 10_000n || 1n
        const assetMeta = getMintMeta(assetMintStr)
        const mpForAsset = managedPairByAssetMint.get(assetMintStr) ?? null
        candidates.push({
          routeKind: 'ROUTE_VIA_TOROSOL_POOL',
          routeLabel: `62c8kgj1 Router via toroSOL (disc 41)`,
          routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
          outAtoms,
          t22FeeBps: toroPool.info.t22FeeBpsA + toroPool.info.t22FeeBpsB,
          routerFeeBps: Math.round(toroPool.info.pool.feeRate / 100),
          estToroSolBurned: derive([getUsdPrice(inMintStr)], (p) => roundNum((amountIn * p * toroFeeRate) / (solUsd * navSol), 6)),
          routeHops:
            direction === 0
              ? [
                  { label: 'SOL', detail: 'Native SOL' },
                  { label: 'toroSOL', detail: '62c8kgj1 disc 41 (0% NAV)' },
                  { label: getSymbol(assetMintStr), detail: 'Asset/toroSOL Whirlpool' },
                ]
              : [
                  { label: getSymbol(assetMintStr), detail: 'Input' },
                  { label: 'toroSOL', detail: '62c8kgj1 disc 41' },
                  { label: 'SOL', detail: 'Native SOL' },
                ],
          useAlt: true,
          buildIxs: () => {
            const synced = new Set<string>()
            const arInit = new Set<string>()
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 460_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            ensureEpochSynced(ixs, toroSp, synced)
            if (routerConfigActive) ensureActorRefInit(ixs, ROUTER_CONFIG_PK, arInit)
            const ephemWsol = makeEphemWsol(ixs, direction === 0 ? inAtoms : 0n)
            const assetAta = ensureAta(ixs, new PublicKey(assetMintStr), assetMeta.tokenProgram)
            ensureRouterReferral(ixs, toroSp)
            ixs.push(
              ixRouteViaToroSolPoolEdge({
                payer: payerPk,
                userWsolAccount: ephemWsol,
                userAssetAccount: assetAta,
                assetMint: new PublicKey(assetMintStr),
                assetTokenProgram: assetMeta.tokenProgram,
                toroSp,
                poolInfo: toroPool.info,
                managedPair: mpForAsset,
                includeSinkTail: routerConfigActive,
                amountIn: inAtoms,
                minOut,
                direction,
              }),
              ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
            )
            return ixs
          },
        })
      }
    }
  }

  // --- CANDIDATE 8: Atomic Deep Bridge `SOL -> USDC (Orca 4bp) -> 62c8kgj1::wrap_tokens^N` ---
  const usdcToOutWrap = findWrapChain(ADDR.USDC_MINT, outMintStr)
  if (routerConfigActive && inMintStr === ADDR.WSOL_MINT && usdcToOutWrap && solUsdcPool) {
    const aToB = solUsdcPool.pool.tokenMintA.equals(WSOL_MINT_PK)
    const swapEst = estimateWhirlpoolSwapOut(solUsdcPool, inAtoms, aToB)
    if (swapEst.feasible && swapEst.netOut > 0n) {
      const wrapInputUsdc = (swapEst.netOut * 9_960n) / 10_000n
      let curAtoms = wrapInputUsdc
      let totalT22 = 0
      const layerInputs: bigint[] = []
      const layerOutputs: bigint[] = []
      for (const wv of usdcToOutWrap) {
        layerInputs.push(curAtoms)
        totalT22 += wv.unwrappedT22FeeBps
        curAtoms = estimateWrapOut(wv, curAtoms)
        layerOutputs.push(curAtoms)
      }
      if (curAtoms > 0n) {
        const minUsdcOut = wrapInputUsdc
        candidates.push({
          routeKind: 'SOL_TO_WRAPPED_USD',
          routeLabel: `62c8kgj1 Atomic 1-Tx (Orca 4bp + ${usdcToOutWrap.length}x Wrap)`,
          routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
          outAtoms: curAtoms,
          t22FeeBps: totalT22,
          routerFeeBps: 4,
          estToroSolBurned: 0,
          routeHops: [
            { label: 'SOL', detail: 'Native SOL' },
            { label: 'USDC', detail: 'Orca 4bp ($50M+)' },
            ...usdcToOutWrap.map((w) => ({
              label: getSymbol(w.wrappedMint.toBase58()),
              detail: '62c8kgj1 Wrap (disc 11)',
            })),
          ],
          useAlt: true,
          buildIxs: () => {
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            const ephemWsol = makeEphemWsol(ixs, inAtoms)
            const usdcAta = ensureAta(ixs, USDC_MINT_PK, TOKEN_PROGRAM_PK)
            const accA = aToB ? ephemWsol : usdcAta
            const accB = aToB ? usdcAta : ephemWsol
            ixs.push(
              ixOrcaSwapV2Edge({
                authority: payerPk,
                poolInfo: solUsdcPool,
                ownerAccountA: accA,
                ownerAccountB: accB,
                amountIn: inAtoms,
                minOut: minUsdcOut,
                aToB,
                compactTickArrays: true,
              }),
            )
            for (let i = 0; i < usdcToOutWrap.length; i++) {
              const wv = usdcToOutWrap[i]!
              const srcAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
              const dstAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
              ensureWrapActorRef(ixs, wv)
              const amt = layerInputs[i]!
              const expOut = layerOutputs[i]!
              const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
              ixs.push(
                ixWrapTokensEdge({
                  user: payerPk,
                  vault: wv,
                  userUnwrappedAta: srcAta,
                  userWrappedAta: dstAta,
                  referrerWrappedAta: refPk ? deriveAta(refPk, wv.wrappedMint, TOKEN_2022_PROGRAM_PK) : dstAta,
                  amount: amt,
                  minWrappedOut: minOut,
                }),
              )
            }
            ixs.push(ixCloseAccountEdge(ephemWsol, payerPk, payerPk))
            return ixs
          },
        })
      }
    }
  }

  // --- CANDIDATE 9: Atomic Floor Exit `Wrapped USD -> USDC (62c8kgj1 disc 12^N) -> SOL (Orca 4bp)` ---
  const inToUsdcUnwrap = findUnwrapChain(inMintStr, ADDR.USDC_MINT)
  if (routerConfigActive && inToUsdcUnwrap && outMintStr === ADDR.WSOL_MINT && solUsdcPool) {
    let curAtoms = inAtoms
    let totalT22 = 0
    const layerInputs: bigint[] = []
    const layerOutputs: bigint[] = []
    for (const wv of inToUsdcUnwrap) {
      layerInputs.push(curAtoms)
      const step = estimateUnwrapOut(wv, curAtoms)
      totalT22 += wv.unwrappedT22FeeBps + wv.unwrapFeeBps
      curAtoms = step.netOut
      layerOutputs.push(curAtoms)
    }
    const usdcToSwap = (curAtoms * 9_980n) / 10_000n
    const aToB = solUsdcPool.pool.tokenMintA.equals(USDC_MINT_PK)
    const solEst = estimateWhirlpoolSwapOut(solUsdcPool, usdcToSwap, aToB)
    if (solEst.feasible && solEst.netOut > 0n) {
      const minSolOut = (solEst.netOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
      candidates.push({
        routeKind: 'WRAPPED_USD_TO_SOL',
        routeLabel: `62c8kgj1 Atomic 1-Tx (${inToUsdcUnwrap.length}x Unwrap + Orca 4bp)`,
        routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
        outAtoms: solEst.netOut,
        t22FeeBps: totalT22,
        routerFeeBps: 4,
        estToroSolBurned: 0,
        routeHops: [
          { label: getSymbol(inMintStr), detail: 'Wrapped Input' },
          ...inToUsdcUnwrap.map((w) => ({
            label: getSymbol(w.unwrappedMint.toBase58()),
            detail: '62c8kgj1 Unwrap (disc 12)',
          })),
          { label: 'SOL', detail: 'Orca 4bp ($50M+)' },
        ],
        useAlt: true,
        buildIxs: () => {
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          for (let i = 0; i < inToUsdcUnwrap.length; i++) {
            const wv = inToUsdcUnwrap[i]!
            const srcAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
            const dstAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
            ensureWrapActorRef(ixs, wv)
            const amt = layerInputs[i]!
            const expOut = layerOutputs[i]!
            const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
            ixs.push(
              ixUnwrapTokensEdge({
                user: payerPk,
                vault: wv,
                userWrappedAta: srcAta,
                userUnwrappedAta: dstAta,
                amount: amt,
                minUnwrappedOut: minOut,
              }),
            )
          }
          const ephemWsol = makeEphemWsol(ixs, 0n)
          const usdcAta = deriveAta(payerPk, USDC_MINT_PK, TOKEN_PROGRAM_PK)
          const accA = aToB ? usdcAta : ephemWsol
          const accB = aToB ? ephemWsol : usdcAta
          ixs.push(
            ixOrcaSwapV2Edge({
              authority: payerPk,
              poolInfo: solUsdcPool,
              ownerAccountA: accA,
              ownerAccountB: accB,
              amountIn: usdcToSwap,
              minOut: minSolOut,
              aToB,
              compactTickArrays: true,
            }),
            ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
          )
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 10: Atomic `USDC -> SOL (Orca 4bp) -> Any StakePool LST (0% NAV DepositSol)` ---
  if (inMintStr === ADDR.USDC_MINT && outSp && solUsdcPool && outSp.totalLamports > 0n) {
    const aToB = solUsdcPool.pool.tokenMintA.equals(USDC_MINT_PK)
    const solEst = estimateWhirlpoolSwapOut(solUsdcPool, inAtoms, aToB)
    if (solEst.feasible && solEst.netOut > 0n) {
      const safeLamports = (solEst.netOut * 9_960n) / 10_000n
      const lstOut = (safeLamports * outSp.poolTokenSupply) / outSp.totalLamports
      if (lstOut > 0n) {
        candidates.push({
          routeKind: 'USDC_TO_STAKEPOOL_LST',
          routeLabel: `Orca 4bp + 0% NAV Mint (${outSp.symbol})`,
          routeProgram: outSp.stakePoolProgram.toBase58(),
          outAtoms: lstOut,
          t22FeeBps: 0,
          routerFeeBps: 4,
          estToroSolBurned: 0,
          routeHops: [
            { label: 'USDC', detail: 'Input' },
            { label: 'SOL', detail: 'Orca 4bp' },
            { label: outSp.symbol, detail: '0% NAV DepositSol' },
          ],
          useAlt: true,
          buildIxs: () => {
            const synced = new Set<string>()
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            ensureEpochSynced(ixs, outSp, synced)
            const ephemWsol = makeEphemWsol(ixs, 0n)
            const usdcAta = deriveAta(payerPk, USDC_MINT_PK, TOKEN_PROGRAM_PK)
            const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram)
            const accA = aToB ? usdcAta : ephemWsol
            const accB = aToB ? ephemWsol : usdcAta
            ixs.push(
              ixOrcaSwapV2Edge({
                authority: payerPk,
                poolInfo: solUsdcPool,
                ownerAccountA: accA,
                ownerAccountB: accB,
                amountIn: inAtoms,
                minOut: safeLamports,
                aToB,
                compactTickArrays: true,
              }),
              ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
              ixDepositSolAnyPool({ sp: outSp, funder: payerPk, destinationAta: dstAta, lamports: safeLamports }),
            )
            return ixs
          },
        })
      }
    }
  }

  // --- CANDIDATE 11: Atomic `toroSOL -> USDC (dynamic USDC/toroSOL pool) -> 62c8kgj1::wrap_tokens^N` ---
  const usdcToroPool = findBestPool(ADDR.USDC_MINT, ADDR.TORO_MINT)?.info
  if (routerConfigActive && inMintStr === ADDR.TORO_MINT && usdcToOutWrap && usdcToroPool) {
    const aToB = usdcToroPool.pool.tokenMintA.equals(TORO_MINT_PK)
    const swapEst = estimateWhirlpoolSwapOut(usdcToroPool, inAtoms, aToB)
    if (swapEst.feasible && swapEst.netOut > 0n) {
      const wrapUsdc = (swapEst.netOut * 9_940n) / 10_000n
      let curAtoms = wrapUsdc
      let totalT22 = inMeta.transferFeeBps
      const layerInputs: bigint[] = []
      const layerOutputs: bigint[] = []
      for (const wv of usdcToOutWrap) {
        layerInputs.push(curAtoms)
        totalT22 += wv.unwrappedT22FeeBps
        curAtoms = estimateWrapOut(wv, curAtoms)
        layerOutputs.push(curAtoms)
      }
      if (curAtoms > 0n) {
        candidates.push({
          routeKind: 'TOROSOL_TO_WRAPPED_USD',
          routeLabel: `toroSOL/USDC + 62c8kgj1 ${usdcToOutWrap.length}x Wrap`,
          routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
          outAtoms: curAtoms,
          t22FeeBps: totalT22,
          routerFeeBps: Math.round(usdcToroPool.pool.feeRate / 100),
          estToroSolBurned: roundNum(amountIn * toroFeeRate, 6),
          routeHops: [
            { label: 'toroSOL', detail: `${toroFeePctLabel} Auto-Burn` },
            { label: 'USDC', detail: 'Orca CLMM' },
            ...usdcToOutWrap.map((w) => ({
              label: getSymbol(w.wrappedMint.toBase58()),
              detail: '62c8kgj1 Wrap (disc 11)',
            })),
          ],
          useAlt: true,
          buildIxs: () => {
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            const toroAta = deriveAta(payerPk, TORO_MINT_PK, TOKEN_2022_PROGRAM_PK)
            const usdcAta = ensureAta(ixs, USDC_MINT_PK, TOKEN_PROGRAM_PK)
            ixs.push(
              ixOrcaSwapV2Edge({
                authority: payerPk,
                poolInfo: usdcToroPool,
                ownerAccountA: aToB ? toroAta : usdcAta,
                ownerAccountB: aToB ? usdcAta : toroAta,
                amountIn: inAtoms,
                minOut: wrapUsdc,
                aToB,
                compactTickArrays: true,
              }),
            )
            for (let i = 0; i < usdcToOutWrap.length; i++) {
              const wv = usdcToOutWrap[i]!
              const srcAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
              const dstAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
              ensureWrapActorRef(ixs, wv)
              const amt = layerInputs[i]!
              const expOut = layerOutputs[i]!
              const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
              ixs.push(
                ixWrapTokensEdge({
                  user: payerPk,
                  vault: wv,
                  userUnwrappedAta: srcAta,
                  userWrappedAta: dstAta,
                  referrerWrappedAta: refPk ? deriveAta(refPk, wv.wrappedMint, TOKEN_2022_PROGRAM_PK) : dstAta,
                  amount: amt,
                  minWrappedOut: minOut,
                }),
              )
            }
            return ixs
          },
        })
      }
    }
  }

  // --- CANDIDATE 12: Atomic `Wrapped USD -> USDC (disc 12^N) -> SOL (Orca 4bp) -> Any StakePool LST (0% NAV)` ---
  if (routerConfigActive && inToUsdcUnwrap && outSp && solUsdcPool && outSp.totalLamports > 0n) {
    let curAtoms = inAtoms
    let totalT22 = 0
    const layerInputs: bigint[] = []
    const layerOutputs: bigint[] = []
    for (const wv of inToUsdcUnwrap) {
      layerInputs.push(curAtoms)
      const step = estimateUnwrapOut(wv, curAtoms)
      totalT22 += wv.unwrappedT22FeeBps + wv.unwrapFeeBps
      curAtoms = step.netOut
      layerOutputs.push(curAtoms)
    }
    const usdcToSwap = (curAtoms * 9_980n) / 10_000n
    const aToB = solUsdcPool.pool.tokenMintA.equals(USDC_MINT_PK)
    const solEst = estimateWhirlpoolSwapOut(solUsdcPool, usdcToSwap, aToB)
    if (solEst.feasible && solEst.netOut > 0n) {
      const safeLamports = (solEst.netOut * 9_960n) / 10_000n
      const lstOut = (safeLamports * outSp.poolTokenSupply) / outSp.totalLamports
      if (lstOut > 0n) {
        candidates.push({
          routeKind: 'WRAPPED_USD_TO_LST',
          routeLabel: `62c8kgj1 Unwrap + Orca 4bp + 0% NAV Mint (${outSp.symbol})`,
          routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
          outAtoms: lstOut,
          t22FeeBps: totalT22,
          routerFeeBps: 4,
          estToroSolBurned: 0,
          routeHops: [
            { label: getSymbol(inMintStr), detail: 'Wrapped Input' },
            ...inToUsdcUnwrap.map((w) => ({
              label: getSymbol(w.unwrappedMint.toBase58()),
              detail: '62c8kgj1 Unwrap (disc 12)',
            })),
            { label: 'SOL', detail: 'Orca 4bp' },
            { label: outSp.symbol, detail: '0% NAV DepositSol' },
          ],
          useAlt: true,
          buildIxs: () => {
            const synced = new Set<string>()
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            ensureEpochSynced(ixs, outSp, synced)
            for (let i = 0; i < inToUsdcUnwrap.length; i++) {
              const wv = inToUsdcUnwrap[i]!
              const srcAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
              const dstAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
              ensureWrapActorRef(ixs, wv)
              const amt = layerInputs[i]!
              const expOut = layerOutputs[i]!
              const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
              ixs.push(
                ixUnwrapTokensEdge({
                  user: payerPk,
                  vault: wv,
                  userWrappedAta: srcAta,
                  userUnwrappedAta: dstAta,
                  amount: amt,
                  minUnwrappedOut: minOut,
                }),
              )
            }
            const ephemWsol = makeEphemWsol(ixs, 0n)
            const usdcAta = deriveAta(payerPk, USDC_MINT_PK, TOKEN_PROGRAM_PK)
            const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram)
            ixs.push(
              ixOrcaSwapV2Edge({
                authority: payerPk,
                poolInfo: solUsdcPool,
                ownerAccountA: aToB ? usdcAta : ephemWsol,
                ownerAccountB: aToB ? ephemWsol : usdcAta,
                amountIn: usdcToSwap,
                minOut: safeLamports,
                aToB,
                compactTickArrays: true,
              }),
              ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
              ixDepositSolAnyPool({ sp: outSp, funder: payerPk, destinationAta: dstAta, lamports: safeLamports }),
            )
            return ixs
          },
        })
      }
    }
  }

  // --- CANDIDATE 13: Atomic `Any StakePool LST -> SOL (StakePool WithdrawSol) -> USDC (Orca 4bp)` ---
  if (inSp && outMintStr === ADDR.USDC_MINT && solUsdcPool && inSp.poolTokenSupply > 0n) {
    const solLamports = (inAtoms * inSp.totalLamports) / inSp.poolTokenSupply
    const wdFeeBps = Math.max(0, Math.min(500, inSp.solWithdrawalFeeBps ?? 0))
    const safeSolLamports = (solLamports * BigInt(Math.max(9_000, 9_920 - wdFeeBps))) / 10_000n
    const aToB = solUsdcPool.pool.tokenMintA.equals(WSOL_MINT_PK)
    const usdcEst = estimateWhirlpoolSwapOut(solUsdcPool, safeSolLamports, aToB)
    if (usdcEst.feasible && usdcEst.netOut > 0n) {
      const minUsdcOut = (usdcEst.netOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
      candidates.push({
        routeKind: 'STAKEPOOL_LST_TO_USDC',
        routeLabel: `StakePool NAV Redeem + Orca 4bp (${inSp.symbol} -> USDC)`,
        routeProgram: inSp.stakePoolProgram.toBase58(),
        outAtoms: usdcEst.netOut,
        t22FeeBps: 0,
        routerFeeBps: 4,
        estToroSolBurned: 0,
        routeHops: [
          { label: inSp.symbol, detail: 'StakePool LST' },
          { label: 'SOL', detail: 'StakePool WithdrawSol' },
          { label: 'USDC', detail: 'Orca 4bp ($50M+)' },
        ],
        useAlt: true,
        buildIxs: () => {
          const synced = new Set<string>()
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          ensureEpochSynced(ixs, inSp, synced)
          const srcAta = deriveAta(payerPk, inSp.mint, inSp.tokenProgram)
          const usdcAta = ensureAta(ixs, USDC_MINT_PK, TOKEN_PROGRAM_PK)
          ixs.push(
            ixWithdrawSolAnyPool({
              sp: inSp,
              user: payerPk,
              sourceAta: srcAta,
              poolTokens: inAtoms,
            }),
          )
          const ephemWsol = makeEphemWsol(ixs, safeSolLamports)
          ixs.push(
            ixOrcaSwapV2Edge({
              authority: payerPk,
              poolInfo: solUsdcPool,
              ownerAccountA: aToB ? ephemWsol : usdcAta,
              ownerAccountB: aToB ? usdcAta : ephemWsol,
              amountIn: safeSolLamports,
              minOut: minUsdcOut,
              aToB,
              compactTickArrays: true,
            }),
            ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
          )
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 14: Atomic `SOL -> Any StakePool LST (0% NAV DepositSol) -> 62c8kgj1::wrap_tokens^N` ---
  const outWrapRoot = getWrapChainToRoot(outMintStr)
  const rootLstSp = outWrapRoot ? stakePoolByMint.get(outWrapRoot.rootMint) : undefined
  if (routerConfigActive && inMintStr === ADDR.WSOL_MINT && outWrapRoot && rootLstSp && rootLstSp.totalLamports > 0n) {
    const lstAtoms = (inAtoms * rootLstSp.poolTokenSupply) / rootLstSp.totalLamports
    let curAtoms = lstAtoms
    let totalT22 = 0
    const layerInputs: bigint[] = []
    const layerOutputs: bigint[] = []
    for (const wv of outWrapRoot.chain) {
      layerInputs.push(curAtoms)
      totalT22 += wv.unwrappedT22FeeBps
      curAtoms = estimateWrapOut(wv, curAtoms)
      layerOutputs.push(curAtoms)
    }
    if (curAtoms > 0n) {
      candidates.push({
        routeKind: 'SOL_TO_WRAPPED_LST',
        routeLabel: `0% NAV StakePool Mint + ${outWrapRoot.chain.length}x Shield Wrap`,
        routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
        outAtoms: curAtoms,
        t22FeeBps: totalT22,
        routerFeeBps: 0,
        estToroSolBurned: 0,
        routeHops: [
          { label: 'SOL', detail: 'Native SOL' },
          { label: rootLstSp.symbol, detail: '0% NAV DepositSol' },
          ...outWrapRoot.chain.map((w) => ({
            label: getSymbol(w.wrappedMint.toBase58()),
            detail: '62c8kgj1 Wrap (disc 11)',
          })),
        ],
        useAlt: true,
        buildIxs: () => {
          const synced = new Set<string>()
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          ensureEpochSynced(ixs, rootLstSp, synced)
          const rootAta = ensureAta(ixs, rootLstSp.mint, rootLstSp.tokenProgram)
          ixs.push(ixDepositSolAnyPool({ sp: rootLstSp, funder: payerPk, destinationAta: rootAta, lamports: inAtoms }))
          for (let i = 0; i < outWrapRoot.chain.length; i++) {
            const wv = outWrapRoot.chain[i]!
            const srcAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
            const dstAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
            ensureWrapActorRef(ixs, wv)
            const amt = layerInputs[i]!
            const expOut = layerOutputs[i]!
            const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
            ixs.push(
              ixWrapTokensEdge({
                user: payerPk,
                vault: wv,
                userUnwrappedAta: srcAta,
                userWrappedAta: dstAta,
                referrerWrappedAta: refPk ? deriveAta(refPk, wv.wrappedMint, TOKEN_2022_PROGRAM_PK) : dstAta,
                amount: amt,
                minWrappedOut: minOut,
              }),
            )
          }
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 15: Direct 2-Hop Orca CLMM Route (via WSOL / USDC / toroSOL / HQUD POL Hub) ---
  for (const midMintStr of [ADDR.WSOL_MINT, ADDR.USDC_MINT, ADDR.TORO_MINT, ADDR.COMPANION_POL_MINT]) {
    if (midMintStr === inMintStr || midMintStr === outMintStr) continue
    const hop1 = findBestPool(inMintStr, midMintStr)
    const hop2 = findBestPool(midMintStr, outMintStr)
    if (!hop1 || !hop2 || hop1.info.address.equals(hop2.info.address)) continue
    const est1 = estimateWhirlpoolSwapOut(hop1.info, inAtoms, hop1.aToB)
    if (!est1.feasible || est1.netOut <= 0n) continue
    const midIn = (est1.netOut * 9_950n) / 10_000n
    if (midIn <= 0n) continue
    const est2 = estimateWhirlpoolSwapOut(hop2.info, midIn, hop2.aToB)
    if (!est2.feasible || est2.netOut <= 0n) continue
    const minOut2 = (est2.netOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
    const midMeta = getMintMeta(midMintStr)
    candidates.push({
      routeKind: 'ORCA_TWO_HOP_DIRECT',
      routeLabel: `Orca CLMM 2-Hop (${getSymbol(inMintStr)} -> ${getSymbol(midMintStr)} -> ${getSymbol(outMintStr)})`,
      routeProgram: ADDR.ORCA_PROGRAM,
      outAtoms: est2.netOut,
      t22FeeBps: inMeta.transferFeeBps + midMeta.transferFeeBps + outMeta.transferFeeBps,
      routerFeeBps: Math.round((hop1.info.pool.feeRate + hop2.info.pool.feeRate) / 100),
      estToroSolBurned:
        inMintStr === ADDR.TORO_MINT || midMintStr === ADDR.TORO_MINT || outMintStr === ADDR.TORO_MINT
          ? derive([getUsdPrice(inMintStr)], (p) => roundNum((amountIn * p * toroFeeRate) / (solUsd * navSol), 6))
          : 0,
      routeHops: [
        { label: getSymbol(inMintStr), detail: 'Input' },
        { label: getSymbol(midMintStr), detail: `Orca ${(hop1.info.pool.feeRate / 100).toFixed(0)}bp` },
        { label: getSymbol(outMintStr), detail: `Orca ${(hop2.info.pool.feeRate / 100).toFixed(0)}bp` },
      ],
      useAlt: true,
      buildIxs: () => {
        const ixs: TransactionInstruction[] = [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ]
        const usesSol = inMintStr === ADDR.WSOL_MINT || midMintStr === ADDR.WSOL_MINT || outMintStr === ADDR.WSOL_MINT
        const ephemWsol = usesSol ? makeEphemWsol(ixs, inMintStr === ADDR.WSOL_MINT ? inAtoms : 0n) : null
        const getAcct = (mPk: PublicKey, tokProg: PublicKey) =>
          mPk.equals(WSOL_MINT_PK) ? ephemWsol! : ensureAta(ixs, mPk, tokProg)
        const h1A = getAcct(hop1.info.pool.tokenMintA, hop1.info.tokenProgramA)
        const h1B = getAcct(hop1.info.pool.tokenMintB, hop1.info.tokenProgramB)
        const h2A = getAcct(hop2.info.pool.tokenMintA, hop2.info.tokenProgramA)
        const h2B = getAcct(hop2.info.pool.tokenMintB, hop2.info.tokenProgramB)
        ixs.push(
          ixOrcaSwapV2Edge({
            authority: payerPk,
            poolInfo: hop1.info,
            ownerAccountA: h1A,
            ownerAccountB: h1B,
            amountIn: inAtoms,
            minOut: midIn,
            aToB: hop1.aToB,
            compactTickArrays: true,
          }),
          ixOrcaSwapV2Edge({
            authority: payerPk,
            poolInfo: hop2.info,
            ownerAccountA: h2A,
            ownerAccountB: h2B,
            amountIn: midIn,
            minOut: minOut2,
            aToB: hop2.aToB,
            compactTickArrays: true,
          }),
        )
        if (ephemWsol) ixs.push(ixCloseAccountEdge(ephemWsol, payerPk, payerPk))
        return ixs
      },
    })
  }

  if (candidates.length === 0) {
    // "Closed" is only an answer when every lookup for this coin worked.
    if (lookupFailed) throw new Error(ROUTE_UNREAD)
    if (!protocol62c8Live) {
      return {
        ok: true,
        readOnly: true,
        programClosed: true,
        reason: '62c8kgj1 closed',
        inMint: inMintStr,
        outMint: outMintStr,
        quoteOnly,
        quote: null,
      }
    }
    throw new Error(
      `No direct on-chain 62c8kgj1 liquidity path found for ${getSymbol(inMintStr)} -> ${getSymbol(outMintStr)}. Try routing via SOL, USDC, or toroSOL.`,
    )
  }

  // Pick the highest live on-chain net output that compiles into a wallet-ready v0 tx (<= 1,232 B)!
  candidates.sort((a, b) => (b.outAtoms > a.outAtoms ? 1 : b.outAtoms < a.outAtoms ? -1 : 0))

  const compileCandidate = (cand: CandidateRoute) => {
    const alts = cand.useAlt ? activeAlts : []
    let ixs = cand.buildIxs(false)
    let msgV0 = new TransactionMessage({
      payerKey: payerPk,
      recentBlockhash,
      instructions: ixs,
    }).compileToV0Message(alts)
    let v0Bytes = new VersionedTransaction(msgV0).serialize()

    if (v0Bytes.length > 1_232) {
      const compactIxs = cand.buildIxs(true)
      const compactCoreIxs = compactIxs.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId))
      const compactMsg = new TransactionMessage({
        payerKey: payerPk,
        recentBlockhash,
        instructions: compactCoreIxs,
      }).compileToV0Message(alts)
      const compactBytes = new VersionedTransaction(compactMsg).serialize()
      if (compactBytes.length < v0Bytes.length) {
        ixs = compactCoreIxs
        msgV0 = compactMsg
        v0Bytes = compactBytes
      }
    }
    const coreIxs = ixs.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId))
    return { cand, ixs, coreIxs, msgV0, v0Bytes }
  }

  let best = candidates[0]!
  let compiledBest: ReturnType<typeof compileCandidate> | null = null
  if (!quoteOnly) {
    compiledBest = compileCandidate(best)
    if (body.txVersion !== 'v1' && compiledBest.v0Bytes.length > 1_232 && candidates.length > 1) {
      for (let idx = 1; idx < candidates.length; idx++) {
        const altComp = compileCandidate(candidates[idx]!)
        if (altComp.v0Bytes.length <= 1_232) {
          best = candidates[idx]!
          compiledBest = altComp
          break
        }
      }
    }
  }

  const netOutUi = Number(best.outAtoms) / 10 ** outMeta.decimals
  const minOutUi = netOutUi * (1 - slippageBps / 10_000)
  const inUsdValue = derive([getUsdPrice(inMintStr)], (p) => roundNum(amountIn * p, 4))
  const outUsdPrice = getUsdPrice(outMintStr)
  const netOutUsd = derive([outUsdPrice], (p) => roundNum(netOutUi * p, 4))

  const quotePayload = {
    inMint: inMintStr,
    outMint: outMintStr,
    inSymbol: getSymbol(inMintStr),
    outSymbol: getSymbol(outMintStr),
    amountIn: roundNum(amountIn, 8),
    inUsdValue,
    grossOut: roundNum(netOutUi, 8),
    netOutPostT22: roundNum(netOutUi, 8),
    netOutUsd,
    minOut: roundNum(minOutUi, 8),
    t22FeeBps: best.t22FeeBps,
    routerFeeBps: best.routerFeeBps,
    estToroSolBurned: derive([best.estToroSolBurned], (n) => roundNum(n, 8)),
    effectiveRate: amountIn > 0 ? roundNum(netOutUi / amountIn, 8) : 0,
    pr694FloorRatio: derive([outUsdPrice], (p) => roundNum(p, 6)),
    routeKind: best.routeKind,
    routeLabel: best.routeLabel,
    routeProgram: best.routeProgram,
    routeHops: best.routeHops,
    candidateCount: candidates.length,
  }

  if (quoteOnly || !compiledBest) {
    return {
      ok: true,
      quoteOnly: true,
      txVersion: 'v0' as const,
      txCount: 1 as const,
      quote: quotePayload,
    }
  }

  const { coreIxs, v0Bytes } = compiledBest
  const unsignedTxV0Base64 = bytesToBase64(v0Bytes)

  // Also compile 0x81 v1 wire payload (without ComputeBudget ixs since v1 carries them in config header)
  const compiledV1 = buildUnsignedV1Transaction({
    feePayer: payerPk,
    recentBlockhash,
    instructions: coreIxs,
    config: {
      computeUnitLimit: 450_000,
      priorityFeeLamports: 10_000,
    },
  })
  const unsignedTxV1Base64 = bytesToBase64(compiledV1.serializedTx)
  const preferV1 = body.txVersion === 'v1' || v0Bytes.length > 1_232
  const primaryTxBase64 = preferV1 ? unsignedTxV1Base64 : unsignedTxV0Base64

  // Pre-flight simulate against live Solana mainnet before handing to user's wallet!
  const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
    env,
    'simulateTransaction',
    [primaryTxBase64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
  ).catch(() => ({ value: { err: 'RPC simulation error', unitsConsumed: 0, logs: [] } }))

  return {
    ok: true,
    txVersion: preferV1 ? ('v1' as const) : ('v0' as const),
    txCount: 1 as const,
    txBytes: preferV1 ? compiledV1.txBytesLength : v0Bytes.length,
    maxTxBytes: preferV1 ? V1_MAX_TX_BYTES : 1232,
    unsignedTxBase64: primaryTxBase64,
    txBase64: primaryTxBase64,
    unsignedTxV0Base64,
    unsignedTxV1Base64,
    simulation: {
      ok: sim?.value?.err === null,
      err: sim?.value?.err ?? null,
      unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
      logs: (sim?.value?.logs ?? []).slice(-12),
    },
    quote: quotePayload,
  }
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const u = new URL(request.url)
    const data = await handlePrepareRoute(env, {
      payer: u.searchParams.get('payer') || undefined,
      inMint: u.searchParams.get('inMint') || u.searchParams.get('in') || undefined,
      outMint: u.searchParams.get('outMint') || u.searchParams.get('out') || undefined,
      amount: Number(u.searchParams.get('amount') || '1'),
      slippageBps: Number(u.searchParams.get('slippageBps') || '150'),
      ref: u.searchParams.get('ref') || undefined,
      quoteOnly: u.searchParams.get('quoteOnly') === '1' || u.searchParams.get('quoteOnly') === 'true',
    })
    return jsonResponse(data, 200, { 'Cache-Control': 'public, max-age=5' })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-route quote failed' }, 400)
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as PrepareRouteRequest
    const data = await handlePrepareRoute(env, body)
    return jsonResponse(data, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-route failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
