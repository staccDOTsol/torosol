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

import {
  buildBlenderDepositIx,
  classifyPoolKind,
  decodeMainnetBinaryMarket,
  decodeMainnetShortPool,
  readBlenderAccount,
  readBlenderVault,
} from './blender'

const VAULTS_DISCRIM = {
  mintShortReceipt: 1,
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

const MAX_U64 = (1n << 64n) - 1n

function u64Parameter(value: string, name: string): bigint {
  if (!/^\d{1,20}$/.test(value) || BigInt(value) > MAX_U64) throw new Error(`Invalid ${name}`)
  return BigInt(value)
}

function atomicAmount(value: string, decimals: number): bigint {
  if (!/^\d{1,7}(\.\d+)?$/.test(value) || Number(value) > 1_000_000) throw new Error('Invalid collateral amount')
  const [whole, fraction = ''] = value.split('.')
  const significant = fraction.replace(/0+$/, '')
  if (significant.length > decimals) throw new Error('Amount exceeds the decimals of the selected mint')
  const amount = BigInt(whole! + significant.padEnd(decimals, '0'))
  if (amount < 1n || amount > MAX_U64) throw new Error('Amount is outside the supported range')
  return amount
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

type BlenderAction = 'deposit' | 'short' | 'long' | 'hedge'

const actionTargets = {
  deposit: { param: 'vault', label: 'Deposit into vault' },
  short: { param: 'pool', label: 'Mint short receipt' },
  long: { param: 'pool', label: 'Mint long receipt' },
  hedge: { param: 'market', label: 'Buy binary outcome' },
} as const

function resolveTarget(kind: BlenderAction, query: URLSearchParams): PublicKey {
  const param = actionTargets[kind].param
  for (const key of ['vault', 'pool', 'market']) {
    if (query.has(key) && key !== param) throw new Error(`Use ${param} to select the target for this action`)
  }
  const explicit = query.get(param)
  if (explicit !== null) return new PublicKey(explicit)

  const enc = new TextEncoder()
  if (kind === 'hedge') {
    const id = u64Parameter(query.get('marketId') ?? '1', 'marketId')
    return PublicKey.findProgramAddressSync([enc.encode('binary_market'), u64Le(id)], new PublicKey(BLENDER_BINARY_PROGRAM_ID))[0]
  }
  const base = new PublicKey(query.get('baseMint') ?? ADDR.TORO_MINT)
  const quote = new PublicKey(query.get('quoteMint') ?? ADDR.USDC_MINT)
  const idKey = kind === 'deposit' ? 'vaultId' : 'poolId'
  const id = u64Parameter(query.get(idKey) ?? (kind === 'long' ? '2' : '1'), idKey)
  const seed = kind === 'deposit' ? 'vault' : `${kind}_pool`
  return PublicKey.findProgramAddressSync([enc.encode(seed), quote.toBytes(), base.toBytes(), u64Le(id)], new PublicKey(BLENDER_VAULTS_PROGRAM_ID))[0]
}

function actionCard(kind: BlenderAction, target: PublicKey, env: WorkerEnv, query: URLSearchParams): ActionGetResponse {
  const { param, label } = actionTargets[kind]
  const linkParams = new URLSearchParams({ [param]: target.toBase58() })
  const limitKey = kind === 'hedge' ? 'minOutcomeOut' : 'minSharesOut'
  const limit = query.get(limitKey)
  if (limit !== null) linkParams.set(limitKey, u64Parameter(limit, limitKey).toString())
  const href = `/api/actions/${kind}?${linkParams}`
  const amountParam = { name: 'amount', type: 'number', label: 'Amount in collateral tokens', required: true } as const
  return {
    type: 'action', icon: actionIcon(env), title: label, label,
    description: `Use collateral tokens in mainnet ${param} ${target.toBase58()}.`,
    links: {
      actions: kind === 'hedge'
        ? [
            { type: 'transaction', label: 'Buy PASS', href: `${href}&side=PASS&amount={amount}`, parameters: [amountParam] },
            { type: 'transaction', label: 'Buy FAIL', href: `${href}&side=FAIL&amount={amount}`, parameters: [amountParam] },
          ]
        : [
            { type: 'transaction', label: '1 token', href: `${href}&amount=1` },
            { type: 'transaction', label: '25 tokens', href: `${href}&amount=25` },
            { type: 'transaction', label, href: `${href}&amount={amount}`, parameters: [amountParam] },
          ],
    },
  }
}

function key(pubkey: PublicKey, isWritable = false, isSigner = false) {
  return { pubkey, isWritable, isSigner }
}

async function receiptInstructions(
  kind: 'deposit' | 'short' | 'long', target: PublicKey, payer: PublicKey,
  amount: string, minSharesOut: bigint, env: WorkerEnv,
) {
  if (kind === 'deposit') {
    const vault = await readBlenderVault(env, target.toBase58())
    if (vault.depositsPaused) throw new Error('Deposits into the selected vault are paused')
    const shares = deriveAta(payer, vault.shareMint, vault.shareTokenProgram)
    return [
      ixCreateAtaIdempotent(payer, shares, payer, vault.shareMint, vault.shareTokenProgram),
      buildBlenderDepositIx({
        depositor: payer, vault, depositorQuoteAccount: deriveAta(payer, vault.quoteMint, vault.quoteTokenProgram),
        depositorShareAccount: shares, quoteIn: atomicAmount(amount, vault.quoteDecimals), minSharesOut,
      }),
    ]
  }

  const programId = new PublicKey(BLENDER_VAULTS_PROGRAM_ID)
  const pool = decodeMainnetShortPool(target, await readBlenderAccount(env, target, BLENDER_VAULTS_PROGRAM_ID))
  if (classifyPoolKind(pool, programId) !== kind) throw new Error('Selected pool has the wrong direction')
  if (pool.depositsPaused) throw new Error('Deposits into the selected pool are paused')
  if (pool.venueProgram.toBase58() !== BLENDER_VENUE_PROGRAM_ID) throw new Error('Unsupported receipt pool venue')
  const shares = deriveAta(payer, pool.shortShareMint, pool.shareTokenProgram)
  const quote = deriveAta(payer, pool.quoteMint, pool.quoteTokenProgram)
  const [perpVault] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('venue_perp_vault'), pool.venueMarket.toBytes()], pool.venueProgram,
  )
  return [
    ixCreateAtaIdempotent(payer, shares, payer, pool.shortShareMint, pool.shareTokenProgram),
    new TransactionInstruction({
      programId,
      keys: [
        key(payer, false, true), key(target, true), key(pool.shortShareMint, true), key(pool.quoteVault, true),
        key(pool.quoteMint), key(quote, true), key(shares, true), key(pool.venueMarket, true), key(pool.perpPosition, true),
        key(perpVault, true), key(pool.venueProgram), key(pool.quoteTokenProgram), key(pool.shareTokenProgram),
      ],
      data: encodeDiscU64U64(
        kind === 'long' ? VAULTS_DISCRIM.mintLongReceipt : VAULTS_DISCRIM.mintShortReceipt,
        atomicAmount(amount, pool.quoteDecimals), minSharesOut,
      ),
    }),
  ]
}

async function binaryInstructions(
  target: PublicKey, payer: PublicKey, amount: string, side: string, minOutcomeOut: bigint, env: WorkerEnv,
) {
  const pass = ['PASS', 'YES', 'FUNDING_POS', 'IN_RANGE'].includes(side)
  if (!pass && !['FAIL', 'NO', 'FUNDING_NEG', 'OUT_OF_RANGE'].includes(side)) throw new Error('Unknown outcome side')
  const market = decodeMainnetBinaryMarket(target, await readBlenderAccount(env, target, BLENDER_BINARY_PROGRAM_ID))
  if (market.settled || market.decision !== 0) throw new Error('Selected binary market is closed')
  const collateral = atomicAmount(amount, market.collateralDecimals)
  if (collateral < market.unitCollateral) throw new Error('Amount is below one unit of market collateral')
  const outcomeMint = pass ? market.passMint : market.failMint
  const outcome = deriveAta(payer, outcomeMint, market.tokenProgram)
  const input = deriveAta(payer, market.collateralMint, market.tokenProgram)
  return [
    ixCreateAtaIdempotent(payer, outcome, payer, outcomeMint, market.tokenProgram),
    new TransactionInstruction({
      programId: new PublicKey(BLENDER_BINARY_PROGRAM_ID),
      keys: [
        key(payer, false, true), key(target, true), key(market.collateralMint), key(market.collateralEscrow, true),
        key(market.passMint, true), key(market.failMint, true), key(market.ammPassVault, true), key(market.ammFailVault, true),
        key(input, true), key(outcome, true), key(market.tokenProgram),
      ],
      data: encodeBuyOutcomeAmm(collateral, pass, minOutcomeOut),
    }),
  ]
}

async function handleBlenderAction(kind: BlenderAction, request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') return actionOptions()
  const { searchParams } = new URL(request.url)
  try {
    if (request.method === 'GET' || request.method === 'HEAD') {
      const card = actionCard(kind, resolveTarget(kind, searchParams), env, searchParams)
      const res = actionJson(card, 200, { 'Cache-Control': 'public, max-age=30' })
      return request.method === 'HEAD' ? new Response(null, { headers: res.headers }) : res
    }
    if (request.method !== 'POST') return actionError(`Method ${request.method} not allowed`, 405)
    const { account, data } = await parseAccountFromPost(request)
    for (const [name, value] of Object.entries(data)) {
      if (!searchParams.has(name)) searchParams.set(name, value)
    }
    const target = resolveTarget(kind, searchParams)
    const amount = searchParams.get('amount') ?? '1'
    const instructions = kind === 'hedge'
      ? await binaryInstructions(target, account, amount, (searchParams.get('side') ?? 'FAIL').toUpperCase(),
          u64Parameter(searchParams.get('minOutcomeOut') ?? '1', 'minOutcomeOut'), env)
      : await receiptInstructions(kind, target, account, amount, u64Parameter(searchParams.get('minSharesOut') ?? '1', 'minSharesOut'), env)
    const { value } = await rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }])
    if (!value?.blockhash) throw new Error('Mainnet blockhash unavailable')
    const tx = new Transaction({ feePayer: account, recentBlockhash: value.blockhash }).add(...instructions)
    return actionJson({
      type: 'transaction',
      transaction: bytesToBase64(tx.serialize({ requireAllSignatures: false, verifySignatures: false })),
      message: `${actionTargets[kind].label} · ${amount} collateral tokens · ${target.toBase58()}`,
    })
  } catch (error) {
    return actionError(error instanceof Error ? error.message : 'Could not prepare mainnet action', 400)
  }
}

export const handleActionsBlenderDeposit = (request: Request, env: WorkerEnv) => handleBlenderAction('deposit', request, env)
export const handleActionsBlenderShort = (request: Request, env: WorkerEnv) => handleBlenderAction('short', request, env)
export const handleActionsBlenderLong = (request: Request, env: WorkerEnv) => handleBlenderAction('long', request, env)
export const handleActionsBlenderHedge = (request: Request, env: WorkerEnv) => handleBlenderAction('hedge', request, env)
