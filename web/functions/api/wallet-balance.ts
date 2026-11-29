import { PublicKey } from '@solana/web3.js'
import { ADDR, base64ToBytes, deriveAta, jsonResponse, readU64LE, rpcCall, type WorkerEnv } from './_shared'

export async function handleWalletBalance(env: WorkerEnv, ownerStr: string) {
  const owner = new PublicKey(ownerStr)
  const mintPk = new PublicKey(ADDR.TORO_MINT)
  const token22Pk = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
  const userAta = deriveAta(owner, mintPk, token22Pk)

  const [solRes, ataAcc] = await Promise.all([
    rpcCall<{ value: number }>(env, 'getBalance', [ownerStr, { commitment: 'confirmed' }]),
    rpcCall<{ value: { data: [string, string] } | null }>(env, 'getAccountInfo', [
      userAta.toBase58(),
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
  ])

  let toroBalance = 0
  if (ataAcc?.value?.data?.[0]) {
    const bytes = base64ToBytes(ataAcc.value.data[0])
    if (bytes.length >= 72) {
      toroBalance = Number(readU64LE(bytes, 64)) / 1e9
    }
  }

  return {
    owner: ownerStr,
    userAta: userAta.toBase58(),
    solBalance: Number(solRes?.value ?? 0) / 1e9,
    toroBalance,
  }
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  const url = new URL(request.url)
  const owner = (url.searchParams.get('owner') || '').trim()
  if (!owner) return jsonResponse({ error: 'Missing owner query param' }, 400)
  try {
    const data = await handleWalletBalance(env, owner)
    return jsonResponse(data, 200, { 'Cache-Control': 'no-store' })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'Failed to read wallet balances' }, 400)
  }
}
