/**
 * 46_eclipse_to_331n_bridge.ts — Instant Eclipse Mainnet ETH -> Solana Mainnet 331n SOL Bridge CLI.
 *
 * Bridges native ETH held by Stacc's clean locally-owned Ed25519 keypair:
 *   D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE  (Eclipse Mainnet, chainId 9286185, 9 decimals)
 * straight into native SOL on Stacc's Solana Mainnet operator wallet:
 *   331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth  (Solana Mainnet, chainId 792703809)
 * via Relay.link's sanctioned on-chain SVM Depository program (`99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2`).
 *
 * HARD GUARDRAILS:
 *   1. STRICTLY FAIL-CLOSED: Live broadcast requires ALL FOUR conditions:
 *        DRY_RUN=0  AND  --execute  AND  NO --dry-run  AND  NO --plan
 *      (--dry-run, --plan, missing --execute, or DRY_RUN !== '0' ALWAYS force DRY-RUN).
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes state/eclipse_to_331n_bridge_state.json,
 *      state/proceeds_split_*.json, or any lockfile during dry-run.
 *   3. STRICT ORIGIN / DESTINATION / PROGRAM INTEGRITY:
 *      - Resolves D3e5jvhg strictly IN-MEMORY via CLAIMS_VAULT_DIR (zero secrets/paths printed or stored).
 *      - Cross-checks destination strictly matches BOTH hardcoded 331n AND loadManagerKeypair().publicKey.
 *      - Verifies Relay Depository program 99vQwtBw... is executable on Eclipse Mainnet and rejects any
 *        instruction targeting an unapproved program or mismatched deposit amount / recipient.
 *      - Dynamically queries Eclipse 0-byte rent-exempt minimum so residual balance stays >= rentExemptMin(0)
 *        (preventing InsufficientFundsForRent) while bridging >99.8% of the balance.
 *      - Simulates the exact signed Eclipse v0 tx with `sigVerify: true, replaceRecentBlockhash: false`
 *        and strict `val.accounts` non-null verification.
 *   4. LIVE CONFIRMATION & EXACT 1% SWIG SPLIT:
 *      - Confirms Eclipse deposit tx via `confirmByPolling(..., lastValidBlockHeight, 90_000, rawBytes)`
 *        with `if (conf.err)` gate.
 *      - Polls Relay intent status until `status === 'success'`, then fetches the exact confirmed Solana
 *        fulfillment tx on Solana Mainnet to verify exact SOL lamports credited to `331n` inside that tx
 *        (immune to concurrent Keeper/Fleet SOL balance waves!).
 *      - Wires `lib_proceeds_split.ts` v2 (`recordAndFlushProceedsSplit`, >= $1.10 USD Swig-safe batcher
 *        -> Fy61NWqRs2NgMH1vPu6tY518PbBKh6JbN9ydav1QPFay) ONLY on confirmed Solana SOL delivery.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/46_eclipse_to_331n_bridge.ts
 *   DRY_RUN=1 bun run src/46_eclipse_to_331n_bridge.ts --execute
 *   DRY_RUN=0 bun run src/46_eclipse_to_331n_bridge.ts --execute
 */

import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadManagerKeypair, RPC_URL, STATE_DIR } from './config'
import { recordAndFlushProceedsSplit, type CombinedFlushResult } from './lib_proceeds_split'
import { confirmByPolling, log } from './tx'

// ---------------------------------------------------------------- Constants
const ECLIPSE_RPC_URL = process.env.ECLIPSE_RPC_URL?.trim() || 'https://mainnetbeta-rpc.eclipse.xyz'
const RELAY_API_BASE = 'https://api.relay.link'
const RELAY_ECLIPSE_CHAIN_ID = 9286185
const RELAY_SOLANA_CHAIN_ID = 792703809
const NATIVE_SVM_CURRENCY = '11111111111111111111111111111111'

const SOURCE_WALLET_STR = 'D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE'
const EXPECTED_RECIPIENT_STR = '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth'
const RELAY_ECLIPSE_DEPOSITORY_STR = '99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2'
const ALLOWED_ECLIPSE_PROGRAMS = new Set<string>([
  RELAY_ECLIPSE_DEPOSITORY_STR,
  'ComputeBudget111111111111111111111111111111',
])

const MIN_BRIDGEABLE_LAMPORTS = 200_000n // 0.0002 ETH (~$0.35); below this treat as already bridged / dust
const ECLIPSE_FEE_BUFFER_LAMPORTS = 10_000n // 2x standard 5,000-lamport SVM base fee
const MAX_TOTAL_IMPACT_PCT = 5.0 // Refuse bridge if Relay total impact exceeds 5%
const MIN_EXPECTED_SOL_PER_ETH_RATE = 10.0 // Sanity lower bound on ETH/SOL exchange rate
const PROCEEDS_SPLIT_SOURCE = 'eclipse_bridge'
const STATE_FILE_NAME = 'eclipse_to_331n_bridge_state.json'

const VAULT_FILENAMES = [
  'local_vault.json',
  'gmail_vault.json',
  'local_p2_vault.json',
  'gmail_p2_vault.json',
  'blindspot_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
] as const

interface CliConfig {
  isLive: boolean
  dryRunReason: string
  maxImpactPct: number
  pollTimeoutMs: number
}

interface RelayQuoteInstruction {
  programId: string
  keys: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>
  data: string // hex encoded
}

interface RelayQuoteResponse {
  details?: {
    sender?: string
    recipient?: string
    rate?: string
    timeEstimate?: number
    currencyIn?: {
      amount?: string
      amountFormatted?: string
      amountUsd?: string
      currency?: { chainId?: number; address?: string; symbol?: string; decimals?: number }
    }
    currencyOut?: {
      amount?: string
      minimumAmount?: string
      amountFormatted?: string
      amountUsd?: string
      currency?: { chainId?: number; address?: string; symbol?: string; decimals?: number }
    }
    totalImpact?: { usd?: string; percent?: string }
  }
  fees?: {
    gas?: { amount?: string; amountUsd?: string }
    relayer?: { amount?: string; amountUsd?: string }
  }
  steps?: Array<{
    id?: string
    kind?: string
    requestId?: string
    items?: Array<{
      status?: string
      data?: { instructions?: RelayQuoteInstruction[] }
      check?: { endpoint?: string; method?: string }
    }>
  }>
  message?: string
  error?: string
}

interface RelayStatusResponse {
  status?: string
  inTxHashes?: string[]
  txHashes?: string[]
  originChainId?: number
  destinationChainId?: number
  details?: string
}

// ---------------------------------------------------------------- Helpers
function round(n: number, d = 6): number {
  if (!Number.isFinite(n)) return 0
  const f = 10 ** d
  return Math.round(n * f) / f
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  const serialized = JSON.stringify(
    data,
    (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
    2,
  )
  fs.writeFileSync(tmp, `${serialized}\n`, 'utf8')
  fs.renameSync(tmp, filePath)
}

function parseArgs(argv: string[]): CliConfig {
  const getArg = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag)
    if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1]
    const eq = argv.find((a) => a.startsWith(`${flag}=`))
    return eq ? eq.slice(flag.length + 1) : undefined
  }

  const hasExecute = argv.includes('--execute')
  const hasDryRun = argv.includes('--dry-run')
  const hasPlan = argv.includes('--plan')
  const envDryRun = process.env.DRY_RUN

  let isLive = false
  let dryRunReason = 'default fail-closed DRY_RUN'
  if (hasDryRun) {
    isLive = false
    dryRunReason = '--dry-run overrides execution'
  } else if (hasPlan) {
    isLive = false
    dryRunReason = '--plan overrides execution'
  } else if (!hasExecute) {
    isLive = false
    dryRunReason = 'missing --execute flag'
  } else if (envDryRun !== '0') {
    isLive = false
    dryRunReason = `DRY_RUN=${envDryRun ?? '<unset>'} (must set DRY_RUN=0)`
  } else {
    isLive = true
    dryRunReason = 'LIVE_EXECUTE_AUTHORIZED'
  }

  const maxImpactPct = Math.max(
    0.5,
    Math.min(10, Number(getArg('--max-impact-pct') ?? String(MAX_TOTAL_IMPACT_PCT)) || MAX_TOTAL_IMPACT_PCT),
  )
  const pollTimeoutMs = Math.max(
    15_000,
    Math.min(300_000, Math.floor(Number(getArg('--poll-timeout-ms') ?? '120000') || 120_000)),
  )

  return { isLive, dryRunReason, maxImpactPct, pollTimeoutMs }
}

/**
 * Strictly in-memory keypair resolver for SOURCE_WALLET_STR only.
 * Never logs, prints, or persists any secret bytes or local filesystem path.
 */
function resolveSourceKeypairInMemory(expectedPubkey: string): Keypair {
  if (expectedPubkey !== SOURCE_WALLET_STR) {
    throw new Error('OPSEC HARD BLOCK: Refusing to resolve unexpected wallet keypair')
  }
  const vaultDir = process.env.CLAIMS_VAULT_DIR?.trim() || path.join(os.homedir(), 'claims_run_2026-11-24')
  if (!fs.existsSync(vaultDir)) {
    throw new Error('Local keypair vault unavailable (set CLAIMS_VAULT_DIR)')
  }

  for (const vf of VAULT_FILENAMES) {
    const full = path.join(vaultDir, vf)
    if (!fs.existsSync(full)) continue
    let solMap: Record<string, { secret_b64?: string; file?: string }> = {}
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as {
        sol?: Record<string, { secret_b64?: string; file?: string }>
      }
      solMap = parsed.sol ?? {}
    } catch {
      continue
    }
    const entry = solMap[expectedPubkey]
    if (!entry) continue

    let kp: Keypair | null = null
    try {
      if (typeof entry.secret_b64 === 'string') {
        const bytes = Buffer.from(entry.secret_b64, 'base64')
        if (bytes.length === 64) kp = Keypair.fromSecretKey(bytes)
        else if (bytes.length === 32) kp = Keypair.fromSeed(bytes)
      } else if (typeof entry.file === 'string' && fs.existsSync(entry.file)) {
        const raw = JSON.parse(fs.readFileSync(entry.file, 'utf8')) as number[]
        if (Array.isArray(raw) && raw.length === 64) kp = Keypair.fromSecretKey(Uint8Array.from(raw))
      }
    } catch {
      kp = null
    }
    if (kp && kp.publicKey.toBase58() === expectedPubkey) {
      return kp
    }
  }
  throw new Error(`Unable to resolve in-memory signer for ${expectedPubkey.slice(0, 8)}`)
}

async function fetchRelayQuote(sendLamports: bigint): Promise<RelayQuoteResponse> {
  const res = await fetch(`${RELAY_API_BASE}/quote`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      user: SOURCE_WALLET_STR,
      recipient: EXPECTED_RECIPIENT_STR,
      originChainId: RELAY_ECLIPSE_CHAIN_ID,
      destinationChainId: RELAY_SOLANA_CHAIN_ID,
      originCurrency: NATIVE_SVM_CURRENCY,
      destinationCurrency: NATIVE_SVM_CURRENCY,
      amount: sendLamports.toString(),
      tradeType: 'EXACT_INPUT',
    }),
  })
  const txt = await res.text()
  if (!res.ok) {
    throw new Error(`Relay /quote HTTP ${res.status}: ${txt.slice(0, 240)}`)
  }
  return JSON.parse(txt) as RelayQuoteResponse
}

async function pollRelayStatus(
  requestId: string,
  checkEndpoint: string | undefined,
  timeoutMs: number,
): Promise<RelayStatusResponse> {
  const deadline = Date.now() + timeoutMs
  const urls = [
    `${RELAY_API_BASE}/intents/status/v2?requestId=${encodeURIComponent(requestId)}`,
    checkEndpoint
      ? `${RELAY_API_BASE}${checkEndpoint.startsWith('/') ? '' : '/'}${checkEndpoint}`
      : `${RELAY_API_BASE}/intents/status?requestId=${encodeURIComponent(requestId)}`,
  ]
  let lastStatus: RelayStatusResponse = { status: 'unknown' }
  while (Date.now() < deadline) {
    for (const url of urls) {
      try {
        const r = await fetch(url, { headers: { accept: 'application/json' } })
        if (!r.ok) continue
        const j = (await r.json()) as RelayStatusResponse
        lastStatus = j
        if (j.status === 'success' || j.status === 'refund' || j.status === 'failure') {
          return j
        }
        break
      } catch {
        // retry next poll cycle
      }
    }
    await sleep(2_500)
  }
  return lastStatus
}

/**
 * Extract exact SOL lamports delivered to recipient inside a confirmed Solana fulfillment tx.
 * Immune to concurrent Keeper/Fleet SOL transfers in other transactions.
 */
async function readExactSolDeliveryFromTx(
  solanaConn: Connection,
  txSig: string,
  recipientStr: string,
): Promise<{ ok: boolean; deltaLamports: bigint; err: unknown }> {
  for (let attempt = 0; attempt < 15; attempt++) {
    const tx = await solanaConn.getTransaction(txSig, {
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 0,
    })
    if (!tx) {
      await sleep(2_000)
      continue
    }
    if (tx.meta?.err) {
      return { ok: false, deltaLamports: 0n, err: tx.meta.err }
    }
    const staticKeys = tx.transaction.message.staticAccountKeys.map((k) => k.toBase58())
    const loadedW = (tx.meta?.loadedAddresses?.writable ?? []).map((k) => k.toBase58())
    const loadedR = (tx.meta?.loadedAddresses?.readonly ?? []).map((k) => k.toBase58())
    const allKeys = [...staticKeys, ...loadedW, ...loadedR]
    const idx = allKeys.indexOf(recipientStr)
    if (idx < 0 || !tx.meta?.preBalances || !tx.meta?.postBalances) {
      return { ok: false, deltaLamports: 0n, err: 'RECIPIENT_NOT_FOUND_IN_FULFILLMENT_TX' }
    }
    const delta = BigInt(tx.meta.postBalances[idx]) - BigInt(tx.meta.preBalances[idx])
    return { ok: delta > 0n, deltaLamports: delta, err: delta > 0n ? null : 'NON_POSITIVE_DELIVERY' }
  }
  return { ok: false, deltaLamports: 0n, err: 'FULFILLMENT_TX_NOT_FOUND' }
}

function validateAndDecodeRelayQuote(
  quote: RelayQuoteResponse,
  expectedSendLamports: bigint,
  maxImpactPct: number,
): {
  requestId: string
  checkEndpoint: string | undefined
  instructions: TransactionInstruction[]
  expectedOutLamports: bigint
  minOutLamports: bigint
  rate: number
  impactPct: number
  inUsd: string
  outUsd: string
} {
  const details = quote.details
  if (!details) throw new Error('Relay quote missing details')
  if (details.sender !== SOURCE_WALLET_STR) {
    throw new Error(`Relay sender mismatch: got ${details.sender ?? '<none>'}`)
  }
  if (details.recipient !== EXPECTED_RECIPIENT_STR) {
    throw new Error(`Relay recipient mismatch: got ${details.recipient ?? '<none>'}`)
  }
  if (
    details.currencyIn?.currency?.chainId !== RELAY_ECLIPSE_CHAIN_ID ||
    details.currencyIn?.currency?.address !== NATIVE_SVM_CURRENCY
  ) {
    throw new Error('Relay origin currency is not Eclipse native ETH')
  }
  if (
    details.currencyOut?.currency?.chainId !== RELAY_SOLANA_CHAIN_ID ||
    details.currencyOut?.currency?.address !== NATIVE_SVM_CURRENCY
  ) {
    throw new Error('Relay destination currency is not Solana native SOL')
  }
  const quotedInLam = BigInt(details.currencyIn?.amount ?? '0')
  if (quotedInLam !== expectedSendLamports) {
    throw new Error(`Relay amount mismatch: expected ${expectedSendLamports}, got ${quotedInLam}`)
  }
  const expectedOutLamports = BigInt(details.currencyOut?.amount ?? '0')
  const minOutLamports = BigInt(details.currencyOut?.minimumAmount ?? '0')
  if (expectedOutLamports <= 0n || minOutLamports <= 0n) {
    throw new Error('Relay quoted non-positive SOL output')
  }

  const rate = Number(details.rate ?? '0')
  if (!Number.isFinite(rate) || rate < MIN_EXPECTED_SOL_PER_ETH_RATE) {
    throw new Error(`Relay ETH/SOL rate out of sanity bounds: ${rate}`)
  }
  const impactPct = Math.abs(Number(details.totalImpact?.percent ?? '0'))
  if (!Number.isFinite(impactPct) || impactPct > maxImpactPct) {
    throw new Error(`Relay total impact ${impactPct}% exceeds max ${maxImpactPct}%`)
  }

  const steps = quote.steps ?? []
  if (steps.length !== 1 || steps[0].kind !== 'transaction') {
    throw new Error(`Unexpected Relay step count/kind: ${steps.length} / ${steps[0]?.kind ?? 'none'}`)
  }
  const step = steps[0]
  const requestId = step.requestId ?? ''
  if (!requestId || !/^0x[0-9a-fA-F]{64}$/.test(requestId)) {
    throw new Error(`Invalid Relay requestId: ${requestId}`)
  }
  const items = step.items ?? []
  if (items.length !== 1) {
    throw new Error(`Unexpected Relay step items length: ${items.length}`)
  }
  const rawIxs = items[0].data?.instructions ?? []
  if (rawIxs.length === 0 || rawIxs.length > 4) {
    throw new Error(`Unexpected Relay instruction count: ${rawIxs.length}`)
  }

  let sawDepositoryDeposit = false
  const instructions: TransactionInstruction[] = rawIxs.map((ix, idx) => {
    if (!ALLOWED_ECLIPSE_PROGRAMS.has(ix.programId)) {
      throw new Error(`OPSEC BLOCK: Unapproved Eclipse programId at ix[${idx}]: ${ix.programId}`)
    }
    const dataBuf = Buffer.from(ix.data, 'hex')
    if (ix.programId === RELAY_ECLIPSE_DEPOSITORY_STR) {
      if (dataBuf.length < 16) {
        throw new Error(`Relay depository instruction data too short (${dataBuf.length} B)`)
      }
      // Verify u64 LE amount embedded at bytes 8..16 matches expectedSendLamports strictly!
      const embeddedLam = dataBuf.readBigUInt64LE(8)
      if (embeddedLam !== expectedSendLamports) {
        throw new Error(
          `Relay depository data amount mismatch: embedded=${embeddedLam}, expected=${expectedSendLamports}`,
        )
      }
      const hasSourceSigner = ix.keys.some(
        (k) => k.pubkey === SOURCE_WALLET_STR && k.isSigner && k.isWritable,
      )
      if (!hasSourceSigner) {
        throw new Error('Relay depository ix missing writable signer SOURCE_WALLET')
      }
      const unexpectedSigner = ix.keys.find((k) => k.isSigner && k.pubkey !== SOURCE_WALLET_STR)
      if (unexpectedSigner) {
        throw new Error(`Relay depository ix requires unexpected signer ${unexpectedSigner.pubkey}`)
      }
      sawDepositoryDeposit = true
    }
    return new TransactionInstruction({
      programId: new PublicKey(ix.programId),
      keys: ix.keys.map((k) => ({
        pubkey: new PublicKey(k.pubkey),
        isSigner: Boolean(k.isSigner),
        isWritable: Boolean(k.isWritable),
      })),
      data: dataBuf,
    })
  })
  if (!sawDepositoryDeposit) {
    throw new Error('Relay quote missing required Depository deposit instruction')
  }

  return {
    requestId,
    checkEndpoint: items[0].check?.endpoint,
    instructions,
    expectedOutLamports,
    minOutLamports,
    rate,
    impactPct,
    inUsd: details.currencyIn?.amountUsd ?? '0',
    outUsd: details.currencyOut?.amountUsd ?? '0',
  }
}

// ---------------------------------------------------------------- Main
async function main() {
  const cfg = parseArgs(process.argv.slice(2))
  const solanaConn = new Connection(RPC_URL, 'confirmed')
  const manager = loadManagerKeypair()
  if (manager.publicKey.toBase58() !== EXPECTED_RECIPIENT_STR) {
    throw new Error(
      `Recipient guard failed: manager ${manager.publicKey.toBase58()} !== ${EXPECTED_RECIPIENT_STR}`,
    )
  }

  const sourceKp = resolveSourceKeypairInMemory(SOURCE_WALLET_STR)
  const eclipseConn = new Connection(ECLIPSE_RPC_URL, 'confirmed')

  log(
    `=== 46_eclipse_to_331n_bridge | mode=${cfg.isLive ? 'LIVE_EXECUTE' : 'DRY-RUN'} (${cfg.dryRunReason}) ===`,
  )
  log(
    `Origin(Eclipse): ${SOURCE_WALLET_STR} -> Recipient(Solana): ${EXPECTED_RECIPIENT_STR} | Relay Depository: ${RELAY_ECLIPSE_DEPOSITORY_STR}`,
  )

  // 1. Verify Relay Depository program is live & executable on Eclipse Mainnet, and check source EOA
  const [depositoryInfo, sourceAccInfo, eclipseRent0Num, pre331SolLamNum] = await Promise.all([
    eclipseConn.getAccountInfo(new PublicKey(RELAY_ECLIPSE_DEPOSITORY_STR), 'confirmed'),
    eclipseConn.getAccountInfo(sourceKp.publicKey, 'confirmed'),
    eclipseConn.getMinimumBalanceForRentExemption(0),
    solanaConn.getBalance(manager.publicKey, 'confirmed'),
  ])

  if (!depositoryInfo || !depositoryInfo.executable) {
    throw new Error('Relay Eclipse Depository program is missing or non-executable on Eclipse Mainnet')
  }

  const preEclipseLam = BigInt(sourceAccInfo?.lamports ?? 0)
  const eclipseRent0 = BigInt(eclipseRent0Num)
  const pre331SolLam = BigInt(pre331SolLamNum)
  log(
    `Eclipse live: balance=${round(Number(preEclipseLam) / LAMPORTS_PER_SOL, 8)} ETH (${preEclipseLam} lam) | rent0=${eclipseRent0} lam | Solana 331n=${round(Number(pre331SolLam) / LAMPORTS_PER_SOL, 6)} SOL`,
  )

  if (!sourceAccInfo || preEclipseLam <= MIN_BRIDGEABLE_LAMPORTS) {
    log(`IDEMPOTENT EXIT: Eclipse balance (${preEclipseLam} lam) <= min bridge threshold (${MIN_BRIDGEABLE_LAMPORTS} lam). Nothing to bridge.`)
    return
  }

  // Verify clean 0-byte SystemProgram EOA on Eclipse Mainnet
  if (!sourceAccInfo.owner.equals(SystemProgram.programId) || sourceAccInfo.data.length !== 0) {
    throw new Error(
      `OPSEC BLOCK: Source account on Eclipse is not a clean 0-byte SystemProgram EOA (owner=${sourceAccInfo.owner.toBase58()}, len=${sourceAccInfo.data.length})`,
    )
  }

  // Reserve >= rentExemptMin(0) + 2x base fee so residual balance stays cleanly rent-exempt on Eclipse
  const reserveLam = eclipseRent0 + ECLIPSE_FEE_BUFFER_LAMPORTS
  if (preEclipseLam <= reserveLam + MIN_BRIDGEABLE_LAMPORTS) {
    log(`IDEMPOTENT EXIT: Eclipse balance (${preEclipseLam} lam) insufficient after reserve (${reserveLam} lam).`)
    return
  }
  const sendLamports = preEclipseLam - reserveLam

  // 2. Fetch and strictly validate Relay.link instant Eclipse -> Solana quote
  log(
    `Fetching Relay quote: ${round(Number(sendLamports) / LAMPORTS_PER_SOL, 8)} ETH (Eclipse) -> native SOL (${EXPECTED_RECIPIENT_STR})...`,
  )
  const rawQuote = await fetchRelayQuote(sendLamports)
  const validated = validateAndDecodeRelayQuote(rawQuote, sendLamports, cfg.maxImpactPct)
  log(
    `RELAY QUOTE VERIFIED: requestId=${validated.requestId} | in=${round(Number(sendLamports) / LAMPORTS_PER_SOL, 8)} ETH ($${validated.inUsd}) -> out=${round(Number(validated.expectedOutLamports) / LAMPORTS_PER_SOL, 6)} SOL (min=${round(Number(validated.minOutLamports) / LAMPORTS_PER_SOL, 6)} SOL, $${validated.outUsd}) | rate=${round(validated.rate, 4)} SOL/ETH | impact=${validated.impactPct}%`,
  )

  // 3. Build, sign, and simulate Eclipse v0 tx with sigVerify: true, replaceRecentBlockhash: false
  const bh = await eclipseConn.getLatestBlockhash('confirmed')
  const msg = new TransactionMessage({
    payerKey: sourceKp.publicKey,
    recentBlockhash: bh.blockhash,
    instructions: validated.instructions,
  }).compileToV0Message()
  const vtx = new VersionedTransaction(msg)
  vtx.sign([sourceKp])
  const rawBytes = vtx.serialize()

  const sim = await eclipseConn.simulateTransaction(vtx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    accounts: {
      encoding: 'base64',
      addresses: [SOURCE_WALLET_STR],
    },
  })

  if (sim.value.err) {
    throw new Error(
      `Eclipse sigVerify=true simulation FAILED: ${JSON.stringify(sim.value.err)} | logs=${JSON.stringify(sim.value.logs ?? [])}`,
    )
  }

  // Strict non-null accounts check (no silent null masking)
  const simAccounts = sim.value.accounts
  if (!Array.isArray(simAccounts) || simAccounts.length < 1 || !simAccounts[0]) {
    throw new Error('Eclipse simulation did not return post-state for source account')
  }
  const postEclipseLam = BigInt(simAccounts[0].lamports)
  const spentEclipseLam = preEclipseLam - postEclipseLam
  const simTxFeeLam = spentEclipseLam - sendLamports
  const cu = sim.value.unitsConsumed ?? 0

  if (postEclipseLam < eclipseRent0) {
    throw new Error(`Post-sim Eclipse balance ${postEclipseLam} < rent0 ${eclipseRent0}`)
  }
  if (simTxFeeLam < 0n || simTxFeeLam > 50_000n) {
    throw new Error(`Unexpected Eclipse tx fee delta: ${simTxFeeLam} lamports`)
  }

  log(
    `ECLIPSE SIM OK (sigVerify=true): wireBytes=${rawBytes.length} B | cu=${cu} | preEclipse=${preEclipseLam} -> postEclipse=${postEclipseLam} (sent=${sendLamports}, fee=${simTxFeeLam}) | expectedSolana331n=+${round(Number(validated.expectedOutLamports) / LAMPORTS_PER_SOL, 6)} SOL`,
  )

  if (!cfg.isLive) {
    log(
      `DRY-RUN COMPLETE (0 state/split files mutated): would bridge ${round(Number(sendLamports) / LAMPORTS_PER_SOL, 8)} ETH on Eclipse -> +${round(Number(validated.expectedOutLamports) / LAMPORTS_PER_SOL, 6)} SOL into ${EXPECTED_RECIPIENT_STR}. Re-run with DRY_RUN=0 --execute to broadcast LIVE.`,
    )
    return
  }

  // 4. LIVE EXECUTION: Broadcast on Eclipse Mainnet & confirm via confirmByPolling
  const eclipseSig = await eclipseConn.sendRawTransaction(rawBytes, {
    skipPreflight: true,
    maxRetries: 3,
  })
  log(`ECLIPSE TX SENT: ${eclipseSig}`)

  const conf = await confirmByPolling(
    eclipseConn,
    eclipseSig,
    bh.lastValidBlockHeight,
    90_000,
    Buffer.from(rawBytes),
  )
  if (conf.err) {
    throw new Error(`Eclipse tx failed on-chain (${eclipseSig}): ${JSON.stringify(conf.err)}`)
  }
  log(`ECLIPSE TX CONFIRMED: ${eclipseSig}`)

  // 5. Poll Relay fulfillment status & verify exact SOL delivered to 331n on Solana Mainnet
  log(`Polling Relay intent status (${validated.requestId}) up to ${Math.round(cfg.pollTimeoutMs / 1000)}s...`)
  const relayStatus = await pollRelayStatus(validated.requestId, validated.checkEndpoint, cfg.pollTimeoutMs)
  log(`RELAY FINAL STATUS: ${JSON.stringify(relayStatus)}`)

  let solanaFulfillSig: string | null =
    Array.isArray(relayStatus.txHashes) && relayStatus.txHashes.length > 0 ? relayStatus.txHashes[0] : null
  let deliveredSolLamports = 0n
  let deliveryVerified = false

  if (relayStatus.status === 'success' && solanaFulfillSig) {
    const exact = await readExactSolDeliveryFromTx(solanaConn, solanaFulfillSig, EXPECTED_RECIPIENT_STR)
    if (exact.ok && exact.deltaLamports > 0n) {
      deliveredSolLamports = exact.deltaLamports
      deliveryVerified = true
      log(
        `SOLANA DELIVERY VERIFIED: sig=${solanaFulfillSig} | exact331nCredit=+${round(Number(deliveredSolLamports) / LAMPORTS_PER_SOL, 6)} SOL (${deliveredSolLamports} lam)`,
      )
    } else {
      log(`WARN: Could not verify exact delivery in ${solanaFulfillSig}: ${JSON.stringify(exact.err)}`)
    }
  } else {
    log(`WARN: Relay status did not reach success within timeout (${relayStatus.status ?? 'unknown'})`)
  }

  // 6. Accrue exact confirmed SOL gain into lib_proceeds_split.ts v2 (>= $1.10 Swig batcher)
  let splitFlush: CombinedFlushResult | null = null
  if (deliveryVerified && deliveredSolLamports > 0n) {
    const res = await recordAndFlushProceedsSplit({
      conn: solanaConn,
      manager,
      source: PROCEEDS_SPLIT_SOURCE,
      grossLamports: deliveredSolLamports,
      label: `eclipse-bridge:${eclipseSig.slice(0, 12)}`,
      idempotencyKey: solanaFulfillSig ?? eclipseSig,
      floorSol: 0.25,
      dryRun: false,
    })
    splitFlush = res.flush
    log(
      `PROCEEDS SPLIT v2 RECORDED: pending=${res.state.pendingSol} SOL | flushAction=${splitFlush?.action ?? 'none'} | flushSig=${splitFlush?.sig ?? 'deferred'}`,
    )
  }

  // 7. Write BigInt-safe live state receipt (ONLY in live mode)
  const [postEclipseFinal, post331SolFinal] = await Promise.all([
    eclipseConn.getBalance(sourceKp.publicKey, 'confirmed'),
    solanaConn.getBalance(manager.publicKey, 'confirmed'),
  ])

  const receipt = {
    version: '1.0.0',
    timestampUtc: new Date().toISOString(),
    originChain: 'eclipse-mainnet',
    originChainId: RELAY_ECLIPSE_CHAIN_ID,
    destinationChain: 'solana-mainnet',
    destinationChainId: RELAY_SOLANA_CHAIN_ID,
    sourceWallet: SOURCE_WALLET_STR,
    recipientWallet: EXPECTED_RECIPIENT_STR,
    bridgeProvider: 'relay.link',
    depositoryProgram: RELAY_ECLIPSE_DEPOSITORY_STR,
    requestId: validated.requestId,
    eclipseSig,
    solanaFulfillSig,
    relayStatus: relayStatus.status ?? 'unknown',
    preEclipseLamports: preEclipseLam,
    sentEclipseLamports: sendLamports,
    postEclipseLamports: BigInt(postEclipseFinal),
    expectedSolOutLamports: validated.expectedOutLamports,
    minSolOutLamports: validated.minOutLamports,
    exactDeliveredSolLamports: deliveredSolLamports,
    deliveryVerified,
    pre331SolLamports: pre331SolLam,
    post331SolLamports: BigInt(post331SolFinal),
    wireBytes: rawBytes.length,
    unitsConsumed: cu,
    proceedsSplitFlush: splitFlush
      ? {
          action: splitFlush.action,
          sendLamports: splitFlush.sendLamports,
          sig: splitFlush.sig,
          reason: splitFlush.reason,
        }
      : null,
  }
  const statePath = path.join(STATE_DIR, STATE_FILE_NAME)
  writeJsonAtomic(statePath, receipt)
  log(`LIVE RECEIPT WRITTEN: state/${STATE_FILE_NAME}`)
}

main().catch((err) => {
  console.error(`FATAL [46_eclipse_to_331n_bridge]: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
