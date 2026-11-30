#!/usr/bin/env bun
/**
 * 36_proceeds_split_flush.ts — Batched (>= $1.10 USD) 1% SOL Proceeds Split Flusher & Catch-Up CLI (v2.0.0).
 *
 * Routes 1% (100 bps) SOL proceeds to Stacc's designated Swig recipient vault:
 *   Fy61NWqRs2NgMH1vPu6tY518PbBKh6JbN9ydav1QPFay
 *
 * Modes:
 *   --flush-pending     Aggregates `pendingLamports` across ALL `state/proceeds_split_*.json` files
 *                       and broadcasts ONE clean >= $1.10 USD transfer (respects dynamic SOL/USD
 *                       threshold unless `--force` is explicitly passed; race-safe delta-subtraction!).
 *   --retro-sol <SOL>   Idempotently sends 1% of realized cumulative SOL proceeds (recorded in
 *                       `state/proceeds_split_retro.json` so re-runs are a safe no-op).
 *   --status            Prints live SOL/USD threshold, aggregated totals, per-source pending, and
 *                       live on-chain balances (read-only).
 *
 * Guardrails:
 * - Dry-run by default! Live broadcast requires `--execute` AND NOT `--dry-run` AND DRY_RUN != 1/true.
 * - Always simulates with `sigVerify: true, replaceRecentBlockhash: false` and checks exact recipient
 *   post-balance delta BEFORE broadcasting.
 * - Enforces 331n post-tx native SOL strictly >= 0.25 SOL (configurable via `--floor-sol`, min 0.25).
 * - ZERO dust micro-transfers: refuses to send < $1.10 USD (clamped 0.012–0.025 SOL) unless `--force`.
 * - ZERO state-file or lockfile writes in dry-run mode.
 *
 * Usage:
 *   bun run src/36_proceeds_split_flush.ts --status                              (read-only)
 *   bun run src/36_proceeds_split_flush.ts --flush-pending                       (DRY-RUN sim)
 *   bun run src/36_proceeds_split_flush.ts --flush-pending --execute             (LIVE if >= $1.10)
 *   bun run src/36_proceeds_split_flush.ts --flush-pending --force --execute     (LIVE force below min)
 *   bun run src/36_proceeds_split_flush.ts --retro-sol 7.444185                  (DRY-RUN sim)
 *   bun run src/36_proceeds_split_flush.ts --retro-sol 7.444185 --execute        (LIVE broadcast)
 */
import {
  ComputeBudgetProgram,
  LAMPORTS_PER_SOL,
  SystemProgram,
  Transaction,
  VersionedTransaction,
} from '@solana/web3.js'
import { loadManagerKeypair } from './config'
import { confirmByPolling, createConnection, log } from './tx'
import {
  computeProceedsSplitLamports,
  flushCombinedProceedsSplits,
  isProceedsSplitIdempotencyKeyPaid,
  PROCEEDS_SPLIT_BPS,
  PROCEEDS_SPLIT_HARD_MIN_POST_TX_SOL,
  PROCEEDS_SPLIT_MIN_USD,
  PROCEEDS_SPLIT_RECIPIENT,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  PROCEEDS_SPLIT_VERSION,
  readAllProceedsSplitTotals,
  recordAtomicProceedsSplit,
  resolveProceedsSplitSolUsdPrice,
} from './lib_proceeds_split'

const DEFAULT_CU_LIMIT = 15_000
const DEFAULT_PRIO_FEE = Number(process.env.PROCEEDS_SPLIT_PRIO_FEE ?? '4000')
const TX_FEE_BUFFER_LAMPORTS = 50_000n

function parseArgValue(flag: string): string | null {
  const idx = process.argv.indexOf(flag)
  if (idx < 0 || idx + 1 >= process.argv.length) return null
  return process.argv[idx + 1] ?? null
}

async function simulateAndMaybeSendRetroTransfer(args: {
  conn: ReturnType<typeof createConnection>
  manager: ReturnType<typeof loadManagerKeypair>
  sendLamports: bigint
  floorSol: number
  dryRun: boolean
  label: string
}): Promise<{
  simOk: boolean
  broadcast: boolean
  sig: string | null
  cu: number
  txBytes: number
  payerBeforeLam: bigint
  payerAfterLam: bigint
  recipientBeforeLam: bigint
  recipientAfterLam: bigint
  recipientDeltaLam: bigint
}> {
  const { conn, manager, sendLamports, floorSol, dryRun, label } = args
  const [payerBeforeNum, recipBeforeNum, bh] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getBalance(PROCEEDS_SPLIT_RECIPIENT, 'confirmed'),
    conn.getLatestBlockhash('confirmed'),
  ])
  const payerBeforeLam = BigInt(payerBeforeNum)
  const recipientBeforeLam = BigInt(recipBeforeNum)
  const floorLam = BigInt(Math.ceil(Math.max(PROCEEDS_SPLIT_HARD_MIN_POST_TX_SOL, floorSol) * LAMPORTS_PER_SOL))

  if (sendLamports <= 0n) {
    throw new Error(`Invalid transfer amount: ${sendLamports.toString()} lamports`)
  }
  if (payerBeforeLam < floorLam + sendLamports + TX_FEE_BUFFER_LAMPORTS) {
    throw new Error(
      `Insufficient 331n headroom: balance=${(Number(payerBeforeLam) / 1e9).toFixed(6)} SOL < ` +
        `floor(${(Number(floorLam) / 1e9).toFixed(3)}) + send(${(Number(sendLamports) / 1e9).toFixed(6)}) + feeBuffer`,
    )
  }

  const tx = new Transaction()
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: DEFAULT_CU_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: DEFAULT_PRIO_FEE }),
    SystemProgram.transfer({
      fromPubkey: manager.publicKey,
      toPubkey: PROCEEDS_SPLIT_RECIPIENT,
      lamports: sendLamports,
    }),
  )
  tx.feePayer = manager.publicKey
  tx.recentBlockhash = bh.blockhash
  tx.sign(manager)

  const rawTx = tx.serialize()
  if (rawTx.length > 1232) {
    throw new Error(`Wire tx size ${rawTx.length}B exceeds legacy limit 1232B`)
  }

  const vtx = VersionedTransaction.deserialize(rawTx)
  const sim = await conn.simulateTransaction(vtx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    accounts: {
      encoding: 'base64',
      addresses: [manager.publicKey.toBase58(), PROCEEDS_SPLIT_RECIPIENT_STR],
    },
  })

  const cu = sim.value.unitsConsumed ?? 0
  if (sim.value.err) {
    throw new Error(`Simulation failed (${label}): ${JSON.stringify(sim.value.err)}`)
  }
  const accs = sim.value.accounts ?? []
  if (accs.length < 2 || !accs[0] || !accs[1]) {
    throw new Error(`Simulation returned incomplete post-tx account states (${label})`)
  }

  const payerAfterLam = BigInt(accs[0].lamports)
  const recipientAfterLam = BigInt(accs[1].lamports)
  const recipientDeltaLam = recipientAfterLam - recipientBeforeLam

  if (recipientDeltaLam !== sendLamports) {
    throw new Error(
      `Invariant mismatch (${label}): recipientDelta=${recipientDeltaLam.toString()} != expected=${sendLamports.toString()}`,
    )
  }
  if (payerAfterLam < floorLam) {
    throw new Error(
      `Post-tx floor guard failed (${label}): payerAfter=${(Number(payerAfterLam) / 1e9).toFixed(6)} SOL < ${(Number(floorLam) / 1e9).toFixed(3)} SOL`,
    )
  }

  log(
    `[proceeds-split] SIM OK (${dryRun ? 'DRY-RUN' : 'BROADCASTING'}, sigVerify=true) [${label}] ` +
      `send=${(Number(sendLamports) / 1e9).toFixed(6)} SOL (${sendLamports.toString()} lam) -> ${PROCEEDS_SPLIT_RECIPIENT_STR} | ` +
      `331n: ${(Number(payerBeforeLam) / 1e9).toFixed(6)} -> ${(Number(payerAfterLam) / 1e9).toFixed(6)} SOL | ` +
      `recip: ${(Number(recipientBeforeLam) / 1e9).toFixed(6)} -> ${(Number(recipientAfterLam) / 1e9).toFixed(6)} SOL ` +
      `(+${recipientDeltaLam.toString()} lam) | cu=${cu} bytes=${rawTx.length}`,
  )

  if (dryRun) {
    return {
      simOk: true,
      broadcast: false,
      sig: null,
      cu,
      txBytes: rawTx.length,
      payerBeforeLam,
      payerAfterLam,
      recipientBeforeLam,
      recipientAfterLam,
      recipientDeltaLam,
    }
  }

  const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true })
  log(`[proceeds-split] SENT [${label}] ${sig}`)
  const conf = await confirmByPolling(conn, sig, bh.lastValidBlockHeight, 90_000, rawTx)
  if (conf.err) {
    throw new Error(`Tx failed on-chain (${sig}): ${JSON.stringify(conf.err)}`)
  }
  const [postPayerNum, postRecipNum] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getBalance(PROCEEDS_SPLIT_RECIPIENT, 'confirmed'),
  ])
  const obsPayerAfter = BigInt(postPayerNum)
  const obsRecipAfter = BigInt(postRecipNum)
  log(
    `[proceeds-split] CONFIRMED [${label}] ${sig} | ` +
      `331n=${(Number(obsPayerAfter) / 1e9).toFixed(6)} SOL | ` +
      `recip=${(Number(obsRecipAfter) / 1e9).toFixed(6)} SOL (+${(Number(obsRecipAfter - recipientBeforeLam) / 1e9).toFixed(6)} SOL)`,
  )
  return {
    simOk: true,
    broadcast: true,
    sig,
    cu,
    txBytes: rawTx.length,
    payerBeforeLam,
    payerAfterLam: obsPayerAfter,
    recipientBeforeLam,
    recipientAfterLam: obsRecipAfter,
    recipientDeltaLam: obsRecipAfter - recipientBeforeLam,
  }
}

async function main() {
  const hasExecute = process.argv.includes('--execute')
  const hasDryRunFlag = process.argv.includes('--dry-run')
  const hasForce = process.argv.includes('--force')
  const envForcesDry = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true'
  const dryRun = !hasExecute || hasDryRunFlag || envForcesDry

  const retroSolArg = parseArgValue('--retro-sol')
  const flushPending = process.argv.includes('--flush-pending')
  const statusOnly = process.argv.includes('--status') || (!retroSolArg && !flushPending)
  const floorArg = parseArgValue('--floor-sol')
  const floorSol =
    floorArg && Number.isFinite(Number(floorArg))
      ? Math.max(PROCEEDS_SPLIT_HARD_MIN_POST_TX_SOL, Number(floorArg))
      : PROCEEDS_SPLIT_HARD_MIN_POST_TX_SOL
  const minUsdArg = parseArgValue('--min-usd')
  const minSendUsd =
    minUsdArg && Number.isFinite(Number(minUsdArg)) && Number(minUsdArg) >= 1.0
      ? Number(minUsdArg)
      : PROCEEDS_SPLIT_MIN_USD

  const conn = createConnection()
  const manager = loadManagerKeypair()

  if (statusOnly) {
    const [bal331, balRecip, price] = await Promise.all([
      conn.getBalance(manager.publicKey, 'confirmed'),
      conn.getBalance(PROCEEDS_SPLIT_RECIPIENT, 'confirmed'),
      resolveProceedsSplitSolUsdPrice({ conn, minUsd: minSendUsd }),
    ])
    const agg = readAllProceedsSplitTotals()
    const pendingUsd = Number((agg.pendingSol * price.solUsd).toFixed(4))
    const minSendSol = Number((Number(price.minSendLamports) / LAMPORTS_PER_SOL).toFixed(6))
    console.log(
      JSON.stringify(
        {
          version: PROCEEDS_SPLIT_VERSION,
          mode: 'status',
          recipient: PROCEEDS_SPLIT_RECIPIENT_STR,
          bps: PROCEEDS_SPLIT_BPS,
          threshold: {
            minSendUsd,
            solUsd: Number(price.solUsd.toFixed(4)),
            priceSource: price.source,
            minSendLamports: price.minSendLamports.toString(),
            minSendSol,
            combinedPendingSol: agg.pendingSol,
            combinedPendingUsd: pendingUsd,
            readyToFlush: agg.pendingLamports >= price.minSendLamports,
          },
          payer331Sol: Number((bal331 / LAMPORTS_PER_SOL).toFixed(6)),
          recipientSol: Number((balRecip / LAMPORTS_PER_SOL).toFixed(6)),
          totals: {
            totalGrossSol: agg.totalGrossSol,
            totalSplitDueSol: agg.totalSplitDueSol,
            totalSentSol: agg.totalSentSol,
            pendingSol: agg.pendingSol,
            txCount: agg.txCount,
            bySource: agg.bySource,
          },
        },
        null,
        2,
      ),
    )
    return
  }

  if (retroSolArg !== null) {
    const retroSol = Number(retroSolArg)
    if (!Number.isFinite(retroSol) || retroSol <= 0) {
      throw new Error(`Invalid --retro-sol amount: ${retroSolArg}`)
    }
    const grossLamports = BigInt(Math.round(retroSol * LAMPORTS_PER_SOL))
    const splitLamports = computeProceedsSplitLamports(grossLamports, PROCEEDS_SPLIT_BPS)
    const idempotencyKey = `retro-sol:${retroSol.toFixed(6)}:bps:${PROCEEDS_SPLIT_BPS}`
    if (isProceedsSplitIdempotencyKeyPaid('retro', idempotencyKey)) {
      log(
        `[proceeds-split] IDEMPOTENT NO-OP: ${idempotencyKey} already paid in state/proceeds_split_retro.json (0 tx sent)`,
      )
      return
    }
    const res = await simulateAndMaybeSendRetroTransfer({
      conn,
      manager,
      sendLamports: splitLamports,
      floorSol,
      dryRun,
      label: `retro-1pct(${retroSol.toFixed(6)}SOL)`,
    })
    if (!dryRun && res.broadcast && res.sig) {
      recordAtomicProceedsSplit({
        source: 'retro',
        grossLamports,
        splitLamports,
        sentLamports: splitLamports,
        signature: res.sig,
        label: `retro-catchup:${retroSol.toFixed(6)}SOL`,
        idempotencyKey,
        dryRun: false,
      })
    }
  }

  if (flushPending) {
    const res = await flushCombinedProceedsSplits({
      conn,
      manager,
      floorSol,
      minSendUsd,
      force: hasForce,
      dryRun,
      label: hasForce ? 'cli:flush-pending-force' : 'cli:flush-pending',
    })
    log(
      `[proceeds-split] --flush-pending (${dryRun ? 'DRY-RUN' : 'LIVE'}${hasForce ? ', FORCE' : ''}): ` +
        `action=${res.action} combinedPending=${(Number(res.combinedPendingLamports) / 1e9).toFixed(6)} SOL ` +
        `min=${(Number(res.minSendLamports) / 1e9).toFixed(6)} SOL ($${res.minSendUsd.toFixed(2)} @ $${res.solUsd.toFixed(2)}/${res.priceSource}) | ${res.reason}`,
    )
  }
}

main().catch((err) => {
  console.error(`[proceeds-split] FATAL: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
