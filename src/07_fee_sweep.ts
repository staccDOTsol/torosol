#!/usr/bin/env bun
/**
 * 07_fee_sweep.ts — config-wide Orca protocol-fee sweep + Token-2022 withheld-fee sweep.
 *
 * Covers EVERY WhirlpoolsConfig whose collectProtocolFeesAuthority is ORCA_AUTH_KEYPAIR (not just the toroSOL
 * config), and every Token-2022 mint whose withdraw-withheld authority is one of our keys.
 *
 * Commands (everything simulates unless --execute is passed):
 *   scan                      enumerate configs → pools, value owed protocol fees → state/fee_sweep_scan.json
 *   claim [--execute]         collect_protocol_fees_v2 on every pool with owed > 0
 *   t22-scan                  Token-2022 mints we hold withdraw-withheld authority on + withheld totals
 *   t22-withdraw [--execute]  withdraw those withheld fees to the authority's ATA
 *
 * Flags:
 *   --min-usd <n>     claim / t22-withdraw only where the liquid value is >= n USD (default 0 = everything)
 *   --payer <path>    fee + ATA-rent payer keypair            (default: MANAGER_KEYPAIR)
 *   --to <pubkey>     wallet that receives collected fees      (default: payer)
 *   --include-keeper  also sweep the two pools / the mint the keeper already handles (default: skip them, the
 *                     keeper sizes its LP collect off protocolFeeOwed and burns toroSOL withheld fees itself)
 *   --conc <n>        RPC concurrency for the scan (default 4)
 *   --mint <address>  extra Token-2022 mint to check in t22-scan / t22-withdraw (repeatable)
 *   --allow-reserve-dip  let `claim --execute` take the keeper wallet under MIN_SOL_RESERVE (refused otherwise)
 */
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
} from '@solana/spl-token'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  ORCA_WHIRLPOOL_PROGRAM,
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
  loadDeployment,
  loadKeypairFile,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
} from './config'
import { ixWithdrawWithheldFromAccounts, ixWithdrawWithheldFromMint } from './sanctum'
import { log, simulateOrSendTx, sleep } from './tx'
import { deriveAta, ixCollectProtocolFeesV2, parseWhirlpool } from './whirlpool'

export const SCAN_FILE = path.join(STATE_DIR, 'fee_sweep_scan.json')
const T22_SCAN_FILE = path.join(STATE_DIR, 'fee_sweep_t22.json')
const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
const MIN_LIQUIDITY_USD = 1_000 // below this a quoted price is not a price you can sell at
const MAX_TX_BYTES = 1232
const PRIO_FEE = Number(process.env.PRIO_FEE ?? '4000')

const anchorDisc = (name: string) => createHash('sha256').update(`account:${name}`).digest().subarray(0, 8)
const CONFIG_DISC = anchorDisc('WhirlpoolsConfig')
const WHIRLPOOL_DISC = anchorDisc('Whirlpool')

// ------------------------------------------------------------------- RPC helpers
export function sweepConnection(): Connection {
  // Own retry/backoff below, so silence web3.js' built-in 429 retry chatter.
  return new Connection(RPC_URL, {
    commitment: 'confirmed',
    wsEndpoint: 'wss://localhost:1',
    disableRetryOnRateLimit: true,
    confirmTransactionInitialTimeout: 60_000,
  })
}

async function withRetry<T>(label: string, fn: () => Promise<T>, attempts = 8): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (e) {
      lastErr = e
      await sleep(Math.min(10_000, 350 * 2 ** i) + Math.floor(Math.random() * 250))
    }
  }
  const msg = String((lastErr as Error)?.message ?? lastErr).replace(/api-key=[\w-]+/g, 'api-key=…')
  throw new Error(`${label} failed after ${attempts} attempts: ${msg.slice(0, 240)}`)
}

async function mapPool<T, R>(items: T[], conc: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(conc, items.length)) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i]!, i)
      }
    }),
  )
  return out
}

async function getManyAccounts(conn: Connection, keys: PublicKey[]) {
  const out: (Awaited<ReturnType<Connection['getAccountInfo']>>)[] = []
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100)
    out.push(...(await withRetry('getMultipleAccounts', () => conn.getMultipleAccountsInfo(chunk, 'confirmed'))))
  }
  return out
}

/**
 * Dry-run path: simulate an UNSIGNED transaction (sigVerify off, fresh blockhash swapped in by the RPC), so a dry run
 * never produces a signed, broadcastable transaction. --execute goes through simulateOrSendTx instead.
 */
async function runTx(
  conn: Connection,
  ixs: TransactionInstruction[],
  payer: Keypair,
  extraSigners: Keypair[],
  opts: { cuLimit: number; execute: boolean; label: string },
): Promise<void> {
  if (opts.execute) {
    await simulateOrSendTx(conn, ixs, payer, extraSigners, {
      cuLimit: opts.cuLimit,
      cuPriceMicroLamports: PRIO_FEE,
      dryRun: false,
      label: opts.label,
    })
    return
  }
  const msg = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: PublicKey.default.toBase58(),
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: opts.cuLimit }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE }),
      ...ixs,
    ],
  }).compileToLegacyMessage()
  const sim = await withRetry(`simulate ${opts.label}`, () =>
    conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }),
  )
  if (sim.value.err) {
    const tail = (sim.value.logs ?? []).slice(-4).join(' | ')
    throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)} :: ${tail}`)
  }
  log(`SIM OK [${opts.label}] cu=${sim.value.unitsConsumed ?? '?'} (DRY-RUN, unsigned)`)
}

// ------------------------------------------------------------------- Orca scan
export interface PoolRow {
  config: string
  pool: string
  tickSpacing: number
  feeRate: number
  protocolFeeRate: number
  liquidity: string
  mintA: string
  mintB: string
  vaultA: string
  vaultB: string
  owedA: string
  owedB: string
}

export interface MintMeta {
  program: string
  decimals: number
  symbol: string
  priceUsd: number
  liquidityUsd: number
  transferFeeBps: number | null
  hasTransferHook: boolean
}

export interface ScanResult {
  scannedAt: string
  authority: string
  configs: number
  pools: number
  owed: PoolRow[]
  mints: Record<string, MintMeta>
  /** Every distinct mint across ALL pools under our configs (candidate list for the Token-2022 authority check). */
  allMints: string[]
}

/** All WhirlpoolsConfig accounts whose collect_protocol_fees_authority (offset 40) is `authority`. */
export async function findConfigs(conn: Connection, authority: PublicKey): Promise<PublicKey[]> {
  const accs = await withRetry('getProgramAccounts(configs)', () =>
    conn.getProgramAccounts(ORCA_WHIRLPOOL_PROGRAM, {
      commitment: 'confirmed',
      filters: [{ dataSize: 108 }, { memcmp: { offset: 40, bytes: authority.toBase58() } }],
      dataSlice: { offset: 0, length: 8 },
    }),
  )
  return accs.filter((a) => a.account.data.subarray(0, 8).equals(CONFIG_DISC)).map((a) => a.pubkey)
}

/** Every Whirlpool (653 bytes, whirlpools_config at offset 8) under one config. */
async function findPools(conn: Connection, config: PublicKey): Promise<PoolRow[]> {
  const accs = await withRetry(`getProgramAccounts(pools ${config.toBase58().slice(0, 8)})`, () =>
    conn.getProgramAccounts(ORCA_WHIRLPOOL_PROGRAM, {
      commitment: 'confirmed',
      filters: [{ dataSize: 653 }, { memcmp: { offset: 8, bytes: config.toBase58() } }],
      dataSlice: { offset: 0, length: 245 }, // parseWhirlpool reads nothing past token_vault_b
    }),
  )
  const rows: PoolRow[] = []
  for (const { pubkey, account } of accs) {
    if (!account.data.subarray(0, 8).equals(WHIRLPOOL_DISC)) continue
    const wp = parseWhirlpool(account.data)
    rows.push({
      config: config.toBase58(),
      pool: pubkey.toBase58(),
      tickSpacing: wp.tickSpacing,
      feeRate: wp.feeRate,
      protocolFeeRate: wp.protocolFeeRate,
      liquidity: wp.liquidity.toString(),
      mintA: wp.tokenMintA.toBase58(),
      mintB: wp.tokenMintB.toBase58(),
      vaultA: wp.tokenVaultA.toBase58(),
      vaultB: wp.tokenVaultB.toBase58(),
      owedA: wp.protocolFeeOwedA.toString(),
      owedB: wp.protocolFeeOwedB.toString(),
    })
  }
  return rows
}

/** Walk a Token-2022 TLV area (starts at byte 166) and hand each extension to `visit`. */
function walkTlv(d: Buffer, visit: (type: number, body: Buffer) => void) {
  let off = 166
  while (off + 4 <= d.length) {
    const type = d.readUInt16LE(off)
    const len = d.readUInt16LE(off + 2)
    if (type === 0) break
    visit(type, d.subarray(off + 4, off + 4 + len))
    off += 4 + len
  }
}

interface TransferFeeInfo {
  configAuthority: PublicKey
  withdrawAuthority: PublicKey
  withheldInMint: bigint
  olderBps: number
  newerEpoch: bigint
  newerBps: number
}

function parseTransferFeeConfig(d: Buffer): TransferFeeInfo | null {
  if (d.length <= 165 || d[165] !== 1) return null
  let out: TransferFeeInfo | null = null
  walkTlv(d, (type, body) => {
    if (type !== 1 || body.length < 108) return
    out = {
      configAuthority: new PublicKey(body.subarray(0, 32)),
      withdrawAuthority: new PublicKey(body.subarray(32, 64)),
      withheldInMint: body.readBigUInt64LE(64),
      olderBps: body.readUInt16LE(88),
      newerEpoch: body.readBigUInt64LE(90),
      newerBps: body.readUInt16LE(106),
    }
  })
  return out
}

async function fetchMintMeta(conn: Connection, mints: string[]): Promise<Record<string, MintMeta>> {
  const infos = await getManyAccounts(conn, mints.map((m) => new PublicKey(m)))
  const meta: Record<string, MintMeta> = {}
  mints.forEach((m, i) => {
    const acc = infos[i]
    let hasTransferHook = false
    let transferFeeBps: number | null = null
    if (acc && acc.owner.equals(TOKEN_2022_PROGRAM) && acc.data.length > 165) {
      walkTlv(acc.data, (type, body) => {
        // TransferHook (14) with a non-default program id needs extra accounts on every transfer
        if (type === 14 && body.length >= 64 && !body.subarray(32, 64).equals(Buffer.alloc(32))) hasTransferHook = true
      })
      const tf = parseTransferFeeConfig(acc.data)
      if (tf) transferFeeBps = tf.newerBps
    }
    meta[m] = {
      program: acc ? acc.owner.toBase58() : TOKEN_PROGRAM.toBase58(),
      decimals: acc && acc.data.length > 44 ? acc.data[44]! : 0,
      symbol: m.slice(0, 6),
      priceUsd: 0,
      liquidityUsd: 0,
      transferFeeBps,
      hasTransferHook,
    }
  })
  return meta
}

/** Best-effort USD prices. DexScreener first (it also reports pool liquidity), Jupiter for what is left. */
async function priceMints(meta: Record<string, MintMeta>): Promise<void> {
  const mints = Object.keys(meta)
  for (let i = 0; i < mints.length; i += 30) {
    const chunk = mints.slice(i, i + 30)
    try {
      const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${chunk.join(',')}`)
      if (!r.ok) throw new Error(`dexscreener ${r.status}`)
      const pairs = (await r.json()) as any[]
      for (const p of Array.isArray(pairs) ? pairs : []) {
        const m = meta[p?.baseToken?.address]
        const liq = Number(p?.liquidity?.usd ?? 0)
        const px = Number(p?.priceUsd ?? 0)
        if (!m || !(px > 0) || liq < m.liquidityUsd) continue
        m.priceUsd = px
        m.liquidityUsd = liq
        m.symbol = String(p.baseToken.symbol ?? m.symbol).slice(0, 12)
      }
    } catch (e) {
      log(`[price] dexscreener chunk ${i / 30} unavailable: ${(e as Error).message}`)
    }
    await sleep(250)
  }
  const unpriced = mints.filter((m) => meta[m]!.priceUsd === 0)
  if (JUPITER_API_KEY && unpriced.length > 0) {
    for (let i = 0; i < unpriced.length; i += 50) {
      const chunk = unpriced.slice(i, i + 50)
      try {
        const r = await fetch(`${JUPITER_URL}/price/v3?ids=${chunk.join(',')}`, {
          headers: { 'x-api-key': JUPITER_API_KEY },
        })
        if (!r.ok) throw new Error(`jupiter ${r.status}`)
        const j = (await r.json()) as Record<string, { usdPrice?: number; liquidity?: number }>
        for (const m of chunk) {
          const px = Number(j?.[m]?.usdPrice ?? 0)
          if (px > 0) {
            meta[m]!.priceUsd = px
            meta[m]!.liquidityUsd = Number(j?.[m]?.liquidity ?? 0)
          }
        }
      } catch (e) {
        log(`[price] jupiter unavailable: ${(e as Error).message}`)
      }
    }
  }
  // Anchors that never depend on an API being up
  for (const [m, sym] of [[USDC_MINT.toBase58(), 'USDC'], [USDT_MINT, 'USDT']] as const) {
    if (meta[m]) {
      meta[m].symbol = sym
      if (meta[m].priceUsd === 0) meta[m].priceUsd = 1
      meta[m].liquidityUsd = Math.max(meta[m].liquidityUsd, 1e9)
    }
  }
  if (meta[WSOL_MINT.toBase58()]) meta[WSOL_MINT.toBase58()]!.symbol = 'SOL'
}

const toUi = (atoms: string | bigint, decimals: number) => Number(atoms) / 10 ** decimals

/** USD value of one side, counting only tokens with enough liquidity to actually sell into. */
function sideUsd(atoms: string, m: MintMeta | undefined): number {
  if (!m || m.priceUsd <= 0 || m.liquidityUsd < MIN_LIQUIDITY_USD) return 0
  return toUi(atoms, m.decimals) * m.priceUsd
}

export function poolUsd(row: PoolRow, mints: Record<string, MintMeta>): number {
  return sideUsd(row.owedA, mints[row.mintA]) + sideUsd(row.owedB, mints[row.mintB])
}

export async function scanConfigFees(conn: Connection, authority: PublicKey, conc = 4): Promise<ScanResult> {
  const configs = await findConfigs(conn, authority)
  log(`[scan] ${configs.length} WhirlpoolsConfigs with collectProtocolFeesAuthority=${authority.toBase58()}`)
  let done = 0
  const perConfig = await mapPool(configs, conc, async (cfg) => {
    const rows = await findPools(conn, cfg)
    done += 1
    if (done % 64 === 0 || done === configs.length) log(`[scan] pools enumerated for ${done}/${configs.length} configs`)
    return rows
  })
  const pools = perConfig.flat()
  const owed = pools.filter((p) => p.owedA !== '0' || p.owedB !== '0')
  const mintSet = new Set<string>()
  for (const p of owed) {
    mintSet.add(p.mintA)
    mintSet.add(p.mintB)
  }
  const mints = await fetchMintMeta(conn, [...mintSet])
  await priceMints(mints)
  const result: ScanResult = {
    scannedAt: new Date().toISOString(),
    authority: authority.toBase58(),
    configs: configs.length,
    pools: pools.length,
    owed,
    mints,
    allMints: [...new Set(pools.flatMap((p) => [p.mintA, p.mintB]))],
  }
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 })
  fs.writeFileSync(SCAN_FILE, JSON.stringify(result, null, 2))
  return result
}

function printScan(scan: ScanResult, skip: Set<string>) {
  // Per-token totals
  const totals = new Map<string, bigint>()
  for (const p of scan.owed) {
    if (skip.has(p.pool)) continue
    totals.set(p.mintA, (totals.get(p.mintA) ?? 0n) + BigInt(p.owedA))
    totals.set(p.mintB, (totals.get(p.mintB) ?? 0n) + BigInt(p.owedB))
  }
  const rows = [...totals.entries()]
    .filter(([, v]) => v > 0n)
    .map(([mint, atoms]) => {
      const m = scan.mints[mint]!
      const qty = toUi(atoms, m.decimals)
      const liquid = m.liquidityUsd >= MIN_LIQUIDITY_USD
      return { mint, m, qty, usd: qty * m.priceUsd, liquid }
    })
    .sort((a, b) => Number(b.liquid) - Number(a.liquid) || b.usd - a.usd)
  console.log(`\n=== OWED PROTOCOL FEES BY TOKEN (${scan.configs} configs · ${scan.pools} pools · ${scan.owed.length} owing) ===`)
  let liquidUsd = 0
  let paperUsd = 0
  for (const r of rows) {
    if (r.liquid) liquidUsd += r.usd
    else paperUsd += r.usd
    const tag = r.liquid ? '' : r.m.priceUsd > 0 ? '  (illiquid: quote only)' : '  (no market)'
    const t22 = r.m.program === TOKEN_2022_PROGRAM.toBase58() ? ' t22' : ''
    const hook = r.m.hasTransferHook ? ' HOOK' : ''
    console.log(
      `  ${r.m.symbol.padEnd(12)} ${r.mint.slice(0, 8)}${t22}${hook}  qty=${r.qty.toPrecision(6).padStart(12)}  $${r.usd.toFixed(4).padStart(10)}  liq=$${Math.round(r.m.liquidityUsd)}${tag}`,
    )
  }
  console.log(`  ---- sellable: $${liquidUsd.toFixed(2)} · quote-only (illiquid): $${paperUsd.toFixed(2)}`)
  if (skip.size > 0) console.log(`  (keeper-managed pools skipped: ${[...skip].map((s) => s.slice(0, 8)).join(', ')})`)

  const byPool = scan.owed
    .filter((p) => !skip.has(p.pool))
    .map((p) => ({ p, usd: poolUsd(p, scan.mints) }))
    .sort((a, b) => b.usd - a.usd)
  console.log(`\n=== TOP POOLS BY SELLABLE VALUE ===`)
  for (const { p, usd } of byPool.slice(0, 15)) {
    const a = scan.mints[p.mintA]!
    const b = scan.mints[p.mintB]!
    console.log(
      `  ${p.pool}  $${usd.toFixed(4).padStart(9)}  ${a.symbol}=${toUi(p.owedA, a.decimals).toPrecision(5)} ${b.symbol}=${toUi(p.owedB, b.decimals).toPrecision(5)}  cfg=${p.config.slice(0, 8)} L=${p.liquidity === '0' ? '0' : '>0'}`,
    )
  }
  for (const th of [0.01, 0.1, 1]) {
    console.log(`  pools >= $${th}: ${byPool.filter((x) => x.usd >= th).length}`)
  }
}

// ------------------------------------------------------------------- Orca claim
function txFits(ixs: TransactionInstruction[], payer: PublicKey): boolean {
  const tx = new Transaction()
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }))
  for (const ix of ixs) tx.add(ix)
  tx.feePayer = payer
  tx.recentBlockhash = PublicKey.default.toBase58()
  try {
    return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length <= MAX_TX_BYTES
  } catch {
    return false
  }
}

export interface ClaimOpts {
  payer: Keypair
  authority: Keypair
  recipient: PublicKey
  execute: boolean
  minUsd: number
  skipPools: Set<string>
  allowReserveDip?: boolean
}

export async function claimConfigFees(conn: Connection, scan: ScanResult, opts: ClaimOpts) {
  const { payer, authority, recipient, execute } = opts
  const recipientSigns = recipient.equals(payer.publicKey)
  const wsol = WSOL_MINT.toBase58()

  // Re-read every candidate pool right before building txs so amounts are never stale.
  const candidates = scan.owed.filter((p) => !opts.skipPools.has(p.pool))
  const fresh = await getManyAccounts(conn, candidates.map((p) => new PublicKey(p.pool)))
  const targets: PoolRow[] = []
  const hookSkipped: PoolRow[] = [] // transfer-hook mints need the hook's extra accounts on every transfer
  candidates.forEach((p, i) => {
    const acc = fresh[i]
    if (!acc) return
    const wp = parseWhirlpool(acc.data)
    const row = { ...p, owedA: wp.protocolFeeOwedA.toString(), owedB: wp.protocolFeeOwedB.toString() }
    if (row.owedA === '0' && row.owedB === '0') return
    if (poolUsd(row, scan.mints) < opts.minUsd) return
    if (scan.mints[row.mintA]?.hasTransferHook || scan.mints[row.mintB]?.hasTransferHook) {
      hookSkipped.push(row)
      return
    }
    targets.push(row)
  })
  targets.sort((a, b) => poolUsd(b, scan.mints) - poolUsd(a, scan.mints))

  // Which destination ATAs already exist?
  const destOf = (mint: string) => deriveAta(recipient, new PublicKey(mint), new PublicKey(scan.mints[mint]!.program))
  const destMints = [...new Set(targets.flatMap((p) => [p.mintA, p.mintB]))]
  const destInfos = await getManyAccounts(conn, destMints.map(destOf))
  const missing = new Set(destMints.filter((_, i) => !destInfos[i]))
  const rentEach = await withRetry('rent', () => conn.getMinimumBalanceForRentExemption(182))
  const payerBal = await withRetry('balance', () => conn.getBalance(payer.publicKey, 'confirmed'))
  const newAtas = [...missing].filter((m) => !(m === wsol && recipientSigns)).length

  console.log(`\n=== CLAIM PLAN (${execute ? 'EXECUTE' : 'DRY-RUN'}) ===`)
  console.log(`  pools to collect : ${targets.length}${opts.minUsd > 0 ? ` (>= $${opts.minUsd} sellable each)` : ''}`)
  console.log(`  sellable value   : $${targets.reduce((s, p) => s + poolUsd(p, scan.mints), 0).toFixed(2)}`)
  console.log(`  payer            : ${payer.publicKey.toBase58()} (${(payerBal / LAMPORTS_PER_SOL).toFixed(6)} SOL)`)
  console.log(`  recipient        : ${recipient.toBase58()}`)
  console.log(`  authority        : ${authority.publicKey.toBase58()}`)
  console.log(`  new token accts  : ${newAtas} (~${((newAtas * rentEach) / LAMPORTS_PER_SOL).toFixed(4)} SOL rent, refundable on close)`)
  for (const h of hookSkipped) {
    console.log(`  skipped (transfer-hook mint, $${poolUsd(h, scan.mints).toFixed(4)}): ${h.pool}`)
  }
  if (targets.length === 0) return { ok: 0, failed: [] as { pool: string; error: string }[] }

  // The keeper refills its gas tank out of the LP whenever the manager wallet drops under MIN_SOL_RESERVE, and it
  // counts that wallet in its equity/drawdown guards. A fee sweep must never be the thing that trips those.
  const spendLamports = newAtas * rentEach + targets.length * 10_000
  const reserveLamports = Number(process.env.MIN_SOL_RESERVE ?? '0.18') * LAMPORTS_PER_SOL
  if (payer.publicKey.equals(loadManagerKeypair().publicKey) && payerBal - spendLamports < reserveLamports) {
    console.log(
      `  !! payer is the keeper wallet and this spends ~${(spendLamports / LAMPORTS_PER_SOL).toFixed(4)} SOL, leaving it under ` +
        `MIN_SOL_RESERVE (${(reserveLamports / LAMPORTS_PER_SOL).toFixed(2)}): the keeper would refill from the LP.\n` +
        `     Use --payer <funded keypair>, raise --min-usd, or pass --allow-reserve-dip.`,
    )
    if (execute && !opts.allowReserveDip) throw new Error('refusing to execute: would dip the keeper gas tank (see above)')
  }

  const group = (p: PoolRow): TransactionInstruction[] => {
    const tpA = new PublicKey(scan.mints[p.mintA]!.program)
    const tpB = new PublicKey(scan.mints[p.mintB]!.program)
    const ixs: TransactionInstruction[] = []
    for (const [mint, tp] of [[p.mintA, tpA], [p.mintB, tpB]] as const) {
      // Missing ATAs are (idempotently) created in every tx that needs them, so each tx simulates standalone.
      // The WSOL account follows the keeper's own pattern: create → collect → close back to native SOL.
      if (missing.has(mint) || (mint === wsol && recipientSigns)) {
        ixs.push(createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, destOf(mint), recipient, new PublicKey(mint), tp))
      }
    }
    ixs.push(
      ixCollectProtocolFeesV2({
        config: new PublicKey(p.config),
        whirlpool: new PublicKey(p.pool),
        collectProtocolFeesAuthority: authority.publicKey,
        tokenMintA: new PublicKey(p.mintA),
        tokenMintB: new PublicKey(p.mintB),
        tokenVaultA: new PublicKey(p.vaultA),
        tokenVaultB: new PublicKey(p.vaultB),
        tokenDestinationA: destOf(p.mintA),
        tokenDestinationB: destOf(p.mintB),
        tokenProgramA: tpA,
        tokenProgramB: tpB,
      }),
    )
    return ixs
  }
  const finalize = (pools: PoolRow[], ixs: TransactionInstruction[]): TransactionInstruction[] => {
    const touchesWsol = pools.some((p) => p.mintA === wsol || p.mintB === wsol)
    if (!touchesWsol || !recipientSigns) return ixs
    return [...ixs, createCloseAccountInstruction(destOf(wsol), recipient, recipient, [], TOKEN_PROGRAM)]
  }

  // Greedy packing: as many pools per tx as fit in 1232 bytes (max 4, to stay well inside the CU budget).
  const batches: PoolRow[][] = []
  let cur: PoolRow[] = []
  for (const p of targets) {
    const trial = [...cur, p]
    if (trial.length <= 4 && txFits(finalize(trial, trial.flatMap(group)), payer.publicKey)) {
      cur = trial
    } else {
      if (cur.length > 0) batches.push(cur)
      cur = [p]
    }
  }
  if (cur.length > 0) batches.push(cur)
  console.log(`  transactions     : ${batches.length}\n`)

  const failed: { pool: string; error: string }[] = []
  let ok = 0
  const send = async (pools: PoolRow[]): Promise<void> => {
    const ixs = finalize(pools, pools.flatMap(group))
    const label = `sweep:proto(${pools.map((p) => p.pool.slice(0, 6)).join('+')})`
    try {
      await runTx(conn, ixs, payer, [authority], { cuLimit: Math.min(1_400_000, 40_000 + 110_000 * pools.length), execute, label })
      ok += pools.length
    } catch (e) {
      if (pools.length > 1) {
        // Isolate the bad pool instead of losing the whole batch.
        for (const p of pools) await send([p])
      } else {
        failed.push({ pool: pools[0]!.pool, error: String((e as Error).message).slice(0, 200) })
      }
    }
  }
  for (const b of batches) await send(b)

  console.log(`\n=== CLAIM ${execute ? 'RESULT' : 'DRY-RUN RESULT'}: ${ok}/${targets.length} pools ${execute ? 'collected' : 'simulate OK'}, ${failed.length} failed ===`)
  for (const f of failed) console.log(`  FAILED ${f.pool}: ${f.error}`)
  return { ok, failed }
}

// ------------------------------------------------------------------- Token-2022 withheld fees
// There is no cheap way to list Token-2022 mints by withdraw-withheld authority: the field sits at a variable TLV
// offset and the RPC refuses program-wide memcmp scans of Token-2022. So we build a candidate list instead and check
// each candidate's TransferFeeConfig exactly:
//   1. every mint in any pool under our WhirlpoolsConfigs   2. every Token-2022 mint our wallets hold an account for
//   3. the deployed toroSOL mint                            4. anything passed with --mint <address>
// A mint we control that was never pooled on our configs and never held by these wallets needs --mint.

interface T22Row {
  mint: string
  symbol: string
  decimals: number
  bps: number
  withdrawAuthority: string
  withheldInMint: string
  accounts: { pubkey: string; withheld: string }[]
  total: string
  priceUsd: number
  liquidityUsd: number
  holdersScanned: boolean
}

async function findWithheldTokenAccounts(conn: Connection, mint: PublicKey) {
  const accs = await withRetry(`getProgramAccounts(token accts ${mint.toBase58().slice(0, 8)})`, () =>
    conn.getProgramAccounts(TOKEN_2022_PROGRAM, {
      commitment: 'confirmed',
      filters: [{ memcmp: { offset: 0, bytes: mint.toBase58() } }],
    }),
  )
  const out: { pubkey: string; withheld: string }[] = []
  for (const { pubkey, account } of accs) {
    const d = account.data
    if (d.length <= 165 || d[165] !== 2) continue
    walkTlv(d, (type, body) => {
      if (type === 2 && body.length >= 8) {
        const w = body.readBigUInt64LE(0)
        if (w > 0n) out.push({ pubkey: pubkey.toBase58(), withheld: w.toString() })
      }
    })
  }
  return out
}

async function scanT22(conn: Connection, authorities: PublicKey[], seedMints: string[]): Promise<T22Row[]> {
  const candidates = new Set(seedMints)
  // Token-2022 mints our wallets hold an account for (token account layout: mint at bytes 0..32)
  for (const owner of authorities) {
    const held = await withRetry(`getTokenAccountsByOwner(${owner.toBase58().slice(0, 8)})`, () =>
      conn.getTokenAccountsByOwner(owner, { programId: TOKEN_2022_PROGRAM }, 'confirmed'),
    )
    for (const { account } of held.value) candidates.add(new PublicKey(account.data.subarray(0, 32)).toBase58())
  }
  const list = [...candidates]
  const infos = await getManyAccounts(conn, list.map((m) => new PublicKey(m)))
  const found = new Map<string, Buffer>()
  list.forEach((m, i) => {
    const acc = infos[i]
    if (acc && acc.owner.equals(TOKEN_2022_PROGRAM)) found.set(m, acc.data)
  })
  log(`[t22-scan] ${list.length} candidate mints → ${found.size} are Token-2022`)

  const ours = new Set(authorities.map((a) => a.toBase58()))
  const { epoch } = await withRetry('epoch', () => conn.getEpochInfo('confirmed'))
  const rows: T22Row[] = []
  for (const [mint, data] of found) {
    const tf = parseTransferFeeConfig(data)
    if (!tf || !ours.has(tf.withdrawAuthority.toBase58())) continue
    let accounts: { pubkey: string; withheld: string }[] = []
    let holdersScanned = true
    try {
      accounts = await findWithheldTokenAccounts(conn, new PublicKey(mint))
    } catch (e) {
      holdersScanned = false
      log(`[t22-scan] holder scan failed for ${mint}: ${(e as Error).message}`)
    }
    const total = accounts.reduce((s, a) => s + BigInt(a.withheld), 0n) + tf.withheldInMint
    rows.push({
      mint,
      symbol: mint.slice(0, 6),
      decimals: data[44]!,
      bps: BigInt(epoch) >= tf.newerEpoch ? tf.newerBps : tf.olderBps,
      withdrawAuthority: tf.withdrawAuthority.toBase58(),
      withheldInMint: tf.withheldInMint.toString(),
      accounts,
      total: total.toString(),
      priceUsd: 0,
      liquidityUsd: 0,
      holdersScanned,
    })
  }
  const meta: Record<string, MintMeta> = {}
  for (const r of rows) {
    meta[r.mint] = { program: TOKEN_2022_PROGRAM.toBase58(), decimals: r.decimals, symbol: r.symbol, priceUsd: 0, liquidityUsd: 0, transferFeeBps: r.bps, hasTransferHook: false }
  }
  await priceMints(meta)
  for (const r of rows) {
    r.symbol = meta[r.mint]!.symbol
    r.priceUsd = meta[r.mint]!.priceUsd
    r.liquidityUsd = meta[r.mint]!.liquidityUsd
  }
  rows.sort((a, b) => toUi(b.total, b.decimals) * b.priceUsd - toUi(a.total, a.decimals) * a.priceUsd)
  fs.writeFileSync(T22_SCAN_FILE, JSON.stringify({ scannedAt: new Date().toISOString(), rows }, null, 2))
  return rows
}

const t22Usd = (r: T22Row) => (r.liquidityUsd >= MIN_LIQUIDITY_USD ? toUi(r.total, r.decimals) * r.priceUsd : 0)

function printT22(rows: T22Row[], keeperMint: string | undefined) {
  console.log(`\n=== TOKEN-2022 MINTS WE HOLD WITHDRAW-WITHHELD AUTHORITY ON: ${rows.length} ===`)
  for (const r of rows) {
    const qty = toUi(r.total, r.decimals)
    const note = r.mint === keeperMint ? '  ← keeper burn-loop owns this' : !r.holdersScanned ? '  (holder scan failed: mint-level only)' : ''
    console.log(
      `  ${r.symbol.padEnd(12)} ${r.mint}  ${r.bps}bps  withheld=${qty.toPrecision(6)} (${r.accounts.length} accts + mint=${toUi(r.withheldInMint, r.decimals).toPrecision(4)})  $${(qty * r.priceUsd).toFixed(4)} liq=$${Math.round(r.liquidityUsd)}  auth=${r.withdrawAuthority.slice(0, 8)}${note}`,
    )
  }
  console.log(`  ---- sellable total: $${rows.reduce((s, r) => s + t22Usd(r), 0).toFixed(2)}`)
}

async function withdrawT22(
  conn: Connection,
  rows: T22Row[],
  signers: Map<string, Keypair>,
  opts: { payer: Keypair; execute: boolean; minUsd: number; skipMints: Set<string> },
) {
  let ok = 0
  const failed: string[] = []
  for (const r of rows) {
    if (opts.skipMints.has(r.mint) || BigInt(r.total) === 0n || t22Usd(r) < opts.minUsd) continue
    const auth = signers.get(r.withdrawAuthority)
    if (!auth) continue
    const mint = new PublicKey(r.mint)
    const dest = deriveAta(auth.publicKey, mint, TOKEN_2022_PROGRAM)
    const createDest = createAssociatedTokenAccountIdempotentInstruction(opts.payer.publicKey, dest, auth.publicKey, mint, TOKEN_2022_PROGRAM)
    const txs: TransactionInstruction[][] = []
    for (let i = 0; i < r.accounts.length; i += 20) {
      txs.push([
        createDest,
        ixWithdrawWithheldFromAccounts({ mint, destination: dest, authority: auth.publicKey, sources: r.accounts.slice(i, i + 20).map((a) => new PublicKey(a.pubkey)) }),
      ])
    }
    if (BigInt(r.withheldInMint) > 0n) txs.push([createDest, ixWithdrawWithheldFromMint({ mint, destination: dest, authority: auth.publicKey })])
    for (const [i, ixs] of txs.entries()) {
      try {
        await runTx(conn, ixs, opts.payer, [auth], { cuLimit: 400_000, execute: opts.execute, label: `sweep:t22-withheld(${r.symbol}#${i})` })
        ok += 1
      } catch (e) {
        failed.push(`${r.mint}#${i}: ${String((e as Error).message).slice(0, 160)}`)
      }
    }
  }
  console.log(`\n=== T22 WITHDRAW ${opts.execute ? 'RESULT' : 'DRY-RUN RESULT'}: ${ok} tx ${opts.execute ? 'confirmed' : 'simulate OK'}, ${failed.length} failed ===`)
  for (const f of failed) console.log(`  FAILED ${f}`)
}

// ------------------------------------------------------------------- CLI
async function main() {
  const argv = process.argv.slice(2)
  const cmd = argv[0]
  const flag = (name: string) => argv.includes(name)
  const opt = (name: string) => {
    const i = argv.indexOf(name)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const execute = flag('--execute')
  const minUsd = Number(opt('--min-usd') ?? '0')
  const conc = Number(opt('--conc') ?? '4')

  const conn = sweepConnection()
  const dep = loadDeployment()
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const payer = opt('--payer') ? loadKeypairFile(opt('--payer')!) : manager
  const recipient = opt('--to') ? new PublicKey(opt('--to')!) : payer.publicKey
  const includeKeeper = flag('--include-keeper')
  const keeperPools = new Set(includeKeeper ? [] : [dep?.whirlpool, dep?.usdcWhirlpool].filter((x): x is string => Boolean(x)))
  const keeperMints = new Set(includeKeeper || !dep?.mint ? [] : [dep.mint])

  switch (cmd) {
    case 'scan': {
      const scan = await scanConfigFees(conn, orcaAuth.publicKey, conc)
      printScan(scan, keeperPools)
      console.log(`\nsaved → ${path.relative(process.cwd(), SCAN_FILE)}`)
      break
    }
    case 'claim': {
      const scan = await scanConfigFees(conn, orcaAuth.publicKey, conc)
      printScan(scan, keeperPools)
      await claimConfigFees(conn, scan, {
        payer,
        authority: orcaAuth,
        recipient,
        execute,
        minUsd,
        skipPools: keeperPools,
        allowReserveDip: flag('--allow-reserve-dip'),
      })
      break
    }
    case 't22-scan':
    case 't22-withdraw': {
      const authorities = [orcaAuth, manager].filter((k, i, a) => a.findIndex((x) => x.publicKey.equals(k.publicKey)) === i)
      const seeds = new Set<string>(dep?.mint ? [dep.mint] : [])
      argv.forEach((a, i) => {
        if (a === '--mint' && argv[i + 1]) seeds.add(new PublicKey(argv[i + 1]!).toBase58())
      })
      // Candidate mints from every pool under our configs: reuse a scan from the last 24h, else run one.
      let scan = fs.existsSync(SCAN_FILE) ? (JSON.parse(fs.readFileSync(SCAN_FILE, 'utf-8')) as ScanResult) : null
      if (!scan?.allMints || Date.now() - Date.parse(scan.scannedAt) > 24 * 3600_000) {
        scan = await scanConfigFees(conn, orcaAuth.publicKey, conc)
      }
      for (const m of scan.allMints) seeds.add(m)
      const rows = await scanT22(conn, authorities.map((k) => k.publicKey), [...seeds])
      printT22(rows, includeKeeper ? undefined : dep?.mint)
      if (cmd === 't22-withdraw') {
        await withdrawT22(conn, rows, new Map(authorities.map((k) => [k.publicKey.toBase58(), k])), { payer, execute, minUsd, skipMints: keeperMints })
      }
      break
    }
    default:
      console.log(
        'Usage: bun run src/07_fee_sweep.ts <scan|claim|t22-scan|t22-withdraw> [--execute] [--min-usd n] [--payer keypair.json] [--to pubkey] [--mint addr] [--include-keeper] [--allow-reserve-dip] [--conc n]',
      )
  }
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(String((e as Error)?.stack ?? e).replace(/api-key=[\w-]+/g, 'api-key=…'))
    process.exit(1)
  })
}
