import { jsonResponse, rpcCall, type WorkerEnv } from './_shared'
import { classifyTransaction } from './state'

export async function handleGetTx(env: WorkerEnv, sig: string) {
  const params = [
    sig,
    { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' },
  ]
  let tx = await rpcCall(env, 'getTransaction', params)
  if (!tx) {
    await new Promise((res) => setTimeout(res, 300))
    tx = await rpcCall(env, 'getTransaction', params)
  }
  if (!tx) return null
  return classifyTransaction(sig, tx)
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  const url = new URL(request.url)
  const sig = (url.searchParams.get('sig') || '').trim()
  if (!sig || sig.length < 32) return jsonResponse({ error: 'Invalid signature' }, 400)
  try {
    const parsed = await handleGetTx(env, sig)
    if (!parsed) return jsonResponse({ error: 'Transaction not indexed yet', pending: true }, 404)
    return jsonResponse(parsed, 200, { 'Cache-Control': 'public, max-age=300' })
  } catch (e: any) {
    return jsonResponse(
      { error: e?.message || 'Transaction not indexed yet', pending: true },
      404,
    )
  }
}
