// Allowlisted Solana Mainnet JSON-RPC 2.0 hedged race proxy for https://torosol.fun
// Races healthy mainnet RPCs with 120s per-isolate 401/403/429/5xx circuit-breaker and ZERO KV writes.

import { jsonResponse, proxyRpcRaw, type WorkerEnv } from './_shared'

const ALLOWED_RPC_METHODS = new Set([
  'getAccountInfo',
  'getMultipleAccounts',
  'getBalance',
  'getTokenAccountBalance',
  'getTokenAccountsByOwner',
  'getTokenSupply',
  'getLatestBlockhash',
  'isBlockhashValid',
  'getSlot',
  'getBlockHeight',
  'getEpochInfo',
  'getMinimumBalanceForRentExemption',
  'getFeeForMessage',
  'getRecentPrioritizationFees',
  'simulateTransaction',
  'sendTransaction',
  'getSignatureStatuses',
  'getTransaction',
  'getSignaturesForAddress',
  'getProgramAccounts',
  'getVersion',
  'getHealth',
])

const RPC_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Solana-Client',
  'Cache-Control': 'no-store',
}

function validateRpcPayload(body: unknown): string | null {
  const items = Array.isArray(body) ? body : [body]
  if (items.length === 0 || items.length > 16) return 'Batch size must be between 1 and 16'
  for (const item of items) {
    if (!item || typeof item !== 'object') return 'Invalid JSON-RPC request object'
    const method = (item as Record<string, unknown>).method
    if (typeof method !== 'string' || !ALLOWED_RPC_METHODS.has(method)) {
      return `RPC method not allowed: ${String(method ?? '')}`
    }
  }
  return null
}

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: RPC_CORS_HEADERS })

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  let rawText = ''
  let parsed: unknown
  try {
    rawText = await request.text()
    if (rawText.length > 256_000) {
      return jsonResponse({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload too large' } }, 413)
    }
    parsed = JSON.parse(rawText)
  } catch {
    return jsonResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }, 400)
  }

  const errMsg = validateRpcPayload(parsed)
  if (errMsg) {
    return jsonResponse({ jsonrpc: '2.0', id: null, error: { code: -32601, message: errMsg } }, 403)
  }

  try {
    const out = await proxyRpcRaw(env, rawText, parsed)
    return new Response(out.text, {
      status: out.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-RPC-Endpoint': out.endpoint,
        'X-RPC-RTT-Ms': String(out.rttMs),
        ...RPC_CORS_HEADERS,
      },
    })
  } catch (e: any) {
    const msg = e?.message || 'All mainnet RPC endpoints failed'
    return jsonResponse({ jsonrpc: '2.0', id: null, error: { code: -32000, message: msg } }, 502)
  }
}
