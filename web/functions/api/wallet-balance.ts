// GET /api/wallet-balance?owner=<pk>&mints=<optional-csv-up-to-30>
// Single-round-trip SOL + toroSOL + arbitrary SPL/Token-2022 multi-mint wallet balance reader
// for balance-aware SOL-in / partial-top-up / full-balance zap UX on /wrap*. ZERO KV writes!

import { PublicKey } from './_sol'
import {
  ADDR,
  base64ToBytes,
  deriveAta,
  jsonResponse,
  readU64LE,
  rpcCall,
  type WorkerEnv,
} from './_shared'

export interface TokenBalanceEntry {
  mint: string
  ata: string
  tokenProgram: string
  raw: string
  ui: number
  decimals: number
}

const SPL_TOKEN_PK = new PublicKey(ADDR.TOKEN_PROGRAM)
const TOKEN_2022_PK = new PublicKey(ADDR.TOKEN_2022_PROGRAM)

const KNOWN_DECIMALS: Record<string, number> = {
  [ADDR.WSOL_MINT]: 9,
  [ADDR.TORO_MINT]: 9,
  [ADDR.USDC_MINT]: 6,
  [ADDR.USDT_MINT]: 6,
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 5, // BONK
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 9,
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 9,
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm': 9,
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: 9,
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: 9,
  he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A: 9,
}

export async function handleWalletBalance(env: WorkerEnv, ownerStr: string, extraMints: string[] = []) {
  const owner = new PublicKey(ownerStr)
  const toroMintPk = new PublicKey(ADDR.TORO_MINT)
  const userToroAta = deriveAta(owner, toroMintPk, TOKEN_2022_PK)

  // Deduplicate up to 30 requested mints (always ensure toroSOL is included)
  const validMints: string[] = []
  const seen = new Set<string>()
  const addMint = (m: string) => {
    const clean = m.trim()
    if (!clean || seen.has(clean) || validMints.length >= 30) return
    try {
      new PublicKey(clean)
      seen.add(clean)
      validMints.push(clean)
    } catch {}
  }
  addMint(ADDR.TORO_MINT)
  for (const m of extraMints) addMint(m)

  // Fast path when no extra mints requested (exact backward compatibility)
  if (extraMints.length === 0) {
    const [solRes, ataAcc] = await Promise.all([
      rpcCall<{ value: number }>(env, 'getBalance', [ownerStr, { commitment: 'confirmed' }]),
      rpcCall<{ value: { data: [string, string] } | null }>(env, 'getAccountInfo', [
        userToroAta.toBase58(),
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
    ])
    let toroRaw = 0n
    if (ataAcc?.value?.data?.[0]) {
      const bytes = base64ToBytes(ataAcc.value.data[0])
      if (bytes.length >= 72) toroRaw = readU64LE(bytes, 64)
    }
    const toroBalance = Number(toroRaw) / 1e9
    const solBalance = Number(solRes?.value ?? 0) / 1e9
    return {
      owner: ownerStr,
      userAta: userToroAta.toBase58(),
      solBalance,
      toroBalance,
      balances: {
        [ADDR.TORO_MINT]: {
          mint: ADDR.TORO_MINT,
          ata: userToroAta.toBase58(),
          tokenProgram: ADDR.TOKEN_2022_PROGRAM,
          raw: toroRaw.toString(),
          ui: toroBalance,
          decimals: 9,
        },
      } as Record<string, TokenBalanceEntry>,
    }
  }

  // Batch path: fetch SOL balance + BOTH SPL & Token-2022 ATAs + mint accounts (for decimals) in 1 parallel batch!
  const keysToFetch: string[] = []
  const mintMetaIdx = new Map<string, { mintIdx: number; splAtaIdx: number; t22AtaIdx: number; splAta: string; t22Ata: string }>()
  for (const m of validMints) {
    const mPk = new PublicKey(m)
    const splAta = deriveAta(owner, mPk, SPL_TOKEN_PK).toBase58()
    const t22Ata = deriveAta(owner, mPk, TOKEN_2022_PK).toBase58()
    const mintIdx = KNOWN_DECIMALS[m] !== undefined ? -1 : keysToFetch.length
    if (mintIdx >= 0) keysToFetch.push(m)
    const splAtaIdx = keysToFetch.length
    keysToFetch.push(splAta)
    const t22AtaIdx = keysToFetch.length
    keysToFetch.push(t22Ata)
    mintMetaIdx.set(m, { mintIdx, splAtaIdx, t22AtaIdx, splAta, t22Ata })
  }

  const [solRes, multiRes] = await Promise.all([
    rpcCall<{ value: number }>(env, 'getBalance', [ownerStr, { commitment: 'confirmed' }]),
    rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(env, 'getMultipleAccounts', [
      keysToFetch,
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
  ])

  const vals = multiRes?.value ?? []
  const solBalance = Number(solRes?.value ?? 0) / 1e9
  const balances: Record<string, TokenBalanceEntry> = {}

  for (const m of validMints) {
    const idx = mintMetaIdx.get(m)!
    let decimals = KNOWN_DECIMALS[m] ?? 9
    if (idx.mintIdx >= 0) {
      const mData = vals[idx.mintIdx]?.data?.[0]
      if (mData) {
        const mb = base64ToBytes(mData)
        if (mb.length >= 45) decimals = mb[44]!
      }
    }
    const splEntry = vals[idx.splAtaIdx]
    const t22Entry = vals[idx.t22AtaIdx]
    let raw = 0n
    let chosenAta = idx.splAta
    let chosenProg: string = ADDR.TOKEN_PROGRAM

    if (t22Entry?.data?.[0]) {
      const b = base64ToBytes(t22Entry.data[0])
      if (b.length >= 72) {
        const amt = readU64LE(b, 64)
        if (amt >= raw) {
          raw = amt
          chosenAta = idx.t22Ata
          chosenProg = ADDR.TOKEN_2022_PROGRAM
        }
      }
    }
    if (splEntry?.data?.[0]) {
      const b = base64ToBytes(splEntry.data[0])
      if (b.length >= 72) {
        const amt = readU64LE(b, 64)
        if (amt > raw || (raw === 0n && !t22Entry?.data?.[0])) {
          raw = amt
          chosenAta = idx.splAta
          chosenProg = ADDR.TOKEN_PROGRAM
        }
      }
    }

    const ui = Number(raw) / Math.pow(10, decimals)
    balances[m] = {
      mint: m,
      ata: chosenAta,
      tokenProgram: chosenProg,
      raw: raw.toString(),
      ui,
      decimals,
    }
  }

  return {
    owner: ownerStr,
    userAta: userToroAta.toBase58(),
    solBalance,
    toroBalance: balances[ADDR.TORO_MINT]?.ui ?? 0,
    balances,
  }
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  const url = new URL(request.url)
  const owner = (url.searchParams.get('owner') || url.searchParams.get('wallet') || '').trim()
  if (!owner) return jsonResponse({ error: 'Missing owner query param' }, 400)
  const rawMints = (url.searchParams.get('mints') || '').trim()
  const extraMints = rawMints ? rawMints.split(',').map((s) => s.trim()).filter(Boolean) : []
  try {
    const data = await handleWalletBalance(env, owner, extraMints)
    return jsonResponse(data, 200, {
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'Failed to read wallet balances' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  })
