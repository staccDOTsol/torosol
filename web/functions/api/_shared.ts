import {
  PublicKey,
  StakeProgram,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  TransactionInstruction,
} from './_sol'

export interface WorkerEnv {
  RPC_URL?: string
  RPC_URL_FALLBACK?: string
  HELIUS_RPC_URL?: string
  SOLANA_RPC_URL?: string
  RPC_ENDPOINT?: string
  HELIUS_API_KEY?: string
  HELIUS_WEBHOOK_SECRET?: string
  WS_RPC_URL?: string
  HELIUS_WS_URL?: string
  SOLANA_WS_URL?: string
  FLEET_JSON_URL?: string
  FLEET_INGEST_TOKEN?: string
  TOROSOL_KV?: KVNamespace
  TORO_DB?: D1Database
  TOROSOL_MEDIA?: R2Bucket
  TORO_INDEXER_DO?: DurableObjectNamespace
  PUBLIC_ORIGIN?: string
}

export function resolveRpcEndpoints(env: WorkerEnv): string[] {
  const heliusFromKey = env.HELIUS_API_KEY
    ? `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}`
    : undefined
  const raw = [
    env.RPC_URL,
    env.HELIUS_RPC_URL,
    env.SOLANA_RPC_URL,
    env.RPC_ENDPOINT,
    heliusFromKey,
    env.RPC_URL_FALLBACK,
    DEFAULT_RPC,
  ].filter(Boolean) as string[]
  return Array.from(new Set(raw))
}

export function resolveWsEndpoint(env: WorkerEnv): string {
  if (env.WS_RPC_URL) return env.WS_RPC_URL
  if (env.HELIUS_WS_URL) return env.HELIUS_WS_URL
  if (env.SOLANA_WS_URL) return env.SOLANA_WS_URL
  const primaryHttp =
    env.RPC_URL ||
    env.HELIUS_RPC_URL ||
    env.SOLANA_RPC_URL ||
    env.RPC_ENDPOINT ||
    (env.HELIUS_API_KEY ? `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}` : undefined)
  return primaryHttp
    ? primaryHttp.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:')
    : 'wss://api.mainnet-beta.solana.com'
}

export const ADDR = {
  TORO_MINT: 'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt',
  STAKE_POOL: '3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp',
  STAKE_POOL_PROGRAM: 'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY',
  WITHDRAW_AUTH: 'yGRadR1WvSvozEPdJ318qvABDZ4nY1aAg1eovx6ia8k',
  RESERVE_STAKE: 'FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS',
  VALIDATOR_LIST: '9mzC5oFsYvDehZzJHVc39kZeGTekLXRrhP54R2UUUq5k',
  HOLOSOL_VOTE: 'MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9',
  ORCA_SOL_POOL: '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up',
  ORCA_USDC_POOL: '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3',
  ORCA_TIER0_POOL: 'ENoKoKnK5rooSn7Xu4vqdaJF2q3DxT3AfawLsFRfBy8A',
  ORCA_TIER0_CONFIG: '7f194XfjynGkn3ayWmfzBqBssBFyUep31We6GtXfFVC',
  ORCA_TIER2_POOL: '6hJBEo9zAQTa9pxJXQrpaH9qPjgWWmT4ZrJwTduq1rEi',
  ORCA_TIER2_CONFIG: '5gBdTqeTTZQ6TfjZPbugptaJay5sWgy5d6ywNs8da775',
  ORCA_TIER4_POOL: '8zudQbYNr1vbVVcGNxTNUQFiH9rRTMXvJWeVVC8gJib1',
  ORCA_TIER4_CONFIG: 'BwfsBwGmTXWng9kwf4bvWVuKRjcwyHtEWtKrmvhPzTo',
  ORCA_TIER4B_POOL: '4nvwGThsRNmWLE1sREmse7tKcK94HVHXHhecVmsnoLXu',
  ORCA_TIER4B_CONFIG: 'ECvVf6PcyYfUeHFE2n64FPu83jnTRVycFjJPBPV1WMA',
  ORCA_TIER3B_POOL: 'Acke3PCDWN34D9KEVps4dQ6LggW69Jj5ibsd3G9JbXQM',
  ORCA_TIER3B_CONFIG: 'qbRvfJSSnf7e1rdvb2RorSsVE3cWMtn37c6YNCnDkoh',
  ORCA_TIER4C_POOL: 'G4Az8rND3pNy4tC3JaZdn57ZvhUEFZQ9oxwqzMHsyX6u',
  ORCA_TIER4C_CONFIG: '2L7Z3AcrZTXCQnHj4yAuDbgDrYsuHYz1diM5usq17PXS',
  ORCA_BRIDGE_BUCKINGHAM_POOL: 'FvxCdprwg4X3NwDJdFs9uUUVnLgFoiFPjnBWcbUpxz8X',
  ORCA_BRIDGE_LIQENG_POOL: 'FtPsvqKxcgsdJcvVFTSafuZZVD2hVRLA26gTrX5SmsE2',
  ORCA_BRIDGE_TOKEN_POOL: '5YDXHw9FJwjMK1hp9q7bCMYmMbFF9n4P1PXhwApHv6Lb',
  ORCA_DROPIN_HYPE_POOL: 'FrBUDUUWnPE1RBq57SifgxqGnN1rNpBDu2zQsaBvMKYg',
  ORCA_DROPIN_WETH_POOL: '2oCcTmhR1a3XvtNaNoMk8QJXwyzoNfpZSnks8viKQfG9',
  ORCA_DROPIN_JUP_POOL: '8oTGbivm4YitjtUBPip8z6DX68JCtBGigy5xLnA8Rq3C',
  ORCA_DROPIN_BONK_POOL: 'CoLKiDQNvdVLELYSW4Cyt4L62TzWZVTGqK1VUuwP2Ykn',
  ORCA_DROPIN_CARDS_POOL: 'GHqif3iYrrCospeATqUWsS76J8xVQMbh2SU4Fk8cWCz1',
  ORCA_DROPIN_WBTC_POOL: '53djc522xmmR26GeKKcEgbXc5W54x1xrzCWFaNDEpbKb',
  ORCA_DROPIN_GRIFFAIN_POOL: 'CPzqRFWEodgJB7e4bAFB1E8gJnqyCVi4r9D1AaJjXSLP',
  ORCA_DROPIN_PENGU_POOL: 'MSV26Hm4BWYJKS5xU2XuA17cqkn9ozNyxPpADMae3mr',
  ORCA_DROPIN_MET_POOL: '8mQ1Akx3M3z1Yz68P4ExkJG8gTH8xeUhdQ7EN2XWGizT',
  ORCA_DROPIN_RAY_POOL: 'D7a9FVL9Ay9mypvpMoEdtKkGwwU4LF4SpG565JZ4dYm9',
  ORCA_DROPIN_TRUMP_POOL: '5eCxuxh6XWBZAJYCRJWJi8HtDuFtz7QPdzUShu3L7PUM',
  ORCA_DROPIN_KMNO_POOL: 'A3uCSM18ZusjGoUUbFeLr4nXhAJiXEAmDn1t3Fu6yTEc',
  ORCA_DROPIN_ORCA_POOL: 'Eh3GfrRZVgMmPs1iGsEAw3PrqzCL6Uqc3SdamDECpBBc',
  ORCA_DROPIN_WIF_POOL: '23HYbmfneiC9GNaYmxPksKhoGD9GVnwGoJaLXLF9Jmgv',
  ORCA_DROPIN_CBBTC_POOL: 'FhiZUz7AaQc6mfMe2Y1j5EKS63AdpzM947ZcpiSFMxDG',
  ORCA_DROPIN_JLP_POOL: 'BgAUpiWwxynjh2hDoyt9Spv2qtNxhcje6HYNyUietTRA',
  ORCA_DROPIN_JUPSOL_POOL: '4Gg5NEF7LuZvW6Kxv8SVRjq5NnDdxKP8MThezMs4k3Z8',
  ORCA_DROPIN_FARTCOIN_POOL: '3VXNcpJqDFhZXFi7iiGvdgcuK2ZzDCAA9ZSrf59raEzA',
  ORCA_DROPIN_MEW_POOL: '3YYVUUWfQM5HstpN6rZhDp1Fcj5wpqEMt99YuFdSJoKp',
  ORCA_DROPIN_PYTH_POOL: 'G5cFDZQP3cZ3TBAvnxNF2SnAzGDf91u2xktMCB7QBBQr',
  ORCA_DROPIN_ACT_POOL: 'CMGpB5amTRcC85b5KoWfLF7nYnBLFCoAnyjUaUBTfLem',
  ORCA_DROPIN_USELESS_POOL: 'GBfxpy6Hxd85um3NRrDcUH18abWKitTuJ4LyZNLhddQh',
  ORCA_DROPIN_HSOL_POOL: 'ArDJX6mtywep7Ca6E2PYGeLWtrJSRenf8cDbbFvB31Vx',
  ORCA_DROPIN_BOME_POOL: '7q8YMaPFED7PjfnFoG4M9AKHvsXb2bTJBxxwnFnfYwYk',
  ORCA_DROPIN_ME_POOL: 'Hw4CUobF5W6NYzbcwgguZMZNz8mepwhtXzDkTLePi22H',
  ORCA_DROPIN_CLOUD_POOL: '33AeTjXhHrZ4jG49CNnRu6pnSrY2GKmy4576ZLYd9baT',
  ORCA_DROPIN_POPCAT_POOL: '84XzvLxoE8DD6qLTpKxVJx14FhmitSbWdesmEPX3KRDc',
  ORCA_DROPIN_GOAT_POOL: '4T1qDdRbbGv7RpSXRiJNJeuMuWSZNGuWVG635baqSrb6',
  ORCA_DROPIN_PNUT_POOL: '6twFxrtE2NCQLLLuBY4EtQVzBbsbdf5UocU27Eq2oAiX',
  ORCA_DROPIN_SPX_POOL: 'CivhraXZ7GBQWA3kCGBgHAA473x54jzskWgocKQW2PV2',
  ORCA_DROPIN_HNT_POOL: '6fpVK9z7oFAnf2p8AUx5a7Y8nbreLmxBKJjF5HtEYjrA',
  ORCA_DROPIN_BSOL_POOL: '6h4VubRt8qJzLyYyw65893nErK5smS2w4Tp6u6MRkBN7',
  ORCA_DROPIN_SWARMS_POOL: '89jmDoBUvKMxDRLLkEWHPA6q72fKmaF5LmZtMYgF5Hnr',
  ORCA_DROPIN_ARC_POOL: 'DVgxodvGpU2YzE6qGDCtgXBPxnx5zQzNWig7fp57vbSg',
  ORCA_DROPIN_ZEREBRO_POOL: 'FUVkVB8yJkiNkK4i8gzawEKFVivW81hFQeJ1x3F3tVX',
  ORCA_DROPIN_ZBCN_POOL: '8Jh38Z4r2ZdBGcGSa5x56GzgJc2Wgbnva2t2RBgUfbVK',
  ORCA_DROPIN_MOODENG_POOL: 'BgxKsgK6HUrXJ2yTVGW4nU9vqgFcxHtbfwDfcLvNQQEn',
  ORCA_DROPIN_PIPPIN_POOL: 'J3pu5nkJpw3v7rQvErV5gQuurkt69MGf8Y7mmpkndAtV',
  ORCA_DROPIN_AVA_POOL: '9HNZs7XTfdScbD2gSK6UuTLbafHvhTCr33JRhc2y7PD3',
  ORCA_DROPIN_ORE_POOL: 'Vc86AV7jHnkA9kG8vMc2R66BHZ46YYHvfzRFFcsAPZp',
  TORO_PROTOCOL_PROGRAM: 'toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG',
  ORCA_PROGRAM: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc',
  OPERATOR: '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth',
  MANAGER_FEE_ATA: 'DruV37zLUcsTdDmPzMWZSw2jXKBrogcTo9BYCc2TQgLj',
  TOKEN_2022_PROGRAM: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  TOKEN_PROGRAM: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  ATA_PROGRAM: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  WSOL_MINT: 'So11111111111111111111111111111111111111112',
  USDC_MINT: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  USDT_MINT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  JITO_SOL_MINT: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
  MSOL_MINT: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
  INF_MINT: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
} as const

export const DEFAULT_RPC = 'https://api.mainnet-beta.solana.com'

export const RESERVE_STAKE_SPACE = 200
export const LEGACY_STAKE_RENT_LAMPORTS = 2_282_880n
export const RESERVE_SAFETY_CUSHION_LAMPORTS = 5_000_000n

/**
 * Single source of truth for withdrawable liquid SOL in ReserveStake.
 * Shared by both `/api/state` and `/api/prepare-burn` so UI and router never drift.
 */
export function computeLiquidReserveLamports(
  reserveLamports: bigint,
  reserveData: Uint8Array | null,
  currentRent: bigint = LEGACY_STAKE_RENT_LAMPORTS,
): bigint {
  let rentFloor = currentRent > LEGACY_STAKE_RENT_LAMPORTS ? currentRent : LEGACY_STAKE_RENT_LAMPORTS
  if (reserveData && reserveData.length === RESERVE_STAKE_SPACE && readU32LE(reserveData, 0) === 1) {
    const recorded = readU64LE(reserveData, 4)
    if (recorded > rentFloor) rentFloor = recorded
  }
  const floor = rentFloor + RESERVE_SAFETY_CUSHION_LAMPORTS
  return reserveLamports > floor ? reserveLamports - floor : 0n
}

export function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  const isNullBody = status === 204 || status === 205 || status === 304
  return new Response(isNullBody ? null : JSON.stringify(data), {
    status,
    headers: {
      ...(isNullBody ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':
        'Content-Type, Accept, Authorization, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID, X-Accept-Action-Version, X-Accept-Blockchain-Ids',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, Mcp-Protocol-Version, X-Action-Version, X-Blockchain-Ids',
      ...extraHeaders,
    },
  })
}

export async function rpcCall<T = any>(env: WorkerEnv, method: string, params: unknown[] = []): Promise<T> {
  const endpoints = resolveRpcEndpoints(env)
  let lastErr: Error | null = null
  const attempt = async (url: string): Promise<T> => {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(12_000),
    })
    if (!r.ok) throw new Error(`RPC HTTP ${r.status}`)
    const j = (await r.json()) as { result?: T; error?: { message?: string; code?: number } }
    if (j.error) throw new Error(j.error.message || `RPC error ${j.error.code}`)
    return j.result as T
  }
  for (let i = 0; i < endpoints.length; i++) {
    const url = endpoints[i]!
    // Primary Helius/custom RPC gets 3 total attempts (1 initial + 2 retries w/ backoff)
    // before falling back to public mainnet RPC so transient 429 bursts never trigger 502.
    const maxAttempts = i === 0 && url !== DEFAULT_RPC ? 3 : 1
    for (let r = 0; r < maxAttempts; r++) {
      try {
        return await attempt(url)
      } catch (e: any) {
        lastErr = e instanceof Error ? e : new Error(String(e))
        if (r + 1 < maxAttempts) {
          const backoffMs = r === 0 ? 350 : 850
          await new Promise((res) => setTimeout(res, backoffMs))
        }
      }
    }
  }
  throw lastErr ?? new Error('All RPC endpoints failed')
}

export async function rpcBatchCall<T = any>(
  env: WorkerEnv,
  calls: Array<{ method: string; params: unknown[] }>,
): Promise<Array<T | null>> {
  if (calls.length === 0) return []
  const endpoints = resolveRpcEndpoints(env)
  const payload = calls.map((c, idx) => ({
    jsonrpc: '2.0',
    id: idx + 1,
    method: c.method,
    params: c.params,
  }))
  for (const url of endpoints) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12_000),
      })
      if (!r.ok) continue
      const arr = (await r.json()) as Array<{ id?: number; result?: T; error?: unknown }>
      if (!Array.isArray(arr)) continue
      const byId = new Map<number, T | null>()
      for (const item of arr) {
        if (typeof item?.id === 'number') {
          byId.set(item.id, item.error ? null : (item.result ?? null))
        }
      }
      return calls.map((_, idx) => byId.get(idx + 1) ?? null)
    } catch {
      // Try next endpoint
    }
  }
  return calls.map(() => null)
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
  return btoa(bin)
}

export function readU64LE(buf: Uint8Array, off: number): bigint {
  let v = 0n
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(buf[off + i]!)
  return v
}

export function readU32LE(buf: Uint8Array, off: number): number {
  return (
    (buf[off]! | (buf[off + 1]! << 8) | (buf[off + 2]! << 16) | (buf[off + 3]! << 24)) >>> 0
  )
}

export function readI32LE(buf: Uint8Array, off: number): number {
  return buf[off]! | (buf[off + 1]! << 8) | (buf[off + 2]! << 16) | (buf[off + 3]! << 24)
}

export function readU16LE(buf: Uint8Array, off: number): number {
  return buf[off]! | (buf[off + 1]! << 8)
}

export function readU128LE(buf: Uint8Array, off: number): bigint {
  const lo = readU64LE(buf, off)
  const hi = readU64LE(buf, off + 8)
  return (hi << 64n) | lo
}

export function writeU64LE(v: bigint): Uint8Array {
  const out = new Uint8Array(8)
  let x = v
  for (let i = 0; i < 8; i++) {
    out[i] = Number(x & 0xffn)
    x >>= 8n
  }
  return out
}

export function writeU32LE(v: number): Uint8Array {
  const out = new Uint8Array(4)
  out[0] = v & 0xff
  out[1] = (v >>> 8) & 0xff
  out[2] = (v >>> 16) & 0xff
  out[3] = (v >>> 24) & 0xff
  return out
}

export function concatBytes(...arrs: Uint8Array[]): Uint8Array {
  const total = arrs.reduce((s, a) => s + a.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const a of arrs) {
    out.set(a, off)
    off += a.length
  }
  return out
}

export function deriveAta(owner: PublicKey, mint: PublicKey, tokenProgramId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgramId.toBuffer(), mint.toBuffer()],
    new PublicKey(ADDR.ATA_PROGRAM),
  )[0]
}

export function deriveWithdrawAuthority(stakePool: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [stakePool.toBuffer(), new TextEncoder().encode('withdraw')],
    new PublicKey(ADDR.STAKE_POOL_PROGRAM),
  )[0]
}

export function deriveValidatorStakeAccount(
  voteAccount: PublicKey,
  stakePool: PublicKey,
  seed?: number,
): PublicKey {
  const seeds: Uint8Array[] = [voteAccount.toBuffer(), stakePool.toBuffer()]
  if (seed && seed > 0) seeds.push(writeU32LE(seed))
  return PublicKey.findProgramAddressSync(seeds, new PublicKey(ADDR.STAKE_POOL_PROGRAM))[0]
}

export function deriveTransientStakeAccount(
  voteAccount: PublicKey,
  stakePool: PublicKey,
  transientSeedSuffix: bigint,
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      new TextEncoder().encode('transient'),
      voteAccount.toBuffer(),
      stakePool.toBuffer(),
      writeU64LE(transientSeedSuffix),
    ],
    new PublicKey(ADDR.STAKE_POOL_PROGRAM),
  )[0]
}

export interface ParsedStakePool {
  manager: PublicKey
  staker: PublicKey
  validatorList: PublicKey
  reserveStake: PublicKey
  poolMint: PublicKey
  managerFeeAccount: PublicKey
  totalLamports: bigint
  poolTokenSupply: bigint
  lastUpdateEpoch: number
  navSol: number
  epochFeeBps: number
  solDepositFeeBps: number
  solWithdrawalFeeBps: number
  nextSolWithdrawalFeeBps: number | null
  solReferralFeePct: number
}

function feeFractionToBps(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n || numerator <= 0n) return 0
  return Math.min(10_000, Math.round((Number(numerator) * 10_000) / Number(denominator)))
}

export function parseStakePool(d: Uint8Array): ParsedStakePool {
  const totalLamports = readU64LE(d, 258)
  const poolTokenSupply = readU64LE(d, 266)
  const lastUpdateEpoch = Number(readU64LE(d, 274))

  // Sequential Borsh fee fields begin at offset 330 (matching toro-common/src/stake_pool.rs bit-for-bit!)
  let epochFeeBps = 0
  let solDepositFeeBps = 0
  let solWithdrawalFeeBps = 0
  let nextSolWithdrawalFeeBps: number | null = null
  let solReferralFeePct = 0

  if (d.length >= 346) {
    let o = 330
    const readFee = (): { num: bigint; den: bigint } | null => {
      if (o + 16 > d.length) return null
      const den = readU64LE(d, o)
      const num = readU64LE(d, o + 8)
      o += 16
      return { num, den }
    }
    const readFutureFee = (): { num: bigint; den: bigint } | null => {
      if (o >= d.length) return null
      const tag = d[o]!
      o += 1
      if (tag === 1 || tag === 2) {
        if (o + 16 > d.length) return null
        const den = readU64LE(d, o)
        const num = readU64LE(d, o + 8)
        o += 16
        return { num, den }
      }
      return null
    }
    const skipOptPk = (): boolean => {
      if (o >= d.length) return false
      const tag = d[o]!
      o += 1
      if (tag === 1) {
        if (o + 32 > d.length) return false
        o += 32
      }
      return true
    }

    const ef = readFee()
    if (ef) {
      epochFeeBps = feeFractionToBps(ef.num, ef.den)
      readFutureFee() // next_epoch_fee
      if (skipOptPk() && skipOptPk()) {
        // preferred_deposit_validator, preferred_withdraw_validator
        if (readFee() && readFee()) {
          // stake_deposit_fee, stake_withdrawal_fee
          readFutureFee() // next_stake_withdrawal_fee
          if (o < d.length) {
            o += 1 // stake_referral_fee
            if (skipOptPk()) {
              // sol_deposit_authority
              const sdf = readFee()
              if (sdf) solDepositFeeBps = feeFractionToBps(sdf.num, sdf.den)
              if (o < d.length) {
                solReferralFeePct = d[o]!
                o += 1
                if (skipOptPk()) {
                  // sol_withdraw_authority
                  const swf = readFee()
                  if (swf) solWithdrawalFeeBps = feeFractionToBps(swf.num, swf.den)
                  const nswf = readFutureFee()
                  if (nswf) nextSolWithdrawalFeeBps = feeFractionToBps(nswf.num, nswf.den)
                }
              }
            }
          }
        }
      }
    }
  }

  return {
    manager: new PublicKey(d.slice(1, 33)),
    staker: new PublicKey(d.slice(33, 65)),
    validatorList: new PublicKey(d.slice(98, 130)),
    reserveStake: new PublicKey(d.slice(130, 162)),
    poolMint: new PublicKey(d.slice(162, 194)),
    managerFeeAccount: new PublicKey(d.slice(194, 226)),
    totalLamports,
    poolTokenSupply,
    lastUpdateEpoch,
    navSol: poolTokenSupply > 0n ? Number(totalLamports) / Number(poolTokenSupply) : 1.0,
    epochFeeBps,
    solDepositFeeBps,
    solWithdrawalFeeBps,
    nextSolWithdrawalFeeBps,
    solReferralFeePct,
  }
}

export interface ParsedValidatorInfo {
  activeStakeLamports: bigint
  transientStakeLamports: bigint
  lastUpdateEpoch: bigint
  transientSeedSuffix: bigint
  validatorSeedSuffix: number
  status: number
  voteAccount: PublicKey
}

export function parseValidatorList(d: Uint8Array): ParsedValidatorInfo[] {
  if (d.length < 9) return []
  const count = readU32LE(d, 5)
  const out: ParsedValidatorInfo[] = []
  for (let i = 0; i < count; i++) {
    const off = 9 + i * 73
    if (off + 73 > d.length) break
    out.push({
      activeStakeLamports: readU64LE(d, off),
      transientStakeLamports: readU64LE(d, off + 8),
      lastUpdateEpoch: readU64LE(d, off + 16),
      transientSeedSuffix: readU64LE(d, off + 24),
      validatorSeedSuffix: readU32LE(d, off + 36),
      status: d[off + 40]!,
      voteAccount: new PublicKey(d.slice(off + 41, off + 73)),
    })
  }
  return out
}

export function parseWhirlpoolBasic(d: Uint8Array) {
  const tickSpacing = readU16LE(d, 41)
  const feeRate = readU16LE(d, 45)
  const protocolFeeRate = readU16LE(d, 47)
  const liquidity = readU128LE(d, 49)
  const sqrtPrice = readU128LE(d, 65)
  const tickCurrent = readI32LE(d, 81)
  const protocolFeeOwedA = readU64LE(d, 85)
  const protocolFeeOwedB = readU64LE(d, 93)
  const mintA = new PublicKey(d.slice(101, 133))
  const vaultA = new PublicKey(d.slice(133, 165))
  const mintB = new PublicKey(d.slice(181, 213))
  const vaultB = new PublicKey(d.slice(213, 245))
  return {
    tickSpacing,
    feeRate,
    protocolFeeRate,
    liquidity,
    sqrtPrice,
    tickCurrent,
    protocolFeeOwedA,
    protocolFeeOwedB,
    mintA,
    vaultA,
    mintB,
    vaultB,
  }
}

export function sqrtPriceX64ToPrice(sqrtPrice: bigint, decA: number, decB: number): number {
  const ratio = Number(sqrtPrice) / 2 ** 64
  return ratio * ratio * 10 ** (decA - decB)
}

export interface EpochProgressMeta {
  epoch: number
  slotIndex?: number
  slotsInEpoch?: number
}

export function computeEpochEtaHours(
  targetEpoch: number,
  curEpoch: number,
  slotIndex?: number,
  slotsInEpoch?: number,
): number | null {
  if (!Number.isFinite(targetEpoch) || !Number.isFinite(curEpoch) || targetEpoch <= curEpoch) return null
  const perEpoch = slotsInEpoch && slotsInEpoch > 0 ? slotsInEpoch : 432_000
  const idx = slotIndex !== undefined && slotIndex >= 0 ? Math.min(slotIndex, perEpoch) : 0
  const slotsLeft = (targetEpoch - curEpoch - 1) * perEpoch + Math.max(0, perEpoch - idx)
  return Math.round(((slotsLeft * 0.4) / 3600) * 10) / 10
}

export function parseMintT22(d: Uint8Array, curEpoch: number, epochMeta?: EpochProgressMeta) {
  const mintAuthOpt = readU32LE(d, 0)
  const mintAuthority = mintAuthOpt === 1 ? new PublicKey(d.slice(4, 36)).toBase58() : null
  const supply = readU64LE(d, 36)
  const freezeAuthOpt = readU32LE(d, 46)
  const freezeAuthority = freezeAuthOpt === 1 ? new PublicKey(d.slice(50, 82)).toBase58() : null
  let transferFeeBps = 200
  let nextEpochFeeBps: number | null = null
  let nextFeeEpoch: number | null = null
  let scheduledFeeEtaHours: number | null = null
  let withheldInMint = 0n
  let transferFeeConfigAuthority: string | null = null
  let withdrawWithheldAuthority: string | null = null
  const ZERO = '11111111111111111111111111111111'
  if (d.length > 165 && d[165] === 1) {
    let off = 166
    while (off + 4 <= d.length) {
      const type = readU16LE(d, off)
      const len = readU16LE(d, off + 2)
      if (type === 0) break
      if (type === 1 && off + 4 + 108 <= d.length) {
        const base = off + 4
        const cfgAuth = new PublicKey(d.slice(base, base + 32)).toBase58()
        const wdAuth = new PublicKey(d.slice(base + 32, base + 64)).toBase58()
        transferFeeConfigAuthority = cfgAuth === ZERO ? null : cfgAuth
        withdrawWithheldAuthority = wdAuth === ZERO ? null : wdAuth
        withheldInMint = readU64LE(d, base + 64)
        const olderBps = readU16LE(d, base + 88)
        const newerEpoch = readU64LE(d, base + 90)
        const newerBps = readU16LE(d, base + 106)
        transferFeeBps = BigInt(curEpoch) >= newerEpoch ? newerBps : olderBps
        if (newerEpoch > BigInt(curEpoch) && newerBps !== transferFeeBps) {
          nextEpochFeeBps = newerBps
          nextFeeEpoch = Number(newerEpoch)
          scheduledFeeEtaHours = computeEpochEtaHours(
            nextFeeEpoch,
            curEpoch,
            epochMeta?.slotIndex,
            epochMeta?.slotsInEpoch,
          )
        }
        break
      }
      off += 4 + len
    }
  }
  return {
    supply,
    mintAuthority,
    freezeAuthority,
    transferFeeBps,
    nextEpochFeeBps,
    nextFeeEpoch,
    scheduledFeeEtaHours,
    withheldInMint,
    transferFeeConfigAuthority: transferFeeConfigAuthority ?? '',
    withdrawWithheldAuthority: withdrawWithheldAuthority ?? '',
  }
}

let cachedTorosolT22Fee: { bps: number; epoch: number; ts: number } | null = null
const TOROSOL_T22_FEE_CACHE_MS = 60_000

export function resetTorosolT22FeeCacheForTest() {
  cachedTorosolT22Fee = null
}

/**
 * Reads the live on-chain toroSOL Token-2022 transfer fee (bps) for the current Solana epoch.
 * Cached in-isolate for 60s with 0 KV writes so simulator/MCP defaults stay bit-exact across epoch rollovers.
 */
export async function fetchLiveTorosolT22FeeBps(
  env: WorkerEnv,
): Promise<{ bps: number; epoch: number | null; source: 'onchain' | 'default' }> {
  const now = Date.now()
  if (cachedTorosolT22Fee && now - cachedTorosolT22Fee.ts < TOROSOL_T22_FEE_CACHE_MS) {
    return { bps: cachedTorosolT22Fee.bps, epoch: cachedTorosolT22Fee.epoch, source: 'onchain' }
  }
  try {
    const [epochInfo, mintAcc] = await Promise.all([
      rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
      rpcCall<{ value: { data: [string, string] } | null }>(env, 'getAccountInfo', [
        ADDR.TORO_MINT,
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
    ])
    const raw = mintAcc?.value?.data?.[0]
    if (raw && typeof epochInfo?.epoch === 'number') {
      const parsed = parseMintT22(base64ToBytes(raw), epochInfo.epoch)
      cachedTorosolT22Fee = { bps: parsed.transferFeeBps, epoch: epochInfo.epoch, ts: now }
      return { bps: parsed.transferFeeBps, epoch: epochInfo.epoch, source: 'onchain' }
    }
  } catch {
    if (cachedTorosolT22Fee) {
      return { bps: cachedTorosolT22Fee.bps, epoch: cachedTorosolT22Fee.epoch, source: 'onchain' }
    }
  }
  return { bps: 500, epoch: null, source: 'default' }
}

// ---------------------------------------------------------------------------
// Sanctum & Token-2022 Instructions
// ---------------------------------------------------------------------------

export function ixCreateAtaIdempotent(
  payer: PublicKey,
  ata: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
  tokenProgramId: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.ATA_PROGRAM),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: tokenProgramId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.from([1]),
  })
}

export function ixDepositSol(args: {
  stakePool: PublicKey
  reserveStake: PublicKey
  funder: PublicKey
  destinationTokenAccount: PublicKey
  managerFeeAccount: PublicKey
  referrerTokenAccount: PublicKey
  poolMint: PublicKey
  lamports: bigint
}): TransactionInstruction {
  const withdrawAuth = deriveWithdrawAuthority(args.stakePool)
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.STAKE_POOL_PROGRAM),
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
      { pubkey: new PublicKey(ADDR.TOKEN_2022_PROGRAM), isSigner: false, isWritable: false },
    ],
    data: concatBytes(new Uint8Array([14]), writeU64LE(args.lamports)),
  })
}

export function ixBurnChecked2022(args: {
  account: PublicKey
  mint: PublicKey
  authority: PublicKey
  amount: bigint
  decimals?: number
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.TOKEN_2022_PROGRAM),
    keys: [
      { pubkey: args.account, isSigner: false, isWritable: true },
      { pubkey: args.mint, isSigner: false, isWritable: true },
      { pubkey: args.authority, isSigner: true, isWritable: false },
    ],
    data: concatBytes(new Uint8Array([15]), writeU64LE(args.amount), new Uint8Array([args.decimals ?? 9])),
  })
}

export function ixUpdateValidatorListBalance(args: {
  stakePool: PublicKey
  validatorList: PublicKey
  reserveStake: PublicKey
  validatorPairs: { validatorStake: PublicKey; transientStake: PublicKey }[]
}): TransactionInstruction {
  const withdrawAuth = deriveWithdrawAuthority(args.stakePool)
  const data = new Uint8Array(6)
  data[0] = 6
  data.set(writeU32LE(0), 1)
  data[5] = 0
  const extraKeys = args.validatorPairs.flatMap((p) => [
    { pubkey: p.validatorStake, isSigner: false, isWritable: true },
    { pubkey: p.transientStake, isSigner: false, isWritable: true },
  ])
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.STAKE_POOL_PROGRAM),
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: false },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.validatorList, isSigner: false, isWritable: true },
      { pubkey: args.reserveStake, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      ...extraKeys,
    ],
    data,
  })
}

export function ixUpdateStakePoolBalance(args: {
  stakePool: PublicKey
  validatorList: PublicKey
  reserveStake: PublicKey
  managerFeeAccount: PublicKey
  poolMint: PublicKey
}): TransactionInstruction {
  const withdrawAuth = deriveWithdrawAuthority(args.stakePool)
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.STAKE_POOL_PROGRAM),
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: true },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.validatorList, isSigner: false, isWritable: true },
      { pubkey: args.reserveStake, isSigner: false, isWritable: false },
      { pubkey: args.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.poolMint, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ADDR.TOKEN_2022_PROGRAM), isSigner: false, isWritable: false },
    ],
    data: Uint8Array.from([7]),
  })
}

// ---------------------------------------------------------------------------
// DETERMINISTIC 24H DEX VOLUME (Fixes the $6k+ <-> $153 flip bug!)
// ---------------------------------------------------------------------------
// Root cause (proven across 36 live polls):
//   1. Unthrottled WS updates + 2s /api/state TTL exhausted GeckoTerminal's 30 req/min shared CF PoP IP limit (429).
//   2. On 429/error, the old Worker silently fell back to summing only the last 8-10 recentEvents (~2 min window = $85-$250).
// Fix:
//   1. Dedicated 90s edge cache (caches.default) + module-level lastGood retention (6h SWR).
//   2. Single-call GeckoTerminal multi-pool fetch (+ /tokens fallback).
//   3. NEVER overwrite vol24hUsd with a 10-tx recentEvents sum!

export interface CachedVol24h {
  vol24hUsd: number
  solToroUsd: number
  usdcToroUsd: number
  tier0Usd: number
  tier2Usd: number
  tier3bUsd?: number
  tier4aUsd?: number
  tier4bUsd?: number
  tier4cUsd?: number
  trackedPoolCount: number
  source:
    | 'geckoterminal-multi'
    | 'geckoterminal-token'
    | 'geckoterminal-cached'
    | 'jupiter-pools'
    | 'jupiter-token'
    | 'jupiter-cached'
    | 'stale-retained'
    | 'unavailable'
  updatedAt: string
  fetchedAtMs: number
}

const VOL_FRESH_MS = 90_000
const VOL_STALE_MAX_MS = 6 * 60 * 60 * 1000
const VOL_CACHE_KEY = 'https://torosol.fun/__internal_cache/vol24h_v10_51rig'

let lastGoodVol: CachedVol24h | null = null

function cachedSourceFor(src: CachedVol24h['source']): CachedVol24h['source'] {
  return src.startsWith('jupiter') ? 'jupiter-cached' : 'geckoterminal-cached'
}

export async function fetchDeterministicVol24h(env: WorkerEnv): Promise<CachedVol24h> {
  const now = Date.now()

  // 1. Fresh in-isolate memory hit (90s TTL -> at most 0.67 req/min per isolate)
  if (lastGoodVol && now - lastGoodVol.fetchedAtMs < VOL_FRESH_MS && lastGoodVol.vol24hUsd > 0) {
    return {
      ...lastGoodVol,
      source: cachedSourceFor(lastGoodVol.source),
    }
  }

  // 2. Cloudflare Cache API hit (shared across isolates in the same PoP!)
  const cfCache = typeof caches !== 'undefined' ? (caches as any).default : null
  if (cfCache) {
    try {
      const hit = await cfCache.match(VOL_CACHE_KEY)
      if (hit) {
        const parsed = (await hit.json()) as CachedVol24h
        if (parsed && parsed.vol24hUsd > 0 && now - parsed.fetchedAtMs < VOL_FRESH_MS) {
          lastGoodVol = parsed
          return { ...parsed, source: cachedSourceFor(parsed.source) }
        }
      }
    } catch {
      // ignore cache API errors in local Node/Vite runtime
    }
  }

  // 3. KV warm backup (if configured)
  if (env.TOROSOL_KV && !lastGoodVol) {
    try {
      const kvVal = (await env.TOROSOL_KV.get('vol24h_last_good', 'json')) as CachedVol24h | null
      if (kvVal && kvVal.vol24hUsd > 0) lastGoodVol = kvVal
    } catch {}
  }

  // 4. Primary fetch: GeckoTerminal multi-pool across ALL LIVE toroSOL Kingmaker + Bridge + Drop-In pools
  // Chunked at <= 30 addresses per call to stay safely within GeckoTerminal's 30-pool multi endpoint cap.
  const bridgePools = [
    ADDR.ORCA_BRIDGE_BUCKINGHAM_POOL,
    ADDR.ORCA_BRIDGE_LIQENG_POOL,
    ADDR.ORCA_BRIDGE_TOKEN_POOL,
    ADDR.ORCA_DROPIN_HYPE_POOL,
    ADDR.ORCA_DROPIN_WETH_POOL,
    ADDR.ORCA_DROPIN_JUP_POOL,
    ADDR.ORCA_DROPIN_BONK_POOL,
    ADDR.ORCA_DROPIN_CARDS_POOL,
    ADDR.ORCA_DROPIN_WBTC_POOL,
    ADDR.ORCA_DROPIN_GRIFFAIN_POOL,
    ADDR.ORCA_DROPIN_PENGU_POOL,
    ADDR.ORCA_DROPIN_MET_POOL,
    ADDR.ORCA_DROPIN_RAY_POOL,
    ADDR.ORCA_DROPIN_TRUMP_POOL,
    ADDR.ORCA_DROPIN_KMNO_POOL,
    ADDR.ORCA_DROPIN_ORCA_POOL,
    ADDR.ORCA_DROPIN_WIF_POOL,
    ADDR.ORCA_DROPIN_CBBTC_POOL,
    ADDR.ORCA_DROPIN_JLP_POOL,
    ADDR.ORCA_DROPIN_JUPSOL_POOL,
    ADDR.ORCA_DROPIN_FARTCOIN_POOL,
    ADDR.ORCA_DROPIN_MEW_POOL,
    ADDR.ORCA_DROPIN_PYTH_POOL,
    ADDR.ORCA_DROPIN_ACT_POOL,
    ADDR.ORCA_DROPIN_USELESS_POOL,
    ADDR.ORCA_DROPIN_HSOL_POOL,
    ADDR.ORCA_DROPIN_BOME_POOL,
    ADDR.ORCA_DROPIN_ME_POOL,
    ADDR.ORCA_DROPIN_CLOUD_POOL,
    ADDR.ORCA_DROPIN_POPCAT_POOL,
    ADDR.ORCA_DROPIN_GOAT_POOL,
    ADDR.ORCA_DROPIN_PNUT_POOL,
    ADDR.ORCA_DROPIN_SPX_POOL,
    ADDR.ORCA_DROPIN_HNT_POOL,
    ADDR.ORCA_DROPIN_BSOL_POOL,
    ADDR.ORCA_DROPIN_SWARMS_POOL,
    ADDR.ORCA_DROPIN_ARC_POOL,
    ADDR.ORCA_DROPIN_ZEREBRO_POOL,
    ADDR.ORCA_DROPIN_ZBCN_POOL,
    ADDR.ORCA_DROPIN_MOODENG_POOL,
    ADDR.ORCA_DROPIN_PIPPIN_POOL,
    ADDR.ORCA_DROPIN_AVA_POOL,
    ADDR.ORCA_DROPIN_ORE_POOL,
  ]
  const bridgePoolSet = new Set<string>(bridgePools)
  const allToroPools = [
    ADDR.ORCA_SOL_POOL,
    ADDR.ORCA_USDC_POOL,
    ADDR.ORCA_TIER0_POOL,
    ADDR.ORCA_TIER2_POOL,
    ADDR.ORCA_TIER4_POOL,
    ADDR.ORCA_TIER4B_POOL,
    ADDR.ORCA_TIER3B_POOL,
    ADDR.ORCA_TIER4C_POOL,
    ...bridgePools,
  ]
  try {
    const chunks: string[][] = []
    for (let i = 0; i < allToroPools.length; i += 30) {
      chunks.push(allToroPools.slice(i, i + 30))
    }
    const chunkResponses = await Promise.all(
      chunks.map((chunk) =>
        fetch(`https://api.geckoterminal.com/api/v2/networks/solana/pools/multi/${chunk.join(',')}`, {
          headers: { Accept: 'application/json;version=20230302' },
          signal: AbortSignal.timeout(4500),
        })
          .then((r) =>
            r.ok
              ? (r.json() as Promise<{
                  data?: Array<{ id?: string; attributes?: { address?: string; volume_usd?: { h24?: string | number } } }>
                }>)
              : null,
          )
          .catch(() => null),
      ),
    )
    const mergedItems = chunkResponses.flatMap((j) => j?.data ?? [])
    if (mergedItems.length > 0) {
      let solToroUsd = 0
      let usdcToroUsd = 0
      let tier0Usd = 0
      let tier2Usd = 0
      let tier3bUsd = 0
      let tier4aUsd = 0
      let tier4bUsd = 0
      let tier4cUsd = 0
      let bridgeUsd = 0
      for (const item of mergedItems) {
        const addr = item.attributes?.address || (item.id ?? '').replace('solana_', '')
        const h24 = Number(item.attributes?.volume_usd?.h24 ?? 0)
        if (!Number.isFinite(h24) || h24 < 0) continue
        if (addr === ADDR.ORCA_SOL_POOL) solToroUsd = h24
        else if (addr === ADDR.ORCA_USDC_POOL) usdcToroUsd = h24
        else if (addr === ADDR.ORCA_TIER0_POOL) tier0Usd = h24
        else if (addr === ADDR.ORCA_TIER2_POOL) tier2Usd = h24
        else if (addr === ADDR.ORCA_TIER3B_POOL) tier3bUsd = h24
        else if (addr === ADDR.ORCA_TIER4_POOL) tier4aUsd = h24
        else if (addr === ADDR.ORCA_TIER4B_POOL) tier4bUsd = h24
        else if (addr === ADDR.ORCA_TIER4C_POOL) tier4cUsd = h24
        else if (bridgePoolSet.has(addr)) bridgeUsd += h24
      }
      const total =
        solToroUsd + usdcToroUsd + tier0Usd + tier2Usd + tier3bUsd + tier4aUsd + tier4bUsd + tier4cUsd + bridgeUsd
      if (total > 0) {
        const fresh: CachedVol24h = {
          vol24hUsd: total,
          solToroUsd,
          usdcToroUsd,
          tier0Usd,
          tier2Usd,
          tier3bUsd,
          tier4aUsd,
          tier4bUsd,
          tier4cUsd,
          trackedPoolCount: allToroPools.length,
          source: 'geckoterminal-multi',
          updatedAt: new Date(now).toISOString(),
          fetchedAtMs: now,
        }
        lastGoodVol = fresh
        await persistVolCache(cfCache, env, fresh)
        return fresh
      }
    }
  } catch {
    // fall through to Jupiter Data API
  }

  // 5. Edge-reliable fallback #1: Jupiter Data API pools (never CF-PoP rate-limited like GeckoTerminal)
  try {
    const jupPoolsUrl = `https://datapi.jup.ag/v1/pools?assetIds=${ADDR.TORO_MINT}`
    const r = await fetch(jupPoolsUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4500),
    })
    if (r.ok) {
      const j = (await r.json()) as { pools?: Array<{ id?: string; volume24h?: number }> }
      let solToroUsd = 0
      let usdcToroUsd = 0
      let tier0Usd = 0
      let tier2Usd = 0
      let tier3bUsd = 0
      let tier4aUsd = 0
      let tier4bUsd = 0
      let tier4cUsd = 0
      let otherUsd = 0
      for (const item of j.pools ?? []) {
        const addr = item.id ?? ''
        const h24 = Number(item.volume24h ?? 0)
        if (!Number.isFinite(h24) || h24 < 0) continue
        if (addr === ADDR.ORCA_SOL_POOL) solToroUsd += h24
        else if (addr === ADDR.ORCA_USDC_POOL) usdcToroUsd += h24
        else if (addr === ADDR.ORCA_TIER0_POOL) tier0Usd += h24
        else if (addr === ADDR.ORCA_TIER2_POOL) tier2Usd += h24
        else if (addr === ADDR.ORCA_TIER3B_POOL) tier3bUsd += h24
        else if (addr === ADDR.ORCA_TIER4_POOL) tier4aUsd += h24
        else if (addr === ADDR.ORCA_TIER4B_POOL) tier4bUsd += h24
        else if (addr === ADDR.ORCA_TIER4C_POOL) tier4cUsd += h24
        else otherUsd += h24
      }
      const total =
        solToroUsd + usdcToroUsd + tier0Usd + tier2Usd + tier3bUsd + tier4aUsd + tier4bUsd + tier4cUsd + otherUsd
      if (total > 0) {
        const fresh: CachedVol24h = {
          vol24hUsd: total,
          solToroUsd,
          usdcToroUsd,
          tier0Usd,
          tier2Usd,
          tier3bUsd,
          tier4aUsd,
          tier4bUsd,
          tier4cUsd,
          trackedPoolCount: Math.max(allToroPools.length, (j.pools ?? []).length),
          source: 'jupiter-pools',
          updatedAt: new Date(now).toISOString(),
          fetchedAtMs: now,
        }
        lastGoodVol = fresh
        await persistVolCache(cfCache, env, fresh)
        return fresh
      }
    }
  } catch {
    // fall through to Jupiter Tokens v2
  }

  // 6. Edge-reliable fallback #2: Jupiter Tokens v2 24h buy+sell aggregate
  try {
    const jupTokUrl = `https://lite-api.jup.ag/tokens/v2/search?query=${ADDR.TORO_MINT}`
    const r = await fetch(jupTokUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4500),
    })
    if (r.ok) {
      const arr = (await r.json()) as Array<{
        id?: string
        stats24h?: { buyVolume?: number; sellVolume?: number }
      }>
      const match = arr.find((t) => t.id === ADDR.TORO_MINT) ?? arr[0]
      const h24 = Number(match?.stats24h?.buyVolume ?? 0) + Number(match?.stats24h?.sellVolume ?? 0)
      if (Number.isFinite(h24) && h24 > 0) {
        const fresh: CachedVol24h = {
          vol24hUsd: h24,
          solToroUsd: h24,
          usdcToroUsd: 0,
          tier0Usd: 0,
          tier2Usd: 0,
          trackedPoolCount: allToroPools.length,
          source: 'jupiter-token',
          updatedAt: new Date(now).toISOString(),
          fetchedAtMs: now,
        }
        lastGoodVol = fresh
        await persistVolCache(cfCache, env, fresh)
        return fresh
      }
    }
  } catch {
    // fall through to GeckoTerminal token endpoint
  }

  // 7. Secondary fetch: GeckoTerminal token endpoint
  try {
    const tokUrl = `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${ADDR.TORO_MINT}`
    const r = await fetch(tokUrl, {
      headers: { Accept: 'application/json;version=20230302' },
      signal: AbortSignal.timeout(4500),
    })
    if (r.ok) {
      const j = (await r.json()) as { data?: { attributes?: { volume_usd?: { h24?: string | number } } } }
      const h24 = Number(j.data?.attributes?.volume_usd?.h24 ?? 0)
      if (Number.isFinite(h24) && h24 > 0) {
        const fresh: CachedVol24h = {
          vol24hUsd: h24,
          solToroUsd: h24,
          usdcToroUsd: 0,
          tier0Usd: 0,
          tier2Usd: 0,
          trackedPoolCount: allToroPools.length,
          source: 'geckoterminal-token',
          updatedAt: new Date(now).toISOString(),
          fetchedAtMs: now,
        }
        lastGoodVol = fresh
        await persistVolCache(cfCache, env, fresh)
        return fresh
      }
    }
  } catch {
    // fall through to last-good retention
  }

  // 8. Stale-while-revalidate retention (up to 6h): NEVER fall back to a 10-tx recentEvents sum!
  if (lastGoodVol && now - lastGoodVol.fetchedAtMs < VOL_STALE_MAX_MS && lastGoodVol.vol24hUsd > 0) {
    return {
      ...lastGoodVol,
      source: 'stale-retained',
    }
  }

  return {
    vol24hUsd: 0,
    solToroUsd: 0,
    usdcToroUsd: 0,
    tier0Usd: 0,
    tier2Usd: 0,
    trackedPoolCount: allToroPools.length,
    source: 'unavailable',
    updatedAt: new Date(now).toISOString(),
    fetchedAtMs: now,
  }
}

async function persistVolCache(cfCache: any, _env: WorkerEnv, fresh: CachedVol24h) {
  // Persist ONLY to Cloudflare Edge Cache (0 KV writes). Isolate `lastGoodVol` + `caches.default`
  // already keep 24h DEX volume sticky without burning TOROSOL_KV's 1,000 writes/day quota.
  if (cfCache) {
    try {
      await cfCache.put(
        VOL_CACHE_KEY,
        new Response(JSON.stringify(fresh), {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=90, stale-while-revalidate=21600',
          },
        }),
      )
    } catch {}
  }
}

let solUsdCache: { price: number; jitoPerSol: number; msolPerSol: number; infPerSol: number; at: number } | null = null

export function getCachedJitoPerSol(): number {
  return solUsdCache?.jitoPerSol ?? 1.314
}

export function getCachedMsolPerSol(): number {
  return solUsdCache?.msolPerSol ?? 1.42
}

export function getCachedInfPerSol(): number {
  return solUsdCache?.infPerSol ?? 1.44
}

const ORCA_MAINNET_SOL_USDC_4BP = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'

export async function fetchSolUsd(env?: WorkerEnv): Promise<number> {
  const now = Date.now()
  if (solUsdCache && now - solUsdCache.at < 30_000) return solUsdCache.price
  const setSolCache = (p: number, jito?: number, msol?: number, inf?: number): number => {
    solUsdCache = {
      price: p,
      jitoPerSol: jito ?? (solUsdCache?.jitoPerSol ?? 1.314),
      msolPerSol: msol ?? (solUsdCache?.msolPerSol ?? 1.42),
      infPerSol: inf ?? (solUsdCache?.infPerSol ?? 1.44),
      at: now,
    }
    return p
  }
  try {
    const r = await fetch(
      `https://lite-api.jup.ag/price/v3?ids=${ADDR.WSOL_MINT},${ADDR.JITO_SOL_MINT},${ADDR.MSOL_MINT},${ADDR.INF_MINT}`,
      { signal: AbortSignal.timeout(5000) },
    )
    if (r.ok) {
      const j = (await r.json()) as Record<string, { usdPrice?: number }>
      const p = Number(j[ADDR.WSOL_MINT]?.usdPrice ?? 0)
      const jp = Number(j[ADDR.JITO_SOL_MINT]?.usdPrice ?? 0)
      const mp = Number(j[ADDR.MSOL_MINT]?.usdPrice ?? 0)
      const ip = Number(j[ADDR.INF_MINT]?.usdPrice ?? 0)
      if (Number.isFinite(p) && p > 1) {
        return setSolCache(
          p,
          Number.isFinite(jp) && jp > 1 ? jp / p : undefined,
          Number.isFinite(mp) && mp > 1 ? mp / p : undefined,
          Number.isFinite(ip) && ip > 1 ? ip / p : undefined,
        )
      }
    }
  } catch {}
  try {
    const r = await fetch('https://api.coinbase.com/v2/prices/SOL-USD/spot', {
      signal: AbortSignal.timeout(3500),
    })
    if (r.ok) {
      const j = (await r.json()) as { data?: { amount?: string } }
      const p = Number(j?.data?.amount ?? 0)
      if (Number.isFinite(p) && p > 1) return setSolCache(p)
    }
  } catch {}
  try {
    const r = await fetch(
      `https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/${ADDR.WSOL_MINT}`,
      { signal: AbortSignal.timeout(5000) },
    )
    if (r.ok) {
      const j = (await r.json()) as { data?: { attributes?: { token_prices?: Record<string, string> } } }
      const p = Number(j.data?.attributes?.token_prices?.[ADDR.WSOL_MINT] ?? 0)
      if (Number.isFinite(p) && p > 1) return setSolCache(p)
    }
  } catch {}
  // Tier 4: 100% on-chain Orca SOL/USDC 4bp Whirlpool fallback via Solana Mainnet RPC
  if (env) {
    try {
      const acc = await rpcCall<{ value: { data: [string, string] } | null }>(env, 'getAccountInfo', [
        ORCA_MAINNET_SOL_USDC_4BP,
        { encoding: 'base64', commitment: 'confirmed' },
      ])
      if (acc?.value?.data?.[0]) {
        const wp = parseWhirlpoolBasic(base64ToBytes(acc.value.data[0]))
        const p = sqrtPriceX64ToPrice(wp.sqrtPrice, 9, 6)
        if (Number.isFinite(p) && p > 5 && p < 5000) return setSolCache(p)
      }
    } catch {}
  }
  return solUsdCache?.price ?? 72.1
}
