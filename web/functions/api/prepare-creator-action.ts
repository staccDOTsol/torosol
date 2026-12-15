// POST /api/prepare-creator-action
// Creator-Only Bounded Fee Tuning & Irreversible Creator Renounce (`P1-5`):
//   - `LaunchedLst`: disc 6 (`creator_set_lst_fee`), disc 7 (`renounce_lst_creator`)
//   - `WrapVault`:   disc 17 (`creator_set_wrap_fee_levers`), disc 18 (`renounce_wrap_creator`)
//   - `ManagedPair`: disc 25 (`creator_tune_pair_levers`), disc 26 (`renounce_pair_creator`)
// Strictly verifies live on-chain `creator == payer` (and NOT renounced) before compiling & simulating!
// ZERO static tables, ZERO KV writes!

import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  jsonResponse,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import {
  ComputeBudgetProgram,
  PublicKey,
  sha256Sync,
  Transaction,
  TransactionInstruction,
} from './_sol'
import { TOKEN_2022_PROGRAM_PK } from './_orca'

export interface PrepareCreatorActionRequest {
  payer?: string
  creator?: string
  wallet?: string
  mint?: string
  scope?: 'auto' | 'lst' | 'wrap' | 'pair'
  action?: 'set_fee' | 'renounce'
  newFeeBps?: number
  newUnwrapFeeBps?: number
  newReferralBps?: number
  newCreatorHarvestBps?: number
  newBurnBps?: number
  newCrankTipBps?: number
  zeroCreatorHarvest?: boolean
}

const TORO_PROGRAM_PK = new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM)
const ZERO_PK_STR = '11111111111111111111111111111111'
const utf8 = (s: string) => new TextEncoder().encode(s)
const EVENT_AUTH_PK = PublicKey.findProgramAddressSync([utf8('__event_authority')], TORO_PROGRAM_PK)[0]
const DISC_LAUNCHED_LST = sha256Sync(utf8('account:LaunchedLst')).slice(0, 8)
const DISC_WRAP_VAULT = sha256Sync(utf8('account:WrapVault')).slice(0, 8)
const DISC_MANAGED_PAIR = sha256Sync(utf8('account:ManagedPair')).slice(0, 8)

function u16LE(v: number): Uint8Array {
  return Uint8Array.of(v & 0xff, (v >>> 8) & 0xff)
}

function borshOptionU16(v: number | undefined | null): Uint8Array {
  if (v === undefined || v === null || !Number.isFinite(v)) return Uint8Array.of(0)
  return concatBytes(Uint8Array.of(1), u16LE(Math.max(0, Math.min(65535, Math.round(v)))))
}

function borshOptionU8(v: number | undefined | null): Uint8Array {
  if (v === undefined || v === null || !Number.isFinite(v)) return Uint8Array.of(0)
  return Uint8Array.of(1, Math.max(0, Math.min(255, Math.round(v))))
}

function hasDisc(buf: Uint8Array | null, expected: Uint8Array): boolean {
  if (!buf || buf.length < 8) return false
  for (let i = 0; i < 8; i++) if (buf[i] !== expected[i]) return false
  return true
}

export async function handlePrepareCreatorAction(env: WorkerEnv, body: PrepareCreatorActionRequest) {
  const payerStr = String(body.payer || body.creator || body.wallet || '').trim()
  const mintStr = String(body.mint || '').trim()
  const action = body.action
  const scope = body.scope || 'auto'

  if (!payerStr) throw new Error('Connect creator wallet first')
  if (!mintStr) throw new Error('Missing asset mint')
  if (action !== 'set_fee' && action !== 'renounce') {
    throw new Error('action must be "set_fee" or "renounce"')
  }
  const fees = [body.newFeeBps, body.newUnwrapFeeBps, body.newReferralBps, body.newCreatorHarvestBps, body.newBurnBps, body.newCrankTipBps]
  // Null would be rounded to a 0% fee below. Left-out fees stay as they are.
  if (action === 'set_fee' && (fees.some((f) => f !== undefined && !Number.isFinite(f)) || (fees.every((f) => f === undefined) && !body.zeroCreatorHarvest)))
    throw new Error('newFeeBps is required to set a fee')

  const creatorPk = new PublicKey(payerStr)
  const mintPk = new PublicKey(mintStr)
  const [launchedLstPda] = PublicKey.findProgramAddressSync([utf8('launched-lst'), mintPk.toBytes()], TORO_PROGRAM_PK)
  const [managedPairPda] = PublicKey.findProgramAddressSync([utf8('managed-pair'), mintPk.toBytes()], TORO_PROGRAM_PK)

  const [bhRes, pdaBatch, wrapQuery] = await Promise.all([
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
    rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
      [launchedLstPda.toBase58(), managedPairPda.toBase58()],
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<Array<{ pubkey: string; account?: { data?: [string, string] } }>>(env, 'getProgramAccounts', [
      ADDR.TORO_PROTOCOL_PROGRAM,
      {
        encoding: 'base64',
        commitment: 'confirmed',
        filters: [{ memcmp: { offset: 72, bytes: mintStr } }],
      },
    ]).catch(() => []),
  ])

  const recentBlockhash = bhRes?.value?.blockhash || '11111111111111111111111111111111'
  const lstBuf = pdaBatch?.value?.[0]?.data?.[0] ? base64ToBytes(pdaBatch.value[0].data[0]) : null
  const mpBuf = pdaBatch?.value?.[1]?.data?.[0] ? base64ToBytes(pdaBatch.value[1].data[0]) : null
  let wrapPda: PublicKey | null = null
  let wrapBuf: Uint8Array | null = null
  for (const item of wrapQuery ?? []) {
    const b64 = item?.account?.data?.[0]
    if (!b64) continue
    const buf = base64ToBytes(b64)
    if (buf.length >= 1744 && hasDisc(buf, DISC_WRAP_VAULT)) {
      wrapPda = new PublicKey(item.pubkey)
      wrapBuf = buf
      break
    }
  }

  const lstCreator = hasDisc(lstBuf, DISC_LAUNCHED_LST) && lstBuf!.length >= 328
    ? new PublicKey(lstBuf!.subarray(296, 328)).toBase58()
    : null
  const wrapCreator = wrapBuf ? new PublicKey(wrapBuf.subarray(200, 232)).toBase58() : null
  const mpCreator = hasDisc(mpBuf, DISC_MANAGED_PAIR) && mpBuf!.length >= 1912
    ? new PublicKey(mpBuf!.subarray(1880, 1912)).toBase58()
    : null

  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
  ]

  let chosenScope: 'lst' | 'wrap' | 'pair' | null = null
  let disc = 0
  let label = ''

  // Resolve target scope strictly verifying live on-chain creator authority
  if ((scope === 'lst' || scope === 'auto') && lstCreator && lstCreator !== ZERO_PK_STR && lstCreator === payerStr) {
    chosenScope = 'lst'
    if (action === 'set_fee') {
      const requestedBps = Number(body.newFeeBps ?? NaN)
      if (!Number.isFinite(requestedBps)) throw new Error('newFeeBps is required to set a fee')
      const feeBps = Math.max(0, Math.min(500, Math.round(requestedBps)))
      disc = 6
      label = `Set LST Transfer Fee -> ${(feeBps / 100).toFixed(2)}% (disc 6)`
      ixs.push(
        new TransactionInstruction({
          programId: TORO_PROGRAM_PK,
          keys: [
            { pubkey: creatorPk, isSigner: true, isWritable: false },
            { pubkey: launchedLstPda, isSigner: false, isWritable: true },
            { pubkey: mintPk, isSigner: false, isWritable: true },
            { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
            { pubkey: EVENT_AUTH_PK, isSigner: false, isWritable: false },
            { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
          ],
          data: concatBytes(Uint8Array.of(6), u16LE(feeBps)),
        }),
      )
    } else {
      disc = 7
      label = 'Permanently Renounce LST Creator (disc 7)'
      ixs.push(
        new TransactionInstruction({
          programId: TORO_PROGRAM_PK,
          keys: [
            { pubkey: creatorPk, isSigner: true, isWritable: false },
            { pubkey: launchedLstPda, isSigner: false, isWritable: true },
            { pubkey: EVENT_AUTH_PK, isSigner: false, isWritable: false },
            { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
          ],
          data: Uint8Array.of(7, body.zeroCreatorHarvest !== false ? 1 : 0),
        }),
      )
    }
  } else if (
    (scope === 'wrap' || scope === 'auto') &&
    wrapPda &&
    wrapCreator &&
    wrapCreator !== ZERO_PK_STR &&
    wrapCreator === payerStr
  ) {
    chosenScope = 'wrap'
    if (action === 'set_fee') {
      disc = 17
      const tf = body.newFeeBps !== undefined ? Math.max(0, Math.min(500, Math.round(body.newFeeBps))) : 0xffff
      const uw = body.newUnwrapFeeBps !== undefined ? Math.max(0, Math.min(500, Math.round(body.newUnwrapFeeBps))) : 0xffff
      const rf = body.newReferralBps !== undefined ? Math.max(0, Math.min(100, Math.round(body.newReferralBps))) : 0xffff
      const ch = body.newCreatorHarvestBps !== undefined ? Math.max(0, Math.min(1000, Math.round(body.newCreatorHarvestBps))) : 0xffff
      label = 'Update WrapVault Bounded Fee Levers (disc 17)'
      ixs.push(
        new TransactionInstruction({
          programId: TORO_PROGRAM_PK,
          keys: [
            { pubkey: creatorPk, isSigner: true, isWritable: false },
            { pubkey: wrapPda, isSigner: false, isWritable: true },
            { pubkey: mintPk, isSigner: false, isWritable: true },
            { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
            { pubkey: EVENT_AUTH_PK, isSigner: false, isWritable: false },
            { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
          ],
          data: concatBytes(Uint8Array.of(17), u16LE(tf), u16LE(uw), u16LE(rf), u16LE(ch)),
        }),
      )
    } else {
      disc = 18
      label = 'Permanently Renounce WrapVault Creator (disc 18)'
      ixs.push(
        new TransactionInstruction({
          programId: TORO_PROGRAM_PK,
          keys: [
            { pubkey: creatorPk, isSigner: true, isWritable: false },
            { pubkey: wrapPda, isSigner: false, isWritable: true },
            { pubkey: EVENT_AUTH_PK, isSigner: false, isWritable: false },
            { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
          ],
          data: Uint8Array.of(18, body.zeroCreatorHarvest !== false ? 1 : 0),
        }),
      )
    }
  } else if ((scope === 'pair' || scope === 'auto') && mpCreator && mpCreator !== ZERO_PK_STR && mpCreator === payerStr) {
    chosenScope = 'pair'
    if (action === 'set_fee') {
      disc = 25
      label = 'Tune ManagedPair Bounded Levers (disc 25)'
      // CreatorTuneLeversArgs: 8 Option fields (NO event_cpi on disc 25!)
      const data = concatBytes(
        Uint8Array.of(25),
        borshOptionU16(body.newFeeBps),
        borshOptionU16(undefined),
        borshOptionU16(undefined),
        borshOptionU8(undefined),
        borshOptionU16(body.newBurnBps),
        borshOptionU8(undefined),
        borshOptionU16(body.newCreatorHarvestBps),
        borshOptionU16(body.newCrankTipBps),
      )
      ixs.push(
        new TransactionInstruction({
          programId: TORO_PROGRAM_PK,
          keys: [
            { pubkey: creatorPk, isSigner: true, isWritable: false },
            { pubkey: managedPairPda, isSigner: false, isWritable: true },
          ],
          data,
        }),
      )
    } else {
      disc = 26
      label = 'Permanently Renounce ManagedPair Creator (disc 26)'
      ixs.push(
        new TransactionInstruction({
          programId: TORO_PROGRAM_PK,
          keys: [
            { pubkey: creatorPk, isSigner: true, isWritable: false },
            { pubkey: managedPairPda, isSigner: false, isWritable: true },
            { pubkey: EVENT_AUTH_PK, isSigner: false, isWritable: false },
            { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
          ],
          data: Uint8Array.of(26),
        }),
      )
    }
  }

  if (!chosenScope) {
    throw new Error('Connected wallet is not the active (unrenounced) on-chain creator for this asset.')
  }

  const tx = new Transaction({ feePayer: creatorPk, recentBlockhash })
  tx.add(...ixs)
  const raw = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
  const unsignedTxBase64 = bytesToBase64(raw)

  const simRes = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
    env,
    'simulateTransaction',
    [unsignedTxBase64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
  ).catch(() => ({ value: { err: 'RPC simulation error', unitsConsumed: 0, logs: [] } }))

  return {
    ok: true,
    scope: chosenScope,
    action,
    disc,
    label,
    mint: mintStr,
    txVersion: 'legacy' as const,
    txBytes: raw.length,
    unsignedTxBase64,
    simulation: {
      ok: simRes?.value?.err === null,
      err: simRes?.value?.err ?? null,
      unitsConsumed: Number(simRes?.value?.unitsConsumed ?? 0),
      logs: (simRes?.value?.logs ?? []).slice(-10),
    },
    programId: ADDR.TORO_PROTOCOL_PROGRAM,
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as PrepareCreatorActionRequest
    const data = await handlePrepareCreatorAction(env, body)
    return jsonResponse(data, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-creator-action failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
