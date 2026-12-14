// Unified Solana Token Metadata Resolver & SSRF-Safe Multi-Gateway Image Proxy
// Resolution priority:
//   1. In-isolate RAM cache (10m TTL) -> ToroIndexerDO SQLite (`do_token_meta`, 24h TTL)
//   2. Helius DAS `getAssetBatch` / `getAsset` (when `HELIUS_RPC_URL` secret is bound)
//   3. On-chain Token-2022 `TokenMetadata` TLV + Metaplex Token Metadata PDA JSON URI
//   4. Jupiter Tokens v2 search (`lite-api.jup.ag/tokens/v2/search`) for uncached SPL/memecoins
//   5. Canonical verified fallback URLs for flagship toroSOL, SOL, stables & major LSTs
// ZERO KV writes! Uses Cloudflare Edge Cache (`caches.default`) + ToroIndexerDO SQLite + RAM.

import {
  ADDR,
  base64ToBytes,
  readU16LE,
  readU32LE,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import { PublicKey } from './_sol'
import { loadHostedMedia } from './_mediaStore'

export interface ResolvedTokenMeta {
  mint: string
  name: string
  symbol: string
  decimals: number
  imageUrl: string | null
  iconUrl: string
  uri: string | null
  description: string | null
  source: 'canonical' | 'das' | 't22' | 'metaplex' | 'jupiter' | 'do_cache' | 'fallback'
  updatedAtMs: number
}

const METAPLEX_META_PROGRAM = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s')
const MAX_PROXY_IMAGE_BYTES = 2 * 1024 * 1024 // 2 MiB hard cap
const RAM_TTL_MS = 10 * 60 * 1000 // 10 minutes
const DO_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours
const ALLOWED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
  'image/avif',
])

const CANONICAL_TOKEN_META: Record<
  string,
  { name: string; symbol: string; decimals: number; imageUrl: string; description?: string }
> = {
  [ADDR.TORO_MINT]: {
    name: 'toroSOL',
    symbol: 'toroSOL',
    decimals: 9,
    imageUrl: 'https://torosol.fun/toro-logo.png',
    description: '100% SOL-backed monotonic floor LST on Solana mainnet.',
  },
  [ADDR.WSOL_MINT]: {
    name: 'Wrapped SOL',
    symbol: 'SOL',
    decimals: 9,
    imageUrl:
      'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png',
  },
  [ADDR.USDC_MINT]: {
    name: 'USD Coin',
    symbol: 'USDC',
    decimals: 6,
    imageUrl:
      'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/logo.png',
  },
  [ADDR.USDT_MINT]: {
    name: 'Tether USD',
    symbol: 'USDT',
    decimals: 6,
    imageUrl:
      'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB/logo.svg',
  },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: {
    name: 'Jito Staked SOL',
    symbol: 'jitoSOL',
    decimals: 9,
    imageUrl: 'https://storage.googleapis.com/token-metadata/JitoSOL-256.png',
  },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: {
    name: 'Marinade Staked SOL',
    symbol: 'mSOL',
    decimals: 9,
    imageUrl:
      'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So/logo.png',
  },
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm': {
    name: 'Sanctum Infinity',
    symbol: 'INF',
    decimals: 9,
    imageUrl:
      'https://static.datapi.jup.ag/token-icons/2edf428f8e86f7039a20f1d865c4650871b90b25a5be695444ea817d7aed1c46.webp',
  },
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: {
    name: 'Jupiter Staked SOL',
    symbol: 'jupSOL',
    decimals: 9,
    imageUrl: 'https://static.jup.ag/jupSOL/icon.png',
  },
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: {
    name: 'BlazeStake Staked SOL',
    symbol: 'bSOL',
    decimals: 9,
    imageUrl:
      'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1/logo.png',
  },
  he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A: {
    name: 'Helius Staked SOL',
    symbol: 'hSOL',
    decimals: 9,
    imageUrl:
      'https://raw.githubusercontent.com/igneous-labs/lst-offchain-metadata/master/hSOL/hSOL.png',
  },
}

const ramMetaCache = new Map<string, ResolvedTokenMeta>()

export function resetTokenMetaCacheForTest(): void {
  ramMetaCache.clear()
}

export function isValidSolanaMint(s: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return false
  try {
    new PublicKey(s)
    return true
  } catch {
    return false
  }
}

/**
 * Strict SSRF protection for external image/metadata fetches:
 * - HTTPS only (or ipfs:// / ar:// rewritten to HTTPS gateways before check)
 * - No embedded username/password
 * - Blocks localhost, *.local, *.internal, IPv4 loopback/private/link-local/metadata/CGNAT, IPv6 private/loopback
 */
export function isSafeExternalUrl(raw: string): boolean {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return false
  }
  // Reject raw IPv6 literals (loopback ::1, link-local fe80::, ULA fc00::/fd00::, mapped ::ffff:...)
  if (host.includes(':')) return false
  // Reject integer/hex/octal IPv4 obfuscations (e.g. 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) return false
  // Check dotted IPv4
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4) {
    const a = Number(ipv4[1])
    const b = Number(ipv4[2])
    if (a === 0 || a === 10 || a === 127) return false
    if (a === 169 && b === 254) return false // AWS/GCP/Cloudflare metadata link-local
    if (a === 172 && b >= 16 && b <= 31) return false
    if (a === 192 && b === 168) return false
    if (a === 100 && b >= 64 && b <= 127) return false // CGNAT
    if (a >= 224) return false
  }
  return true
}

/**
 * Rewrites ipfs://, legacy rate-limited IPFS subdomains (nftstorage.link, w3s.link),
 * and ar:// / arweave.net URLs into resilient multi-gateway HTTPS candidate lists.
 */
export function expandGatewayCandidates(raw: string): string[] {
  const s = raw.trim()
  if (!s) return []
  const out: string[] = []
  const pushUnique = (u: string) => {
    if (u && !out.includes(u) && isSafeExternalUrl(u)) out.push(u)
  }

  // Extract IPFS CID + optional path
  let ipfsPath: string | null = null
  if (s.startsWith('ipfs://')) {
    ipfsPath = s.slice('ipfs://'.length).replace(/^ipfs\//, '')
  } else {
    const subMatch = s.match(/^https:\/\/([a-z0-9]+)\.ipfs\.(?:nftstorage\.link|w3s\.link|dweb\.link|cf-ipfs\.com)(\/.*)?$/i)
    if (subMatch) {
      ipfsPath = `${subMatch[1]}${subMatch[2] && subMatch[2] !== '/' ? subMatch[2] : ''}`
    } else {
      const pathMatch = s.match(/^https:\/\/[^/]+\/ipfs\/(.+)$/i)
      if (pathMatch) ipfsPath = pathMatch[1]!
    }
  }
  if (ipfsPath) {
    const clean = ipfsPath.replace(/^\/+/, '')
    pushUnique(`https://ipfs.filebase.io/ipfs/${clean}`)
    pushUnique(`https://gateway.pinata.cloud/ipfs/${clean}`)
    pushUnique(`https://dweb.link/ipfs/${clean}`)
    pushUnique(`https://ipfs.io/ipfs/${clean}`)
    if (s.startsWith('https://')) pushUnique(s)
    return out
  }

  // Extract Arweave tx id + optional path
  let arPath: string | null = null
  if (s.startsWith('ar://')) {
    arPath = s.slice('ar://'.length).replace(/^\/+/, '')
  } else {
    const arMatch = s.match(/^https:\/\/(?:arweave\.net|ar-io\.dev|gateway\.irys\.xyz)\/(.+)$/i)
    if (arMatch) arPath = arMatch[1]!
  }
  if (arPath) {
    pushUnique(`https://gateway.irys.xyz/${arPath}`)
    pushUnique(`https://arweave.net/${arPath}`)
    pushUnique(`https://ar-io.dev/${arPath}`)
    return out
  }

  pushUnique(s)
  return out
}

function cleanStr(v: unknown, max: number): string {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u2014\u2013<>]/g, '')
    .trim()
    .slice(0, max)
}

async function loadMetaFromDo(env: WorkerEnv, mints: string[]): Promise<Map<string, ResolvedTokenMeta>> {
  const map = new Map<string, ResolvedTokenMeta>()
  if (!env.TORO_INDEXER_DO || mints.length === 0) return map
  try {
    const id = env.TORO_INDEXER_DO.idFromName('global-hub')
    const stub = env.TORO_INDEXER_DO.get(id)
    const res = await stub.fetch(
      `https://toro-do.internal/internal/token-meta?mints=${encodeURIComponent(mints.join(','))}`,
      { method: 'GET' },
    )
    if (!res.ok) return map
    const json = (await res.json()) as { items?: ResolvedTokenMeta[] }
    const now = Date.now()
    for (const item of json.items ?? []) {
      if (item?.mint && now - Number(item.updatedAtMs ?? 0) < DO_TTL_MS) {
        map.set(item.mint, item)
      }
    }
  } catch {}
  return map
}

async function saveMetaToDo(env: WorkerEnv, items: ResolvedTokenMeta[]): Promise<void> {
  if (!env.TORO_INDEXER_DO || items.length === 0) return
  try {
    const id = env.TORO_INDEXER_DO.idFromName('global-hub')
    const stub = env.TORO_INDEXER_DO.get(id)
    await stub.fetch('https://toro-do.internal/internal/token-meta', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
    })
  } catch {}
}

/**
 * Step 1: Helius DAS `getAssetBatch` (uses `env.HELIUS_RPC_URL` secret if bound).
 */
async function fetchHeliusDasBatch(
  env: WorkerEnv,
  mints: string[],
): Promise<Map<string, Partial<ResolvedTokenMeta>>> {
  const out = new Map<string, Partial<ResolvedTokenMeta>>()
  const heliusUrl = (env.HELIUS_RPC_URL || '').trim()
  if (!heliusUrl || !heliusUrl.startsWith('https://') || mints.length === 0) return out
  try {
    const res = await fetch(heliusUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'torosol-meta/1 (stacc-fleet)' },
      signal: AbortSignal.timeout(4500),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'das-batch',
        method: 'getAssetBatch',
        params: { ids: mints, displayOptions: { showFungible: true } },
      }),
    })
    if (!res.ok) return out
    const json = (await res.json()) as { result?: Array<Record<string, any>> }
    if (!Array.isArray(json.result)) return out
    for (const asset of json.result) {
      if (!asset || typeof asset.id !== 'string') continue
      const content = asset.content ?? {}
      const md = content.metadata ?? {}
      const links = content.links ?? {}
      const files: any[] = Array.isArray(content.files) ? content.files : []
      const tokenInfo = asset.token_info ?? {}
      const imgCandidate =
        (typeof links.image === 'string' && links.image.trim()) ||
        (typeof files[0]?.cdn_uri === 'string' && files[0].cdn_uri.trim()) ||
        (typeof files[0]?.uri === 'string' && files[0].uri.trim()) ||
        null
      const name = cleanStr(md.name || tokenInfo.name || '', 48)
      const symbol = cleanStr(md.symbol || tokenInfo.symbol || '', 16)
      if (!name && !symbol && !imgCandidate) continue
      out.set(asset.id, {
        mint: asset.id,
        name: name || symbol || asset.id.slice(0, 6),
        symbol: symbol || name.slice(0, 10) || asset.id.slice(0, 6),
        decimals: Number.isFinite(Number(tokenInfo.decimals)) ? Number(tokenInfo.decimals) : 9,
        imageUrl: imgCandidate,
        uri: typeof content.json_uri === 'string' ? content.json_uri.trim() : null,
        description: typeof md.description === 'string' ? cleanStr(md.description, 200) : null,
        source: 'das',
      })
    }
  } catch {}
  return out
}

function parseT22MetaFromMintBytes(buf: Uint8Array): { name?: string; symbol?: string; uri?: string; decimals: number } {
  const decimals = buf.length >= 45 ? buf[44]! : 9
  if (buf.length <= 166 || buf[165] !== 1) return { decimals }
  let off = 166
  const dec = new TextDecoder()
  while (off + 4 <= buf.length) {
    const extType = readU16LE(buf, off)
    const extLen = readU16LE(buf, off + 2)
    if (extType === 0 || off + 4 + extLen > buf.length) break
    if (extType === 19 && extLen >= 76) {
      let cur = off + 4 + 64
      const end = off + 4 + extLen
      const rs = () => {
        if (cur + 4 > end) return ''
        const l = readU32LE(buf, cur)
        cur += 4
        if (cur + l > end) return ''
        const val = dec.decode(buf.subarray(cur, cur + l)).replace(/[\u0000-\u001f<>]/g, '').trim()
        cur += l
        return val
      }
      const name = rs()
      const symbol = rs()
      const uri = rs()
      return {
        decimals,
        ...(name ? { name } : {}),
        ...(symbol ? { symbol } : {}),
        ...(uri ? { uri } : {}),
      }
    }
    off += 4 + extLen
  }
  return { decimals }
}

function parseMetaplexMetaBytes(buf: Uint8Array): { name?: string; symbol?: string; uri?: string } {
  if (buf.length < 1 + 32 + 32 + 12) return {}
  let o = 1 + 32 + 32
  const dec = new TextDecoder()
  const rs = () => {
    if (o + 4 > buf.length) return ''
    const l = readU32LE(buf, o)
    o += 4
    if (l > 512 || o + l > buf.length) return ''
    const val = dec.decode(buf.subarray(o, o + l)).replace(/[\u0000-\u001f<>]/g, '').trim()
    o += l
    return val
  }
  const name = rs()
  const symbol = rs()
  const uri = rs()
  return {
    ...(name ? { name } : {}),
    ...(symbol ? { symbol } : {}),
    ...(uri ? { uri } : {}),
  }
}

async function fetchJsonMetadataUri(
  env: WorkerEnv,
  uri: string,
  origin: string,
): Promise<{ name?: string; symbol?: string; image?: string; description?: string } | null> {
  // Fast zero-hop local path for self-hosted /api/meta/:hash.json stored in ToroIndexerDO
  const hostedMetaMatch = uri.trim().match(/\/api\/meta\/([a-f0-9]{64})(?:\.json)?$/i)
  if (hostedMetaMatch) {
    try {
      const media = await loadHostedMedia(env, hostedMetaMatch[1]!.toLowerCase())
      if (media?.data?.length) {
        const json = JSON.parse(new TextDecoder().decode(media.data)) as Record<string, any>
        const image =
          (typeof json.image === 'string' && json.image.trim()) ||
          (typeof json.properties?.files?.[0]?.uri === 'string' && json.properties.files[0].uri.trim()) ||
          undefined
        return {
          name: typeof json.name === 'string' ? cleanStr(json.name, 48) : undefined,
          symbol: typeof json.symbol === 'string' ? cleanStr(json.symbol, 16) : undefined,
          image,
          description: typeof json.description === 'string' ? cleanStr(json.description, 200) : undefined,
        }
      }
    } catch {}
  }

  const candidates = expandGatewayCandidates(uri)
  // Also allow same-origin /api/meta/:hash.json or /toro.json
  if (uri.startsWith(`${origin}/`) && !candidates.includes(uri)) {
    candidates.unshift(uri)
  }
  for (const cand of candidates.slice(0, 3)) {
    try {
      const res = await fetch(cand, {
        headers: { Accept: 'application/json', 'User-Agent': 'torosol-meta/1 (stacc-fleet)' },
        signal: AbortSignal.timeout(3500),
      })
      if (!res.ok) continue
      const text = await res.text()
      if (text.length > 256_000) continue
      const json = JSON.parse(text) as Record<string, any>
      const image =
        (typeof json.image === 'string' && json.image.trim()) ||
        (typeof json.properties?.files?.[0]?.uri === 'string' && json.properties.files[0].uri.trim()) ||
        undefined
      return {
        name: typeof json.name === 'string' ? cleanStr(json.name, 48) : undefined,
        symbol: typeof json.symbol === 'string' ? cleanStr(json.symbol, 16) : undefined,
        image,
        description: typeof json.description === 'string' ? cleanStr(json.description, 200) : undefined,
      }
    } catch {}
  }
  return null
}

/**
 * Step 2: On-chain T22 TokenMetadata TLV + Metaplex Metadata PDA batch lookup.
 */
async function fetchOnChainMetadataBatch(
  env: WorkerEnv,
  mints: string[],
  origin: string,
): Promise<Map<string, Partial<ResolvedTokenMeta>>> {
  const out = new Map<string, Partial<ResolvedTokenMeta>>()
  if (mints.length === 0) return out

  const metaPdas = mints.map((m) =>
    PublicKey.findProgramAddressSync(
      [new TextEncoder().encode('metadata'), METAPLEX_META_PROGRAM.toBytes(), new PublicKey(m).toBytes()],
      METAPLEX_META_PROGRAM,
    )[0].toBase58(),
  )

  try {
    const multi = await rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(
      env,
      'getMultipleAccounts',
      [[...mints, ...metaPdas], { encoding: 'base64', commitment: 'confirmed' }],
    )
    const vals = multi?.value ?? []
    const uriTasks: Array<{
      mint: string
      name: string
      symbol: string
      decimals: number
      uri: string
      source: 't22' | 'metaplex'
    }> = []

    for (let i = 0; i < mints.length; i++) {
      const mint = mints[i]!
      const mintAcc = vals[i]
      const metaAcc = vals[mints.length + i]
      const mintBytes = mintAcc?.data?.[0] ? base64ToBytes(mintAcc.data[0]) : null
      const metaBytes = metaAcc?.data?.[0] ? base64ToBytes(metaAcc.data[0]) : null

      const t22 = mintBytes ? parseT22MetaFromMintBytes(mintBytes) : { decimals: 9 }
      const mp = metaBytes ? parseMetaplexMetaBytes(metaBytes) : {}
      const name = t22.name || mp.name || ''
      const symbol = t22.symbol || mp.symbol || ''
      const uri = t22.uri || mp.uri || ''
      const source: 't22' | 'metaplex' = t22.name || t22.uri ? 't22' : 'metaplex'

      if (name || symbol || uri) {
        out.set(mint, {
          mint,
          name: name || symbol || mint.slice(0, 6),
          symbol: symbol || name.slice(0, 10) || mint.slice(0, 6),
          decimals: t22.decimals,
          uri: uri || null,
          imageUrl: null,
          description: null,
          source,
        })
        if (uri) {
          uriTasks.push({ mint, name, symbol, decimals: t22.decimals, uri, source })
        }
      }
    }

    // Hydrate JSON URIs in parallel (bounded to first 12 mints per batch for latency safety)
    await Promise.all(
      uriTasks.slice(0, 12).map(async (t) => {
        const doc = await fetchJsonMetadataUri(env, t.uri, origin)
        if (!doc) return
        const prev = out.get(t.mint) ?? {}
        out.set(t.mint, {
          ...prev,
          name: doc.name || prev.name || t.mint.slice(0, 6),
          symbol: doc.symbol || prev.symbol || t.mint.slice(0, 6),
          imageUrl: doc.image || prev.imageUrl || null,
          description: doc.description || prev.description || null,
          source: t.source,
        })
      }),
    )
  } catch {}
  return out
}

/**
 * Step 3: Fast Jupiter Tokens v2 search fallback for memecoins / SPLs whose JSON URI timed out or lacked DAS.
 */
async function fetchJupiterTokenMeta(mint: string): Promise<Partial<ResolvedTokenMeta> | null> {
  try {
    const res = await fetch(`https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(mint)}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'torosol-meta/1 (stacc-fleet)' },
      signal: AbortSignal.timeout(3000),
    })
    if (!res.ok) return null
    const list = (await res.json()) as Array<Record<string, any>>
    if (!Array.isArray(list)) return null
    const hit = list.find((x) => x?.id === mint)
    if (!hit) return null
    return {
      mint,
      name: cleanStr(hit.name || hit.symbol || mint.slice(0, 6), 48),
      symbol: cleanStr(hit.symbol || hit.name || mint.slice(0, 6), 16),
      decimals: Number.isFinite(Number(hit.decimals)) ? Number(hit.decimals) : 9,
      imageUrl: typeof hit.icon === 'string' && hit.icon.trim() ? hit.icon.trim() : null,
      uri: null,
      description: null,
      source: 'jupiter',
    }
  } catch {
    return null
  }
}

export async function resolveTokenMetadataBatch(
  env: WorkerEnv,
  rawMints: string[],
  origin = 'https://torosol.fun',
): Promise<Record<string, ResolvedTokenMeta>> {
  const cleanOrigin = origin.replace(/\/$/, '')
  const mints = Array.from(new Set(rawMints.map((m) => m.trim()).filter(isValidSolanaMint))).slice(0, 50)
  const result: Record<string, ResolvedTokenMeta> = {}
  const now = Date.now()
  const missing: string[] = []

  // 1. Canonical + RAM cache check
  for (const m of mints) {
    const canon = CANONICAL_TOKEN_META[m]
    if (canon) {
      result[m] = {
        mint: m,
        name: canon.name,
        symbol: canon.symbol,
        decimals: canon.decimals,
        imageUrl: canon.imageUrl,
        iconUrl: `/api/token-icon/${m}`,
        uri: null,
        description: canon.description ?? null,
        source: 'canonical',
        updatedAtMs: now,
      }
      continue
    }
    const cached = ramMetaCache.get(m)
    if (cached && now - cached.updatedAtMs < RAM_TTL_MS) {
      result[m] = cached
      continue
    }
    missing.push(m)
  }

  if (missing.length === 0) return result

  // 2. ToroIndexerDO SQLite cache lookup
  const doHits = await loadMetaFromDo(env, missing)
  const stillMissing: string[] = []
  for (const m of missing) {
    const hit = doHits.get(m)
    if (hit && hit.imageUrl) {
      const normalized: ResolvedTokenMeta = { ...hit, iconUrl: `/api/token-icon/${m}` }
      ramMetaCache.set(m, normalized)
      result[m] = normalized
    } else {
      stillMissing.push(m)
    }
  }

  if (stillMissing.length === 0) return result

  // 3. Helius DAS getAssetBatch (primary live source when HELIUS_RPC_URL is configured)
  const dasMap = await fetchHeliusDasBatch(env, stillMissing)

  // 4. On-chain T22 TokenMetadata + Metaplex PDA for any mint missing DAS name or image
  const needOnChain = stillMissing.filter((m) => {
    const d = dasMap.get(m)
    return !d || !d.imageUrl
  })
  const onChainMap = needOnChain.length > 0 ? await fetchOnChainMetadataBatch(env, needOnChain, cleanOrigin) : new Map()

  // 5. Jupiter fallback for up to 6 mints still missing imageUrl
  const needJup = stillMissing
    .filter((m) => !dasMap.get(m)?.imageUrl && !onChainMap.get(m)?.imageUrl)
    .slice(0, 6)
  const jupHits = new Map<string, Partial<ResolvedTokenMeta>>()
  if (needJup.length > 0) {
    await Promise.all(
      needJup.map(async (m) => {
        const hit = await fetchJupiterTokenMeta(m)
        if (hit) jupHits.set(m, hit)
      }),
    )
  }

  const toPersist: ResolvedTokenMeta[] = []
  for (const m of stillMissing) {
    const d = dasMap.get(m)
    const oc = onChainMap.get(m)
    const jup = jupHits.get(m)
    const doOld = doHits.get(m)

    const bestImg = d?.imageUrl || oc?.imageUrl || jup?.imageUrl || doOld?.imageUrl || null
    const bestName = d?.name || oc?.name || jup?.name || doOld?.name || m.slice(0, 6)
    const bestSym = d?.symbol || oc?.symbol || jup?.symbol || doOld?.symbol || m.slice(0, 6)
    const bestDec = d?.decimals ?? oc?.decimals ?? jup?.decimals ?? doOld?.decimals ?? 9
    const bestSource: ResolvedTokenMeta['source'] = d?.imageUrl
      ? 'das'
      : oc?.imageUrl
        ? oc.source === 't22'
          ? 't22'
          : 'metaplex'
        : jup?.imageUrl
          ? 'jupiter'
          : d
            ? 'das'
            : oc
              ? oc.source === 't22'
                ? 't22'
                : 'metaplex'
              : 'fallback'

    const resolved: ResolvedTokenMeta = {
      mint: m,
      name: bestName,
      symbol: bestSym,
      decimals: bestDec,
      imageUrl: bestImg,
      iconUrl: `/api/token-icon/${m}`,
      uri: d?.uri || oc?.uri || null,
      description: d?.description || oc?.description || null,
      source: bestSource,
      updatedAtMs: now,
    }
    ramMetaCache.set(m, resolved)
    result[m] = resolved
    if (bestImg || bestSource !== 'fallback') {
      toPersist.push(resolved)
    }
  }

  if (toPersist.length > 0) {
    void saveMetaToDo(env, toPersist)
  }

  return result
}

function sniffImageContentType(bytes: Uint8Array, headerCt: string): string | null {
  if (bytes.length < 12) return null
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif'
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  // AVIF / ftyp box
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = new TextDecoder('latin1').decode(bytes.subarray(8, 12))
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
  }
  // SVG (only allow clean <svg without <script)
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(256, bytes.length))).trimStart().toLowerCase()
  if ((head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) && !head.includes('<script')) {
    return 'image/svg+xml'
  }
  const cleanCt = headerCt.split(';')[0]!.trim().toLowerCase()
  if (ALLOWED_IMAGE_MIMES.has(cleanCt) && !head.startsWith('<!doctype') && !head.startsWith('<html')) {
    return cleanCt === 'image/jpg' ? 'image/jpeg' : cleanCt
  }
  return null
}

export async function fetchProxiedImageBytes(
  rawUrl: string,
  origin: string,
  env: WorkerEnv & { ASSETS?: Fetcher },
): Promise<{ bytes: Uint8Array; contentType: string; sourceUrl: string } | null> {
  const cleanOrigin = origin.replace(/\/$/, '')
  const trimmed = rawUrl.trim()

  // Fast local path for self-hosted /toro-logo.png
  if (trimmed === `${cleanOrigin}/toro-logo.png` || trimmed === '/toro-logo.png' || trimmed === 'https://torosol.fun/toro-logo.png') {
    if (env.ASSETS) {
      try {
        const assetRes = await env.ASSETS.fetch(new Request(`${cleanOrigin}/toro-logo.png`))
        if (assetRes.ok) {
          const bytes = new Uint8Array(await assetRes.arrayBuffer())
          if (bytes.length > 0) return { bytes, contentType: 'image/png', sourceUrl: 'assets:/toro-logo.png' }
        }
      } catch {}
    }
  }

  // Fast local path for self-hosted /api/img/:hash
  const hostedMatch = trimmed.match(/\/api\/img\/([a-f0-9]{64})(?:\.[a-z]+)?$/i)
  if (hostedMatch) {
    try {
      const media = await loadHostedMedia(env, hostedMatch[1]!.toLowerCase())
      if (media?.data?.length) {
        return { bytes: media.data, contentType: media.contentType, sourceUrl: `hosted:${media.hash}` }
      }
    } catch {}
  }

  const candidates = expandGatewayCandidates(trimmed)
  for (const cand of candidates.slice(0, 4)) {
    try {
      const res = await fetch(cand, {
        headers: {
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/svg+xml,image/*;q=0.8',
          'User-Agent': 'torosol-icon-proxy/1 (stacc-fleet)',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(4000),
      })
      if (!res.ok) continue
      // SSRF verify final redirected URL as well!
      if (res.url && !isSafeExternalUrl(res.url)) continue
      const contentLen = Number(res.headers.get('content-length') || '0')
      if (contentLen > MAX_PROXY_IMAGE_BYTES) continue
      const buf = new Uint8Array(await res.arrayBuffer())
      if (buf.byteLength === 0 || buf.byteLength > MAX_PROXY_IMAGE_BYTES) continue
      const ct = sniffImageContentType(buf, res.headers.get('content-type') || '')
      if (!ct) continue
      return { bytes: buf, contentType: ct, sourceUrl: cand }
    } catch {}
  }

  return null
}

const CANDY_FALLBACK_GRADIENTS: ReadonlyArray<readonly [string, string]> = [
  ['#FF8FB1', '#F06292'],
  ['#7AD8B0', '#3FA57A'],
  ['#7FB2FF', '#3D7BE0'],
  ['#B5A8FF', '#7B6CF6'],
  ['#FFD66B', '#F0932B'],
  ['#FFCBA4', '#FF9A5C'],
]

export function renderCandyFallbackSvg(symbol: string, mint: string): string {
  const clean = symbol.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || mint.slice(0, 3).toUpperCase()
  let h = 0
  for (let i = 0; i < mint.length; i++) h = (h * 31 + mint.charCodeAt(i)) >>> 0
  const [c1, c2] = CANDY_FALLBACK_GRADIENTS[h % CANDY_FALLBACK_GRADIENTS.length]!
  const fontSize = clean.length >= 4 ? 26 : clean.length === 3 ? 32 : 38
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c1}"/>
      <stop offset="100%" stop-color="${c2}"/>
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="64" fill="url(#g)"/>
  <ellipse cx="44" cy="30" rx="28" ry="14" fill="#ffffff" fill-opacity="0.24" transform="rotate(-20 44 30)"/>
  <text x="64" y="75" text-anchor="middle" fill="#ffffff" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="${fontSize}" font-weight="800" letter-spacing="-1">${clean}</text>
</svg>`
}
