// BlenderVaults Solana Actions v2.2 / Blinks Handlers for https://torosol.fun
// Routes: GET/POST /api/actions/{deposit,short,long,hedge}
// Zero npm deps, zero KV writes, strict Solana Mainnet only, bit-exact Anchor v2 1-byte discriminators.

import { PublicKey, Transaction, TransactionInstruction } from './_sol'
import {
  ADDR,
  bytesToBase64,
  deriveAta,
  ixCreateAtaIdempotent,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import {
  actionError,
  actionJson,
  actionOptions,
  type ActionGetResponse,
  type ActionPostRequest,
} from './_actions'
import {
  BLENDER_BINARY_PROGRAM_ID,
  BLENDER_VAULTS_PROGRAM_ID,
  BLENDER_VENUE_PROGRAM_ID,
} from '../../src/lib/blenderInteropMath'

const VAULTS_DISCRIM = {
  mintShortReceipt: 1,
  deposit: 5,
  mintLongReceipt: 14,
} as const

const BINARY_DISCRIM = {
  buyOutcomeAmm: 5,
} as const

function u64Le(v: bigint): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, v, true)
  return b
}

function encodeDiscU64U64(disc: number, a: bigint, b: bigint): Uint8Array {
  const out = new Uint8Array(17)
  out[0] = disc & 0xff
  const dv = new DataView(out.buffer)
  dv.setBigUint64(1, a, true)
  dv.setBigUint64(9, b, true)
  return out
}

function encodeBuyOutcomeAmm(collateralIn: bigint, buyPass: boolean, minOut: bigint): Uint8Array {
  const out = new Uint8Array(18)
  out[0] = BINARY_DISCRIM.buyOutcomeAmm
  const dv = new DataView(out.buffer)
  dv.setBigUint64(1, collateralIn, true)
  out[9] = buyPass ? 1 : 0
  dv.setBigUint64(10, minOut, true)
  return out
}

function parsePubkey(raw: string | null, fallback: string, label: string): PublicKey {
  const s = (raw || '').trim()
  if (!s) return new PublicKey(fallback)
  try {
    return new PublicKey(s)
  } catch {
    throw new Error(`Invalid ${label} pubkey`)
  }
}

function parseBigIntParam(raw: string | null, fallback: bigint, label: string): bigint {
  const s = (raw || '').trim()
  if (!s) return fallback
  if (!/^\d+$/.test(s)) throw new Error(`Invalid ${label}: ${s}`)
  return BigInt(s)
}

function parseTokenProgram(raw: string | null, defaultProg: string): PublicKey {
  const s = (raw || '').trim()
  if (!s) return new PublicKey(defaultProg)
  const lo = s.toLowerCase()
  if (lo === 'spl' || lo === 'legacy') return new PublicKey(ADDR.TOKEN_PROGRAM)
  if (lo === 'token2022' || lo === 't22') return new PublicKey(ADDR.TOKEN_2022_PROGRAM)
  return parsePubkey(s, defaultProg, 'tokenProgram')
}

function parsePositiveAmount(
  raw: string | null,
  fallbackUi: number,
  decimals: number,
): { uiAmount: number; atomic: bigint } {
  const v = raw && raw.trim() !== '' ? Number(raw) : fallbackUi
  if (!Number.isFinite(v) || v <= 0 || v > 1_000_000) {
    throw new Error(`Amount must be between 0 and 1,000,000`)
  }
  const atomic = BigInt(Math.max(1, Math.floor(v * 10 ** decimals)))
  return { uiAmount: v, atomic }
}

function defaultQuoteTokenProgram(quoteMint: PublicKey): string {
  return quoteMint.toBase58() === ADDR.USDC_MINT || quoteMint.toBase58() === ADDR.WSOL_MINT
    ? ADDR.TOKEN_PROGRAM
    : ADDR.TOKEN_2022_PROGRAM
}

async function resolveBlockhash(env: WorkerEnv): Promise<string> {
  try {
    const res = await rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [
      { commitment: 'confirmed' },
    ])
    if (res?.value?.blockhash) return res.value.blockhash
  } catch {
    // Fallback only if RPC unreachable during offline test
  }
  return '11111111111111111111111111111111'
}

async function parseAccountFromPost(request: Request): Promise<{ account: PublicKey; data: Record<string, string> }> {
  const body = (await request.json().catch(() => null)) as ActionPostRequest | null
  if (!body || typeof body.account !== 'string' || body.account.trim().length < 32) {
    throw new Error('Missing required account public key in POST body')
  }
  const account = new PublicKey(body.account.trim())
  const data: Record<string, string> = {}
  if (body.data && typeof body.data === 'object') {
    for (const [k, v] of Object.entries(body.data)) {
      data[k] = Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '')
    }
  }
  return { account, data }
}

function actionIcon(env: WorkerEnv): string {
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  return `${origin}/toro-logo.png`
}

// ---------------------------------------------------------------------------
// 1. GET/POST /api/actions/deposit (BlenderVaults deposit, disc=5, 15 accounts)
// ---------------------------------------------------------------------------

export async function handleActionsBlenderDeposit(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') return actionOptions()
  const url = new URL(request.url)

  if (request.method === 'GET' || request.method === 'HEAD') {
    const baseMint = url.searchParams.get('baseMint') || ADDR.TORO_MINT
    const quoteMint = url.searchParams.get('quoteMint') || ADDR.USDC_MINT
    const vaultId = url.searchParams.get('vaultId') || '1'
    const q = `vaultId=${encodeURIComponent(vaultId)}&baseMint=${encodeURIComponent(baseMint)}&quoteMint=${encodeURIComponent(quoteMint)}`

    const payload: ActionGetResponse = {
      type: 'action',
      icon: actionIcon(env),
      title: 'BlenderVaults - Deposit into toroSOL/USDC Delta-Neutral Vault',
      description:
        '1-click Solana Mainnet ERC-4626 virtual-shares deposit into live BlenderVault (DjZvjPia...) minting Token-2022 bVAULT shares (6gVze9WA...).',
      label: 'Deposit USDC',
      links: {
        actions: [
          { type: 'transaction', label: 'Deposit $0.10 USDC', href: `/api/actions/deposit?amount=0.1&${q}` },
          { type: 'transaction', label: 'Deposit $1 USDC', href: `/api/actions/deposit?amount=1&${q}` },
          { type: 'transaction', label: 'Deposit $25 USDC', href: `/api/actions/deposit?amount=25&${q}` },
          {
            type: 'transaction',
            label: 'Deposit Custom USDC',
            href: `/api/actions/deposit?amount={amount}&${q}`,
            parameters: [{ type: 'number', name: 'amount', label: 'USDC amount (e.g. 10)', required: true, min: 0.01 }],
          },
        ],
      },
    }
    const res = actionJson(payload, 200, { 'Cache-Control': 'public, max-age=30' })
    return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
  }

  if (request.method !== 'POST') return actionError(`Method ${request.method} not allowed`, 405)

  try {
    const { account: depositor, data } = await parseAccountFromPost(request)
    const baseMint = parsePubkey(url.searchParams.get('baseMint') ?? data.baseMint ?? null, ADDR.TORO_MINT, 'baseMint')
    const quoteMint = parsePubkey(url.searchParams.get('quoteMint') ?? data.quoteMint ?? null, ADDR.USDC_MINT, 'quoteMint')
    const vaultId = parseBigIntParam(url.searchParams.get('vaultId') ?? data.vaultId ?? null, 1n, 'vaultId')
    const shortPoolId = parseBigIntParam(url.searchParams.get('shortPoolId') ?? data.shortPoolId ?? null, 1n, 'shortPoolId')
    const quoteDecimals = Math.max(0, Math.min(9, Number(url.searchParams.get('quoteDecimals') ?? '6') || 6))
    const quoteTokenProgram = parseTokenProgram(
      url.searchParams.get('quoteTokenProgram'),
      defaultQuoteTokenProgram(quoteMint),
    )
    const shareTokenProgram = parseTokenProgram(url.searchParams.get('shareTokenProgram'), ADDR.TOKEN_2022_PROGRAM)
    const { uiAmount, atomic: quoteIn } = parsePositiveAmount(
      url.searchParams.get('amount') ?? data.amount ?? null,
      1,
      quoteDecimals,
    )
    const minSharesOut = parseBigIntParam(url.searchParams.get('minSharesOut'), 1n, 'minSharesOut')

    const vaultsProg = new PublicKey(BLENDER_VAULTS_PROGRAM_ID)
    const venueProg = new PublicKey(BLENDER_VENUE_PROGRAM_ID)
    const enc = new TextEncoder()

    const [vault] = PublicKey.findProgramAddressSync(
      [enc.encode('vault'), quoteMint.toBytes(), baseMint.toBytes(), u64Le(vaultId)],
      vaultsProg,
    )
    const [shareMint] = PublicKey.findProgramAddressSync([enc.encode('vault_mint'), vault.toBytes()], vaultsProg)
    const [quoteVault] = PublicKey.findProgramAddressSync([enc.encode('vault_qvault'), vault.toBytes()], vaultsProg)
    const [baseVault] = PublicKey.findProgramAddressSync([enc.encode('vault_bvault'), vault.toBytes()], vaultsProg)
    const [shortReceiptVault] = PublicKey.findProgramAddressSync([enc.encode('vault_short_rcpt'), vault.toBytes()], vaultsProg)
    const [shortPool] = PublicKey.findProgramAddressSync(
      [enc.encode('short_pool'), quoteMint.toBytes(), baseMint.toBytes(), u64Le(shortPoolId)],
      vaultsProg,
    )
    const [venueMarket] = PublicKey.findProgramAddressSync(
      [enc.encode('venue_market'), baseMint.toBytes(), quoteMint.toBytes()],
      venueProg,
    )
    const [perpPosition] = PublicKey.findProgramAddressSync(
      [enc.encode('perp_pos'), venueMarket.toBytes(), vault.toBytes()],
      venueProg,
    )
    const [lpPosition] = PublicKey.findProgramAddressSync(
      [enc.encode('lp_pos'), venueMarket.toBytes(), vault.toBytes()],
      venueProg,
    )

    const depositorQuoteAta = deriveAta(depositor, quoteMint, quoteTokenProgram)
    const depositorShareAta = deriveAta(depositor, shareMint, shareTokenProgram)

    const depositIx = new TransactionInstruction({
      programId: vaultsProg,
      keys: [
        { pubkey: depositor, isSigner: true, isWritable: false },
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: shareMint, isSigner: false, isWritable: true },
        { pubkey: quoteVault, isSigner: false, isWritable: true },
        { pubkey: baseVault, isSigner: false, isWritable: false },
        { pubkey: quoteMint, isSigner: false, isWritable: false },
        { pubkey: depositorQuoteAta, isSigner: false, isWritable: true },
        { pubkey: depositorShareAta, isSigner: false, isWritable: true },
        { pubkey: venueMarket, isSigner: false, isWritable: false },
        { pubkey: perpPosition, isSigner: false, isWritable: false },
        { pubkey: lpPosition, isSigner: false, isWritable: false },
        { pubkey: shortPool, isSigner: false, isWritable: false },
        { pubkey: shortReceiptVault, isSigner: false, isWritable: false },
        { pubkey: quoteTokenProgram, isSigner: false, isWritable: false },
        { pubkey: shareTokenProgram, isSigner: false, isWritable: false },
      ],
      data: encodeDiscU64U64(VAULTS_DISCRIM.deposit, quoteIn, minSharesOut),
    })

    const tx = new Transaction({ feePayer: depositor, recentBlockhash: await resolveBlockhash(env) })
    tx.add(ixCreateAtaIdempotent(depositor, depositorShareAta, depositor, shareMint, shareTokenProgram), depositIx)
    const txB64 = bytesToBase64(tx.serialize({ requireAllSignatures: false, verifySignatures: false }))

    return actionJson({
      type: 'transaction',
      transaction: txB64,
      message: `Deposit ${uiAmount} USDC into Mainnet BlenderVault #${vaultId.toString()} (${vault.toBase58().slice(0, 8)}...)`,
    })
  } catch (e: any) {
    return actionError(e?.message || 'Failed to build BlenderVault deposit Blink', 400)
  }
}

// ---------------------------------------------------------------------------
// 2. GET/POST /api/actions/short (bSHORT-3x mint_short_receipt, disc=1, 13 accounts)
// ---------------------------------------------------------------------------

export async function handleActionsBlenderShort(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') return actionOptions()
  const url = new URL(request.url)

  if (request.method === 'GET' || request.method === 'HEAD') {
    const baseMint = url.searchParams.get('baseMint') || ADDR.TORO_MINT
    const quoteMint = url.searchParams.get('quoteMint') || ADDR.USDC_MINT
    const poolId = url.searchParams.get('poolId') || '1'
    const q = `poolId=${encodeURIComponent(poolId)}&baseMint=${encodeURIComponent(baseMint)}&quoteMint=${encodeURIComponent(quoteMint)}`

    const payload: ActionGetResponse = {
      type: 'action',
      icon: actionIcon(env),
      title: 'BlenderVaults - Mint Token-2022 bSHORT-3x Leveraged Short',
      description:
        '1-click Solana Mainnet Blink to mint composable Token-2022 bSHORT-3x receipts (Gnsbrqxu...) earning perp funding with zero freeze authority.',
      label: 'Mint bSHORT-3x',
      links: {
        actions: [
          { type: 'transaction', label: 'Mint $1 bSHORT-3x', href: `/api/actions/short?amount=1&${q}` },
          { type: 'transaction', label: 'Mint $25 bSHORT-3x', href: `/api/actions/short?amount=25&${q}` },
          {
            type: 'transaction',
            label: 'Custom bSHORT-3x',
            href: `/api/actions/short?amount={amount}&${q}`,
            parameters: [{ type: 'number', name: 'amount', label: 'Collateral USDC', required: true, min: 0.01 }],
          },
        ],
      },
    }
    const res = actionJson(payload, 200, { 'Cache-Control': 'public, max-age=30' })
    return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
  }

  if (request.method !== 'POST') return actionError(`Method ${request.method} not allowed`, 405)

  try {
    const { account: depositor, data } = await parseAccountFromPost(request)
    const baseMint = parsePubkey(url.searchParams.get('baseMint') ?? data.baseMint ?? null, ADDR.TORO_MINT, 'baseMint')
    const quoteMint = parsePubkey(url.searchParams.get('quoteMint') ?? data.quoteMint ?? null, ADDR.USDC_MINT, 'quoteMint')
    const poolId = parseBigIntParam(url.searchParams.get('poolId') ?? data.poolId ?? null, 1n, 'poolId')
    const quoteDecimals = Math.max(0, Math.min(9, Number(url.searchParams.get('quoteDecimals') ?? '6') || 6))
    const quoteTokenProgram = parseTokenProgram(
      url.searchParams.get('quoteTokenProgram'),
      defaultQuoteTokenProgram(quoteMint),
    )
    const shareTokenProgram = parseTokenProgram(url.searchParams.get('shareTokenProgram'), ADDR.TOKEN_2022_PROGRAM)
    const { uiAmount, atomic: quoteIn } = parsePositiveAmount(
      url.searchParams.get('amount') ?? data.amount ?? null,
      1,
      quoteDecimals,
    )
    const minSharesOut = parseBigIntParam(url.searchParams.get('minSharesOut'), 1n, 'minSharesOut')

    const vaultsProg = new PublicKey(BLENDER_VAULTS_PROGRAM_ID)
    const venueProg = new PublicKey(BLENDER_VENUE_PROGRAM_ID)
    const enc = new TextEncoder()

    const [shortPool] = PublicKey.findProgramAddressSync(
      [enc.encode('short_pool'), quoteMint.toBytes(), baseMint.toBytes(), u64Le(poolId)],
      vaultsProg,
    )
    const [shortShareMint] = PublicKey.findProgramAddressSync([enc.encode('short_mint'), shortPool.toBytes()], vaultsProg)
    const [quoteVault] = PublicKey.findProgramAddressSync([enc.encode('short_qvault'), shortPool.toBytes()], vaultsProg)
    const [venueMarket] = PublicKey.findProgramAddressSync(
      [enc.encode('venue_market'), baseMint.toBytes(), quoteMint.toBytes()],
      venueProg,
    )
    const [venuePerpVault] = PublicKey.findProgramAddressSync(
      [enc.encode('venue_perp_vault'), venueMarket.toBytes()],
      venueProg,
    )
    const [perpPosition] = PublicKey.findProgramAddressSync(
      [enc.encode('perp_pos'), venueMarket.toBytes(), shortPool.toBytes()],
      venueProg,
    )

    const depositorQuoteAta = deriveAta(depositor, quoteMint, quoteTokenProgram)
    const depositorShareAta = deriveAta(depositor, shortShareMint, shareTokenProgram)

    const shortIx = new TransactionInstruction({
      programId: vaultsProg,
      keys: [
        { pubkey: depositor, isSigner: true, isWritable: false },
        { pubkey: shortPool, isSigner: false, isWritable: true },
        { pubkey: shortShareMint, isSigner: false, isWritable: true },
        { pubkey: quoteVault, isSigner: false, isWritable: true },
        { pubkey: quoteMint, isSigner: false, isWritable: false },
        { pubkey: depositorQuoteAta, isSigner: false, isWritable: true },
        { pubkey: depositorShareAta, isSigner: false, isWritable: true },
        { pubkey: venueMarket, isSigner: false, isWritable: true },
        { pubkey: perpPosition, isSigner: false, isWritable: true },
        { pubkey: venuePerpVault, isSigner: false, isWritable: true },
        { pubkey: venueProg, isSigner: false, isWritable: false },
        { pubkey: quoteTokenProgram, isSigner: false, isWritable: false },
        { pubkey: shareTokenProgram, isSigner: false, isWritable: false },
      ],
      data: encodeDiscU64U64(VAULTS_DISCRIM.mintShortReceipt, quoteIn, minSharesOut),
    })

    const tx = new Transaction({ feePayer: depositor, recentBlockhash: await resolveBlockhash(env) })
    tx.add(ixCreateAtaIdempotent(depositor, depositorShareAta, depositor, shortShareMint, shareTokenProgram), shortIx)
    const txB64 = bytesToBase64(tx.serialize({ requireAllSignatures: false, verifySignatures: false }))

    return actionJson({
      type: 'transaction',
      transaction: txB64,
      message: `Mint bSHORT-3x receipt with ${uiAmount} USDC on Mainnet ShortPool #${poolId.toString()}`,
    })
  } catch (e: any) {
    return actionError(e?.message || 'Failed to build bSHORT Blink', 400)
  }
}

// ---------------------------------------------------------------------------
// 3. GET/POST /api/actions/long (bLONG-3x mint_long_receipt, disc=14, 13 accounts)
// ---------------------------------------------------------------------------

export async function handleActionsBlenderLong(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') return actionOptions()
  const url = new URL(request.url)

  if (request.method === 'GET' || request.method === 'HEAD') {
    const baseMint = url.searchParams.get('baseMint') || ADDR.TORO_MINT
    const quoteMint = url.searchParams.get('quoteMint') || ADDR.USDC_MINT
    const poolId = url.searchParams.get('poolId') || '2'
    const q = `poolId=${encodeURIComponent(poolId)}&baseMint=${encodeURIComponent(baseMint)}&quoteMint=${encodeURIComponent(quoteMint)}`

    const payload: ActionGetResponse = {
      type: 'action',
      icon: actionIcon(env),
      title: 'BlenderVaults - Mint Token-2022 bLONG-3x Leveraged Long',
      description:
        '1-click Solana Mainnet Blink to mint composable Token-2022 bLONG-3x receipts for negative-funding reverse carry or leveraged long exposure.',
      label: 'Mint bLONG-3x',
      links: {
        actions: [
          { type: 'transaction', label: 'Mint $1 bLONG-3x', href: `/api/actions/long?amount=1&${q}` },
          { type: 'transaction', label: 'Mint $25 bLONG-3x', href: `/api/actions/long?amount=25&${q}` },
          {
            type: 'transaction',
            label: 'Custom bLONG-3x',
            href: `/api/actions/long?amount={amount}&${q}`,
            parameters: [{ type: 'number', name: 'amount', label: 'Collateral USDC', required: true, min: 0.01 }],
          },
        ],
      },
    }
    const res = actionJson(payload, 200, { 'Cache-Control': 'public, max-age=30' })
    return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
  }

  if (request.method !== 'POST') return actionError(`Method ${request.method} not allowed`, 405)

  try {
    const { account: depositor, data } = await parseAccountFromPost(request)
    const baseMint = parsePubkey(url.searchParams.get('baseMint') ?? data.baseMint ?? null, ADDR.TORO_MINT, 'baseMint')
    const quoteMint = parsePubkey(url.searchParams.get('quoteMint') ?? data.quoteMint ?? null, ADDR.USDC_MINT, 'quoteMint')
    const poolId = parseBigIntParam(url.searchParams.get('poolId') ?? data.poolId ?? null, 2n, 'poolId')
    const quoteDecimals = Math.max(0, Math.min(9, Number(url.searchParams.get('quoteDecimals') ?? '6') || 6))
    const quoteTokenProgram = parseTokenProgram(
      url.searchParams.get('quoteTokenProgram'),
      defaultQuoteTokenProgram(quoteMint),
    )
    const shareTokenProgram = parseTokenProgram(url.searchParams.get('shareTokenProgram'), ADDR.TOKEN_2022_PROGRAM)
    const { uiAmount, atomic: quoteIn } = parsePositiveAmount(
      url.searchParams.get('amount') ?? data.amount ?? null,
      1,
      quoteDecimals,
    )
    const minSharesOut = parseBigIntParam(url.searchParams.get('minSharesOut'), 1n, 'minSharesOut')

    const vaultsProg = new PublicKey(BLENDER_VAULTS_PROGRAM_ID)
    const venueProg = new PublicKey(BLENDER_VENUE_PROGRAM_ID)
    const enc = new TextEncoder()

    const [longPool] = PublicKey.findProgramAddressSync(
      [enc.encode('long_pool'), quoteMint.toBytes(), baseMint.toBytes(), u64Le(poolId)],
      vaultsProg,
    )
    const [longShareMint] = PublicKey.findProgramAddressSync([enc.encode('long_mint'), longPool.toBytes()], vaultsProg)
    const [quoteVault] = PublicKey.findProgramAddressSync([enc.encode('long_qvault'), longPool.toBytes()], vaultsProg)
    const [venueMarket] = PublicKey.findProgramAddressSync(
      [enc.encode('venue_market'), baseMint.toBytes(), quoteMint.toBytes()],
      venueProg,
    )
    const [venuePerpVault] = PublicKey.findProgramAddressSync(
      [enc.encode('venue_perp_vault'), venueMarket.toBytes()],
      venueProg,
    )
    const [perpPosition] = PublicKey.findProgramAddressSync(
      [enc.encode('perp_pos'), venueMarket.toBytes(), longPool.toBytes()],
      venueProg,
    )

    const depositorQuoteAta = deriveAta(depositor, quoteMint, quoteTokenProgram)
    const depositorShareAta = deriveAta(depositor, longShareMint, shareTokenProgram)

    const longIx = new TransactionInstruction({
      programId: vaultsProg,
      keys: [
        { pubkey: depositor, isSigner: true, isWritable: false },
        { pubkey: longPool, isSigner: false, isWritable: true },
        { pubkey: longShareMint, isSigner: false, isWritable: true },
        { pubkey: quoteVault, isSigner: false, isWritable: true },
        { pubkey: quoteMint, isSigner: false, isWritable: false },
        { pubkey: depositorQuoteAta, isSigner: false, isWritable: true },
        { pubkey: depositorShareAta, isSigner: false, isWritable: true },
        { pubkey: venueMarket, isSigner: false, isWritable: true },
        { pubkey: perpPosition, isSigner: false, isWritable: true },
        { pubkey: venuePerpVault, isSigner: false, isWritable: true },
        { pubkey: venueProg, isSigner: false, isWritable: false },
        { pubkey: quoteTokenProgram, isSigner: false, isWritable: false },
        { pubkey: shareTokenProgram, isSigner: false, isWritable: false },
      ],
      data: encodeDiscU64U64(VAULTS_DISCRIM.mintLongReceipt, quoteIn, minSharesOut),
    })

    const tx = new Transaction({ feePayer: depositor, recentBlockhash: await resolveBlockhash(env) })
    tx.add(ixCreateAtaIdempotent(depositor, depositorShareAta, depositor, longShareMint, shareTokenProgram), longIx)
    const txB64 = bytesToBase64(tx.serialize({ requireAllSignatures: false, verifySignatures: false }))

    return actionJson({
      type: 'transaction',
      transaction: txB64,
      message: `Mint bLONG-3x receipt with ${uiAmount} USDC on Mainnet LongPool #${poolId.toString()}`,
    })
  } catch (e: any) {
    return actionError(e?.message || 'Failed to build bLONG Blink', 400)
  }
}

// ---------------------------------------------------------------------------
// 4. GET/POST /api/actions/hedge (blender_binary buy_outcome_amm, disc=5, 11 accounts)
// ---------------------------------------------------------------------------

export async function handleActionsBlenderHedge(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') return actionOptions()
  const url = new URL(request.url)

  if (request.method === 'GET' || request.method === 'HEAD') {
    const marketId = url.searchParams.get('marketId') || '1'
    const collateralMint = url.searchParams.get('collateralMint') || ADDR.USDC_MINT
    const q = `marketId=${encodeURIComponent(marketId)}&collateralMint=${encodeURIComponent(collateralMint)}`

    const payload: ActionGetResponse = {
      type: 'action',
      icon: actionIcon(env),
      title: 'BlenderBinary - Buy Binary Tail Hedge (Gaussian pm-AMM)',
      description:
        '1-click Solana Mainnet Blink on live BinaryMarket #1 (HnmDxSe9...) for FUNDING_NEG or OUT_OF_RANGE gamma tail protection.',
      label: 'Buy Binary Hedge',
      links: {
        actions: [
          { type: 'transaction', label: 'Buy $1 FUNDING_NEG', href: `/api/actions/hedge?side=FUNDING_NEG&amount=1&${q}` },
          { type: 'transaction', label: 'Buy $10 OUT_OF_RANGE', href: `/api/actions/hedge?side=OUT_OF_RANGE&amount=10&${q}` },
          {
            type: 'transaction',
            label: 'Custom Binary Hedge',
            href: `/api/actions/hedge?side={side}&amount={amount}&${q}`,
            parameters: [
              { type: 'text', name: 'side', label: 'Side (FUNDING_NEG | OUT_OF_RANGE | FUNDING_POS)', required: true },
              { type: 'number', name: 'amount', label: 'Collateral USDC (min 1)', required: true, min: 1 },
            ],
          },
        ],
      },
    }
    const res = actionJson(payload, 200, { 'Cache-Control': 'public, max-age=30' })
    return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
  }

  if (request.method !== 'POST') return actionError(`Method ${request.method} not allowed`, 405)

  try {
    const { account: trader, data } = await parseAccountFromPost(request)
    const side = String(url.searchParams.get('side') ?? data.side ?? 'FUNDING_NEG').toUpperCase()
    const marketId = parseBigIntParam(url.searchParams.get('marketId') ?? data.marketId ?? null, 1n, 'marketId')
    const collateralMint = parsePubkey(
      url.searchParams.get('collateralMint') ?? data.collateralMint ?? null,
      ADDR.USDC_MINT,
      'collateralMint',
    )
    const collateralDecimals = Math.max(0, Math.min(9, Number(url.searchParams.get('collateralDecimals') ?? '6') || 6))
    const tokenProgram = parseTokenProgram(
      url.searchParams.get('tokenProgram'),
      defaultQuoteTokenProgram(collateralMint),
    )
    const { uiAmount, atomic: collateralIn } = parsePositiveAmount(
      url.searchParams.get('amount') ?? data.amount ?? null,
      1,
      collateralDecimals,
    )
    if (marketId === 1n && collateralMint.toBase58() === ADDR.USDC_MINT && collateralIn < 1_000_000n) {
      return actionError('BinaryMarket #1 requires at least 1.00 USDC (unit collateral = 1 USDC)', 400)
    }
    const minOutcomeOut = parseBigIntParam(url.searchParams.get('minOutcomeOut'), 1n, 'minOutcomeOut')
    const buyPass = side === 'FUNDING_POS' || side === 'IN_RANGE' || side === 'PASS' || side === 'YES'

    const binaryProg = new PublicKey(BLENDER_BINARY_PROGRAM_ID)
    const enc = new TextEncoder()
    const [binaryMarket] = PublicKey.findProgramAddressSync([enc.encode('binary_market'), u64Le(marketId)], binaryProg)
    const [collateralEscrow] = PublicKey.findProgramAddressSync(
      [enc.encode('binary_escrow'), binaryMarket.toBytes()],
      binaryProg,
    )
    const [passMint] = PublicKey.findProgramAddressSync([enc.encode('binary_pass'), binaryMarket.toBytes()], binaryProg)
    const [failMint] = PublicKey.findProgramAddressSync([enc.encode('binary_fail'), binaryMarket.toBytes()], binaryProg)
    const [ammPassVault] = PublicKey.findProgramAddressSync(
      [enc.encode('binary_amm_pass'), binaryMarket.toBytes()],
      binaryProg,
    )
    const [ammFailVault] = PublicKey.findProgramAddressSync(
      [enc.encode('binary_amm_fail'), binaryMarket.toBytes()],
      binaryProg,
    )

    const outcomeMint = buyPass ? passMint : failMint
    const traderCollateralAta = deriveAta(trader, collateralMint, tokenProgram)
    const traderOutcomeAta = deriveAta(trader, outcomeMint, tokenProgram)

    const hedgeIx = new TransactionInstruction({
      programId: binaryProg,
      keys: [
        { pubkey: trader, isSigner: true, isWritable: false },
        { pubkey: binaryMarket, isSigner: false, isWritable: true },
        { pubkey: collateralMint, isSigner: false, isWritable: false },
        { pubkey: collateralEscrow, isSigner: false, isWritable: true },
        { pubkey: passMint, isSigner: false, isWritable: true },
        { pubkey: failMint, isSigner: false, isWritable: true },
        { pubkey: ammPassVault, isSigner: false, isWritable: true },
        { pubkey: ammFailVault, isSigner: false, isWritable: true },
        { pubkey: traderCollateralAta, isSigner: false, isWritable: true },
        { pubkey: traderOutcomeAta, isSigner: false, isWritable: true },
        { pubkey: tokenProgram, isSigner: false, isWritable: false },
      ],
      data: encodeBuyOutcomeAmm(collateralIn, buyPass, minOutcomeOut),
    })

    const tx = new Transaction({ feePayer: trader, recentBlockhash: await resolveBlockhash(env) })
    tx.add(ixCreateAtaIdempotent(trader, traderOutcomeAta, trader, outcomeMint, tokenProgram), hedgeIx)
    const txB64 = bytesToBase64(tx.serialize({ requireAllSignatures: false, verifySignatures: false }))

    return actionJson({
      type: 'transaction',
      transaction: txB64,
      message: `Buy ${side} binary tail hedge (${uiAmount} USDC) on Mainnet BinaryMarket #${marketId.toString()}`,
    })
  } catch (e: any) {
    return actionError(e?.message || 'Failed to build Binary Hedge Blink', 400)
  }
}
