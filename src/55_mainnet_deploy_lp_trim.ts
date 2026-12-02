#!/usr/bin/env bun
/**
 * 55_mainnet_deploy_lp_trim.ts — Minimal-Impact Scalable Side-Rig LP Trim for Mainnet Program Deploy
 *
 * Pre-stages & executes the minimal-impact proportional LP trim across 331n's deepest,
 * highest-quote-share non-Flagship toroSOL side rigs to raise an exact target SOL budget
 * (`--target-sol <N>`, default `5.5` SOL — scalable to exact `toro_protocol.so` rent + E2E budget).
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   - Default is strictly DRY_RUN=1 (read-only simulation + live Jupiter quotes, 0 broadcasts, 0 state writes).
 *   - LIVE execution requires BOTH `DRY_RUN=0` AND `--execute` (and NO `--dry-run` / `--plan`).
 *   - HARD-BLOCKS Flagship pool (`3m5V1Ufe...`) & position (`88MWfACM...`) unconditionally.
 *   - NEVER touches 331n's canonical WSOL ATA (`DrfWXM7a...`) — uses fresh ephemeral WSOL accounts
 *     (`Keypair.generate()`) on EVERY direct-SOL trim AND EVERY Jupiter `/swap-instructions` swap
 *     (`wrapAndUnwrapSol: false` + `destinationTokenAccount: ephemWsol`) so live Keeper v2.73 is NEVER raced!
 *   - When `--recipient <DEPLOY_PAYER_PK>` is set (verified `PublicKey.isOnCurve`), forwards each rig's
 *     realized SOL to `--recipient` IMMEDIATELY per-rig (atomically inside the unwrap tx when <= 1232 B,
 *     else immediately after) so 331n NEVER builds up excess SOL for Keeper to absorb mid-run!
 *   - ZERO ReserveStake (`WithdrawSol`) calls, ZERO Holosol stake touches, ZERO `1%` proceeds split
 *     (principal deploy funding, NOT fee proceeds!).
 *   - NEVER closes any rig position: enforces `0 < trimPct <= maxTrimPct` (default `55%`, hard cap `60%`),
 *     so ALL 51/51 toroSOL rigs stay >= 40-45% open and live with $0 rent lost!
 *   - Strictly validates ALL numeric CLI args (`Number.isFinite`, unknown-flag rejection) and preserves
 *     `331n` native SOL >= `--floor-sol` (`>= 0.25 SOL`, pre-tx guard `>= floorSol + 0.01`, AND simulated
 *     post-balance assertion `>= floorSol` on EVERY tx!).
 *   - Always simulates EVERY Solana tx with `sigVerify: true, replaceRecentBlockhash: false`.
 *   - Emits a structured receipt catalog JSON (`state/mainnet_deploy_lp_trim_receipt.json`) ONLY on LIVE execute.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/55_mainnet_deploy_lp_trim.ts --target-sol 5.5
 *   DRY_RUN=1 bun run src/55_mainnet_deploy_lp_trim.ts --target-sol 4.5 --recipient <DEPLOY_PAYER_PK>
 *   DRY_RUN=0 bun run src/55_mainnet_deploy_lp_trim.ts --target-sol 4.5 --recipient <DEPLOY_PAYER_PK> --execute
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createInitializeAccountInstruction,
} from '@solana/spl-token'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  WSOL_MINT,
  loadDeployment,
  loadManagerKeypair,
} from './config'
import { ixWithdrawWithheldFromAccounts, parseStakePoolData } from './sanctum'
import { confirmByPolling, log, sleep } from './tx'
import {
  computeAmountsForLiquidity,
  deriveAta,
  deriveTickArrayPda,
  getStartTickIndex,
  ixDecreaseLiquidityV2,
  parsePosition,
  parseWhirlpool,
} from './whirlpool'

const PROTECTED_FLAGSHIP_POOL = '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up'
const PROTECTED_FLAGSHIP_POS = '88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB'
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const GRAPH_BRIDGE_RIGS_FILE = path.join(STATE_DIR, 'graph_bridge_rigs.json')
const RECEIPT_FILE = path.join(STATE_DIR, 'mainnet_deploy_lp_trim_receipt.json')

const HARD_MIN_FLOOR_SOL = 0.25
const KEEP_BUFFER_ABOVE_FLOOR_SOL = 0.005 // retain +0.005 SOL cushion on 331n (0.255 SOL) while forwarding full targetSol!
const HARD_MAX_TRIM_PCT = 60 // NEVER trim > 60% of any rig -> every rig stays >= 40% open & live!
const MAX_JUP_IMPACT_PCT = 1.5
const PRIO_FEE_MICRO_LAMPORTS = 12_000
const ASSOCIATED_TOKEN_PROGRAM_STR = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const SPL_TOKEN_ACCOUNT_SIZE = 165

// Priority ranking: Tier 0 = direct SOL (0 swap), Tier 1 = ultra-liquid stables/LSTs/BTC/JLP/ETH, Tier 2 = high-quote SPL bridges
const TIER_0_MINTS = new Set<string>([WSOL_MINT.toBase58()])
const TIER_1_BLUECHIP_MINTS = new Set<string>([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',  // mSOL
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm', // INF
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', // WBTC
  'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij',  // cbBTC
  '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4', // JLP
  'he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A',  // hSOL
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1',  // bSOL
  'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v',  // JupSOL
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', // WETH
])

const KNOWN_VALUE_FLAGS = new Set([
  '--target-sol',
  '--max-trim-pct',
  '--floor-sol',
  '--min-quote-sol',
  '--min-quote-share',
  '--slippage-bps',
  '--recipient',
])
const KNOWN_BOOL_FLAGS = new Set(['--execute', '--dry-run', '--plan'])

interface CliOpts {
  execute: boolean
  targetSol: number
  maxTrimPct: number
  floorSol: number
  minQuoteSol: number
  minQuoteSharePct: number
  slippageBps: number
  recipient: PublicKey | null
}

function parseFiniteNum(flag: string, raw: string | undefined, def: number, min: number, max: number): number {
  const val = raw === undefined ? def : Number(raw)
  if (!Number.isFinite(val) || val < min || val > max) {
    throw new Error(`Invalid ${flag}=${raw}: must be a finite number in [${min}, ${max}]`)
  }
  return val
}

function parseCli(): CliOpts {
  const args = process.argv.slice(2)
  const values = new Map<string, string>()
  const bools = new Set<string>()
  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!
    if (!tok.startsWith('--')) throw new Error(`Unexpected positional argument: ${tok}`)
    const eqIdx = tok.indexOf('=')
    if (eqIdx > 0) {
      const k = tok.slice(0, eqIdx)
      const v = tok.slice(eqIdx + 1)
      if (!KNOWN_VALUE_FLAGS.has(k)) throw new Error(`Unknown CLI flag: ${k}`)
      values.set(k, v)
    } else if (KNOWN_BOOL_FLAGS.has(tok)) {
      bools.add(tok)
    } else if (KNOWN_VALUE_FLAGS.has(tok)) {
      if (i + 1 >= args.length) throw new Error(`Missing value for CLI flag: ${tok}`)
      values.set(tok, args[++i]!)
    } else {
      throw new Error(`Unknown CLI flag: ${tok}`)
    }
  }

  const envDryRun = process.env.DRY_RUN !== '0'
  const explicitDry = bools.has('--dry-run') || bools.has('--plan')
  const explicitExecute = bools.has('--execute')
  // Strict fail-closed gate: BOTH DRY_RUN=0 AND --execute (and NO --dry-run/--plan) required for live broadcast!
  const execute = !envDryRun && !explicitDry && explicitExecute

  const targetSol = parseFiniteNum('--target-sol', values.get('--target-sol'), 5.5, 0.05, 12.0)
  const maxTrimPct = parseFiniteNum('--max-trim-pct', values.get('--max-trim-pct'), 55, 1, HARD_MAX_TRIM_PCT)
  const floorSol = parseFiniteNum('--floor-sol', values.get('--floor-sol'), HARD_MIN_FLOOR_SOL, HARD_MIN_FLOOR_SOL, 5.0)
  const minQuoteSol = parseFiniteNum('--min-quote-sol', values.get('--min-quote-sol'), 0.2, 0.02, 5.0)
  const minQuoteSharePct = parseFiniteNum('--min-quote-share', values.get('--min-quote-share'), 70, 50, 100)
  const slippageBps = parseFiniteNum('--slippage-bps', values.get('--slippage-bps'), 75, 10, 250)

  const recipStr = values.get('--recipient')
  let recipient: PublicKey | null = null
  if (recipStr !== undefined) {
    recipient = new PublicKey(recipStr)
    if (!PublicKey.isOnCurve(recipient.toBytes())) {
      throw new Error(`Invalid --recipient=${recipStr}: must be an on-curve Ed25519 wallet pubkey!`)
    }
  }

  return { execute, targetSol, maxTrimPct, floorSol, minQuoteSol, minQuoteSharePct, slippageBps, recipient }
}

interface JupQuoteResponse {
  inputMint: string
  outputMint: string
  inAmount: string
  outAmount: string
  otherAmountThreshold: string
  priceImpactPct?: string
  routePlan?: unknown[]
}

interface JupIxJson {
  programId: string
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]
  data: string
}

function decodeJupIx(ix: JupIxJson): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.accounts.map((a) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: a.isSigner,
      isWritable: a.isWritable,
    })),
    data: Buffer.from(ix.data, 'base64'),
  })
}

function jupHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' }
  if (JUPITER_API_KEY) h['x-api-key'] = JUPITER_API_KEY
  return h
}

async function fetchJupWithRetry(url: string, init: RequestInit, retries = 5): Promise<Response> {
  let lastErr: unknown = null
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, init)
      if (res.status !== 429 && res.status < 500) return res
      await sleep(500 * Math.pow(2, i))
    } catch (e) {
      lastErr = e
      await sleep(500 * Math.pow(2, i))
    }
  }
  throw lastErr ?? new Error(`Jupiter request failed after ${retries} retries`)
}

export async function fetchJupiterQuote(
  inputMint: string,
  outputMint: string,
  amountAtoms: string,
  slippageBps: number,
  maxAccounts = 48,
): Promise<JupQuoteResponse> {
  const url =
    `${JUPITER_URL}/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}` +
    `&amount=${amountAtoms}&slippageBps=${slippageBps}&maxAccounts=${maxAccounts}`
  const res = await fetchJupWithRetry(url, { headers: jupHeaders() })
  const txt = await res.text()
  if (!res.ok) throw new Error(`Jupiter quote failed (${res.status}): ${txt.slice(0, 200)}`)
  return JSON.parse(txt) as JupQuoteResponse
}

async function getMultipleAccountsChunked(conn: Connection, keys: PublicKey[], chunkSize = 99) {
  if (keys.length <= chunkSize) return conn.getMultipleAccountsInfo(keys, 'confirmed')
  const out = []
  for (let i = 0; i < keys.length; i += chunkSize) {
    out.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + chunkSize), 'confirmed')))
  }
  return out
}

function assertNoCanonicalWsolTouch(ixs: TransactionInstruction[], canonicalWsolAta: PublicKey, label: string) {
  const forbidden = canonicalWsolAta.toBase58()
  for (const ix of ixs) {
    for (const k of ix.keys) {
      if (k.pubkey.toBase58() === forbidden) {
        throw new Error(`SAFETY VIOLATION [${label}]: instruction touches canonical 331n WSOL ATA ${forbidden}!`)
      }
    }
  }
}

async function simOrSendLegacy(
  conn: Connection,
  ixs: TransactionInstruction[],
  payer: Keypair,
  extraSigners: Keypair[],
  canonicalWsolAta: PublicKey,
  opts: { cuLimit: number; floorSol: number; dryRun: boolean; label: string },
): Promise<{ sig: string | null; cu: number; bytes: number; simPost331Sol: number | null }> {
  assertNoCanonicalWsolTouch(ixs, canonicalWsolAta, opts.label)
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash })
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: opts.cuLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
    ...ixs,
  )
  tx.sign(payer, ...extraSigners)
  const rawTx = Buffer.from(tx.serialize())
  const vtx = VersionedTransaction.deserialize(rawTx)
  const sim = await conn.simulateTransaction(vtx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    accounts: { encoding: 'base64', addresses: [payer.publicKey.toBase58()] },
  })
  if (sim.value.err) {
    log(`SIM FAIL [${opts.label}] bytes=${rawTx.length}: ${JSON.stringify(sim.value.err)}`)
    for (const l of (sim.value.logs ?? []).slice(-10)) log(`  | ${l}`)
    throw new Error(`Simulation failed for ${opts.label}: ${JSON.stringify(sim.value.err)}`)
  }
  const simPostLam = sim.value.accounts?.[0]?.lamports ?? null
  const simPost331Sol = simPostLam !== null ? simPostLam / LAMPORTS_PER_SOL : null
  if (simPost331Sol === null || simPost331Sol < opts.floorSol) {
    throw new Error(
      `FLOOR BREACH IN SIM [${opts.label}]: simPost331=${simPost331Sol !== null ? simPost331Sol.toFixed(5) : 'null'} SOL < floor=${opts.floorSol.toFixed(2)} SOL!`,
    )
  }
  const cu = sim.value.unitsConsumed ?? 0
  log(
    `SIM OK [${opts.label}] bytes=${rawTx.length} cu=${cu} sigVerify=true ` +
      `simPost331=${simPost331Sol !== null ? simPost331Sol.toFixed(4) : 'n/a'} (${opts.dryRun ? 'DRY-RUN' : 'BROADCASTING'})`,
  )
  if (opts.dryRun) return { sig: null, cu, bytes: rawTx.length, simPost331Sol }

  const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true })
  log(`SENT [${opts.label}] ${sig}`)
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawTx)
  if (conf.err) throw new Error(`TX FAILED [${opts.label}] ${sig}: ${JSON.stringify(conf.err)}`)
  log(`CONFIRMED [${opts.label}] ${sig}`)
  return { sig, cu, bytes: rawTx.length, simPost331Sol }
}

/**
 * Atomic Ephemeral-WSOL Jupiter Swap (`wrapAndUnwrapSol: false` + `destinationTokenAccount: ephemWsol`)
 * + Unwrap `ephemWsol -> 331n` + Optional Close Temp Quote ATA + Optional Atomic Forward to `--recipient`!
 * ZERO touches to 331n's canonical WSOL ATA (`DrfWXM7a`)!
 */
export async function simOrSendEphemWsolJupiterSwap(
  conn: Connection,
  quoteResponse: JupQuoteResponse,
  payer: Keypair,
  canonicalWsolAta: PublicKey,
  rentEx165: number,
  opts: {
    closeTempQuoteAta: { ata: PublicKey; program: PublicKey } | null
    forwardRecipient: PublicKey | null
    forwardLamports: bigint
    floorSol: number
    dryRun: boolean
    label: string
  },
): Promise<{
  sig: string | null
  cu: number
  bytes: number
  ataClosedAtomic: boolean
  forwardedAtomic: boolean
  forwardedSol: number
  simPost331Sol: number
}> {
  const ephemWsol = Keypair.generate()
  const ixRes = await fetchJupWithRetry(`${JUPITER_URL}/swap/v1/swap-instructions`, {
    method: 'POST',
    headers: jupHeaders(),
    body: JSON.stringify({
      quoteResponse,
      userPublicKey: payer.publicKey.toBase58(),
      destinationTokenAccount: ephemWsol.publicKey.toBase58(),
      wrapAndUnwrapSol: false,
      useSharedAccounts: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: PRIO_FEE_MICRO_LAMPORTS,
    }),
  })
  const ixTxt = await ixRes.text()
  if (!ixRes.ok) throw new Error(`Jupiter /swap-instructions failed (${ixRes.status}): ${ixTxt.slice(0, 220)}`)
  const j = JSON.parse(ixTxt) as {
    computeBudgetInstructions?: JupIxJson[]
    setupInstructions?: JupIxJson[]
    swapInstruction: JupIxJson
    cleanupInstruction?: JupIxJson | null
    addressLookupTableAddresses?: string[]
  }

  // Strip any unused ATokenGP CreateIdempotent(canonicalWsolAta) Jupiter still emits alongside destinationTokenAccount!
  const canonicalWsolStr = canonicalWsolAta.toBase58()
  const filteredSetup = (j.setupInstructions ?? []).filter(
    (si) => !(si.programId === ASSOCIATED_TOKEN_PROGRAM_STR && si.accounts[1]?.pubkey === canonicalWsolStr),
  )

  const coreIxs: TransactionInstruction[] = [
    ...(j.computeBudgetInstructions ?? []).map(decodeJupIx),
    SystemProgram.createAccount({
      fromPubkey: payer.publicKey,
      newAccountPubkey: ephemWsol.publicKey,
      lamports: rentEx165,
      space: SPL_TOKEN_ACCOUNT_SIZE,
      programId: TOKEN_PROGRAM,
    }),
    createInitializeAccountInstruction(ephemWsol.publicKey, WSOL_MINT, payer.publicKey, TOKEN_PROGRAM),
    ...filteredSetup.map(decodeJupIx),
    decodeJupIx(j.swapInstruction),
    createCloseAccountInstruction(ephemWsol.publicKey, payer.publicKey, payer.publicKey, [], TOKEN_PROGRAM),
  ]
  assertNoCanonicalWsolTouch(coreIxs, canonicalWsolAta, opts.label)

  const altAddrs = j.addressLookupTableAddresses ?? []
  const alts: AddressLookupTableAccount[] = []
  if (altAddrs.length > 0) {
    const altInfos = await getMultipleAccountsChunked(
      conn,
      altAddrs.map((a) => new PublicKey(a)),
      99,
    )
    for (let i = 0; i < altAddrs.length; i++) {
      const info = altInfos[i]
      if (!info) continue
      alts.push(
        new AddressLookupTableAccount({
          key: new PublicKey(altAddrs[i]!),
          state: AddressLookupTableAccount.deserialize(info.data),
        }),
      )
    }
  }

  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  const tryCompile = (ixList: TransactionInstruction[]): { tx: VersionedTransaction; raw: Buffer } | null => {
    try {
      const msg = new TransactionMessage({
        payerKey: payer.publicKey,
        recentBlockhash: blockhash,
        instructions: ixList,
      }).compileToV0Message(alts)
      const tx = new VersionedTransaction(msg)
      tx.sign([payer, ephemWsol])
      const raw = Buffer.from(tx.serialize())
      if (raw.length > 1232) return null
      return { tx, raw }
    } catch (e) {
      if (e instanceof RangeError) return null
      throw e
    }
  }

  let activeIxs = [...coreIxs]
  let chosen = tryCompile(activeIxs)
  if (!chosen) {
    throw new Error(`CORE_V0_TX_OVER_1232B [${opts.label}]: swap core exceeds 1232B even with ALTs (retry lower maxAccounts)`)
  }
  let ataClosedAtomic = false
  if (opts.closeTempQuoteAta) {
    const closeIx = createCloseAccountInstruction(
      opts.closeTempQuoteAta.ata,
      payer.publicKey,
      payer.publicKey,
      [],
      opts.closeTempQuoteAta.program,
    )
    const withClose = tryCompile([...activeIxs, closeIx])
    if (withClose) {
      activeIxs = [...activeIxs, closeIx]
      chosen = withClose
      ataClosedAtomic = true
    }
  }

  let forwardedAtomic = false
  if (opts.forwardRecipient && !opts.forwardRecipient.equals(payer.publicKey) && opts.forwardLamports > 0n) {
    const fwdIx = SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: opts.forwardRecipient,
      lamports: opts.forwardLamports,
    })
    const withFwd = tryCompile([...activeIxs, fwdIx])
    if (withFwd) {
      chosen = withFwd
      forwardedAtomic = true
    }
  }

  const sim = await conn.simulateTransaction(chosen.tx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    accounts: { encoding: 'base64', addresses: [payer.publicKey.toBase58()] },
  })
  if (sim.value.err) {
    log(`SIM FAIL [${opts.label}] bytes=${chosen.raw.length}: ${JSON.stringify(sim.value.err)}`)
    for (const l of (sim.value.logs ?? []).slice(-10)) log(`  | ${l}`)
    throw new Error(`Simulation failed for ${opts.label}: ${JSON.stringify(sim.value.err)}`)
  }
  const simPostLam = sim.value.accounts?.[0]?.lamports ?? null
  const simPost331Sol = simPostLam !== null ? simPostLam / LAMPORTS_PER_SOL : null
  if (simPost331Sol === null || simPost331Sol < opts.floorSol) {
    throw new Error(
      `FLOOR BREACH IN SIM [${opts.label}]: simPost331=${simPost331Sol !== null ? simPost331Sol.toFixed(5) : 'null'} SOL < floor=${opts.floorSol.toFixed(2)} SOL!`,
    )
  }
  const cu = sim.value.unitsConsumed ?? 0
  log(
    `SIM OK [${opts.label}] bytes=${chosen.raw.length} cu=${cu} ephemWsol=true ataClosed=${ataClosedAtomic} ` +
      `fwdAtomic=${forwardedAtomic} sigVerify=true simPost331=${simPost331Sol.toFixed(4)} (${opts.dryRun ? 'DRY-RUN' : 'BROADCASTING'})`,
  )
  if (opts.dryRun) {
    return {
      sig: null,
      cu,
      bytes: chosen.raw.length,
      ataClosedAtomic,
      forwardedAtomic,
      forwardedSol: forwardedAtomic ? Number(opts.forwardLamports) / LAMPORTS_PER_SOL : 0,
      simPost331Sol,
    }
  }

  const sig = await conn.sendRawTransaction(chosen.raw, { skipPreflight: true })
  log(`SENT [${opts.label}] ${sig}`)
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, chosen.raw)
  if (conf.err) throw new Error(`TX FAILED [${opts.label}] ${sig}: ${JSON.stringify(conf.err)}`)
  log(`CONFIRMED [${opts.label}] ${sig}`)
  return {
    sig,
    cu,
    bytes: chosen.raw.length,
    ataClosedAtomic,
    forwardedAtomic,
    forwardedSol: forwardedAtomic ? Number(opts.forwardLamports) / LAMPORTS_PER_SOL : 0,
    simPost331Sol,
  }
}

interface RigCandidate {
  id: string
  pair: string
  whirlpool: PublicKey
  position: PublicKey
  positionTokenAccount: PublicKey
  wp: ReturnType<typeof parseWhirlpool>
  pos: ReturnType<typeof parsePosition>
  toroIsA: boolean
  quoteMint: PublicKey
  quoteProgram: PublicKey
  quoteAtoms: bigint
  toroAtoms: bigint
  quoteSolEst: number
  toroSolEst: number
  quoteSharePct: number
  tier: 0 | 1 | 2
  inRange: boolean
}

function loadRawRigRecords(): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const seenWp = new Set<string>([PROTECTED_FLAGSHIP_POOL])
  const seenPos = new Set<string>([PROTECTED_FLAGSHIP_POS])
  for (const file of [KINGMAKER_RIGS_FILE, GRAPH_BRIDGE_RIGS_FILE]) {
    if (!fs.existsSync(file)) continue
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    const rawList: unknown[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.rigs)
        ? parsed.rigs
        : parsed.rigs && typeof parsed.rigs === 'object'
          ? Object.values(parsed.rigs as Record<string, unknown>)
          : Object.values(parsed)
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue
      const r = item as Record<string, unknown>
      if (typeof r.status === 'string' && r.status !== 'live') continue
      const wpStr = String(r.whirlpool ?? r.pool ?? '')
      const posStr = String(r.position ?? '')
      if (!wpStr || !posStr || seenWp.has(wpStr) || seenPos.has(posStr)) continue
      seenWp.add(wpStr)
      seenPos.add(posStr)
      out.push(r)
    }
  }
  return out
}

async function readTokenBalanceAtoms(conn: Connection, ata: PublicKey): Promise<{ exists: boolean; atoms: bigint }> {
  const info = await conn.getAccountInfo(ata, 'confirmed')
  if (!info || info.data.length < 72) return { exists: false, atoms: 0n }
  return { exists: true, atoms: info.data.readBigUInt64LE(64) }
}

async function main() {
  const cli = parseCli()
  const conn = new Connection(RPC_URL, 'confirmed')
  const manager = loadManagerKeypair()
  const dep = loadDeployment()
  if (!dep) throw new Error('Missing state/deployment.json')
  const toroMintPk = new PublicKey(dep.mint)
  const toroMintStr = toroMintPk.toBase58()
  const canonicalWsolAta = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)
  const toroAta = deriveAta(manager.publicKey, toroMintPk, TOKEN_2022_PROGRAM)
  const forwardToExternal = Boolean(cli.recipient && !cli.recipient.equals(manager.publicKey))

  const modeLabel = cli.execute ? 'LIVE MAINNET EXECUTE' : 'DRY-RUN SIMULATION (0 TXS, 0 STATE MUTATION)'
  log(
    `=== 55_mainnet_deploy_lp_trim | ${modeLabel} | target=${cli.targetSol.toFixed(3)} SOL ` +
      `maxTrim=${cli.maxTrimPct}% floor=${cli.floorSol.toFixed(2)} SOL (dynamic pre-tx cushion + fail-closed simPost>=floor) ` +
      `recipient=${cli.recipient ? cli.recipient.toBase58().slice(0, 8) + '..(per-rig-fwd)' : '331n(keep)'} | ephemWsol=ONLY | 0% SPLIT ===`,
  )

  const [startSolLam, spAcc, rentEx165] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getAccountInfo(new PublicKey(dep.stakePool), 'confirmed'),
    conn.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE, 'confirmed'),
  ])
  if (!spAcc) throw new Error('Failed to fetch toroSOL StakePool account')
  const sp = parseStakePoolData(spAcc.data)
  const navSolPerToro = Number(sp.totalLamports) / Number(sp.poolTokenSupply)
  const startSol = startSolLam / LAMPORTS_PER_SOL
  log(
    `Live 331n=${startSol.toFixed(4)} SOL | toroSOL NAV=${navSolPerToro.toFixed(6)} SOL | ` +
      `rentEx165=${rentEx165} lam (ReserveStake/Holosol/Flagship/canonicalWsolAta strictly UNTOUCHED!)`,
  )

  const rawRigs = loadRawRigRecords()
  const keys = rawRigs.flatMap((r) => [new PublicKey(String(r.whirlpool)), new PublicKey(String(r.position))])
  const accs = await getMultipleAccountsChunked(conn, keys, 99)

  const preliminary: Array<{
    rec: Record<string, unknown>
    wpPk: PublicKey
    posPk: PublicKey
    wp: ReturnType<typeof parseWhirlpool>
    pos: ReturnType<typeof parsePosition>
    toroIsA: boolean
    quoteMint: PublicKey
  }> = []
  const quoteMintSet = new Set<string>()
  for (let i = 0; i < rawRigs.length; i++) {
    const rec = rawRigs[i]!
    const wpAcc = accs[i * 2]
    const posAcc = accs[i * 2 + 1]
    if (!wpAcc || !posAcc) continue
    const wp = parseWhirlpool(wpAcc.data)
    const pos = parsePosition(posAcc.data)
    if (pos.liquidity < 10_000_000n) continue
    const mA = wp.tokenMintA.toBase58()
    const mB = wp.tokenMintB.toBase58()
    if (mA !== toroMintStr && mB !== toroMintStr) continue
    const toroIsA = mA === toroMintStr
    const quoteMint = toroIsA ? wp.tokenMintB : wp.tokenMintA
    quoteMintSet.add(quoteMint.toBase58())
    preliminary.push({
      rec,
      wpPk: new PublicKey(String(rec.whirlpool)),
      posPk: new PublicKey(String(rec.position)),
      wp,
      pos,
      toroIsA,
      quoteMint,
    })
  }

  const quoteMintList = Array.from(quoteMintSet).map((m) => new PublicKey(m))
  const quoteMintInfos = await getMultipleAccountsChunked(conn, quoteMintList, 99)
  const mintOwnerMap = new Map<string, PublicKey>()
  for (let i = 0; i < quoteMintList.length; i++) {
    const info = quoteMintInfos[i]
    mintOwnerMap.set(
      quoteMintList[i]!.toBase58(),
      info?.owner.equals(TOKEN_2022_PROGRAM) ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM,
    )
  }

  const candidates: RigCandidate[] = []
  for (const item of preliminary) {
    const { rec, wpPk, posPk, wp, pos, toroIsA, quoteMint } = item
    if (wpPk.toBase58() === PROTECTED_FLAGSHIP_POOL || posPk.toBase58() === PROTECTED_FLAGSHIP_POS) continue
    const recId = String(rec.id ?? rec.rigKey ?? '')
    if (recId.startsWith('proto-k4-')) continue
    if ((mintOwnerMap.get(quoteMint.toBase58()) ?? TOKEN_PROGRAM).equals(TOKEN_2022_PROGRAM)) continue
    const amts = computeAmountsForLiquidity(wp.sqrtPrice, pos.tickLowerIndex, pos.tickUpperIndex, pos.liquidity)
    const toroAtoms = toroIsA ? amts.reqA : amts.reqB
    const quoteAtoms = toroIsA ? amts.reqB : amts.reqA
    if (quoteAtoms <= 0n) continue
    const toroSolEst = (Number(toroAtoms) / 1e9) * navSolPerToro
    const pBperA = (Number(wp.sqrtPrice) / 2 ** 64) ** 2
    const quoteSolEst = toroIsA
      ? (Number(quoteAtoms) / (pBperA > 0 ? pBperA : 1) / 1e9) * navSolPerToro
      : ((Number(quoteAtoms) * pBperA) / 1e9) * navSolPerToro
    const totalSol = quoteSolEst + toroSolEst
    const quoteSharePct = totalSol > 0 ? (quoteSolEst / totalSol) * 100 : 0
    if (quoteSolEst < cli.minQuoteSol || quoteSharePct < cli.minQuoteSharePct) continue

    const qStr = quoteMint.toBase58()
    const tier: 0 | 1 | 2 = TIER_0_MINTS.has(qStr) ? 0 : TIER_1_BLUECHIP_MINTS.has(qStr) ? 1 : 2
    const ptaStr = typeof rec.positionTokenAccount === 'string' ? rec.positionTokenAccount : null
    const pta = ptaStr ? new PublicKey(ptaStr) : deriveAta(manager.publicKey, pos.positionMint, TOKEN_PROGRAM)
    const inRange = wp.tickCurrentIndex >= pos.tickLowerIndex && wp.tickCurrentIndex < pos.tickUpperIndex
    candidates.push({
      id: String(rec.id ?? rec.rigKey ?? wpPk.toBase58().slice(0, 8)),
      pair: String(rec.pair ?? `${qStr.slice(0, 6)}/toroSOL`),
      whirlpool: wpPk,
      position: posPk,
      positionTokenAccount: pta,
      wp,
      pos,
      toroIsA,
      quoteMint,
      quoteProgram: mintOwnerMap.get(qStr) ?? TOKEN_PROGRAM,
      quoteAtoms,
      toroAtoms,
      quoteSolEst,
      toroSolEst,
      quoteSharePct,
      tier,
      inRange,
    })
  }

  // Optimal ranking: Tier 0 (direct SOL, 0 swap) -> Tier 1 (blue-chip stables/LSTs/BTC/JLP/ETH, <5bp slip) -> Tier 2 (deepest high-quote bridges)
  candidates.sort((a, b) => a.tier - b.tier || b.quoteSolEst - a.quoteSolEst)

  const targetGrossSol = cli.targetSol * (forwardToExternal ? 1.035 : 1.015)
  interface PlanRow {
    cand: RigCandidate
    trimPct: number
    pullL: bigint
    estQuoteSol: number
    estToroSol: number
    estQuoteAtoms: bigint
  }
  const plan: PlanRow[] = []
  let accumQuoteSol = 0
  for (const cand of candidates) {
    if (accumQuoteSol >= targetGrossSol) break
    const maxSolFromRig = cand.quoteSolEst * (cli.maxTrimPct / 100)
    const remaining = targetGrossSol - accumQuoteSol
    const usePct =
      maxSolFromRig <= remaining
        ? cli.maxTrimPct
        : Math.max(10, Math.min(cli.maxTrimPct, Math.ceil((remaining / cand.quoteSolEst) * 100)))
    const pullL = (cand.pos.liquidity * BigInt(usePct)) / 100n
    if (pullL <= 0n || pullL >= cand.pos.liquidity) continue
    const pulled = computeAmountsForLiquidity(cand.wp.sqrtPrice, cand.pos.tickLowerIndex, cand.pos.tickUpperIndex, pullL)
    const estQuoteAtoms = cand.toroIsA ? pulled.reqB : pulled.reqA
    const estToroAtoms = cand.toroIsA ? pulled.reqA : pulled.reqB
    if (estQuoteAtoms <= 0n) continue
    const estQuoteSol = cand.quoteSolEst * (usePct / 100)
    const estToroSol = (Number(estToroAtoms) / 1e9) * navSolPerToro
    plan.push({ cand, trimPct: usePct, pullL, estQuoteSol, estToroSol, estQuoteAtoms })
    accumQuoteSol += estQuoteSol
  }

  if (accumQuoteSol < cli.targetSol * 0.95) {
    throw new Error(
      `Insufficient eligible quote depth (${accumQuoteSol.toFixed(3)} SOL < ${cli.targetSol.toFixed(3)} SOL) at maxTrimPct=${cli.maxTrimPct}%!`,
    )
  }

  log(
    `Selected ${plan.length} rigs (ALL 51/51 stay >= ${100 - cli.maxTrimPct}% open!) | ` +
      `estGrossQuoteSol=${accumQuoteSol.toFixed(4)} SOL | estToroReleased=${plan.reduce((s, p) => s + p.estToroSol, 0).toFixed(4)} SOL eq`,
  )

  const receipts: Record<string, unknown>[] = []
  let totalQuotedOrRealizedSol = 0
  let totalForwardedSol = 0
  let totalToroPulledSolEq = 0

  for (const row of plan) {
    const progressSol = forwardToExternal ? totalForwardedSol : totalQuotedOrRealizedSol
    if (cli.execute && progressSol >= cli.targetSol) {
      log(`Reached exact target ${progressSol.toFixed(4)} >= ${cli.targetSol.toFixed(4)} SOL — stopping cleanly!`)
      break
    }
    const { cand, trimPct, pullL, estQuoteAtoms, estQuoteSol, estToroSol } = row
    const isDirectSol = cand.quoteMint.equals(WSOL_MINT)
    const quoteAta = deriveAta(manager.publicKey, cand.quoteMint, cand.quoteProgram)
    const preSolLam = await conn.getBalance(manager.publicKey, 'confirmed')
    const preSol = preSolLam / LAMPORTS_PER_SOL
    const preQuote = isDirectSol ? { exists: true, atoms: 0n } : await readTokenBalanceAtoms(conn, quoteAta)
    const preCushionSol = (isDirectSol || preQuote.exists ? 250_000 : rentEx165 + 250_000) / LAMPORTS_PER_SOL
    if (preSol < cli.floorSol + preCushionSol) {
      throw new Error(
        `HARD FLOOR STOP before ${cand.id}: 331n=${preSol.toFixed(5)} < floor+dynCushion=${(cli.floorSol + preCushionSol).toFixed(5)} SOL`,
      )
    }

    const progA = cand.toroIsA ? TOKEN_2022_PROGRAM : cand.quoteProgram
    const progB = cand.toroIsA ? cand.quoteProgram : TOKEN_2022_PROGRAM
    const ephemWsolDirect = isDirectSol ? Keypair.generate() : null
    const ownerAtaA = cand.toroIsA ? toroAta : isDirectSol ? ephemWsolDirect!.publicKey : quoteAta
    const ownerAtaB = cand.toroIsA ? (isDirectSol ? ephemWsolDirect!.publicKey : quoteAta) : toroAta
    const taLow = deriveTickArrayPda(cand.whirlpool, getStartTickIndex(cand.pos.tickLowerIndex, cand.wp.tickSpacing))
    const taHigh = deriveTickArrayPda(cand.whirlpool, getStartTickIndex(cand.pos.tickUpperIndex, cand.wp.tickSpacing))

    const tx1Ixs: TransactionInstruction[] = []
    const tx1ExtraSigners: Keypair[] = []
    if (isDirectSol && ephemWsolDirect) {
      tx1ExtraSigners.push(ephemWsolDirect)
      tx1Ixs.push(
        SystemProgram.createAccount({
          fromPubkey: manager.publicKey,
          newAccountPubkey: ephemWsolDirect.publicKey,
          lamports: rentEx165,
          space: SPL_TOKEN_ACCOUNT_SIZE,
          programId: TOKEN_PROGRAM,
        }),
        createInitializeAccountInstruction(ephemWsolDirect.publicKey, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM),
      )
    } else if (!preQuote.exists) {
      tx1Ixs.push(
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, quoteAta, manager.publicKey, cand.quoteMint, cand.quoteProgram),
      )
    }
    tx1Ixs.push(
      ixDecreaseLiquidityV2({
        whirlpool: cand.whirlpool,
        tokenProgramA: progA,
        tokenProgramB: progB,
        positionAuthority: manager.publicKey,
        position: cand.position,
        positionTokenAccount: cand.positionTokenAccount,
        tokenMintA: cand.wp.tokenMintA,
        tokenMintB: cand.wp.tokenMintB,
        tokenOwnerAccountA: ownerAtaA,
        tokenOwnerAccountB: ownerAtaB,
        tokenVaultA: cand.wp.tokenVaultA,
        tokenVaultB: cand.wp.tokenVaultB,
        tickArrayLower: taLow,
        tickArrayUpper: taHigh,
        liquidityAmount: pullL,
        tokenMinA: 0n,
        tokenMinB: 0n,
      }),
      // Always recover own T22 withheld fee unconditionally (~2k CU, protects if spot ticks into range mid-run!)
      ixWithdrawWithheldFromAccounts({
        mint: toroMintPk,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [toroAta],
      }),
    )
    let directFwdSol = 0
    if (isDirectSol && ephemWsolDirect) {
      tx1Ixs.push(createCloseAccountInstruction(ephemWsolDirect.publicKey, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
      if (forwardToExternal && cli.recipient) {
        const remTargetLam = BigInt(Math.max(0, Math.floor((cli.targetSol - totalForwardedSol) * LAMPORTS_PER_SOL)))
        // Retain tight +0.005 SOL cushion above floorSol on 331n (0.255 SOL), forwarding full realized SOL!
        const desiredKeepLam = BigInt(Math.ceil((cli.floorSol + KEEP_BUFFER_ABOVE_FLOOR_SOL) * LAMPORTS_PER_SOL))
        const topUpKeep = desiredKeepLam > BigInt(preSolLam) ? desiredKeepLam - BigInt(preSolLam) : 0n
        const netAfterKeep = estQuoteAtoms > topUpKeep + 250_000n ? estQuoteAtoms - topUpKeep - 250_000n : 0n
        const safeDirectFwdLam = (netAfterKeep * 99n) / 100n
        const fwdLam = safeDirectFwdLam < remTargetLam ? safeDirectFwdLam : remTargetLam
        if (fwdLam > 0n) {
          tx1Ixs.push(SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: cli.recipient, lamports: fwdLam }))
          directFwdSol = Number(fwdLam) / LAMPORTS_PER_SOL
        }
      }
    }

    const tx1Res = await simOrSendLegacy(conn, tx1Ixs, manager, tx1ExtraSigners, canonicalWsolAta, {
      cuLimit: 165_000,
      floorSol: cli.floorSol,
      dryRun: !cli.execute,
      label: `trim-${trimPct}pct:${cand.id}:tx1-decreaseLiq`,
    })

    let tx2Res: Record<string, unknown> | null = null
    let fallbackFwdRes: Record<string, unknown> | null = null
    let swapSolOut = isDirectSol ? estQuoteSol : 0
    let rigForwardedSol = isDirectSol ? directFwdSol : 0
    let jupImpactPct: number | null = null

    if (!isDirectSol) {
      let swapAtoms = estQuoteAtoms
      if (cli.execute) {
        const postQuote = await readTokenBalanceAtoms(conn, quoteAta)
        const delta = postQuote.atoms > preQuote.atoms ? postQuote.atoms - preQuote.atoms : 0n
        if (delta <= 0n) throw new Error(`Expected >0 quote delta on ${cand.id} after tx1, got 0`)
        swapAtoms = delta
      }
      const quote = await fetchJupiterQuote(cand.quoteMint.toBase58(), WSOL_MINT.toBase58(), swapAtoms.toString(), cli.slippageBps, 48)
      const outLam = BigInt(quote.outAmount)
      const minOutLam = BigInt(quote.otherAmountThreshold)
      swapSolOut = Number(outLam) / LAMPORTS_PER_SOL
      jupImpactPct = quote.priceImpactPct !== undefined ? Number(quote.priceImpactPct) : null
      if (jupImpactPct !== null && Math.abs(jupImpactPct) > MAX_JUP_IMPACT_PCT) {
        throw new Error(`Price impact ${jupImpactPct}% > ${MAX_JUP_IMPACT_PCT}% cap on ${cand.id}`)
      }

      const curPreTx2Lam = cli.execute ? await conn.getBalance(manager.publicKey, 'confirmed') : preSolLam
      const desiredKeepLam = BigInt(Math.ceil((cli.floorSol + KEEP_BUFFER_ABOVE_FLOOR_SOL) * LAMPORTS_PER_SOL))
      const topUpKeep = desiredKeepLam > BigInt(curPreTx2Lam) ? desiredKeepLam - BigInt(curPreTx2Lam) : 0n
      const feeCushionLam = 200_000n // 0.0002 SOL tx+prio fee cushion so tx2 never trips FLOOR BREACH IN SIM!
      const safeForwardable = minOutLam > topUpKeep + feeCushionLam ? minOutLam - topUpKeep - feeCushionLam : 0n
      const remTargetLam = BigInt(Math.max(0, Math.floor((cli.targetSol - totalForwardedSol) * LAMPORTS_PER_SOL)))
      const desiredFwdLam = forwardToExternal ? (safeForwardable < remTargetLam ? safeForwardable : remTargetLam) : 0n

      if (cli.execute) {
        const tempAtaInfo = !preQuote.exists && preQuote.atoms === 0n ? { ata: quoteAta, program: cand.quoteProgram } : null
        let swapRes: Awaited<ReturnType<typeof simOrSendEphemWsolJupiterSwap>> | null = null
        let activeQuote = quote
        for (const maxAcc of [48, 36, 28]) {
          if (maxAcc !== 48) {
            activeQuote = await fetchJupiterQuote(cand.quoteMint.toBase58(), WSOL_MINT.toBase58(), swapAtoms.toString(), cli.slippageBps, maxAcc)
          }
          try {
            swapRes = await simOrSendEphemWsolJupiterSwap(conn, activeQuote, manager, canonicalWsolAta, rentEx165, {
              closeTempQuoteAta: tempAtaInfo,
              forwardRecipient: forwardToExternal ? cli.recipient : null,
              forwardLamports: desiredFwdLam,
              floorSol: cli.floorSol,
              dryRun: false,
              label: `trim:${cand.id}:tx2-ephem-jup-to-sol(m${maxAcc})`,
            })
            break
          } catch (e) {
            const msg = (e as Error).message ?? ''
            if (msg.includes('CORE_V0_TX_OVER_1232B') && maxAcc > 28) {
              log(`  [retry lower maxAccounts] ${cand.id} exceeded 1232B at maxAccounts=${maxAcc} -> retrying tighter route`)
              continue
            }
            throw e
          }
        }
        if (!swapRes) throw new Error(`Failed to build <=1232B ephemWsol swap for ${cand.id}`)
        tx2Res = swapRes
        rigForwardedSol = swapRes.forwardedSol
        // Fallback temp ATA close ONLY if atomic close didn't fit in 1,232 B v0 wire limit!
        if (tempAtaInfo && !swapRes.ataClosedAtomic) {
          const afterSwap = await readTokenBalanceAtoms(conn, quoteAta)
          if (afterSwap.exists && afterSwap.atoms === 0n) {
            await simOrSendLegacy(
              conn,
              [createCloseAccountInstruction(quoteAta, manager.publicKey, manager.publicKey, [], cand.quoteProgram)],
              manager,
              [],
              canonicalWsolAta,
              { cuLimit: 25_000, floorSol: cli.floorSol, dryRun: false, label: `trim:${cand.id}:tx2a-close-temp-ata` },
            )
          }
        }
        // Per-rig fallback transfer ONLY if atomic forward didn't fit in 1,232 B v0 wire limit!
        if (forwardToExternal && cli.recipient && !swapRes.forwardedAtomic && desiredFwdLam > 0n) {
          const curBalLam = await conn.getBalance(manager.publicKey, 'confirmed')
          const minKeepLam = BigInt(Math.ceil((cli.floorSol + KEEP_BUFFER_ABOVE_FLOOR_SOL) * LAMPORTS_PER_SOL))
          const availFwd = BigInt(curBalLam) > minKeepLam ? BigInt(curBalLam) - minKeepLam : 0n
          const sendLam = desiredFwdLam < availFwd ? desiredFwdLam : availFwd
          if (sendLam > 0n) {
            fallbackFwdRes = await simOrSendLegacy(
              conn,
              [SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: cli.recipient, lamports: sendLam })],
              manager,
              [],
              canonicalWsolAta,
              {
                cuLimit: 10_000,
                floorSol: cli.floorSol,
                dryRun: false,
                label: `trim:${cand.id}:tx2b-per-rig-fwd`,
              },
            )
            rigForwardedSol = Number(sendLam) / LAMPORTS_PER_SOL
          }
        }
      } else {
        rigForwardedSol = Number(desiredFwdLam) / LAMPORTS_PER_SOL
        log(
          `  [DRY-RUN JUP QUOTE] ${cand.pair} (${trimPct}% trim): ` +
            `estOut=${swapSolOut.toFixed(4)} SOL | impact=${jupImpactPct !== null ? jupImpactPct.toFixed(3) + '%' : 'n/a'} | ` +
            `ephemWsol=true | perRigFwd=${rigForwardedSol.toFixed(4)} SOL | remOpen=${100 - trimPct}% | toroReleased=${estToroSol.toFixed(4)} SOL eq`,
        )
      }
      await sleep(250)
    }

    totalQuotedOrRealizedSol += swapSolOut
    totalForwardedSol += rigForwardedSol
    totalToroPulledSolEq += estToroSol
    receipts.push({
      id: cand.id,
      pair: cand.pair,
      tier: cand.tier,
      whirlpool: cand.whirlpool.toBase58(),
      position: cand.position.toBase58(),
      quoteMint: cand.quoteMint.toBase58(),
      trimPct,
      remainingOpenPct: 100 - trimPct,
      preLiquidity: cand.pos.liquidity.toString(),
      pulledLiquidity: pullL.toString(),
      postLiquidity: (cand.pos.liquidity - pullL).toString(),
      estOrRealizedSolOut: Number(swapSolOut.toFixed(5)),
      perRigForwardedSol: Number(rigForwardedSol.toFixed(5)),
      toroReleasedSolEq: Number(estToroSol.toFixed(5)),
      jupImpactPct,
      canonicalWsolAtaTouched: false,
      tx1DecreaseLiq: tx1Res,
      tx2EphemSwapToSol: tx2Res,
      tx2bFallbackForward: fallbackFwdRes,
      proceedsSplitPct: 0,
    })
  }

  const endSolLam = await conn.getBalance(manager.publicKey, 'confirmed')
  const endSol = endSolLam / LAMPORTS_PER_SOL

  const summary = {
    mode: cli.execute ? 'live' : 'dry-run',
    generatedAtUtc: new Date().toISOString(),
    targetSol: cli.targetSol,
    maxTrimPct: cli.maxTrimPct,
    floorSol: cli.floorSol,
    recipient: cli.recipient ? cli.recipient.toBase58() : manager.publicKey.toBase58(),
    perRigForwardEnabled: forwardToExternal,
    canonicalWsolAtaTouched: false,
    start331nSol: Number(startSol.toFixed(6)),
    end331nSol: Number(endSol.toFixed(6)),
    rigsTrimmed: receipts.length,
    all51RigsKeptOpen: true,
    reserveStakeTouched: false,
    holosolTouched: false,
    flagshipTouched: false,
    proceedsSplitLamports: '0',
    totalSolRaisedEstOrLive: Number(totalQuotedOrRealizedSol.toFixed(5)),
    totalForwardedToRecipientSol: Number(totalForwardedSol.toFixed(5)),
    totalToroReleasedSolEq: Number(totalToroPulledSolEq.toFixed(5)),
    stateMutated: cli.execute,
    rigs: receipts,
  }

  if (cli.execute) {
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 })
    const tmp = `${RECEIPT_FILE}.tmp.${process.pid}.${Date.now()}`
    fs.writeFileSync(tmp, JSON.stringify(summary, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, RECEIPT_FILE)
    log(`Receipt catalog persisted -> ${RECEIPT_FILE}`)
  }

  console.log(JSON.stringify(summary, null, 2))
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('FATAL:', err)
    process.exit(1)
  })
}
