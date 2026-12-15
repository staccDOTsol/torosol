// GET /api/mint-info?mint=<pubkey>
// Lightweight live Solana SPL / Token-2022 mint inspector for Degen Wrap Forge (/wrap).
// Reads the live mint account + checks whether it is an existing 62sN5ruW WrapVault wrapped_mint
// so pasting ANY Solana mint (pump.fun coin, memecoin, LST, wrapped ZEC, etc.) works instantaneously.
// ZERO KV writes.

import { finiteOrNull } from '../../src/lib/nullable'
import {
  ADDR,
  base64ToBytes,
  jsonResponse,
  parseMintT22,
  readU32LE,
  readU64LE,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import { PublicKey, sha256Sync } from './_sol'
import { resolveTokenMetadataBatch } from './_tokenMeta'
import { derivePinocchioBackpointerPda, parsePinocchioBackpointer } from './_pinocchioWrap'
import { getIndexerStore } from './_indexerStore'

const DISC_WRAP_VAULT = sha256Sync(new TextEncoder().encode('account:WrapVault')).slice(0, 8)
const PYUSD_MINT = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo'
const USDG_MINT = '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH'

const KNOWN_SYMBOLS: Record<string, { symbol: string; name: string }> = {
  [ADDR.TORO_MINT]: { symbol: 'toroSOL', name: 'toroSOL' },
  [ADDR.WSOL_MINT]: { symbol: 'SOL', name: 'Wrapped SOL' },
  [ADDR.USDC_MINT]: { symbol: 'USDC', name: 'USD Coin' },
  [ADDR.USDT_MINT]: { symbol: 'USDT', name: 'Tether USD' },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: { symbol: 'jitoSOL', name: 'Jito Staked SOL' },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: { symbol: 'mSOL', name: 'Marinade Staked SOL' },
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm': { symbol: 'INF', name: 'Sanctum Infinity' },
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: { symbol: 'jupSOL', name: 'Jupiter Staked SOL' },
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: { symbol: 'bSOL', name: 'BlazeStake Staked SOL' },
  he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A: { symbol: 'hSOL', name: 'Helius Staked SOL' },
}

function inspectT22MintSafety(
  mintAddr: string,
  buf: Uint8Array,
): {
  hasNonTransferable: boolean
  hasPermanentDelegate: boolean
  hasFrozenDefault: boolean
  externalTransferHook: string | null
  metaName: string | null
  metaSymbol: string | null
} {
  let hasNonTransferable = false
  let hasPermanentDelegate = false
  let hasFrozenDefault = false
  let externalTransferHook: string | null = null
  let metaName: string | null = null
  let metaSymbol: string | null = null

  if (buf.length > 166 && buf[165] === 1) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    const dec = new TextDecoder()
    let o = 166
    while (o + 4 <= buf.length) {
      const extType = dv.getUint16(o, true)
      const extLen = dv.getUint16(o + 2, true)
      if (extType === 0 || o + 4 + extLen > buf.length) break
      const base = o + 4
      if (extType === 6 && extLen >= 1 && buf[base] === 2) {
        hasFrozenDefault = true
      } else if (extType === 9) {
        hasNonTransferable = true
      } else if (extType === 12) {
        hasPermanentDelegate = mintAddr !== PYUSD_MINT && mintAddr !== USDG_MINT
      } else if (extType === 14 && extLen >= 64) {
        try {
          const hookProg = new PublicKey(buf.slice(base + 32, base + 64)).toBase58()
          if (
            hookProg !== '11111111111111111111111111111111' &&
            hookProg !== ADDR.TORO_PROTOCOL_V2_PROGRAM &&
            hookProg !== ADDR.TORO_PROTOCOL_PROGRAM
          ) {
            externalTransferHook = hookProg
          }
        } catch {}
      } else if (extType === 19 && extLen >= 76) {
        // TokenMetadata TLV: update_auth(32) + mint(32) + name(borsh) + symbol(borsh)
        try {
          let p = base + 64
          if (p + 4 <= base + extLen) {
            const nameLen = dv.getUint32(p, true)
            p += 4
            if (p + nameLen <= base + extLen) {
              metaName = dec.decode(buf.slice(p, p + nameLen)).replace(/\0/g, '').trim()
              p += nameLen
              if (p + 4 <= base + extLen) {
                const symLen = dv.getUint32(p, true)
                p += 4
                if (p + symLen <= base + extLen) {
                  metaSymbol = dec.decode(buf.slice(p, p + symLen)).replace(/\0/g, '').trim()
                }
              }
            }
          }
        } catch {}
      }
      o += 4 + extLen
    }
  }

  return {
    hasNonTransferable,
    hasPermanentDelegate,
    hasFrozenDefault,
    externalTransferHook,
    metaName,
    metaSymbol,
  }
}

export async function handleGetMintInfo(env: WorkerEnv, mintRaw: string) {
  const mintStr = String(mintRaw || '').trim()
  if (!mintStr) throw new Error('Missing mint query parameter')
  let mintPk: PublicKey
  try {
    mintPk = new PublicKey(mintStr)
  } catch {
    throw new Error('Invalid Solana mint public key')
  }
  const canonical = mintPk.toBase58()
  const [pinocchioBpPk] = derivePinocchioBackpointerPda(mintPk)
  const pinocchioBpAddr = pinocchioBpPk.toBase58()

  const [multiAccRes, epochRes, metaMap] = await Promise.all([
    rpcCall<{ value: Array<{ owner?: string; data?: [string, string]; lamports?: number } | null> }>(
      env,
      'getMultipleAccounts',
      [[canonical, pinocchioBpAddr], { encoding: 'base64', commitment: 'confirmed' }],
    ),
    rpcCall<{ epoch?: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]).catch(() => null),
    resolveTokenMetadataBatch(env, [canonical]).catch(() => ({})),
  ])
  const curEpoch = finiteOrNull(epochRes?.epoch)

  const acc = multiAccRes?.value?.[0] ?? null
  const bpAcc = multiAccRes?.value?.[1] ?? null
  const isPinocchioDirect = Boolean(bpAcc?.owner === ADDR.WRAP_NAV_PINOCCHIO_PROGRAM && bpAcc.data?.[0])

  // ZERO-GPA 20ms deterministic WrapVault lookup (#1134): mint.mintAuthority (bytes 4..36) IS the 62sN5ruW WrapVault PDA!
  let directV2Vault: { pubkey: string; bytes: Uint8Array } | null = null
  if (!isPinocchioDirect && acc?.data?.[0]) {
    try {
      const rawMint = base64ToBytes(acc.data[0])
      if (rawMint.length >= 36 && readU32LE(rawMint, 0) === 1) {
        const mintAuthAddr = new PublicKey(rawMint.subarray(4, 36)).toBase58()
        const vaRes = await rpcCall<{ value: { owner?: string; data?: [string, string] } | null }>(
          env,
          'getAccountInfo',
          [mintAuthAddr, { encoding: 'base64', commitment: 'confirmed' }],
        ).catch(() => null)
        if (vaRes?.value?.owner === ADDR.TORO_PROTOCOL_V2_PROGRAM && vaRes.value.data?.[0]) {
          const vb = base64ToBytes(vaRes.value.data[0])
          if (vb.length >= 1744) {
            directV2Vault = { pubkey: mintAuthAddr, bytes: vb }
          }
        }
      }
    } catch {}
  }

  // Only fall back to bounded GPA if neither Fwd8W2RJ nor direct mintAuthority WrapVault matched
  const wrapVaultRes =
    isPinocchioDirect || directV2Vault
      ? []
      : await Promise.race([
          rpcCall<Array<{ pubkey: string; account?: { data?: [string, string] } }>>(
            env,
            'getProgramAccounts',
            [
              ADDR.TORO_PROTOCOL_V2_PROGRAM,
              {
                encoding: 'base64',
                commitment: 'confirmed',
                filters: [{ dataSize: 1744 }, { memcmp: { offset: 72, bytes: canonical } }],
              },
            ],
          ).catch(() => []),
          new Promise<Array<{ pubkey: string; account?: { data?: [string, string] } }>>((resolve) =>
            setTimeout(() => resolve([]), 1200),
          ),
        ])
  if (!acc || !acc.data?.[0]) {
    return {
      ok: false,
      found: false,
      mint: canonical,
      error: 'Mint account not found on Solana mainnet',
    }
  }

  const owner = String(acc.owner || '')
  const isSpl = owner === ADDR.TOKEN_PROGRAM
  const isToken2022 = owner === ADDR.TOKEN_2022_PROGRAM
  if (!isSpl && !isToken2022) {
    return {
      ok: false,
      found: true,
      mint: canonical,
      tokenProgram: owner,
      error: 'Account is not owned by SPL Token or Token-2022',
    }
  }

  const buf = base64ToBytes(acc.data[0])
  if (buf.length < 82) {
    return {
      ok: false,
      found: true,
      mint: canonical,
      tokenProgram: owner,
      error: 'Account data too short for SPL mint',
    }
  }

  const supplyRaw = readU64LE(buf, 36)
  const decimals = buf[44] ?? 9
  const isInitialized = buf[45] === 1
  if (!isInitialized) {
    return {
      ok: false,
      found: true,
      mint: canonical,
      tokenProgram: owner,
      error: 'Mint account is uninitialized',
    }
  }

  let existingT22FeeBps: number | null = 0
  let existingMaxFeeRaw = '0'
  let safety = {
    hasNonTransferable: false,
    hasPermanentDelegate: false,
    hasFrozenDefault: false,
    externalTransferHook: null as string | null,
    metaName: null as string | null,
    metaSymbol: null as string | null,
  }
  if (isToken2022) {
    const parsed = parseMintT22(buf, curEpoch)
    existingT22FeeBps = parsed.transferFeeBps
    existingMaxFeeRaw = parsed.withheldInMint.toString()
    safety = inspectT22MintSafety(canonical, buf)
  }

  let isWrapVault = false
  let wrapVaultPda: string | null = null
  let wrapDepth = 0
  let wrapUnderlyingMint: string | null = null
  let wrapProgramId: string = ADDR.TORO_PROTOCOL_V2_PROGRAM
  let wrapBacking: number | null = null // only a read escrow and supply give a backing
  let wrapEngine: 'toro_protocol_v2' | 'wrap_nav_pinocchio' | null = null
  const checkV2VaultBytes = (pda: string, wb: Uint8Array): boolean => {
    if (wb.length < 1744) return false
    for (let i = 0; i < 8; i++) {
      if (wb[i] !== DISC_WRAP_VAULT[i]) return false
    }
    isWrapVault = true
    wrapVaultPda = pda
    wrapDepth = Math.max(1, wb[8 + 1728] ?? 1)
    wrapUnderlyingMint = new PublicKey(wb.slice(8 + 32, 8 + 64)).toBase58()
    wrapProgramId = ADDR.TORO_PROTOCOL_V2_PROGRAM
    wrapEngine = 'toro_protocol_v2'
    return true
  }
  if (directV2Vault) {
    checkV2VaultBytes(directV2Vault.pubkey, directV2Vault.bytes)
  }
  if (!isWrapVault) {
    for (const wv of wrapVaultRes ?? []) {
      const b64 = wv?.account?.data?.[0]
      if (!b64) continue
      if (checkV2VaultBytes(wv.pubkey, base64ToBytes(b64))) break
    }
  }

  // Also detect live Fwd8W2RJ (wrap_nav_pinocchio) 10.01%..99% Backpointer PDA
  if (!isWrapVault && bpAcc?.owner === ADDR.WRAP_NAV_PINOCCHIO_PROGRAM && bpAcc.data?.[0]) {
    const parsedBp = parsePinocchioBackpointer(pinocchioBpAddr, canonical, base64ToBytes(bpAcc.data[0]))
    if (parsedBp) {
      isWrapVault = true
      wrapVaultPda = parsedBp.pda
      wrapDepth = 1
      wrapUnderlyingMint = parsedBp.unwrappedMint
      wrapProgramId = ADDR.WRAP_NAV_PINOCCHIO_PROGRAM
      wrapEngine = 'wrap_nav_pinocchio'
      // Compute live escrow / supply backing cleanly
      try {
        const escRes = await rpcCall<{ value: { data?: [string, string] } | null }>(env, 'getAccountInfo', [
          parsedBp.escrow,
          { encoding: 'base64', commitment: 'confirmed' },
        ])
        const escB64 = escRes?.value?.data?.[0]
        if (escB64 && supplyRaw > 0n) {
          const escBuf = base64ToBytes(escB64)
          if (escBuf.length >= 72) {
            const escrowAtoms = readU64LE(escBuf, 64)
            wrapBacking = Number(escrowAtoms) / Number(supplyRaw)
          }
        }
      } catch {}
    }
  }

  const known = KNOWN_SYMBOLS[canonical]
  const resolvedMeta = (metaMap as Record<string, { name?: string; symbol?: string; imageUrl?: string | null; iconUrl?: string; description?: string | null; source?: string }>)[canonical]
  const symbol = safety.metaSymbol || known?.symbol || resolvedMeta?.symbol || `${canonical.slice(0, 4).toUpperCase()}`
  const name = safety.metaName || known?.name || resolvedMeta?.name || `Token ${canonical.slice(0, 4)}..${canonical.slice(-4)}`
  const underlyingSymbol = wrapUnderlyingMint
    ? KNOWN_SYMBOLS[wrapUnderlyingMint]?.symbol || wrapUnderlyingMint.slice(0, 4).toUpperCase()
    : null

  const unsupportedReasons: string[] = []
  if (safety.hasNonTransferable) unsupportedReasons.push('NonTransferable extension')
  if (safety.hasPermanentDelegate) unsupportedReasons.push('PermanentDelegate extension')
  if (safety.hasFrozenDefault) unsupportedReasons.push('DefaultAccountState Frozen')
  if (safety.externalTransferHook) unsupportedReasons.push(`External TransferHook ${safety.externalTransferHook.slice(0, 8)}`)

  // Self-register any verified live Fwd8W2RJ wrap into D1 launched_assets so it appears in /api/assets immediately
  if (isWrapVault && wrapEngine === 'wrap_nav_pinocchio' && wrapUnderlyingMint && wrapBacking !== null && existingT22FeeBps !== null) {
    try {
      const store = getIndexerStore(env)
      await store.upsertAsset({
        mint: canonical,
        symbol,
        name,
        kind: 'WRAPPED_SPL_T22',
        underlyingMint: wrapUnderlyingMint,
        torosolPool: '',
        aggroPreset: 'MostAggro',
        feeMode: 'CreatorSet',
        currentFeeBps: existingT22FeeBps,
        navFloor: wrapBacking,
        spotPrice: wrapBacking,
        imageUrl: resolvedMeta?.imageUrl || '',
        metadataUrl: '',
        liveOnChain: true,
        updatedAt: new Date().toISOString(),
        protocolSinkBps: 0,
        crankTipBps: 0,
        creatorHarvestBps: 0,
        burnShareBps: 10_000,
        addLiqShareBps: 0,
      })
    } catch {}
  }

  return {
    ok: true,
    found: true,
    mint: canonical,
    symbol,
    name,
    decimals,
    imageUrl: resolvedMeta?.imageUrl ?? null,
    iconUrl: `/api/token-icon/${canonical}`,
    description: resolvedMeta?.description ?? null,
    metaSource: resolvedMeta?.source ?? (known ? 'canonical' : 'onchain'),
    tokenProgram: owner,
    isToken2022,
    supplyRaw: supplyRaw.toString(),
    supplyUi: Number(supplyRaw) / Math.pow(10, decimals),
    existingT22FeeBps,
    existingMaxFeeRaw,
    isWrapVault,
    wrapVaultPda,
    wrapEngine,
    underlyingMint: wrapUnderlyingMint,
    underlyingSymbol,
    backing: wrapBacking === null ? null : Number(wrapBacking.toFixed(6)),
    wrapDepth,
    nextWrapDepth: wrapDepth + 1,
    wrappable: unsupportedReasons.length === 0,
    unsupportedReasons,
    programId: wrapProgramId,
  }
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const url = new URL(request.url)
    const mint = url.searchParams.get('mint') || ''
    const data = await handleGetMintInfo(env, mint)
    return jsonResponse(data, data.ok ? 200 : 400, {
      'Cache-Control': 'public, max-age=15, stale-while-revalidate=30',
    })
  } catch (err: unknown) {
    return jsonResponse(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to inspect mint' },
      400,
      { 'Cache-Control': 'no-store' },
    )
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
