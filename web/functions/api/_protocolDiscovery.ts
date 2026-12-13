// Live Mainnet `toro-protocol` (`62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm`) On-Chain Discovery
// Decodes `LaunchedLst`, `WrapVault` (PR #694), `ManagedPair`, and Token-2022 `TokenMetadata`
// directly via read-only RPC (`getProgramAccounts` + batched `getMultipleAccounts`).
// ZERO KV writes, 15s isolate TTL, bit-exact with `toro-protocol` Rust Pod layouts!

import {
  ADDR,
  MONOLITH_BOOTSTRAPPED_ASSETS,
  ORCA_POL_MESH_POOLS,
  base64ToBytes,
  parseMintT22,
  parseStakePool,
  readU16LE,
  readU32LE,
  readU64LE,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import { PublicKey, sha256Sync } from './_sol'
import { aggroU8ToName, feeModeU8ToName } from './_anchorDecoder'
import {
  roundNum,
  safePositive,
  type IndexerStore,
  type StoredLaunchedAsset,
} from './_indexerStore'
import { resolveImageUrlFromMetadataUri } from './_mediaStore'

function anchorAccountDisc(name: string): Uint8Array {
  return sha256Sync(new TextEncoder().encode(`account:${name}`)).slice(0, 8)
}

const DISC_PROTOCOL_CONFIG = anchorAccountDisc('ProtocolConfig')
const DISC_LAUNCHED_LST = anchorAccountDisc('LaunchedLst')
const DISC_WRAP_VAULT = anchorAccountDisc('WrapVault')
const DISC_MANAGED_PAIR = anchorAccountDisc('ManagedPair')

function hasDisc(buf: Uint8Array, expected: Uint8Array): boolean {
  if (buf.length < 8) return false
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== expected[i]) return false
  }
  return true
}

function readPk(buf: Uint8Array, off: number): string {
  return new PublicKey(buf.subarray(off, off + 32)).toBase58()
}

// Canonical base Solana mint symbols used ONLY when an underlying SPL token lacks T22 TokenMetadata
const BASE_SOLANA_SYMBOLS: Record<string, string> = {
  [ADDR.WSOL_MINT]: 'SOL',
  [ADDR.USDC_MINT]: 'USDC',
  [ADDR.USDT_MINT]: 'USDT',
  [ADDR.TORO_MINT]: 'toroSOL',
  [ADDR.JITO_SOL_MINT]: 'JitoSOL',
  [ADDR.MSOL_MINT]: 'mSOL',
  [ADDR.INF_MINT]: 'INF',
  [ADDR.TORO_KSH_MINT]: 'toro-kSH',
  [ADDR.BKSH_PUMP_MINT]: 'bKSH-PUMP',
  [ADDR.COMPANION_POL_MINT]: 'HQUD',
  [ADDR.JAR_MINT]: 'JAR',
}

// Dynamically learned 62c8kgj1 PDAs (zero hardcoded launches/wraps/pairs!).
// Populated on every successful getProgramAccounts scan and mirrored in ToroIndexerDO SQLite.
const dynamicDiscoveredPdas = new Set<string>()

function deriveProtocolConfigPda(): string {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('protocol-config')],
    new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM),
  )[0].toBase58()
}

function deriveLaunchedLstPda(mint: string): string | null {
  try {
    return PublicKey.findProgramAddressSync(
      [new TextEncoder().encode('launched-lst'), new PublicKey(mint).toBytes()],
      new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM),
    )[0].toBase58()
  } catch {
    return null
  }
}

async function persistDiscoveredPdasToDo(
  env: WorkerEnv,
  pdas: Array<{ pubkey: string; kind: string }>,
): Promise<void> {
  if (!env.TORO_INDEXER_DO || pdas.length === 0) return
  try {
    const id = env.TORO_INDEXER_DO.idFromName('global-hub')
    const stub = env.TORO_INDEXER_DO.get(id)
    await stub.fetch('https://toro-do.internal/internal/pdas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pdas }),
    })
  } catch {}
}

async function loadDiscoveredPdasFromDo(env: WorkerEnv): Promise<string[]> {
  if (!env.TORO_INDEXER_DO) return []
  try {
    const id = env.TORO_INDEXER_DO.idFromName('global-hub')
    const stub = env.TORO_INDEXER_DO.get(id)
    const res = await stub.fetch('https://toro-do.internal/internal/pdas', { method: 'GET' })
    if (!res.ok) return []
    const json = (await res.json()) as { pdas?: unknown }
    return Array.isArray(json?.pdas)
      ? json.pdas.filter((p): p is string => typeof p === 'string' && p.length >= 32)
      : []
  } catch {
    return []
  }
}

const ZERO_PK_STR = '11111111111111111111111111111111'
const TORO_ORCA_CONFIG_STR = '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z'

/**
 * Parses Token-2022 `TokenMetadata` extension (TLV type = 19) directly from raw mint bytes.
 */
export function parseT22TokenMetadata(
  d: Uint8Array,
): { updateAuthority?: string; name?: string; symbol?: string; uri?: string } {
  if (d.length <= 166 || d[165] !== 1) return {}
  let off = 166
  const dec = new TextDecoder()
  while (off + 4 <= d.length) {
    const type = readU16LE(d, off)
    const len = readU16LE(d, off + 2)
    if (type === 0) break
    if (type === 19 && off + 4 + len <= d.length) {
      const uaRaw = readPk(d, off + 4)
      const updateAuthority = uaRaw && uaRaw !== ZERO_PK_STR ? uaRaw : ''
      let cur = off + 4 + 64 // skip update_authority(32) + mint(32)
      const end = off + 4 + len
      const readStr = (): string => {
        if (cur + 4 > end) return ''
        const slen = readU32LE(d, cur)
        cur += 4
        if (cur + slen > end) return ''
        const s = dec.decode(d.subarray(cur, cur + slen)).replace(/[\u0000-\u001f<>]/g, '').trim()
        cur += slen
        return s
      }
      const name = readStr()
      const symbol = readStr()
      const uri = readStr()
      return {
        ...(updateAuthority ? { updateAuthority } : {}),
        ...(name ? { name } : {}),
        ...(symbol ? { symbol } : {}),
        ...(uri ? { uri } : {}),
      }
    }
    off += 4 + len
  }
  return {}
}

export interface DiscoveredProtocolSummary {
  discoveredCount: number
  protocolTotalTorosolBurned: number
  protocolSlotRef?: {
    enabled: boolean
    floorBps: number
    capBps: number
    slowFloorBps: number
    slowCapBps: number
  }
  assets: Array<Partial<StoredLaunchedAsset> & { mint: string }>
}

const DISCOVERY_TTL_MS = 15_000
let discoveryCache: { data: DiscoveredProtocolSummary; at: number } | null = null

export function resetProtocolDiscoveryCacheForTest(): void {
  discoveryCache = null
  dynamicDiscoveredPdas.clear()
}

/**
 * Queries live Solana mainnet `62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm` accounts,
 * computes exact on-chain floor NAVs (`StakePool totalLamports / supply` for LSTs and
 * PR #694 `escrow / wrappedSupply` for WrapVaults), reads T22 TokenMetadata, hydrates real
 * token `imageUrl` from metadata JSON (zero-hop DO/R2/D1 or fast HTTPS fetch), and upserts
 * into `IndexerStore` (D1 or memory; ZERO KV writes!).
 */
export async function discoverLiveToroProtocolAssets(
  env: WorkerEnv,
  store: IndexerStore,
  solUsd = 73.0,
): Promise<DiscoveredProtocolSummary> {
  const now = Date.now()
  if (discoveryCache && now - discoveryCache.at < DISCOVERY_TTL_MS) {
    return discoveryCache.data
  }

  let rawAccounts: Array<{ pubkey: string; account: { data: [string, string] } }> = []
  let rawToroPools: Array<{ pubkey: string; account: { data: [string, string] } }> = []
  let fromProgramScan = false
  try {
    const [toroAccsRes, poolsRes] = await Promise.all([
      rpcCall<Array<{ pubkey: string; account: { data: [string, string] } }>>(env, 'getProgramAccounts', [
        ADDR.TORO_PROTOCOL_PROGRAM,
        { encoding: 'base64', commitment: 'confirmed' },
      ]).catch(() => []),
      rpcCall<Array<{ pubkey: string; account: { data: [string, string] } }>>(env, 'getProgramAccounts', [
        ADDR.ORCA_PROGRAM,
        {
          encoding: 'base64',
          commitment: 'confirmed',
          filters: [{ dataSize: 653 }, { memcmp: { offset: 8, bytes: TORO_ORCA_CONFIG_STR } }],
        },
      ]).catch(() => []),
    ])
    rawAccounts = Array.isArray(toroAccsRes) ? toroAccsRes : []
    rawToroPools = Array.isArray(poolsRes) ? poolsRes : []
    if (rawAccounts.length > 0) {
      fromProgramScan = true
    }
  } catch {
    rawAccounts = []
  }

  // Dynamically map every live `<asset> / toroSOL` Whirlpool & vault under 2JFwRaPC... (ZERO static pool tables!)
  const liveWhirlpoolByMint = new Map<string, { pubkey: string; liq: bigint }>()
  const vaultsByMint = new Map<string, Set<string>>()
  const addVaultForMint = (m: string, v: string) => {
    if (!m || !v || v === ZERO_PK_STR) return
    let s = vaultsByMint.get(m)
    if (!s) {
      s = new Set<string>()
      vaultsByMint.set(m, s)
    }
    if (s.size < 4) s.add(v)
  }
  for (const p of rawToroPools) {
    const b64 = p?.account?.data?.[0]
    if (!b64) continue
    const d = base64ToBytes(b64)
    if (d.length < 245) continue
    const liq = readU64LE(d, 49) + (readU64LE(d, 57) << 64n)
    if (liq <= 0n) continue
    const mA = readPk(d, 101)
    const vA = readPk(d, 133)
    const mB = readPk(d, 181)
    const vB = readPk(d, 213)
    addVaultForMint(mA, vA)
    addVaultForMint(mB, vB)
    const other = mA === ADDR.TORO_MINT ? mB : mB === ADDR.TORO_MINT ? mA : null
    if (!other || other === ADDR.WSOL_MINT || other === ADDR.USDC_MINT) continue
    const prev = liveWhirlpoolByMint.get(other)
    if (!prev || liq > prev.liq) {
      liveWhirlpoolByMint.set(other, { pubkey: p.pubkey, liq })
    }
  }

  // Fallback to 1 lightweight getMultipleAccounts using ONLY dynamically learned PDAs
  // (ToroIndexerDO SQLite + isolate memory + D1 assets + canonical ProtocolConfig PDA).
  // ZERO static launch/wrap/pair tables!
  if (!Array.isArray(rawAccounts) || rawAccounts.length === 0) {
    try {
      const fallbackKeys = new Set<string>([deriveProtocolConfigPda(), ...dynamicDiscoveredPdas])
      const [doPdas, stored] = await Promise.all([
        loadDiscoveredPdasFromDo(env),
        store.getAssets().catch(() => []),
      ])
      for (const p of doPdas) fallbackKeys.add(p)
      for (const a of stored) {
        if (a.mint && a.mint !== ADDR.TORO_MINT) {
          if (a.kind === 'LAUNCHED_LST') {
            const lstPda = deriveLaunchedLstPda(a.mint)
            if (lstPda) fallbackKeys.add(lstPda)
          }
          if (a.torosolPool && a.torosolPool.length >= 32) {
            fallbackKeys.add(a.torosolPool)
          }
        }
      }
      const keyList = Array.from(fallbackKeys).slice(0, 100)
      const multiFallback = await rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(
        env,
        'getMultipleAccounts',
        [keyList, { encoding: 'base64', commitment: 'confirmed' }],
      )
      const recovered: Array<{ pubkey: string; account: { data: [string, string] } }> = []
      for (let i = 0; i < keyList.length; i += 1) {
        const entry = multiFallback?.value?.[i]
        if (entry?.data?.[0]) {
          recovered.push({ pubkey: keyList[i]!, account: { data: entry.data } })
        }
      }
      rawAccounts = recovered
    } catch {
      rawAccounts = []
    }
  }

  if (!Array.isArray(rawAccounts)) {
    rawAccounts = []
  }

  let protocolTotalTorosolBurned = 0
  let globalProtocolSinkBps = 1000
  let globalCrankTipBps = 150
  let protocolSlotRef:
    | { enabled: boolean; floorBps: number; capBps: number; slowFloorBps: number; slowCapBps: number }
    | undefined
  const launchedLsts: Array<{
    pda: string
    mint: string
    stakePool: string
    managedPairPda: string
    creator: string
    totalBurned: bigint
    totalTorosolBurned: bigint
    launchSlot: number
    transferFeeBps: number
    creatorHarvestBps: number
    burnShareBps: number
    addLiqShareBps: number
    aggroPreset: number
    decimals: number
    hasManagedPair: boolean
    solDepositFeeBpsPacked: number
    solWithdrawalFeeBpsPacked: number
    slotRefEnabled: boolean
    slotRefFloorBps: number
    slotRefCapBps: number
    slotRefSlowFloorBps: number
    slotRefSlowCapBps: number
  }> = []

  const wrapVaults: Array<{
    pda: string
    unwrappedMint: string
    wrappedMint: string
    escrow: string
    creator: string
    managedPair: string
    vaultId: bigint
    totalWrappedBurned: bigint
    totalTorosolBurned: bigint
    protocolFeeBps: number
    crankTipBps: number
    creatorHarvestBps: number
    burnShareBps: number
    aggroPreset: number
    unwrappedDecimals: number
    wrapDepth: number
    wrapFeeBps: number
    unwrapFeeBps: number
    slotRefEnabled: boolean
    slotRefFloorBps: number
    slotRefCapBps: number
    slotRefSlowFloorBps: number
    slotRefSlowCapBps: number
  }> = []

  const managedPairByMint = new Map<
    string,
    {
      pda: string
      whirlpool: string
      whirlpoolFeeBps: number
      feeMode: number
      burnShareBps: number
      creatorHarvestBps: number
      crankTipBps: number
      protocolSinkBps: number
      creator: string
      totalAssetBurned: bigint
      totalTorosolBurned: bigint
    }
  >()

  const discoveredPdaRecords: Array<{ pubkey: string; kind: string }> = []

  for (const acc of rawAccounts) {
    const rawB64 = acc?.account?.data?.[0]
    if (!rawB64) continue
    const buf = base64ToBytes(rawB64)
    if (buf.length < 16) continue

    if (buf.length >= 368 && hasDisc(buf, DISC_PROTOCOL_CONFIG)) {
      protocolTotalTorosolBurned = roundNum(Number(readU64LE(buf, 144)) / 1e9, 6)
      globalProtocolSinkBps = readU16LE(buf, 184) || 1000
      globalCrankTipBps = readU16LE(buf, 186) || 150
      protocolSlotRef = {
        enabled: (buf[364] ?? 0) !== 0,
        floorBps: readU16LE(buf, 352),
        capBps: readU16LE(buf, 354),
        slowFloorBps: readU16LE(buf, 358),
        slowCapBps: readU16LE(buf, 360),
      }
      dynamicDiscoveredPdas.add(acc.pubkey)
      discoveredPdaRecords.push({ pubkey: acc.pubkey, kind: 'ProtocolConfig' })
    } else if (buf.length >= 544 && hasDisc(buf, DISC_LAUNCHED_LST)) {
      dynamicDiscoveredPdas.add(acc.pubkey)
      discoveredPdaRecords.push({ pubkey: acc.pubkey, kind: 'LaunchedLst' })
      launchedLsts.push({
        pda: acc.pubkey,
        mint: readPk(buf, 8),
        stakePool: readPk(buf, 40),
        managedPairPda: readPk(buf, 264),
        creator: readPk(buf, 296),
        totalBurned: readU64LE(buf, 336),
        totalTorosolBurned: readU64LE(buf, 352),
        launchSlot: Number(readU64LE(buf, 376)),
        transferFeeBps: readU16LE(buf, 412),
        creatorHarvestBps: readU16LE(buf, 414),
        burnShareBps: readU16LE(buf, 416) || 6000,
        addLiqShareBps: readU16LE(buf, 418) || 4000,
        aggroPreset: buf[422] ?? 2,
        decimals: buf[423] ?? 9,
        hasManagedPair: (buf[425] ?? 0) !== 0,
        // #[repr(C)] aligned LaunchedLst pool-fee tail (+8 disc): flags@427, sol_deposit_fee_bps@428, sol_withdrawal_fee_bps@430
        solDepositFeeBpsPacked: (buf[427] ?? 0) !== 0 ? readU16LE(buf, 428) : 0,
        solWithdrawalFeeBpsPacked: (buf[427] ?? 0) !== 0 ? readU16LE(buf, 430) : 0,
        slotRefEnabled: (buf[540] ?? 0) !== 0,
        slotRefFloorBps: readU16LE(buf, 528),
        slotRefCapBps: readU16LE(buf, 530),
        slotRefSlowFloorBps: readU16LE(buf, 534),
        slotRefSlowCapBps: readU16LE(buf, 536),
      })
    } else if (buf.length >= 1744 && hasDisc(buf, DISC_WRAP_VAULT)) {
      dynamicDiscoveredPdas.add(acc.pubkey)
      discoveredPdaRecords.push({ pubkey: acc.pubkey, kind: 'WrapVault' })
      wrapVaults.push({
        pda: acc.pubkey,
        unwrappedMint: readPk(buf, 8),
        wrappedMint: readPk(buf, 72),
        escrow: readPk(buf, 104),
        creator: readPk(buf, 200),
        managedPair: readPk(buf, 264),
        vaultId: readU64LE(buf, 296),
        totalWrappedBurned: readU64LE(buf, 328),
        totalTorosolBurned: readU64LE(buf, 336),
        protocolFeeBps: readU16LE(buf, 1720) || 1000,
        crankTipBps: readU16LE(buf, 1722) || 150,
        creatorHarvestBps: readU16LE(buf, 1724),
        burnShareBps: readU16LE(buf, 1726) || 6000,
        aggroPreset: buf[1728] ?? 2,
        unwrappedDecimals: buf[1730] ?? 9,
        wrapDepth: buf[1736] || 1,
        // #[repr(C)] aligned WrapVault tail (+8 disc, #1024): wrap_fee_flags@1737, wrap_fee_bps@1738, min@1740, max@1742
        wrapFeeBps: ((buf[1737] ?? 0) & 0x01) !== 0 ? readU16LE(buf, 1738) : 0,
        unwrapFeeBps: readU16LE(buf, 512),
        slotRefEnabled: (buf[644] ?? 0) !== 0,
        slotRefFloorBps: readU16LE(buf, 632),
        slotRefCapBps: readU16LE(buf, 634),
        slotRefSlowFloorBps: readU16LE(buf, 638),
        slotRefSlowCapBps: readU16LE(buf, 640),
      })
    } else if (buf.length >= 1984 && hasDisc(buf, DISC_MANAGED_PAIR)) {
      dynamicDiscoveredPdas.add(acc.pubkey)
      discoveredPdaRecords.push({ pubkey: acc.pubkey, kind: 'ManagedPair' })
      const assetMint = readPk(buf, 1464)
      managedPairByMint.set(assetMint, {
        pda: acc.pubkey,
        whirlpool: readPk(buf, 1592),
        whirlpoolFeeBps: readU16LE(buf, 1080),
        feeMode: buf[1094] ?? 1,
        burnShareBps: readU16LE(buf, 1104) || 6000,
        creatorHarvestBps: readU16LE(buf, 1450),
        crankTipBps: readU16LE(buf, 1452) || 150,
        protocolSinkBps: readU16LE(buf, 1454) || 1000,
        creator: readPk(buf, 1880),
        totalAssetBurned: readU64LE(buf, 1232),
        totalTorosolBurned: readU64LE(buf, 1240),
      })
    }
  }

  if (fromProgramScan && discoveredPdaRecords.length > 0) {
    void persistDiscoveredPdasToDo(env, discoveredPdaRecords)
  }

  // Batch-read all linked StakePools, Mints, and Escrows in ONE RPC call
  const fetchKeys: string[] = []
  const keyIndex = new Map<string, number>()
  const addKey = (k: string) => {
    if (!k || k === '11111111111111111111111111111111') return
    if (!keyIndex.has(k)) {
      keyIndex.set(k, fetchKeys.length)
      fetchKeys.push(k)
    }
  }
  for (const lst of launchedLsts) {
    addKey(lst.stakePool)
    addKey(lst.mint)
    for (const v of vaultsByMint.get(lst.mint) ?? []) addKey(v)
  }
  for (const wv of wrapVaults) {
    addKey(wv.wrappedMint)
    addKey(wv.escrow)
    for (const v of vaultsByMint.get(wv.wrappedMint) ?? []) addKey(v)
  }
  for (const boot of MONOLITH_BOOTSTRAPPED_ASSETS) {
    addKey(boot.mint)
    addKey(boot.vault)
    addKey(boot.pool)
  }
  for (const pol of ORCA_POL_MESH_POOLS) {
    addKey(pol.pool)
  }

  const parseT22AcctWithheld = (buf: Uint8Array | null): bigint => {
    if (!buf || buf.length <= 166 || buf[165] !== 2) return 0n
    let off = 166
    while (off + 4 <= buf.length) {
      const t = readU16LE(buf, off)
      const l = readU16LE(buf, off + 2)
      if (t === 0) break
      if (t === 2 && l >= 8 && off + 4 + 8 <= buf.length) {
        return readU64LE(buf, off + 4)
      }
      off += 4 + l
    }
    return 0n
  }

  const [multiRes, epochInfo] = await Promise.all([
    fetchKeys.length > 0
      ? rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(env, 'getMultipleAccounts', [
          fetchKeys.slice(0, 100),
          { encoding: 'base64', commitment: 'confirmed' },
        ]).catch(() => ({ value: [] }))
      : Promise.resolve({ value: [] }),
    rpcCall<{ epoch: number; slotIndex?: number; slotsInEpoch?: number }>(env, 'getEpochInfo', [
      { commitment: 'confirmed' },
    ]).catch(() => ({ epoch: 1102, slotIndex: 0, slotsInEpoch: 432_000 })),
  ])

  const getRaw = (k: string): Uint8Array | null => {
    const idx = keyIndex.get(k)
    if (idx === undefined) return null
    const b64 = multiRes?.value?.[idx]?.data?.[0]
    return b64 ? base64ToBytes(b64) : null
  }

  const curEpoch = Number(epochInfo?.epoch ?? 1102)
  const epochMeta = {
    epoch: curEpoch,
    slotIndex: epochInfo?.slotIndex,
    slotsInEpoch: epochInfo?.slotsInEpoch,
  }
  const classifyFeeAuth = (
    authAddr: string | null,
    knownPdaSet: Set<string>,
  ): { owner: string | null; kind: 'EOA Wallet' | 'Program PDA' | 'Program Account' | 'Revoked' } => {
    if (!authAddr) return { owner: null, kind: 'Revoked' }
    if (knownPdaSet.has(authAddr)) {
      return { owner: ADDR.TORO_PROTOCOL_PROGRAM, kind: 'Program PDA' }
    }
    return { owner: '11111111111111111111111111111111', kind: 'EOA Wallet' }
  }
  const knownToroPdas = new Set<string>([
    ...launchedLsts.map((l) => l.pda),
    ...wrapVaults.map((w) => w.pda),
    ...Array.from(managedPairByMint.values()).map((m) => m.pda),
  ])
  const upserts: Array<Partial<StoredLaunchedAsset> & { mint: string }> = []
  const nowIso = new Date(now).toISOString()

  // Sort wrap vaults by wrapDepth ascending so parent symbols resolve before child wraps (e.g. USDC -> toroUSDC -> toro2USDC)
  const sortedWraps = [...wrapVaults].sort((a, b) => a.wrapDepth - b.wrapDepth)
  const resolvedSymByMint = new Map<string, string>(Object.entries(BASE_SOLANA_SYMBOLS))

  // Resolve real token images from on-chain T22 TokenMetadata.uri concurrently (zero-hop DO/R2/D1 + fast HTTPS fallback)
  const metaImageEntries = await Promise.all([
    ...launchedLsts.map(async (lst) => {
      const mintBytes = getRaw(lst.mint)
      const t22Meta = mintBytes ? parseT22TokenMetadata(mintBytes) : {}
      const img = await resolveImageUrlFromMetadataUri(env, t22Meta.uri, lst.mint)
      return [lst.mint, img] as const
    }),
    ...sortedWraps.map(async (wv) => {
      const mintBytes = getRaw(wv.wrappedMint)
      const t22Meta = mintBytes ? parseT22TokenMetadata(mintBytes) : {}
      const img = await resolveImageUrlFromMetadataUri(env, t22Meta.uri, wv.wrappedMint)
      return [wv.wrappedMint, img] as const
    }),
  ])
  const resolvedImageByMint = new Map<string, string>(metaImageEntries)

  // 1. Hydrate LaunchedLst assets
  for (const lst of launchedLsts) {
    const spBytes = getRaw(lst.stakePool)
    const mintBytes = getRaw(lst.mint)
    const sp = spBytes && spBytes.length >= 282 ? parseStakePool(spBytes) : null
    const parsedMint = mintBytes ? parseMintT22(mintBytes, curEpoch, epochMeta) : null
    const t22Meta = mintBytes ? parseT22TokenMetadata(mintBytes) : {}
    const pair = managedPairByMint.get(lst.mint)
    const feeAuthClass = classifyFeeAuth(parsedMint?.transferFeeConfigAuthority || null, knownToroPdas)

    const navFloor = sp && Number.isFinite(sp.navSol) && sp.navSol > 0 ? roundNum(sp.navSol, 6) : 1.0
    const tvlSol = sp ? roundNum(Number(sp.totalLamports) / 1e9, 4) : 0
    const feeBps = parsedMint?.transferFeeBps ?? lst.transferFeeBps
    const symbol = t22Meta.symbol || `toroLST-${lst.mint.slice(0, 4)}`
    const name = t22Meta.name || `toroLST (${lst.mint.slice(0, 6)})`
    resolvedSymByMint.set(lst.mint, symbol)

    const isNonZeroPk = (k?: string) => Boolean(k && k !== ZERO_PK_STR)
    const liveWp = liveWhirlpoolByMint.get(lst.mint)?.pubkey
    const displayCreator = isNonZeroPk(lst.creator)
      ? lst.creator
      : t22Meta.updateAuthority || (spBytes && spBytes.length >= 33 ? readPk(spBytes, 1) : '')
    const burnShareBps = pair?.burnShareBps ?? lst.burnShareBps
    let pendingWithheld = parsedMint?.withheldInMint ?? 0n
    for (const v of vaultsByMint.get(lst.mint) ?? []) {
      pendingWithheld += parseT22AcctWithheld(getRaw(v))
    }
    const lstSupply = parsedMint?.supply ?? sp?.poolTokenSupply ?? 0n
    const pendingLiftPct =
      lstSupply > 0n && pendingWithheld > 0n
        ? roundNum(((Number(pendingWithheld) * (burnShareBps / 10_000)) / Number(lstSupply)) * 100, 3)
        : 0
    const patch: Partial<StoredLaunchedAsset> & { mint: string } = {
      mint: lst.mint,
      symbol,
      name,
      kind: 'LAUNCHED_LST',
      underlyingMint: ADDR.WSOL_MINT,
      torosolPool: isNonZeroPk(pair?.whirlpool) ? pair!.whirlpool : liveWp || '',
      aggroPreset: aggroU8ToName(lst.aggroPreset),
      feeMode: pair ? feeModeU8ToName(pair.feeMode) : 'AutoTwap',
      currentFeeBps: feeBps,
      nextEpochFeeBps: parsedMint?.nextEpochFeeBps ?? null,
      nextFeeEpoch: parsedMint?.nextFeeEpoch ?? null,
      scheduledFeeEtaHours: parsedMint?.scheduledFeeEtaHours ?? null,
      pendingWithheldAtoms: pendingWithheld.toString(),
      pendingLiftPct,
      authorities: {
        mintAuthority: parsedMint?.mintAuthority ?? null,
        freezeAuthority: parsedMint?.freezeAuthority ?? null,
        transferFeeConfigAuthority: parsedMint?.transferFeeConfigAuthority || null,
        withdrawWithheldAuthority: parsedMint?.withdrawWithheldAuthority || null,
        feeAuthorityOwner: feeAuthClass.owner,
        feeAuthorityKind: feeAuthClass.kind,
      },
      feeRails: {
        transferFeeBps: feeBps,
        nextEpochTransferFeeBps: parsedMint?.nextEpochFeeBps ?? null,
        nextTransferFeeEpoch: parsedMint?.nextFeeEpoch ?? null,
        scheduledFeeEtaHours: parsedMint?.scheduledFeeEtaHours ?? null,
        solDepositFeeBps: sp?.solDepositFeeBps ?? lst.solDepositFeeBpsPacked,
        solWithdrawalFeeBps: sp?.solWithdrawalFeeBps ?? lst.solWithdrawalFeeBpsPacked,
        nextSolWithdrawalFeeBps: sp?.nextSolWithdrawalFeeBps ?? null,
        wrapFeeBps: 0,
        unwrapFeeBps: 0,
        slotRefEnabled: lst.slotRefEnabled,
        slotRefFloorBps: lst.slotRefFloorBps,
        slotRefCapBps: lst.slotRefCapBps,
        slotRefSlowFloorBps: lst.slotRefSlowFloorBps,
        slotRefSlowCapBps: lst.slotRefSlowCapBps,
      },
      navFloor,
      spotPrice: navFloor,
      tvlSol,
      totalBurned: roundNum(Number(lst.totalBurned) / 10 ** lst.decimals, 6),
      totalToroSolBurned: roundNum(
        Number(lst.totalTorosolBurned + (pair?.totalTorosolBurned ?? 0n)) / 1e9,
        6,
      ),
      creator: displayCreator,
      onChainCreator: isNonZeroPk(lst.creator) ? lst.creator : '',
      creatorRenounced: !isNonZeroPk(lst.creator),
      createdSlot: lst.launchSlot,
      imageUrl: resolvedImageByMint.get(lst.mint) || '',
      metadataUrl: t22Meta.uri || '',
      liveOnChain: true,
      updatedAt: nowIso,
      protocolSinkBps: pair?.protocolSinkBps ?? globalProtocolSinkBps,
      crankTipBps: pair?.crankTipBps ?? globalCrankTipBps,
      creatorHarvestBps: pair?.creatorHarvestBps ?? lst.creatorHarvestBps,
      burnShareBps,
      addLiqShareBps: Math.max(0, 10_000 - burnShareBps),
      managedPairPda: pair?.pda || (isNonZeroPk(lst.managedPairPda) ? lst.managedPairPda : ''),
      hasManagedPair: Boolean(pair) || lst.hasManagedPair,
    }
    await store.upsertAsset(patch)
    upserts.push(patch)
  }

  // 2. Hydrate PR #694 WrapVault assets (including recursive Shield Stacking depth 2+!)
  for (const wv of sortedWraps) {
    const mintBytes = getRaw(wv.wrappedMint)
    const escrowBytes = getRaw(wv.escrow)
    const parsedMint = mintBytes ? parseMintT22(mintBytes, curEpoch, epochMeta) : null
    const t22Meta = mintBytes ? parseT22TokenMetadata(mintBytes) : {}
    const pair = managedPairByMint.get(wv.wrappedMint)
    const feeAuthClass = classifyFeeAuth(parsedMint?.transferFeeConfigAuthority || null, knownToroPdas)

    const escrowAtoms = escrowBytes && escrowBytes.length >= 72 ? readU64LE(escrowBytes, 64) : 0n
    const wrappedSupply = parsedMint?.supply ?? 0n
    const navFloor =
      wrappedSupply > 0n && escrowAtoms > 0n
        ? roundNum(Number(escrowAtoms) / Number(wrappedSupply), 6)
        : 1.0

    const parentSym = resolvedSymByMint.get(wv.unwrappedMint)
    const fallbackSym =
      parentSym === 'USDC'
        ? 'toroUSDC'
        : parentSym === 'toroUSDC' || wv.wrapDepth === 2
          ? `toro2${(parentSym || 'ASSET').replace(/^toro/i, '')}`
          : parentSym
            ? `toro${parentSym}`
            : `tWrap-${wv.wrappedMint.slice(0, 4)}`
    const symbol = t22Meta.symbol || fallbackSym
    const name =
      t22Meta.name ||
      (wv.wrapDepth >= 2 ? `${symbol} (Over-Shield x${wv.wrapDepth})` : `${symbol} (Shield x1)`)
    resolvedSymByMint.set(wv.wrappedMint, symbol)

    const dec = wv.unwrappedDecimals || 9
    const escrowUi = Number(escrowAtoms) / 10 ** dec
    const tvlSol =
      wv.unwrappedMint === ADDR.USDC_MINT || wv.unwrappedMint === ADDR.USDT_MINT || parentSym?.includes('USDC')
        ? roundNum(solUsd > 0 ? escrowUi / solUsd : 0, 4)
        : roundNum(escrowUi, 4)

    const isNonZeroPk = (k?: string) => Boolean(k && k !== ZERO_PK_STR)
    const liveWp = liveWhirlpoolByMint.get(wv.wrappedMint)?.pubkey
    const burnShareBps = pair?.burnShareBps ?? wv.burnShareBps
    let pendingWithheld = parsedMint?.withheldInMint ?? 0n
    for (const v of vaultsByMint.get(wv.wrappedMint) ?? []) {
      pendingWithheld += parseT22AcctWithheld(getRaw(v))
    }
    const pendingLiftPct =
      wrappedSupply > 0n && pendingWithheld > 0n
        ? roundNum(((Number(pendingWithheld) * (burnShareBps / 10_000)) / Number(wrappedSupply)) * 100, 3)
        : 0
    const patch: Partial<StoredLaunchedAsset> & { mint: string } = {
      mint: wv.wrappedMint,
      symbol,
      name,
      kind: 'WRAPPED_SPL_T22',
      underlyingMint: wv.unwrappedMint,
      torosolPool: isNonZeroPk(pair?.whirlpool) ? pair!.whirlpool : liveWp || '',
      aggroPreset: aggroU8ToName(wv.aggroPreset),
      feeMode: pair ? feeModeU8ToName(pair.feeMode) : 'AutoTwap',
      currentFeeBps: parsedMint?.transferFeeBps ?? wv.protocolFeeBps,
      nextEpochFeeBps: parsedMint?.nextEpochFeeBps ?? null,
      nextFeeEpoch: parsedMint?.nextFeeEpoch ?? null,
      scheduledFeeEtaHours: parsedMint?.scheduledFeeEtaHours ?? null,
      pendingWithheldAtoms: pendingWithheld.toString(),
      pendingLiftPct,
      authorities: {
        mintAuthority: parsedMint?.mintAuthority ?? null,
        freezeAuthority: parsedMint?.freezeAuthority ?? null,
        transferFeeConfigAuthority: parsedMint?.transferFeeConfigAuthority || null,
        withdrawWithheldAuthority: parsedMint?.withdrawWithheldAuthority || null,
        feeAuthorityOwner: feeAuthClass.owner,
        feeAuthorityKind: feeAuthClass.kind,
      },
      feeRails: {
        transferFeeBps: parsedMint?.transferFeeBps ?? wv.protocolFeeBps,
        nextEpochTransferFeeBps: parsedMint?.nextEpochFeeBps ?? null,
        nextTransferFeeEpoch: parsedMint?.nextFeeEpoch ?? null,
        scheduledFeeEtaHours: parsedMint?.scheduledFeeEtaHours ?? null,
        solDepositFeeBps: 0,
        solWithdrawalFeeBps: 0,
        nextSolWithdrawalFeeBps: null,
        wrapFeeBps: wv.wrapFeeBps,
        unwrapFeeBps: wv.unwrapFeeBps,
        slotRefEnabled: wv.slotRefEnabled,
        slotRefFloorBps: wv.slotRefFloorBps,
        slotRefCapBps: wv.slotRefCapBps,
        slotRefSlowFloorBps: wv.slotRefSlowFloorBps,
        slotRefSlowCapBps: wv.slotRefSlowCapBps,
      },
      navFloor: safePositive(navFloor, 1.0),
      spotPrice: safePositive(navFloor, 1.0),
      tvlSol,
      totalBurned: roundNum(Number(wv.totalWrappedBurned) / 10 ** dec, 6),
      totalToroSolBurned: roundNum(
        Number(wv.totalTorosolBurned + (pair?.totalTorosolBurned ?? 0n)) / 1e9,
        6,
      ),
      creator: isNonZeroPk(wv.creator) ? wv.creator : t22Meta.updateAuthority || '',
      onChainCreator: isNonZeroPk(wv.creator) ? wv.creator : '',
      creatorRenounced: !isNonZeroPk(wv.creator),
      imageUrl: resolvedImageByMint.get(wv.wrappedMint) || '',
      metadataUrl: t22Meta.uri || '',
      liveOnChain: true,
      updatedAt: nowIso,
      protocolSinkBps: pair?.protocolSinkBps ?? wv.protocolFeeBps,
      crankTipBps: pair?.crankTipBps ?? wv.crankTipBps,
      creatorHarvestBps: pair?.creatorHarvestBps ?? wv.creatorHarvestBps,
      burnShareBps,
      addLiqShareBps: Math.max(0, 10_000 - burnShareBps),
      managedPairPda: pair?.pda || (isNonZeroPk(wv.managedPair) ? wv.managedPair : ''),
      hasManagedPair: Boolean(pair),
      vaultId: wv.vaultId.toString(),
    }
    await store.upsertAsset(patch)
    upserts.push(patch)
  }

  // 3. Always hydrate live bootstrapped 62c8kgj1 assets (toro-kSH, bKSH-PUMP, CompanionPolMint HQUD) via targeted getMultipleAccounts
  const seenUpsertMints = new Set(upserts.map((u) => u.mint))
  for (const boot of MONOLITH_BOOTSTRAPPED_ASSETS) {
    if (seenUpsertMints.has(boot.mint)) continue
    const mintBytes = getRaw(boot.mint)
    const parsedMint = mintBytes ? parseMintT22(mintBytes, curEpoch, epochMeta) : null
    const t22Meta = mintBytes ? parseT22TokenMetadata(mintBytes) : {}
    const poolBytes = getRaw(boot.pool)
    const poolHasLiq = Boolean(
      poolBytes && poolBytes.length >= 65 && (readU64LE(poolBytes, 49) > 0n || readU64LE(poolBytes, 57) > 0n),
    )
    const feeBps = parsedMint?.transferFeeBps ?? boot.feeBps
    const pendingWithheld = parsedMint?.withheldInMint ?? 0n
    const bootSupply = parsedMint?.supply ?? 0n
    const pendingLiftPct =
      bootSupply > 0n && pendingWithheld > 0n
        ? roundNum((Number(pendingWithheld) / Number(bootSupply)) * 100, 3)
        : 0
    const isPolCoin = boot.mint === ADDR.COMPANION_POL_MINT
    const patch: Partial<StoredLaunchedAsset> & { mint: string } = {
      mint: boot.mint,
      symbol: t22Meta.symbol || boot.symbol,
      name: t22Meta.name || boot.name,
      kind: 'WRAPPED_SPL_T22',
      underlyingMint: boot.underlyingMint,
      torosolPool: boot.pool,
      aggroPreset: isPolCoin || boot.mint === ADDR.BKSH_PUMP_MINT ? 'MostAggro' : 'Balanced',
      feeMode: 'AutoTwap',
      currentFeeBps: feeBps,
      nextEpochFeeBps: parsedMint?.nextEpochFeeBps ?? null,
      nextFeeEpoch: parsedMint?.nextFeeEpoch ?? null,
      scheduledFeeEtaHours: parsedMint?.scheduledFeeEtaHours ?? null,
      pendingWithheldAtoms: pendingWithheld.toString(),
      pendingLiftPct,
      authorities: {
        mintAuthority: parsedMint?.mintAuthority ?? null,
        freezeAuthority: parsedMint?.freezeAuthority ?? null,
        transferFeeConfigAuthority: parsedMint?.transferFeeConfigAuthority || null,
        withdrawWithheldAuthority: parsedMint?.withdrawWithheldAuthority || null,
        feeAuthorityOwner: parsedMint?.withdrawWithheldAuthority ? ADDR.TORO_PROTOCOL_PROGRAM : null,
        feeAuthorityKind: isPolCoin ? 'Revoked' : parsedMint?.mintAuthority ? 'Program PDA' : 'Revoked',
      },
      feeRails: {
        transferFeeBps: feeBps,
        nextEpochTransferFeeBps: parsedMint?.nextEpochFeeBps ?? null,
        nextTransferFeeEpoch: parsedMint?.nextFeeEpoch ?? null,
        scheduledFeeEtaHours: parsedMint?.scheduledFeeEtaHours ?? null,
        solDepositFeeBps: 0,
        solWithdrawalFeeBps: 0,
        nextSolWithdrawalFeeBps: null,
        wrapFeeBps: 0,
        unwrapFeeBps: 0,
        slotRefEnabled: protocolSlotRef?.enabled ?? true,
        slotRefFloorBps: protocolSlotRef?.floorBps ?? 15,
        slotRefCapBps: protocolSlotRef?.capBps ?? 2500,
        slotRefSlowFloorBps: protocolSlotRef?.slowFloorBps ?? 5,
        slotRefSlowCapBps: protocolSlotRef?.slowCapBps ?? 1000,
      },
      navFloor: 1.0,
      spotPrice: 1.0,
      tvlSol: 0,
      totalBurned: 0,
      totalToroSolBurned: 0,
      creator: isPolCoin ? '' : ADDR.OPERATOR,
      onChainCreator: isPolCoin ? '' : ADDR.OPERATOR,
      creatorRenounced: isPolCoin,
      createdSlot: 478821313,
      imageUrl: '',
      metadataUrl: t22Meta.uri || boot.appUrl,
      liveOnChain: Boolean(mintBytes) || poolHasLiq,
      updatedAt: nowIso,
      protocolSinkBps: globalProtocolSinkBps,
      crankTipBps: globalCrankTipBps,
      creatorHarvestBps: 0,
      burnShareBps: 6000,
      addLiqShareBps: 4000,
      managedPairPda: boot.vault,
      hasManagedPair: poolHasLiq,
      vaultId: boot.module,
    }
    await store.upsertAsset(patch)
    upserts.push(patch)
    seenUpsertMints.add(boot.mint)
  }

  const summary: DiscoveredProtocolSummary = {
    discoveredCount: upserts.length,
    protocolTotalTorosolBurned,
    protocolSlotRef,
    assets: upserts,
  }
  const hasHydratedAccounts =
    fetchKeys.length === 0 || (Array.isArray(multiRes?.value) && multiRes.value.some((v) => Boolean(v?.data?.[0])))
  if (upserts.length > 0 && hasHydratedAccounts) {
    discoveryCache = { data: summary, at: now }
  }
  return summary
}
