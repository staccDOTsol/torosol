import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  Signer,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js'
import { RPC_URL } from './config'

export function createConnection(): Connection {
  return new Connection(RPC_URL, {
    commitment: 'confirmed',
    wsEndpoint: 'wss://localhost:1', // HTTP polling only (avoids Helius WS disconnects)
    disableRetryOnRateLimit: false,
    confirmTransactionInitialTimeout: 60_000,
  })
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function log(msg: string) {
  const t = new Date().toISOString().replace('T', ' ').slice(0, 19)
  console.log(`[${t}] ${msg}`)
}

export const DEFAULT_HELIUS_REBATE_ADDRESS = '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth'

/**
 * Appends Helius backrun-only MEV rebate query param (`rebate-address`) strictly on
 * `mainnet.helius-rpc.com` endpoints when enabled (default ON, 0 cost, 0 added latency).
 * Returns null for non-Helius or proxy endpoints so callers use normal `sendRawTransaction`.
 */
export function buildHeliusRebateRpcUrl(
  endpoint: string,
  rebateAddress: string = process.env.HELIUS_REBATE_ADDRESS ?? DEFAULT_HELIUS_REBATE_ADDRESS,
  enabled: boolean = process.env.HELIUS_REBATE_ENABLED !== '0',
): string | null {
  if (!enabled) return null
  const trimmedAddr = rebateAddress.trim()
  if (!trimmedAddr) return null
  try {
    const parsed = new URL(endpoint)
    if (parsed.hostname.toLowerCase() !== 'mainnet.helius-rpc.com') return null
    parsed.searchParams.set('rebate-address', trimmedAddr)
    return parsed.toString()
  } catch {
    return null
  }
}

/**
 * Broadcasts a raw signed tx via Helius `sendTransaction` with `&rebate-address=...` when on
 * `mainnet.helius-rpc.com`, falling back seamlessly to `conn.sendRawTransaction` on non-Helius
 * endpoints or transport errors. Never sends reads to the rebate URL.
 */
export async function sendRawTransactionWithRebate(
  conn: Connection,
  rawTx: Buffer | Uint8Array,
  opts: { skipPreflight?: boolean; maxRetries?: number } = {},
): Promise<string> {
  const skipPreflight = opts.skipPreflight ?? true
  const rebateUrl = buildHeliusRebateRpcUrl(conn.rpcEndpoint)
  if (rebateUrl) {
    try {
      const sendCfg: Record<string, unknown> = { encoding: 'base64', skipPreflight }
      if (opts.maxRetries !== undefined) sendCfg.maxRetries = opts.maxRetries
      const resp = await fetch(rebateUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'sendTransaction',
          params: [Buffer.from(rawTx).toString('base64'), sendCfg],
        }),
      })
      if (resp.ok) {
        const body = (await resp.json()) as { result?: string; error?: { code?: number; message?: string } }
        if (typeof body.result === 'string' && body.result.length > 0) {
          return body.result
        }
        if (body.error) {
          throw new Error(`Helius rebate sendTransaction error ${body.error.code ?? ''}: ${body.error.message ?? JSON.stringify(body.error)}`)
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.includes('Helius rebate sendTransaction error')) throw e
      // Transport/HTTP hiccup on rebate URL: fall through to standard connection sendRawTransaction
    }
  }
  return conn.sendRawTransaction(rawTx, { skipPreflight, maxRetries: opts.maxRetries })
}

/**
 * Tightens static CU limit to `ceil(unitsConsumed * 1.15) + 3000` (never exceeding `requestedCu`)
 * so unused CU headroom does not waste priority fees or penalize block-packing priority.
 */
export function computeTightenedCuLimit(
  requestedCu: number | undefined,
  unitsConsumed: number | undefined,
): number | undefined {
  if (!requestedCu || requestedCu <= 0) return requestedCu
  if (!unitsConsumed || unitsConsumed <= 0) return requestedCu
  const tight = Math.max(5_000, Math.ceil(unitsConsumed * 1.15) + 3_000)
  return tight < requestedCu ? tight : requestedCu
}

export type PrioFeeTier = 'wave' | 'housekeeping' | 'exact'

/**
 * Applies sensible priority-fee caps by transaction urgency tier (zero extra RPC calls):
 * - wave (Muleta/arb/deadzone): capped at WAVE_PRIO_CAP_UL (default 1500 uL/CU -> fast 1.0s confirm)
 * - housekeeping (burn/rebalance/collect/fleet/recoup/fee-drop/dial/epoch): capped at HOUSEKEEPING_PRIO_CAP_UL (default 250 uL/CU)
 */
export function resolveEffectiveCuPriceMicroLamports(
  label: string,
  requestedMicroLamports: number | undefined,
  tier?: PrioFeeTier,
  env: { disable?: boolean; waveCapUl?: number; housekeepingCapUl?: number } = {},
): number {
  if (!requestedMicroLamports || requestedMicroLamports <= 0) return 0
  const disable = env.disable ?? process.env.DISABLE_PRIO_TIERS === '1'
  if (disable || tier === 'exact') return Math.floor(requestedMicroLamports)
  const waveCap = env.waveCapUl ?? Number(process.env.WAVE_PRIO_CAP_UL ?? '1500')
  const housekeepingCap = env.housekeepingCapUl ?? Number(process.env.HOUSEKEEPING_PRIO_CAP_UL ?? '250')
  const lc = label.toLowerCase()
  const isHousekeeping =
    tier === 'housekeeping' ||
    (tier !== 'wave' &&
      (lc.includes('bot-wakeup-ping') ||
        lc.startsWith('burn:') ||
        lc.startsWith('rebalance:') ||
        lc.startsWith('collect:') ||
        lc.startsWith('fleet:') ||
        lc.startsWith('dial:') ||
        lc.startsWith('epoch:') ||
        lc.startsWith('recover:') ||
        lc.startsWith('reposition:') ||
        lc.startsWith('proceeds-split') ||
        lc.includes('fee-drop') ||
        lc.includes('recoup') ||
        lc.includes('set-fee') ||
        lc.includes('setfee') ||
        lc.includes('harvest')))
  const cap = isHousekeeping ? housekeepingCap : waveCap
  return Math.max(0, Math.min(Math.floor(requestedMicroLamports), Math.floor(cap)))
}

export async function confirmByPolling(
  conn: Connection,
  sig: string,
  lastValidBlockHeight: number,
  timeoutMs = 90_000,
  rawTx?: Buffer,
): Promise<{ err: unknown }> {
  const start = Date.now()
  let polls = 0
  let lastRebroadcast = start
  while (Date.now() - start < timeoutMs) {
    polls += 1
    try {
      const res = await conn.getSignatureStatuses([sig], { searchTransactionHistory: false })
      const status = res.value[0]
      if (status) {
        if (status.err) return { err: status.err }
        if (
          status.confirmationStatus === 'confirmed' ||
          status.confirmationStatus === 'finalized'
        ) {
          return { err: null }
        }
      }
      // Only check blockhash expiry every 4th poll (~3s) to save 75% RPC calls
      if (polls % 4 === 0) {
        const bh = await conn.getBlockHeight('confirmed')
        if (bh > lastValidBlockHeight) return { err: 'blockhash expired before confirmation' }
      }
      // Rebroadcast every 5s if still unconfirmed (recovers cleanly from skipped leaders)
      if (rawTx && Date.now() - lastRebroadcast >= 5000) {
        lastRebroadcast = Date.now()
        sendRawTransactionWithRebate(conn, rawTx, { skipPreflight: true, maxRetries: 0 }).catch(() => {})
      }
    } catch {
      /* transient RPC error */
    }
    await sleep(750)
  }
  return { err: 'confirmation timeout' }
}

export interface SendTxOpts {
  cuLimit?: number
  cuPriceMicroLamports?: number
  prioTier?: PrioFeeTier
  preserveStaticCu?: boolean
  dryRun?: boolean
  label: string
}

function buildSignedLegacyTx(
  ixs: TransactionInstruction[],
  feePayer: Keypair,
  allSigners: Signer[],
  blockhash: string,
  cuLimit?: number,
  cuPriceMicroLamports?: number,
): Transaction {
  const tx = new Transaction()
  if (cuLimit && cuLimit > 0) {
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }))
  }
  if (cuPriceMicroLamports && cuPriceMicroLamports > 0) {
    tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPriceMicroLamports }))
  }
  for (const ix of ixs) tx.add(ix)
  tx.feePayer = feePayer.publicKey
  tx.recentBlockhash = blockhash
  tx.sign(...allSigners)
  return tx
}

/**
 * Build, simulate (with sigVerify=true!), tighten CU from sim consumption, and optionally broadcast+confirm a legacy Transaction.
 */
export async function simulateOrSendTx(
  conn: Connection,
  ixs: TransactionInstruction[],
  feePayer: Keypair,
  extraSigners: Signer[] = [],
  opts: SendTxOpts,
): Promise<{ sig: string | null; unitsConsumed?: number; logs?: string[] }> {
  const effectiveCuPrice = resolveEffectiveCuPriceMicroLamports(
    opts.label,
    opts.cuPriceMicroLamports,
    opts.prioTier,
  )
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')

  const allSigners: Signer[] = [feePayer]
  const seen = new Set([feePayer.publicKey.toBase58()])
  for (const s of extraSigners) {
    if (!seen.has(s.publicKey.toBase58())) {
      seen.add(s.publicKey.toBase58())
      allSigners.push(s)
    }
  }
  let tx = buildSignedLegacyTx(ixs, feePayer, allSigners, blockhash, opts.cuLimit, effectiveCuPrice)

  // Always simulate with sigVerify=true via VersionedTransaction wrapper (web3.js v1.99 supports SimulateTransactionConfig on VersionedTransaction)
  const vtx = VersionedTransaction.deserialize(tx.serialize())
  const sim = await conn.simulateTransaction(vtx, {
    sigVerify: true,
    commitment: 'confirmed',
  })

  if (sim.value.err) {
    log(`SIM FAILED [${opts.label}]: ${JSON.stringify(sim.value.err)}`)
    for (const l of sim.value.logs ?? []) log(`  | ${l}`)
    throw new Error(`Simulation failed for ${opts.label}: ${JSON.stringify(sim.value.err)}`)
  }

  const unitsConsumed = sim.value.unitsConsumed ?? undefined
  const tightenedCu = opts.preserveStaticCu
    ? opts.cuLimit
    : computeTightenedCuLimit(opts.cuLimit, unitsConsumed)
  const cuTag =
    tightenedCu && opts.cuLimit && tightenedCu < opts.cuLimit
      ? `${unitsConsumed ?? '?'} (tight=${tightenedCu}/${opts.cuLimit})`
      : `${unitsConsumed ?? '?'}`
  log(
    `SIM OK [${opts.label}] cu=${cuTag} prio=${effectiveCuPrice}uL (${opts.dryRun ? 'DRY-RUN' : 'BROADCASTING'})`,
  )
  if (opts.dryRun) {
    return {
      sig: null,
      unitsConsumed,
      logs: sim.value.logs ?? undefined,
    }
  }

  if (tightenedCu && opts.cuLimit && tightenedCu < opts.cuLimit) {
    tx = buildSignedLegacyTx(ixs, feePayer, allSigners, blockhash, tightenedCu, effectiveCuPrice)
  }

  const rawTx = tx.serialize()
  const sig = await sendRawTransactionWithRebate(conn, rawTx, { skipPreflight: true })
  log(`SENT [${opts.label}] ${sig}`)
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawTx)
  if (conf.err) {
    throw new Error(`TX FAILED [${opts.label}] ${sig}: ${JSON.stringify(conf.err)}`)
  }
  log(`CONFIRMED [${opts.label}] ${sig}`)
  return { sig, unitsConsumed }
}

export function parseTokenBalanceAndWithheld(
  data: Buffer | null | undefined,
): { exists: boolean; amount: bigint; withheld: bigint; spendable: bigint } {
  if (!data || data.length < 72) return { exists: false, amount: 0n, withheld: 0n, spendable: 0n }
  const amount = data.readBigUInt64LE(64)
  let withheld = 0n
  if (data.length > 165 && data[165] === 2) {
    let off = 166
    while (off + 4 <= data.length) {
      const type = data.readUInt16LE(off)
      const len = data.readUInt16LE(off + 2)
      if (type === 0) break
      if (type === 2) {
        withheld = data.readBigUInt64LE(off + 4)
        break
      }
      off += 4 + len
    }
  }
  return { exists: true, amount, withheld, spendable: amount - withheld }
}

export async function getTokenBalanceAndWithheld(
  conn: Connection,
  ata: PublicKey,
): Promise<{ exists: boolean; amount: bigint; withheld: bigint; spendable: bigint }> {
  const acc = await conn.getAccountInfo(ata, 'confirmed')
  return parseTokenBalanceAndWithheld(acc?.data)
}
