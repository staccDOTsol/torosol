// Live Mainnet `toro-protocol` (`toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG`) On-Chain Discovery
// Decodes `LaunchedLst`, `WrapVault` (PR #694), `ManagedPair`, and Token-2022 `TokenMetadata`
// directly via read-only RPC (`getProgramAccounts` + batched `getMultipleAccounts`).
// ZERO KV writes, 15s isolate TTL, bit-exact with `toro-protocol` Rust Pod layouts!

import {
  ADDR,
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

const KNOWN_UNDERLYING_SYMBOLS: Record<string, string> = {
  [ADDR.WSOL_MINT]: 'SOL',
  [ADDR.USDC_MINT]: 'USDC',
  [ADDR.USDT_MINT]: 'USDT',
  [ADDR.TORO_MINT]: 'toroSOL',
  [ADDR.JITO_SOL_MINT]: 'JitoSOL',
  [ADDR.MSOL_MINT]: 'mSOL',
  [ADDR.INF_MINT]: 'INF',
}

// Canonical mainnet toroWtvp PDAs used as a zero-429 getMultipleAccounts fallback
// whenever getProgramAccounts is rate-limited or blocked on public RPC endpoints.
const KNOWN_PROTOCOL_PDAS: readonly string[] = [
  '5kk4kMach5poWsQcs7pqUWgyd5ALW7xAw7sLatyxfSkf', // ProtocolConfig
  'CVMAcNmYUkDAJG6Zo2n2imxiXkurhWhUvVbWmZcjkzYS', // LaunchedLst toroLST-ARpP
  '54gbPDBLWzNP3bjFVfc43cMp4QNUeFVucUkwADDPZsDL', // WrapVault toroUSDC (d=1)
  '7pK3m1kMLgzGgyNvXAqKvdyWmk497ELJv8QujJptCPqt', // WrapVault toro2USDC (d=2)
  'DnNSoB1KQrrue2rZdjDgc8eYxBU7KnE1o4AQDZPZ3LNr', // ManagedPair toroUSDC/toroSOL
]

/**
 * Parses Token-2022 `TokenMetadata` extension (TLV type = 19) directly from raw mint bytes.
 */
export function parseT22TokenMetadata(d: Uint8Array): { name?: string; symbol?: string; uri?: string } {
  if (d.length <= 166 || d[165] !== 1) return {}
  let off = 166
  const dec = new TextDecoder()
  while (off + 4 <= d.length) {
    const type = readU16LE(d, off)
    const len = readU16LE(d, off + 2)
    if (type === 0) break
    if (type === 19 && off + 4 + len <= d.length) {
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
  assets: Array<Partial<StoredLaunchedAsset> & { mint: string }>
}

const DISCOVERY_TTL_MS = 15_000
let discoveryCache: { data: DiscoveredProtocolSummary; at: number } | null = null

export function resetProtocolDiscoveryCacheForTest(): void {
  discoveryCache = null
}

/**
 * Queries live Solana mainnet `toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG` accounts,
 * computes exact on-chain floor NAVs (`StakePool totalLamports / supply` for LSTs and
 * PR #694 `escrow / wrappedSupply` for WrapVaults), reads T22 TokenMetadata, and upserts
 * into `IndexerStore` (D1 or memory — ZERO KV writes!).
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
  try {
    rawAccounts = await rpcCall<Array<{ pubkey: string; account: { data: [string, string] } }>>(
      env,
      'getProgramAccounts',
      [
        ADDR.TORO_PROTOCOL_PROGRAM,
        { encoding: 'base64', commitment: 'confirmed' },
      ],
    )
  } catch {
    rawAccounts = []
  }

  // Fallback to 1 lightweight getMultipleAccounts on known toroWtvp PDAs if getProgramAccounts
  // was rate-limited or rejected on public RPC, so live WrapVault/LST floors always stay fresh!
  if (!Array.isArray(rawAccounts) || rawAccounts.length === 0) {
    try {
      const fallbackKeys = new Set<string>(KNOWN_PROTOCOL_PDAS)
      const stored = await store.getAssets().catch(() => [])
      for (const a of stored) {
        if (a.torosolPool && a.torosolPool.length >= 32 && a.mint !== ADDR.TORO_MINT) {
          fallbackKeys.add(a.torosolPool)
        }
      }
      const keyList = Array.from(fallbackKeys).slice(0, 64)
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
      return { discoveredCount: 0, protocolTotalTorosolBurned: 0, assets: [] }
    }
  }

  if (!Array.isArray(rawAccounts) || rawAccounts.length === 0) {
    return { discoveredCount: 0, protocolTotalTorosolBurned: 0, assets: [] }
  }

  let protocolTotalTorosolBurned = 0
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
    aggroPreset: number
    decimals: number
  }> = []

  const wrapVaults: Array<{
    pda: string
    unwrappedMint: string
    wrappedMint: string
    escrow: string
    creator: string
    managedPair: string
    totalWrappedBurned: bigint
    totalTorosolBurned: bigint
    protocolFeeBps: number
    aggroPreset: number
    unwrappedDecimals: number
    wrapDepth: number
  }> = []

  const managedPairByMint = new Map<
    string,
    {
      pda: string
      whirlpool: string
      whirlpoolFeeBps: number
      feeMode: number
      totalAssetBurned: bigint
      totalTorosolBurned: bigint
    }
  >()

  for (const acc of rawAccounts) {
    const rawB64 = acc?.account?.data?.[0]
    if (!rawB64) continue
    const buf = base64ToBytes(rawB64)
    if (buf.length < 16) continue

    if (buf.length >= 200 && hasDisc(buf, DISC_PROTOCOL_CONFIG)) {
      protocolTotalTorosolBurned = roundNum(Number(readU64LE(buf, 144)) / 1e9, 6)
    } else if (buf.length >= 432 && hasDisc(buf, DISC_LAUNCHED_LST)) {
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
        aggroPreset: buf[422] ?? 2,
        decimals: buf[423] ?? 9,
      })
    } else if (buf.length >= 1744 && hasDisc(buf, DISC_WRAP_VAULT)) {
      wrapVaults.push({
        pda: acc.pubkey,
        unwrappedMint: readPk(buf, 8),
        wrappedMint: readPk(buf, 72),
        escrow: readPk(buf, 104),
        creator: readPk(buf, 200),
        managedPair: readPk(buf, 264),
        totalWrappedBurned: readU64LE(buf, 328),
        totalTorosolBurned: readU64LE(buf, 336),
        protocolFeeBps: readU16LE(buf, 1720),
        aggroPreset: buf[1728] ?? 2,
        unwrappedDecimals: buf[1730] ?? 9,
        wrapDepth: buf[1736] || 1,
      })
    } else if (buf.length >= 1984 && hasDisc(buf, DISC_MANAGED_PAIR)) {
      const assetMint = readPk(buf, 1464)
      managedPairByMint.set(assetMint, {
        pda: acc.pubkey,
        whirlpool: readPk(buf, 1592),
        whirlpoolFeeBps: readU16LE(buf, 1080),
        feeMode: buf[1094] ?? 1,
        totalAssetBurned: readU64LE(buf, 1232),
        totalTorosolBurned: readU64LE(buf, 1240),
      })
    }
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
  }
  for (const wv of wrapVaults) {
    addKey(wv.wrappedMint)
    addKey(wv.escrow)
  }

  const [multiRes, epochInfo] = await Promise.all([
    fetchKeys.length > 0
      ? rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
          fetchKeys.slice(0, 100),
          { encoding: 'base64', commitment: 'confirmed' },
        ]).catch(() => ({ value: [] }))
      : Promise.resolve({ value: [] }),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]).catch(() => ({ epoch: 1100 })),
  ])

  const getRaw = (k: string): Uint8Array | null => {
    const idx = keyIndex.get(k)
    if (idx === undefined) return null
    const b64 = multiRes?.value?.[idx]?.data?.[0]
    return b64 ? base64ToBytes(b64) : null
  }

  const curEpoch = Number(epochInfo?.epoch ?? 1100)
  const upserts: Array<Partial<StoredLaunchedAsset> & { mint: string }> = []
  const nowIso = new Date(now).toISOString()

  // Sort wrap vaults by wrapDepth ascending so parent symbols resolve before child wraps (e.g. USDC -> toroUSDC -> toro2USDC)
  const sortedWraps = [...wrapVaults].sort((a, b) => a.wrapDepth - b.wrapDepth)
  const resolvedSymByMint = new Map<string, string>(Object.entries(KNOWN_UNDERLYING_SYMBOLS))

  // 1. Hydrate LaunchedLst assets
  for (const lst of launchedLsts) {
    const spBytes = getRaw(lst.stakePool)
    const mintBytes = getRaw(lst.mint)
    const sp = spBytes && spBytes.length >= 282 ? parseStakePool(spBytes) : null
    const parsedMint = mintBytes ? parseMintT22(mintBytes, curEpoch) : null
    const t22Meta = mintBytes ? parseT22TokenMetadata(mintBytes) : {}
    const pair = managedPairByMint.get(lst.mint)

    const navFloor = sp && Number.isFinite(sp.navSol) && sp.navSol > 0 ? roundNum(sp.navSol, 6) : 1.0
    const tvlSol = sp ? roundNum(Number(sp.totalLamports) / 1e9, 4) : 0
    const feeBps = parsedMint?.transferFeeBps ?? lst.transferFeeBps
    const symbol = t22Meta.symbol || `toroLST-${lst.mint.slice(0, 4)}`
    const name = t22Meta.name || `toroLST (${lst.mint.slice(0, 6)})`
    resolvedSymByMint.set(lst.mint, symbol)

    const patch: Partial<StoredLaunchedAsset> & { mint: string } = {
      mint: lst.mint,
      symbol,
      name,
      kind: 'LAUNCHED_LST',
      underlyingMint: ADDR.WSOL_MINT,
      torosolPool: pair?.whirlpool || lst.managedPairPda || ADDR.ORCA_SOL_POOL,
      aggroPreset: aggroU8ToName(lst.aggroPreset),
      feeMode: pair ? feeModeU8ToName(pair.feeMode) : 'AutoTwap',
      currentFeeBps: feeBps,
      navFloor,
      spotPrice: navFloor,
      tvlSol,
      totalBurned: roundNum(Number(lst.totalBurned) / 10 ** lst.decimals, 6),
      totalToroSolBurned: roundNum(
        Number(lst.totalTorosolBurned + (pair?.totalTorosolBurned ?? 0n)) / 1e9,
        6,
      ),
      creator: lst.creator,
      createdSlot: lst.launchSlot,
      metadataUrl: t22Meta.uri || '',
      liveOnChain: true,
      updatedAt: nowIso,
    }
    await store.upsertAsset(patch)
    upserts.push(patch)
  }

  // 2. Hydrate PR #694 WrapVault assets (including recursive Shield Stacking depth 2+!)
  for (const wv of sortedWraps) {
    const mintBytes = getRaw(wv.wrappedMint)
    const escrowBytes = getRaw(wv.escrow)
    const parsedMint = mintBytes ? parseMintT22(mintBytes, curEpoch) : null
    const t22Meta = mintBytes ? parseT22TokenMetadata(mintBytes) : {}
    const pair = managedPairByMint.get(wv.wrappedMint)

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

    const isNonZeroPk = (k?: string) => Boolean(k && k !== '11111111111111111111111111111111')
    const patch: Partial<StoredLaunchedAsset> & { mint: string } = {
      mint: wv.wrappedMint,
      symbol,
      name,
      kind: 'WRAPPED_SPL_T22',
      underlyingMint: wv.unwrappedMint,
      torosolPool: isNonZeroPk(pair?.whirlpool)
        ? pair!.whirlpool
        : isNonZeroPk(wv.managedPair)
          ? wv.managedPair
          : wv.pda,
      aggroPreset: aggroU8ToName(wv.aggroPreset),
      feeMode: pair ? feeModeU8ToName(pair.feeMode) : 'AutoTwap',
      currentFeeBps: parsedMint?.transferFeeBps ?? wv.protocolFeeBps,
      navFloor: safePositive(navFloor, 1.0),
      spotPrice: safePositive(navFloor, 1.0),
      tvlSol,
      totalBurned: roundNum(Number(wv.totalWrappedBurned) / 10 ** dec, 6),
      totalToroSolBurned: roundNum(
        Number(wv.totalTorosolBurned + (pair?.totalTorosolBurned ?? 0n)) / 1e9,
        6,
      ),
      creator: wv.creator,
      metadataUrl: t22Meta.uri || '',
      liveOnChain: true,
      updatedAt: nowIso,
    }
    await store.upsertAsset(patch)
    upserts.push(patch)
  }

  const summary: DiscoveredProtocolSummary = {
    discoveredCount: upserts.length,
    protocolTotalTorosolBurned,
    assets: upserts,
  }
  const hasHydratedAccounts =
    fetchKeys.length === 0 || (Array.isArray(multiRes?.value) && multiRes.value.some((v) => Boolean(v?.data?.[0])))
  if (upserts.length > 0 && hasHydratedAccounts) {
    discoveryCache = { data: summary, at: now }
  }
  return summary
}
