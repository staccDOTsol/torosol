import { jsonResponse, rpcCall, type WorkerEnv } from './_shared'

export async function handleSendTx(
  env: WorkerEnv,
  body: { signedTxBase64?: string; waitForConfirmed?: boolean },
) {
  const signedTxBase64 = String(body.signedTxBase64 || '').trim()
  if (!signedTxBase64) throw new Error('Missing signedTxBase64')
  const signature = await rpcCall<string>(env, 'sendTransaction', [
    signedTxBase64,
    { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 },
  ])
  if (body.waitForConfirmed && signature) {
    const deadline = Date.now() + 12_000
    while (Date.now() < deadline) {
      try {
        const st = await rpcCall<{
          value?: Array<{ confirmationStatus?: string | null; err?: unknown } | null>
        }>(env, 'getSignatureStatuses', [[signature], { searchTransactionHistory: false }])
        const s0 = st?.value?.[0]
        if (s0?.err) {
          throw new Error(`Transaction failed on-chain: ${JSON.stringify(s0.err)}`)
        }
        if (s0?.confirmationStatus === 'confirmed' || s0?.confirmationStatus === 'finalized') {
          break
        }
      } catch (e: any) {
        if (String(e?.message || '').startsWith('Transaction failed on-chain')) throw e
      }
      await new Promise((r) => setTimeout(r, 650))
    }
  }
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
