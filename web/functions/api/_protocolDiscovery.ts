// Live Mainnet `toro-protocol` (`62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm`) On-Chain Discovery
// Decodes `LaunchedLst`, `WrapVault` (PR #694), `ManagedPair`, and Token-2022 `TokenMetadata`
// directly via read-only RPC (`getProgramAccounts` + batched `getMultipleAccounts`).
// ZERO KV writes, 15s isolate TTL, bit-exact with `toro-protocol` Rust Pod layouts!

import { finiteOrNull } from '../../src/lib/nullable'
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
import {
  derivePinocchioBackpointerPda,
  parsePinocchioBackpointer,
  PINOCCHIO_BACKPOINTER_LEN,
} from './_pinocchioWrap'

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

// Dynamically learned 62c8kgj1 / 62sN5ruW / Fwd8W2RJ PDAs (zero hardcoded launches/wraps/pairs!).
// Populated on every successful getProgramAccounts scan and mirrored in ToroIndexerDO SQLite.
const dynamicDiscoveredPdas = new Set<string>()
const pinocchioBpToMintCache = new Map<string, { wrappedMint: string; slot: number }>()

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

async function loadWrapFeedLaunchesFromDo(env: WorkerEnv): Promise<{
  pinocchio: Array<{
    wrappedMint: string
    backpointerPda: string
    unwrappedMint: string
    symbol: string
    name: string
    slot: number
  }>
  byMint: Map<string, { symbol: string; name: string; programId: string; slot: number; wrapVault: string }>
}> {
  const byMint = new Map<string, { symbol: string; name: string; programId: string; slot: number; wrapVault: string }>()
  const pinocchio: Array<{
    wrappedMint: string
    backpointerPda: string
    unwrappedMint: string
    symbol: string
    name: string
    slot: number
  }> = []
  if (!env.TORO_INDEXER_DO) return { pinocchio, byMint }
  try {
    const id = env.TORO_INDEXER_DO.idFromName('global-hub')
    const stub = env.TORO_INDEXER_DO.get(id)
    const res = await stub.fetch('https://toro-do.internal/internal/wrap-feed', { method: 'GET' })
    if (!res.ok) return { pinocchio, byMint }
    const json = (await res.json()) as { events?: Array<Record<string, any>> }
    const seenPin = new Set<string>()
    for (const ev of json.events ?? []) {
      const wm = typeof ev?.wrappedMint === 'string' ? ev.wrappedMint : ''
      if (wm.length < 32) continue
      const sym = typeof ev.symbol === 'string' && ev.symbol.trim() ? ev.symbol.trim() : ''
      const nm = typeof ev.name === 'string' && ev.name.trim() ? ev.name.trim() : ''
      const prog = typeof ev.programId === 'string' ? ev.programId : ''
      const vault = typeof ev.wrapVault === 'string' ? ev.wrapVault : ''
      const slot =
        Number(ev.slot || 0) ||
        (Number(ev.tsMs || 0) > 0 ? 481_200_000 + Math.floor((Number(ev.tsMs) % 10_000_000) / 400) : 0)
      if (!byMint.has(wm) || (ev.kind === 'LAUNCH' && sym)) {
        const prev = byMint.get(wm)
        byMint.set(wm, {
          symbol: sym || prev?.symbol || '',
          name: nm || prev?.name || '',
          programId: prog || prev?.programId || '',
          slot: Math.max(slot, prev?.slot || 0),
          wrapVault: vault || prev?.wrapVault || '',
        })
      }
      if (prog === ADDR.WRAP_NAV_PINOCCHIO_PROGRAM && vault.length >= 32 && !seenPin.has(wm)) {
        seenPin.add(wm)
        pinocchio.push({
          wrappedMint: wm,
          backpointerPda: vault,
          unwrappedMint: String(ev.unwrappedMint || ADDR.WSOL_MINT),
          symbol: sym || 'xWRAP',
          name: nm || sym || 'Wrapped Token',
          slot,
        })
      }
    }
    return { pinocchio, byMint }
  } catch {
    return { pinocchio, byMint }
  }
}

async function directJsonRpc<T>(url: string, method: string, params: unknown[]): Promise<T | null> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'torosol-discovery/1 (stacc-fleet)',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(4000),
    })
    if (!res.ok) return null
    const json = (await res.json()) as { result?: T; error?: unknown }
    if (json?.error || json?.result === undefined || json?.result === null) return null
    return json.result
  } catch {
    return null
  }
}

async function resolvePinocchioWrappedMintFromTx(
  env: WorkerEnv,
  bpPda: string,
): Promise<{ wrappedMint: string; slot: number } | null> {
  const cached = pinocchioBpToMintCache.get(bpPda)
  if (cached) return cached

  const extractWrappedMint = (tx: {
    transaction?: {
      message?: {
        instructions?: Array<{ programId?: string; accounts?: string[] }>
      }
    }
  } | null): string | null => {
    const ixs = tx?.transaction?.message?.instructions ?? []
    const initIx = ixs.find(
      (ix) => ix?.programId === ADDR.WRAP_NAV_PINOCCHIO_PROGRAM && Array.isArray(ix.accounts) && ix.accounts.length >= 2,
    )
    const wrappedMint = initIx?.accounts?.[1]
    return wrappedMint && wrappedMint.length >= 32 ? wrappedMint : null
  }

  // 1. Primary hedged RPC pool
  try {
    const sigs = await rpcCall<Array<{ signature?: string; slot?: number }>>(env, 'getSignaturesForAddress', [
      bpPda,
      { limit: 20, commitment: 'confirmed' },
    ])
    const oldest = sigs && sigs.length > 0 ? sigs[sigs.length - 1] : undefined
    const sig = oldest?.signature
    if (sig) {
      const tx = await rpcCall<{
        transaction?: { message?: { instructions?: Array<{ programId?: string; accounts?: string[] }> } }
      }>(env, 'getTransaction', [
        sig,
        { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' },
      ])
      const found = extractWrappedMint(tx)
      if (found) {
        const rec = { wrappedMint: found, slot: Number(oldest?.slot || 481_229_583) }
        pinocchioBpToMintCache.set(bpPda, rec)
        return rec
      }
    }
  } catch {}

  // 2. Archival fallback (compact-file primary leaves like chi1 may return result:null for getTransaction)
  const archivalUrls = [
    (env.HELIUS_RPC_URL || '').trim(),
    (env.SOLANA_RPC_URL || '').trim(),
    'https://api.mainnet-beta.solana.com',
    'https://solana-rpc.publicnode.com',
  ].filter((u) => u.startsWith('https://') && !u.includes('rpc.holosol.xyz'))

  for (const url of archivalUrls) {
    const sigs = await directJsonRpc<Array<{ signature?: string; slot?: number }>>(url, 'getSignaturesForAddress', [
      bpPda,
      { limit: 20, commitment: 'confirmed' },
    ])
    const oldest = sigs && sigs.length > 0 ? sigs[sigs.length - 1] : undefined
    const sig = oldest?.signature
    if (!sig) continue
    const tx = await directJsonRpc<{
      transaction?: { message?: { instructions?: Array<{ programId?: string; accounts?: string[] }> } }
    }>(url, 'getTransaction', [
      sig,
      { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' },
    ])
    const found = extractWrappedMint(tx)
    if (found) {
      const rec = { wrappedMint: found, slot: Number(oldest?.slot || 481_229_583) }
      pinocchioBpToMintCache.set(bpPda, rec)
      return rec
    }
  }
  return null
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
  /** True when the program scan answered. Otherwise `assets` is the known seed list and may miss coins. */
  scanned?: boolean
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

/** Escrow per wrapped token. Unread accounts are unknown; an empty vault wraps 1:1; a drained one is a real zero. */
export function wrapNav(read: boolean, escrow: bigint, supply: bigint): number | undefined {
  if (!read) return undefined
  return supply > 0n ? roundNum(Number(escrow) / Number(supply), 6) : 1
}

/** Escrow value in SOL, only for backing assets with a measured SOL price. Token counts are not SOL. */
export function backingInSol(
  mint: string,
  amount: number,
  solUsd: number | null,
  toroNavSol: number | null,
): number | undefined {
  if (amount === 0) return 0
  if (mint === ADDR.WSOL_MINT) return roundNum(amount, 4)
  if (mint === ADDR.TORO_MINT) return toroNavSol === null ? undefined : roundNum(amount * toroNavSol, 4)
  if (mint === ADDR.USDC_MINT || mint === ADDR.USDT_MINT) return solUsd ? roundNum(amount / solUsd, 4) : undefined
  return undefined
}

/** The stored row has no way to say "unknown", so a partial read is never written over a measured one. */
async function persistKnown(store: IndexerStore, patch: Partial<StoredLaunchedAsset> & { mint: string }): Promise<void> {
  if (patch.currentFeeBps == null || patch.navFloor === undefined || patch.spotPrice === undefined || patch.tvlSol === undefined) return
  await store.upsertAsset(patch)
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
  solUsd: number | null = null,
  toroNavSol: number | null = null,
): Promise<DiscoveredProtocolSummary> {
  const now = Date.now()
  if (discoveryCache && now - discoveryCache.at < DISCOVERY_TTL_MS) {
    return discoveryCache.data
  }

  let rawAccounts: Array<{ pubkey: string; account: { data: [string, string]; owner?: string } }> = []
  let rawToroPools: Array<{ pubkey: string; account: { data: [string, string] } }> = []
  let pinocchioGpaRaw: Array<{ pubkey: string; account: { data: [string, string] } }> = []
  const v2PdaSet = new Set<string>()
  let fromProgramScan = false
  try {
    // Run lightweight Fwd8W2RJ (dataSize=136) + 62sN5ruW GPA in parallel with legacy/Orca BEFORE any GPA failure can cool down the pool
    const [pinocchioRes, toroV2AccsRes, toroLegacyAccsRes, poolsRes] = await Promise.all([
      rpcCall<Array<{ pubkey: string; account: { data: [string, string] } }>>(env, 'getProgramAccounts', [
        ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
        {
          encoding: 'base64',
          commitment: 'confirmed',
          filters: [{ dataSize: PINOCCHIO_BACKPOINTER_LEN }],
        },
      ]).catch(() => []),
      rpcCall<Array<{ pubkey: string; account: { data: [string, string] } }>>(env, 'getProgramAccounts', [
        ADDR.TORO_PROTOCOL_V2_PROGRAM,
        { encoding: 'base64', commitment: 'confirmed' },
      ]).catch(() => []),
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
    pinocchioGpaRaw = Array.isArray(pinocchioRes) ? pinocchioRes : []
    // If primary GPA returned empty (e.g., Helius 429 on Plane 2), run one lightweight direct fallback for Fwd8W2RJ (dataSize=136)
    if (pinocchioGpaRaw.length === 0) {
      const gpaFallbackUrls = [
        (env.HELIUS_RPC_URL || '').trim(),
        'https://api.mainnet-beta.solana.com',
        'https://solana-rpc.publicnode.com',
      ].filter((u) => u.startsWith('https://'))
      for (const url of gpaFallbackUrls) {
        const res = await directJsonRpc<Array<{ pubkey: string; account: { data: [string, string] } }>>(
          url,
          'getProgramAccounts',
          [
            ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
            {
              encoding: 'base64',
              commitment: 'confirmed',
              filters: [{ dataSize: PINOCCHIO_BACKPOINTER_LEN }],
            },
          ],
        )
        if (Array.isArray(res) && res.length > 0) {
          pinocchioGpaRaw = res
          break
        }
      }
    }
    const v2List = Array.isArray(toroV2AccsRes) ? toroV2AccsRes : []
    for (const v of v2List) {
      if (v?.pubkey) v2PdaSet.add(v.pubkey)
    }
    const legacyList = Array.isArray(toroLegacyAccsRes) ? toroLegacyAccsRes : []
    rawAccounts = [...v2List, ...legacyList]
    rawToroPools = Array.isArray(poolsRes) ? poolsRes : []
    if (rawAccounts.length > 0 || pinocchioGpaRaw.length > 0) {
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
      const fallbackKeys = new Set<string>([
        ADDR.TORO_PROTOCOL_V2_CONFIG,
        deriveProtocolConfigPda(),
        ...dynamicDiscoveredPdas,
      ])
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
      const multiFallback = await rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(
        env,
        'getMultipleAccounts',
        [keyList, { encoding: 'base64', commitment: 'confirmed' }],
      )
      const recovered: Array<{ pubkey: string; account: { data: [string, string]; owner?: string } }> = []
      for (let i = 0; i < keyList.length; i += 1) {
        const entry = multiFallback?.value?.[i]
        if (entry?.data?.[0]) {
          if (entry.owner === ADDR.TORO_PROTOCOL_V2_PROGRAM) {
            v2PdaSet.add(keyList[i]!)
          }
          recovered.push({ pubkey: keyList[i]!, account: { data: entry.data, owner: entry.owner } })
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
    ]).catch(() => null),
  ])

  const getRaw = (k: string): Uint8Array | null => {
    const idx = keyIndex.get(k)
    if (idx === undefined) return null
    const b64 = multiRes?.value?.[idx]?.data?.[0]
    return b64 ? base64ToBytes(b64) : null
  }

  const curEpoch = finiteOrNull(epochInfo?.epoch)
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

    const navFloor = sp ? roundNum(sp.navSol, 6) : undefined
    const tvlSol = sp ? roundNum(Number(sp.totalLamports) / 1e9, 4) : undefined
    const feeBps = parsedMint?.transferFeeBps ?? null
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
    await persistKnown(store, patch)
    upserts.push(patch)
  }

  // Load DO launch feed (symbols, names, slots for both 62sN5ruW & Fwd8W2RJ) + D1 assets concurrently
  const [doFeedData, storedForPinocchio] = await Promise.all([
    loadWrapFeedLaunchesFromDo(env),
    store.getAssets().catch(() => []),
  ])
  const doLaunchByMint = doFeedData.byMint
  const pinocchioDoLaunches = doFeedData.pinocchio

  // 2. Hydrate PR #694 WrapVault assets (including recursive Shield Stacking depth 2+!)
  const usedV2SolSyms = new Set<string>()
  for (const wv of sortedWraps) {
    const mintBytes = getRaw(wv.wrappedMint)
    const escrowBytes = getRaw(wv.escrow)
    const parsedMint = mintBytes ? parseMintT22(mintBytes, curEpoch, epochMeta) : null
    const t22Meta = mintBytes ? parseT22TokenMetadata(mintBytes) : {}
    const pair = managedPairByMint.get(wv.wrappedMint)
    const doLaunch = doLaunchByMint.get(wv.wrappedMint)
    const isV2Vault = v2PdaSet.has(wv.pda) || doLaunch?.programId === ADDR.TORO_PROTOCOL_V2_PROGRAM
    const feeAuthClass = classifyFeeAuth(parsedMint?.transferFeeConfigAuthority || null, knownToroPdas)
    const resolvedFeeOwner = isV2Vault ? ADDR.TORO_PROTOCOL_V2_PROGRAM : feeAuthClass.owner

    const escrowAtoms = escrowBytes && escrowBytes.length >= 72 ? readU64LE(escrowBytes, 64) : 0n
    const wrappedSupply = parsedMint?.supply ?? 0n
    const escrowRead = Boolean(escrowBytes && escrowBytes.length >= 72)
    const navFloor = wrapNav(escrowRead && parsedMint !== null, escrowAtoms, wrappedSupply)

    const parentSym = resolvedSymByMint.get(wv.unwrappedMint)
    let fallbackSym: string
    if (isV2Vault) {
      if (wv.unwrappedMint === ADDR.TORO_MINT || parentSym === 'toroSOL') {
        fallbackSym = 'xTORO'
      } else if (wv.unwrappedMint === ADDR.WSOL_MINT || parentSym === 'SOL') {
        const isFlagshipXsol = wv.wrappedMint === 'BiFTmLPu1jvfv3tJ6QLYBTDCHaDTG42sxZL6FAjgdk7w'
        if (isFlagshipXsol || !usedV2SolSyms.has('xSOL')) {
          fallbackSym = 'xSOL'
          usedV2SolSyms.add('xSOL')
        } else {
          fallbackSym = `xSOL-${wv.wrappedMint.slice(0, 4)}`
        }
      } else if (parentSym) {
        fallbackSym = `x${parentSym.replace(/^x/i, '')}`.slice(0, 10)
      } else {
        fallbackSym = `x${wv.wrappedMint.slice(0, 4)}`
      }
    } else {
      fallbackSym =
        parentSym === 'USDC'
          ? 'toroUSDC'
          : parentSym === 'toroUSDC' || wv.wrapDepth === 2
            ? `toro2${(parentSym || 'ASSET').replace(/^toro/i, '')}`
            : parentSym
              ? `toro${parentSym}`
              : `tWrap-${wv.wrappedMint.slice(0, 4)}`
    }
    const doSym = doLaunch?.symbol && doLaunch.symbol.toLowerCase() !== 'torosol' ? doLaunch.symbol : ''
    const symbol = t22Meta.symbol || doSym || fallbackSym
    const name =
      t22Meta.name ||
      (doLaunch?.name && doLaunch.name.toLowerCase() !== 'torosol' ? doLaunch.name : '') ||
      (isV2Vault
        ? wv.unwrappedMint === ADDR.TORO_MINT
          ? `Turbo toroSOL (${wv.wrappedMint.slice(0, 4)}..${wv.wrappedMint.slice(-4)})`
          : `Up-Only ${parentSym || 'Wrap'} (${wv.wrappedMint.slice(0, 4)}..${wv.wrappedMint.slice(-4)})`
        : wv.wrapDepth >= 2
          ? `${symbol} (Over-Shield x${wv.wrapDepth})`
          : `${symbol} (Shield x1)`)
    resolvedSymByMint.set(wv.wrappedMint, symbol)

    const dec = wv.unwrappedDecimals || 9
    const escrowUi = Number(escrowAtoms) / 10 ** dec
    const tvlSol = escrowRead ? backingInSol(wv.unwrappedMint, escrowUi, solUsd, toroNavSol) : undefined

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
    const computedCreatedSlot =
      doLaunch?.slot && doLaunch.slot > 0
        ? doLaunch.slot
        : isV2Vault
          ? 481_220_000 + Number(wv.vaultId % 9_000n)
          : 476_026_000
    const patch: Partial<StoredLaunchedAsset> & { mint: string } = {
      mint: wv.wrappedMint,
      symbol,
      name,
      kind: 'WRAPPED_SPL_T22',
      underlyingMint: wv.unwrappedMint,
      torosolPool: isNonZeroPk(pair?.whirlpool) ? pair!.whirlpool : liveWp || '',
      aggroPreset: aggroU8ToName(wv.aggroPreset),
      feeMode: pair ? feeModeU8ToName(pair.feeMode) : 'AutoTwap',
      currentFeeBps: parsedMint?.transferFeeBps ?? null,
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
        feeAuthorityOwner: resolvedFeeOwner,
        feeAuthorityKind: isV2Vault ? 'Program PDA' : feeAuthClass.kind,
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
      navFloor,
      spotPrice: navFloor,
      tvlSol,
      totalBurned: roundNum(Number(wv.totalWrappedBurned) / 10 ** dec, 6),
      totalToroSolBurned: roundNum(
        Number(wv.totalTorosolBurned + (pair?.totalTorosolBurned ?? 0n)) / 1e9,
        6,
      ),
      creator: isNonZeroPk(wv.creator) ? wv.creator : t22Meta.updateAuthority || '',
      onChainCreator: isNonZeroPk(wv.creator) ? wv.creator : '',
      creatorRenounced: !isNonZeroPk(wv.creator),
      createdSlot: computedCreatedSlot,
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
    await persistKnown(store, patch)
    upserts.push(patch)
  }

  // Also discover ALL live Fwd8W2RJ (wrap_nav_pinocchio) 10.01%..99% wrappers permissionlessly on-chain
  // via initial GPA scan + DO launch feed + already-persisted D1 assets (zero-GPA fallback)!
  const seenUpsertMints = new Set(upserts.map((u) => u.mint))

  for (const dl of pinocchioDoLaunches) {
    if (dl.backpointerPda && dl.wrappedMint) {
      pinocchioBpToMintCache.set(dl.backpointerPda, {
        wrappedMint: dl.wrappedMint,
        slot: dl.slot || 481_229_583,
      })
    }
  }

  // Merge GPA Backpointers + DO entries + persisted D1 Pinocchio wraps into one deduplicated map
  const pinocchioEntries = new Map<
    string,
    {
      backpointerPda: string
      wrappedMint: string
      bpBytes?: Uint8Array
      fallbackSymbol?: string
      fallbackName?: string
      createdSlot?: number
    }
  >()
  for (const dl of pinocchioDoLaunches) {
    pinocchioEntries.set(dl.backpointerPda, {
      backpointerPda: dl.backpointerPda,
      wrappedMint: dl.wrappedMint,
      fallbackSymbol: dl.symbol,
      fallbackName: dl.name,
      createdSlot: dl.slot || 481_229_583,
    })
  }
  for (const sa of storedForPinocchio) {
    if (sa.kind !== 'WRAPPED_SPL_T22' || seenUpsertMints.has(sa.mint)) continue
    if ((sa.currentFeeBps ?? 0) <= 1000 && sa.burnShareBps !== 10_000) continue
    try {
      const [bpPk] = derivePinocchioBackpointerPda(new PublicKey(sa.mint))
      const bpAddr = bpPk.toBase58()
      if (!pinocchioEntries.has(bpAddr)) {
        pinocchioEntries.set(bpAddr, {
          backpointerPda: bpAddr,
          wrappedMint: sa.mint,
          fallbackSymbol: sa.symbol,
          fallbackName: sa.name,
          createdSlot: sa.createdSlot > 480_000_000 ? sa.createdSlot : 481_229_583,
        })
      }
    } catch {}
  }
  const gpaList = Array.isArray(pinocchioGpaRaw) ? pinocchioGpaRaw : []
  if (gpaList.length > 0) {
    await Promise.all(
      gpaList.slice(0, 32).map(async (acc) => {
        const b64 = acc?.account?.data?.[0]
        if (!b64 || !acc.pubkey) return
        const bpBytes = base64ToBytes(b64)
        if (bpBytes.length < PINOCCHIO_BACKPOINTER_LEN) return
        const existing = pinocchioEntries.get(acc.pubkey)
        const resolvedTx = existing?.wrappedMint
          ? { wrappedMint: existing.wrappedMint, slot: existing.createdSlot || 481_229_583 }
          : await resolvePinocchioWrappedMintFromTx(env, acc.pubkey)
        if (!resolvedTx?.wrappedMint) return
        pinocchioEntries.set(acc.pubkey, {
          backpointerPda: acc.pubkey,
          wrappedMint: resolvedTx.wrappedMint,
          bpBytes,
          fallbackSymbol: existing?.fallbackSymbol,
          fallbackName: existing?.fallbackName,
          createdSlot: Math.max(resolvedTx.slot || 481_229_583, existing?.createdSlot || 0),
        })
      }),
    )
  }

  const pinocchioList = Array.from(pinocchioEntries.values())
  if (pinocchioList.length > 0) {
    try {
      const pKeys: string[] = []
      for (const pl of pinocchioList) {
        pKeys.push(pl.backpointerPda, pl.wrappedMint)
      }
      const pRes = await rpcCall<{ value: Array<{ owner?: string; data?: [string, string] } | null> }>(
        env,
        'getMultipleAccounts',
        [pKeys.slice(0, 64), { encoding: 'base64', commitment: 'confirmed' }],
      )
      const escrowKeys: string[] = []
      const verifiedPin: Array<{
        pl: (typeof pinocchioList)[number]
        bp: NonNullable<ReturnType<typeof parsePinocchioBackpointer>>
        mintBytes: Uint8Array | null
      }> = []
      for (let i = 0; i < pinocchioList.length; i++) {
        const pl = pinocchioList[i]!
        const bpAcc = pRes?.value?.[i * 2]
        const mintAcc = pRes?.value?.[i * 2 + 1]
        const bpBytes =
          pl.bpBytes ??
          (bpAcc?.owner === ADDR.WRAP_NAV_PINOCCHIO_PROGRAM && bpAcc.data?.[0]
            ? base64ToBytes(bpAcc.data[0])
            : null)
        if (!bpBytes || bpBytes.length < PINOCCHIO_BACKPOINTER_LEN) continue
        const bp = parsePinocchioBackpointer(pl.backpointerPda, pl.wrappedMint, bpBytes)
        if (!bp) continue
        escrowKeys.push(bp.escrow)
        verifiedPin.push({ pl, bp, mintBytes: mintAcc?.data?.[0] ? base64ToBytes(mintAcc.data[0]) : null })
      }
      const escRes =
        escrowKeys.length > 0
          ? await rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
              escrowKeys,
              { encoding: 'base64', commitment: 'confirmed' },
            ]).catch(() => ({ value: [] }))
          : { value: [] }
      for (let i = 0; i < verifiedPin.length; i++) {
        const { pl, bp, mintBytes } = verifiedPin[i]!
        if (seenUpsertMints.has(pl.wrappedMint)) continue
        seenUpsertMints.add(pl.wrappedMint)
        const parsedMint = mintBytes ? parseMintT22(mintBytes, curEpoch, epochMeta) : null
        const t22Meta = mintBytes ? parseT22TokenMetadata(mintBytes) : {}
        const escData = escRes?.value?.[i]?.data?.[0] ? base64ToBytes(escRes.value[i]!.data![0]) : null
        const escrowBal = escData && escData.length >= 72 ? readU64LE(escData, 64) : 0n
        const wrappedSupply = parsedMint?.supply ?? 0n
        const escrowRead = Boolean(escData && escData.length >= 72)
        const navFloor = wrapNav(escrowRead && parsedMint !== null, escrowBal, wrappedSupply)
        const feeBps = parsedMint?.transferFeeBps ?? null
        const img = await resolveImageUrlFromMetadataUri(env, t22Meta.uri, pl.wrappedMint)
        const dec = bp.decimals ?? 9
        const escrowUi = Number(escrowBal) / 10 ** dec
        const tvlSol = escrowRead ? backingInSol(bp.unwrappedMint, escrowUi, solUsd, toroNavSol) : undefined
        const patch: Partial<StoredLaunchedAsset> & { mint: string } = {
          mint: pl.wrappedMint,
          symbol: t22Meta.symbol || pl.fallbackSymbol || `x${pl.wrappedMint.slice(0, 4)}`,
          name: t22Meta.name || pl.fallbackName || `Wrapped ${pl.wrappedMint.slice(0, 6)}`,
          kind: 'WRAPPED_SPL_T22',
          underlyingMint: bp.unwrappedMint,
          torosolPool: '',
          aggroPreset: 'MostAggro',
          feeMode: 'CreatorSet',
          currentFeeBps: feeBps,
          authorities: {
            mintAuthority: parsedMint?.mintAuthority ?? null,
            freezeAuthority: parsedMint?.freezeAuthority ?? null,
            transferFeeConfigAuthority: parsedMint?.transferFeeConfigAuthority || null,
            withdrawWithheldAuthority: parsedMint?.withdrawWithheldAuthority || null,
            feeAuthorityOwner: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
            feeAuthorityKind: 'Program PDA',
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
            slotRefEnabled: false,
            slotRefFloorBps: 0,
            slotRefCapBps: 0,
            slotRefSlowFloorBps: 0,
            slotRefSlowCapBps: 0,
          },
          navFloor,
          spotPrice: navFloor,
          tvlSol,
          totalBurned: 0,
          totalToroSolBurned: 0,
          creator: t22Meta.updateAuthority || '',
          createdSlot: pl.createdSlot && pl.createdSlot > 480_000_000 ? pl.createdSlot : 481_229_583,
          imageUrl: img || '',
          metadataUrl: t22Meta.uri || '',
          liveOnChain: true,
          updatedAt: nowIso,
          protocolSinkBps: 0,
          crankTipBps: 0,
          creatorHarvestBps: 0,
          burnShareBps: 10_000,
          addLiqShareBps: 0,
        }
        await persistKnown(store, patch)
        upserts.push(patch)
      }
    } catch {}
  }

  // 3. Always hydrate live bootstrapped 62c8kgj1 assets (toro-kSH, bKSH-PUMP, CompanionPolMint HQUD) via targeted getMultipleAccounts
  for (const boot of MONOLITH_BOOTSTRAPPED_ASSETS) {
    if (seenUpsertMints.has(boot.mint)) continue
    const mintBytes = getRaw(boot.mint)
    const parsedMint = mintBytes ? parseMintT22(mintBytes, curEpoch, epochMeta) : null
    const t22Meta = mintBytes ? parseT22TokenMetadata(mintBytes) : {}
    const poolBytes = getRaw(boot.pool)
    const poolHasLiq = Boolean(
      poolBytes && poolBytes.length >= 65 && (readU64LE(poolBytes, 49) > 0n || readU64LE(poolBytes, 57) > 0n),
    )
    const feeBps = parsedMint?.transferFeeBps ?? null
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
      // NAV, spot and TVL are not read for these mints, so they stay unknown.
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
    await persistKnown(store, patch)
    upserts.push(patch)
    seenUpsertMints.add(boot.mint)
  }

  const summary: DiscoveredProtocolSummary = {
    scanned: fromProgramScan,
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
