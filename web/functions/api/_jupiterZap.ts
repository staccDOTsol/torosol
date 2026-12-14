// Live Jupiter Swap v1 (`lite-api.jup.ag/swap/v1`) Quote + Unsigned Swap Tx Helper
// Used by `prepare-wrap-trade.ts` for default `SOL IN` / partial-balance top-up / default `SOL OUT`
// across arbitrary SPL & Token-2022 wrapped coins (USDC, jitoSOL, BONK, memes, etc.).
// Non-custodial: returns unsigned Solana VersionedTransaction base64 for the user wallet to sign.
// ZERO KV writes!

import { ADDR, base64ToBytes } from './_shared'
import { PublicKey, TransactionInstruction } from './_sol'

export interface JupiterQuoteResponse {
  inputMint: string
  inAmount: string
  outputMint: string
  outAmount: string
  otherAmountThreshold: string
  swapMode: 'ExactIn' | 'ExactOut'
  slippageBps: number
  priceImpactPct?: string
  routePlan?: Array<{
    swapInfo?: {
      ammKey?: string
      label?: string
      inputMint?: string
      outputMint?: string
      inAmount?: string
      outAmount?: string
    }
    percent?: number
  }>
}

const JUP_ENDPOINTS = ['https://lite-api.jup.ag/swap/v1', 'https://quote-api.jup.ag/v6'] as const

export async function fetchJupiterQuote(args: {
  inputMint: string
  outputMint: string
  amountAtoms: bigint
  slippageBps?: number
  swapMode?: 'ExactIn' | 'ExactOut'
  maxAccounts?: number
}): Promise<{ ok: true; quote: JupiterQuoteResponse; baseUrl: string } | { ok: false; error: string }> {
  if (args.amountAtoms <= 0n) {
    return { ok: false, error: 'Swap amount must be positive' }
  }
  const slippage = Math.max(20, Math.min(2500, Math.round(args.slippageBps ?? 150)))
  const swapMode = args.swapMode ?? 'ExactIn'
  let lastErr = 'Jupiter quote unavailable'

  for (const baseUrl of JUP_ENDPOINTS) {
    try {
      const qs = new URLSearchParams({
        inputMint: args.inputMint,
        outputMint: args.outputMint,
        amount: args.amountAtoms.toString(),
        slippageBps: String(slippage),
        swapMode,
      })
      if (args.maxAccounts && args.maxAccounts > 0) {
        qs.set('maxAccounts', String(Math.round(args.maxAccounts)))
      }
      const res = await fetch(`${baseUrl}/quote?${qs.toString()}`, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'torosol-zap/1 (stacc-fleet)',
        },
        signal: AbortSignal.timeout(5_500),
      })
      if (!res.ok) {
        const txt = await res.text().catch(() => '')
        lastErr = `Jupiter quote HTTP ${res.status}: ${txt.slice(0, 120)}`
        continue
      }
      const json = (await res.json()) as JupiterQuoteResponse
      if (!json || !json.outAmount || !json.inAmount) {
        lastErr = 'Empty Jupiter quote response'
        continue
      }
      return { ok: true, quote: json, baseUrl }
    } catch (e) {
      lastErr = e instanceof Error ? e.message : 'Jupiter quote fetch error'
    }
  }
  return { ok: false, error: lastErr }
}

export async function fetchJupiterSwapTransaction(args: {
  quote: JupiterQuoteResponse
  userPublicKey: string
  baseUrl?: string
  wrapAndUnwrapSol?: boolean
}): Promise<{ ok: true; swapTransaction: string; lastValidBlockHeight?: number } | { ok: false; error: string }> {
  const urls = args.baseUrl
    ? [args.baseUrl, ...JUP_ENDPOINTS.filter((u) => u !== args.baseUrl)]
    : [...JUP_ENDPOINTS]
  let lastErr = 'Jupiter swap builder unavailable'

  for (const baseUrl of urls) {
    try {
      const res = await fetch(`${baseUrl}/swap`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'torosol-zap/1 (stacc-fleet)',
        },
        body: JSON.stringify({
          quoteResponse: args.quote,
          userPublicKey: args.userPublicKey,
          wrapAndUnwrapSol: args.wrapAndUnwrapSol !== false,
          dynamicComputeUnitLimit: true,
          prioritizationFeeLamports: 'auto',
        }),
        signal: AbortSignal.timeout(6_500),
      })
      if (!res.ok) {
        const txt = await res.text().catch(() => '')
        lastErr = `Jupiter swap HTTP ${res.status}: ${txt.slice(0, 120)}`
        continue
      }
      const json = (await res.json()) as { swapTransaction?: string; lastValidBlockHeight?: number }
      if (!json?.swapTransaction) {
        lastErr = 'Missing swapTransaction in Jupiter response'
        continue
      }
      return {
        ok: true,
        swapTransaction: json.swapTransaction,
        lastValidBlockHeight: json.lastValidBlockHeight,
      }
    } catch (e) {
      lastErr = e instanceof Error ? e.message : 'Jupiter swap fetch error'
    }
  }
  return { ok: false, error: lastErr }
}

export interface JupiterRawInstructionJson {
  programId: string
  accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>
  data: string
}

function jupRawToInstruction(raw: JupiterRawInstructionJson): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(raw.programId),
    keys: (raw.accounts ?? []).map((a) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: Boolean(a.isSigner),
      isWritable: Boolean(a.isWritable),
    })),
    data: base64ToBytes(raw.data),
  })
}

export async function fetchJupiterSwapInstructions(args: {
  quote: JupiterQuoteResponse
  userPublicKey: string
  baseUrl?: string
  wrapAndUnwrapSol?: boolean
  useSharedAccounts?: boolean
}): Promise<
  | {
      ok: true
      setupInstructions: TransactionInstruction[]
      swapInstruction: TransactionInstruction
      cleanupInstruction: TransactionInstruction | null
      addressLookupTableAddresses: string[]
    }
  | { ok: false; error: string }
> {
  const urls = args.baseUrl
    ? [args.baseUrl, ...JUP_ENDPOINTS.filter((u) => u !== args.baseUrl)]
    : [...JUP_ENDPOINTS]
  let lastErr = 'Jupiter swap-instructions unavailable'

  for (const baseUrl of urls) {
    try {
      const res = await fetch(`${baseUrl}/swap-instructions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'torosol-zap/1 (stacc-fleet)',
        },
        body: JSON.stringify({
          quoteResponse: args.quote,
          userPublicKey: args.userPublicKey,
          wrapAndUnwrapSol: args.wrapAndUnwrapSol !== false,
          useSharedAccounts: args.useSharedAccounts !== false,
          dynamicComputeUnitLimit: true,
        }),
        signal: AbortSignal.timeout(6_500),
      })
      if (!res.ok) {
        const txt = await res.text().catch(() => '')
        lastErr = `Jupiter swap-instructions HTTP ${res.status}: ${txt.slice(0, 120)}`
        continue
      }
      const json = (await res.json()) as {
        setupInstructions?: JupiterRawInstructionJson[]
        swapInstruction?: JupiterRawInstructionJson
        cleanupInstruction?: JupiterRawInstructionJson | null
        addressLookupTableAddresses?: string[]
      }
      if (!json?.swapInstruction?.programId || !json.swapInstruction.data) {
        lastErr = 'Missing swapInstruction in Jupiter response'
        continue
      }
      return {
        ok: true,
        setupInstructions: Array.isArray(json.setupInstructions)
          ? json.setupInstructions.map(jupRawToInstruction)
          : [],
        swapInstruction: jupRawToInstruction(json.swapInstruction),
        cleanupInstruction: json.cleanupInstruction ? jupRawToInstruction(json.cleanupInstruction) : null,
        addressLookupTableAddresses: Array.isArray(json.addressLookupTableAddresses)
          ? json.addressLookupTableAddresses
          : [],
      }
    } catch (e) {
      lastErr = e instanceof Error ? e.message : 'Jupiter swap-instructions error'
    }
  }
  return { ok: false, error: lastErr }
}

export function summarizeJupiterRoute(quote: JupiterQuoteResponse): string {
  const labels = (quote.routePlan ?? [])
    .map((r) => r.swapInfo?.label)
    .filter((s): s is string => Boolean(s))
  const uniq = Array.from(new Set(labels))
  return uniq.length > 0 ? `Jupiter (${uniq.slice(0, 2).join(' + ')})` : 'Jupiter'
}

export function isSolLikeMint(mint: string): boolean {
  return mint === ADDR.WSOL_MINT
}
