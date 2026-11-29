import { jsonResponse, rpcCall, type WorkerEnv } from './_shared'
import { classifyTransaction } from './state'

export async function handleGetTx(env: WorkerEnv, sig: string) {
  const tx = await rpcCall(env, 'getTransaction', [
    sig,
    { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' },
  ])
  if (!tx) return null
  return classifyTransaction(sig, tx)
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  const url = new URL(request.url)
  const sig = (url.searchParams.get('sig') || '').trim()
  if (!sig || sig.length < 32) return jsonResponse({ error: 'Invalid signature' }, 400)
  try {
    const parsed = await handleGetTx(env, sig)
    if (!parsed) return jsonResponse({ error: 'Transaction not confirmed yet' }, 404)
    return jsonResponse(parsed, 200, { 'Cache-Control': 'public, max-age=300' })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'Failed to fetch transaction' }, 502)
  }
}
