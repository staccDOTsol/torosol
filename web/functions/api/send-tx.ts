import { jsonResponse, rpcCall, type WorkerEnv } from './_shared'

export async function handleSendTx(env: WorkerEnv, body: { signedTxBase64?: string }) {
  const signedTxBase64 = String(body.signedTxBase64 || '').trim()
  if (!signedTxBase64) throw new Error('Missing signedTxBase64')
  const signature = await rpcCall<string>(env, 'sendTransaction', [
    signedTxBase64,
    { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 },
  ])
  return { signature }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as { signedTxBase64?: string }
    const result = await handleSendTx(env, body)
    return jsonResponse(result, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'Transaction broadcast failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
