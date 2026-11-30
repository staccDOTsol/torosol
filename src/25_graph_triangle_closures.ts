#!/usr/bin/env bun
/**
 * 25_graph_triangle_closures.ts — Wave 11: Top 33% Strictly +EV Graph Triangle-Closure Deployer
 *
 * Deploys 12Nqk2jy Orca Whirlpool (25% proto rake, ts=64, 30bp, ±15% tight concentrated LP)
 * toroSOL / Spoke triangle bridges ONLY for the strictly +EV, Jupiter-2-way-routable, 0bp-tax,
 * hook-free, freeze-free, high-velocity owned empire super-hubs filtered from
 * `state/empire_3000key_lp_scan.json`:
 *   1. BUCKINGHAM / toroSOL (FcrChwb4..., T22 6d 0bp, $11.9k liq, 600 txs/24h, $365/24h, Stacc coin_creator on PumpSwap C8cFixW9)
 *   2. LIQENG / toroSOL     (BgKtxB44..., T22 6d 0bp, $9.3k liq, 384 txs/24h, $95/24h, Stacc coin_creator on PumpSwap 6YuT2RW3)
 *   3. TOKEN / toroSOL      (EVULoNF4..., T22 6d 0bp, $3.9k liq, 88 txs/24h, $30/24h, 100%-shared PumpSwap 9tguTara + 31 Orca 12N pools)
 *
 * Strictly Rejected (0 rent wasted!):
 *   - #4 FwAprP, #5 2TSjZy, #6 CBLqF3, #9 5zToDT, #10 5mYuHC, #13 BATTLe, 9ZGVzP8H: Jupiter HTTP 400 (unroutable)
 *   - #11/#12 7C95pQ (FLY): Active TransferHook + HTTP 400
 *   - #1 Vc4ymS: 660bp T22 transfer fee + 400bp Raydium CPMM -> 19.65% RT tax, $0 24h vol (0 txs)
 *   - #3 3icjCd, #14 orca(CaLyry), #15 Gh34uR, #2 100xbroker: dormant ($0-$1/24h vol, 0-6 txs/24h)
 *
 * Shares ONE clean 0-pool standby 12N WhirlpoolsConfig across all 3 new meme triangle bridges
 * (saves 2x FeeTier rent while staying 100% isolated from the 8 core Kingmaker rigs & legacy fleet!).
 * Persists results cleanly to `state/graph_bridge_rigs.json` (preserving `state/kingmaker_rigs.json`'s
 * 8/8 Scorecard schema!).
 *
 * Hard Guardrails (fail-closed):
 *   - Signs ONLY with 331n + 12Nqk2jy (NEVER touches any *_vault.json keys!).
 *   - NEVER touches Holosol stake-pool SOL or Flagship 3m5V1Ufe / 88MWfACM.
 *   - Strictly keeps 331 native SOL >= 0.22 SOL after EVERY tx (waits before each pool; halts
 *     gracefully if remaining headroom cannot cover the next pool above 0.22 SOL).
 *   - Simulates EVERY tx with sigVerify=true BEFORE live broadcast; DRY_RUN=1 / --dry-run is
 *     default and ALWAYS overrides --execute.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/25_graph_triangle_closures.ts
 *   bun run src/25_graph_triangle_closures.ts --plan
 *   bun run src/25_graph_triangle_closures.ts --dry-run
 *   bun run src/25_graph_triangle_closures.ts --execute
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
  ORCA_WHIRLPOOL_PROGRAM,
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  WSOL_MINT,
} from './config'
import {
  fetchMintTransferFeeBps,
  fetchStakePoolState,
  ixDepositSol,
  ixWithdrawWithheldFromAccounts,
} from './sanctum'
import {
  confirmByPolling,
  createConnection,
  getTokenBalanceAndWithheld,
  log,
  simulateOrSendTx,
  sleep,
} from './tx'
import {
  alignTickCeil,
  alignTickFloor,
  computeAmountsForLiquidity,
  computeLiquidityForAmounts,
  deriveAta,
  deriveFeeTierPda,
  derivePositionPda,
  deriveTickArrayPda,
  deriveWhirlpoolPda,
  getStartTickIndex,
  ixIncreaseLiquidityV2,
  ixInitializeDynamicTickArray,
  ixInitializeFeeTier,
  ixInitializePoolV2,
  ixOpenPositionWithTokenExtensions,
  ixSetFeeRate,
  ixSetProtocolFeeRate,
  orderMints,
  parsePosition,
  parseWhirlpool,
  priceToSqrtPriceX64,
  priceToTickIndex,
  sqrtPriceX64ToPrice,
  tickIndexToSqrtPriceX64,
} from './whirlpool'

// ------------------------------------------------------------------- constants & guardrails
export const GRAPH_BRIDGE_RIGS_FILE = path.join(STATE_DIR, 'graph_bridge_rigs.json')
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const LIVE_FLEET_SCAN_FILE = path.join(STATE_DIR, 'live_fleet_scan.json')

const PROTECTED_KEEPER_POOL = new PublicKey('3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up')
const PROTECTED_KEEPER_POS = new PublicKey('88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB')

const HARD_MIN_POST_TX_SOL = 0.22 // Strict #407 floor: keep 331 >= 0.22 SOL at ALL times!
const SWAP_SOL_PER_POOL = Number(process.env.W11_SWAP_SOL ?? '0.014') // ~$1.00 spoke + ~$1.00 toroSOL = ~0.028 SOL LP per pool!
const POOL_TICK_SPACING = 64 // 1 dyn tick array = 5,632 ticks (±28% coverage!)
const POOL_FEE_RATE = 3000 // 30bp (0.30%)
const POOL_PROTO_RATE = 2500 // 25% protocol fee rake to 12Nqk2jy
const POOL_BAND_PCT = 0.15 // ±15% tight concentrated band around live Spoke/toroSOL price
const TORO_KEEP_CUSHION_ATOMS = 15_000_000n // Preserve >= 0.015 toroSOL for Keeper v2.63
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.W11_PRIO_FEE ?? '10000')

interface TriangleCandidateSpec {
  id: string
  symbol: string
  mint: string
  decimals: number
  isToken2022: boolean
  ownedBacking: string
  dexScreener24h: { liqUsd: number; vol24hUsd: number; tx24h: number; pairs: number }
}

const QUALIFIED_EV_CANDIDATES: TriangleCandidateSpec[] = [
  {
    id: 'buckingham-toro-bridge',
    symbol: 'BUCKINGHAM',
    mint: 'FcrChwb4uneNCGcydadz2VDwhdpv6JAai9JRyEt4pump',
    decimals: 6,
    isToken2022: true,
    ownedBacking: 'PumpSwap C8cFixW9 ($9,505 Stacc coin_creator) + Raydium CLMM ($815)',
    dexScreener24h: { liqUsd: 11891, vol24hUsd: 365, tx24h: 600, pairs: 6 },
  },
  {
    id: 'liqeng-toro-bridge',
    symbol: 'LIQENG',
    mint: 'BgKtxB44DWf2zMtQpjwVNwjWCjKgAupoVdGVDuR9pump',
    decimals: 6,
    isToken2022: true,
    ownedBacking: 'PumpSwap 6YuT2RW3 ($6,667 Stacc coin_creator) + Raydium CLMM ($214)',
    dexScreener24h: { liqUsd: 9256, vol24hUsd: 95, tx24h: 384, pairs: 12 },
  },
  {
    id: 'token-evulon-toro-bridge',
    symbol: 'TOKEN',
    mint: 'EVULoNF4DeMBN4dGiZiDfpiiTfNZgoCvXWWgaV3epump',
    decimals: 6,
    isToken2022: true,
    ownedBacking: 'PumpSwap 9tguTara ($2,611 100%-shared) + 31 Orca 12N pools (Emergent Hub #4)',
    dexScreener24h: { liqUsd: 3866, vol24hUsd: 30, tx24h: 88, pairs: 1 },
  },
]

const EV_FILTER_AUDIT_TABLE = [
  { rank: 'EXTRA(BUCKINGHAM)', symbol: 'BUCKINGHAM', mint: 'FcrChwb4uneNCGcydadz2VDwhdpv6JAai9JRyEt4pump', verdict: 'DEPLOY (+EV)', reason: '0bp T22, no hook/freeze, Jup 2-way 200 (2.53% RT), $11.9k liq, $365/24h vol, 600 txs/24h, Stacc PumpSwap creator' },
  { rank: 'EXTRA(LIQENG)', symbol: 'LIQENG', mint: 'BgKtxB44DWf2zMtQpjwVNwjWCjKgAupoVdGVDuR9pump', verdict: 'DEPLOY (+EV)', reason: '0bp T22, no hook/freeze, Jup 2-way 200 (2.55% RT), $9.3k liq, $95/24h vol, 384 txs/24h, Stacc PumpSwap creator' },
  { rank: 'EXTRA(EVULoN)', symbol: 'TOKEN', mint: 'EVULoNF4DeMBN4dGiZiDfpiiTfNZgoCvXWWgaV3epump', verdict: 'DEPLOY (+EV)', reason: '0bp T22, no hook/freeze, Jup 2-way 200 (2.58% RT), $3.9k liq, $30/24h vol, 88 txs/24h, 31 Orca 12N pools + 100%-shared PumpSwap' },
  { rank: '#1', symbol: 'Vc4ymS', mint: 'Vc4ymSnz1zT9aW66ByAZiLv9F7CQs1SKpDfDz4tatpm', verdict: 'REJECT (-EV)', reason: '660bp T22 transfer fee + 400bp Raydium CPMM = 19.65% RT loss, $0 24h vol (0 txs)' },
  { rank: '#2', symbol: '100xbroker', mint: 'Fr28jEWz2msSCKLaHzus2nCKrwqbpTx2EyDYtsVVpump', verdict: 'DEFER (low vol)', reason: 'Clean 0bp T22 & Jup 2-way 200 (2.61% RT), but only $0/24h vol (2 txs); prioritize 1,072-tx/24h hubs under 0.22 SOL floor' },
  { rank: '#3', symbol: '3icjCd', mint: '3icjCdv74RTXnvwpdGg8YaLdQeXBkSXoXfCwjan5bonk', verdict: 'REJECT (-EV)', reason: 'Jup routes non-owned Raydium CP:B63zZeck (not owned 400bp CLMM), $0 24h vol (0 txs)' },
  { rank: '#4', symbol: 'FwAprP', mint: 'FwAprPypujg6t1J1b9Li4N3pjrhPSWTg6qnZWDWN8MbG', verdict: 'REJECT (unroutable)', reason: 'Meteora DBC bonding curve -> Jupiter HTTP 400' },
  { rank: '#5', symbol: '2TSjZy', mint: '2TSjZyCjXTa6AjPZGqtiT5V7X2P7S3o2Qh9tqNygvS2A', verdict: 'REJECT (unroutable)', reason: 'Meteora DBC bonding curve -> Jupiter HTTP 400' },
  { rank: '#6', symbol: 'CBLqF3', mint: 'CBLqF3BATySyW6dLRUV8AnU4ZFuVishA5aXhRheXTCgJ', verdict: 'REJECT (unroutable)', reason: 'Jupiter HTTP 400 + high T22 transfer fee' },
  { rank: '#7', symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', verdict: 'ALREADY LIVE', reason: '559rsvoX active (30bp, 25% proto)' },
  { rank: '#8', symbol: 'USDT', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', verdict: 'ALREADY LIVE', reason: 'Acke3PCD active (4bp, 25% proto)' },
  { rank: '#9', symbol: '5zToDT', mint: '5zToDTqfyCCu2A9a8XaTnSaagzHbGZ3JZYdDvjPGdAfF', verdict: 'REJECT (unroutable)', reason: 'Jupiter HTTP 400 + 1-dec high T22 transfer fee' },
  { rank: '#10', symbol: '5mYuHC', mint: '5mYuHCrDuKGQKifdNuavVTW4NJPJoZpN9HDkQXrxABGy', verdict: 'REJECT (unroutable)', reason: 'Meteora DBC bonding curve -> Jupiter HTTP 400' },
  { rank: '#11/#12', symbol: '7C95pQ (FLY)', mint: '7C95pQAtX8M2U97Txut8JSKUp7VLJVyPVEL7xknUAWFy', verdict: 'REJECT (hook)', reason: 'Active T22 TransferHook (6050) + Jupiter HTTP 400' },
  { rank: '#13', symbol: 'BATTLe', mint: 'BATTLeq6Pzy1qf4cWrh9xGbqQz7SdHtNDK7bQ94oarj2', verdict: 'REJECT (unroutable)', reason: 'Jupiter HTTP 400' },
  { rank: '#14', symbol: 'orca (CaLyry)', mint: 'CaLyryATQhnVZaau425zAJ9fNf4uNWVa1GKD6JN94AX9', verdict: 'REJECT (dormant)', reason: '$1/24h vol (6 txs); already captured by CdvDD8WM 42bp fleet pool' },
  { rank: '#15', symbol: 'Gh34uR', mint: 'Gh34uRdnNKPDxFDkZCzaNVKTHsdk6Rjm26Kxwt5s1vQd', verdict: 'REJECT (dormant)', reason: '$0/24h vol (0 txs)' },
  { rank: 'EXTRA(9ZGVzP8H)', symbol: '9ZGVzP8H', mint: '9ZGVzP8HQBmejSHtfY4cx7pC1qmUtxmfNjP1EekF4wWV', verdict: 'REJECT (unroutable)', reason: 'Jupiter HTTP 400' },
]

interface GraphBridgeRigRecord {
  id: string
  symbol: string
  pair: string
  status: 'live'
  config: string
  whirlpool: string
  feeTier: string
  tickSpacing: number
  feeRate: number
  feeBps: number
  protocolFeeRate: number
  tokenMintA: string
  tokenMintB: string
  tokenSymbolA: string
  tokenSymbolB: string
  tokenProgramA: string
  tokenProgramB: string
  tokenVaultA: string
  tokenVaultB: string
  position: string
  positionMint: string
  positionTokenAccount: string
  tickLower: number
  tickUpper: number
  currentTick: number
  liquidity: string
  poolLiquidity: string
  depositedA: string
  depositedB: string
  depositedUiA: number
  depositedUiB: number
  swapSolSpent: number
  estRentSol: number
  ownedBacking: string
  dexScreener24h: { liqUsd: number; vol24hUsd: number; tx24h: number; pairs: number }
  txSigs: string[]
  jupiterVerification?: Record<string, unknown>
  deployedAtUtc: string
}

interface GraphBridgeStateFile {
  schemaVersion: string
  updatedAtUtc: string
  network: string
  operator: string
  orcaAuthority: string
  toroMint: string
  bridgeConfig: string
  guardrails: {
    minPostTxSol: number
    holosolUntouched: boolean
    flagshipUntouched: boolean
    vaultKeysUntouched: boolean
  }
  evFilterAudit: typeof EV_FILTER_AUDIT_TABLE
  rigs: GraphBridgeRigRecord[]
}

// ------------------------------------------------------------------- helpers
function parseCliArgs() {
  const argv = process.argv.slice(2)
  const planOnly = argv.includes('--plan')
  const envDry = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true'
  const explicitDryRun = argv.includes('--dry-run')
  const explicitExecute = argv.includes('--execute')
  // DRY_RUN=1 / --dry-run / --plan ALWAYS override --execute; default is dry-run
  const execute = explicitExecute && !explicitDryRun && !envDry && !planOnly

  const numArg = (prefix: string, fallback: number) => {
    const hit = argv.find((a) => a.startsWith(prefix))
    if (!hit) return fallback
    const v = Number(hit.slice(prefix.length))
    if (!Number.isFinite(v) || v < 0) throw new Error(`Invalid numeric arg: ${hit}`)
    return v
  }
  const waitSolTimeoutSec = numArg('--wait-sol-timeout-sec=', 90)
  const maxPools = numArg('--max-pools=', QUALIFIED_EV_CANDIDATES.length)

  return { planOnly, execute, explicitDryRun, explicitExecute, envDry, waitSolTimeoutSec, maxPools }
}

function jupHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' }
  if (JUPITER_API_KEY) h['x-api-key'] = JUPITER_API_KEY
  return h
}

async function fetchJupWithRetry(url: string, init: RequestInit): Promise<Response> {
  let lastRes: Response | null = null
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, init)
    if (res.status !== 429 && res.status < 500) return res
    lastRes = res
    await sleep(1200 * (attempt + 1))
  }
  return lastRes!
}

async function fetchJupiterQuote(inputMint: string, outputMint: string, amountAtoms: string, slippageBps = 200) {
  const url = `${JUPITER_URL}/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountAtoms}&slippageBps=${slippageBps}`
  const res = await fetchJupWithRetry(url, { headers: jupHeaders() })
  const txt = await res.text()
  if (!res.ok) throw new Error(`Jupiter quote failed (${res.status}): ${txt.slice(0, 200)}`)
  return JSON.parse(txt) as {
    inAmount: string
    outAmount: string
    routePlan?: { swapInfo?: { label?: string; ammKey?: string }; percent?: number }[]
    [k: string]: unknown
  }
}

async function probeJupiterRoute(
  inputMint: string,
  outputMint: string,
  amountAtoms: string,
  onlyDirectRoutes = false,
): Promise<{ ok: boolean; status: number; outAmount?: string; routeLabels?: string[]; error?: string }> {
  try {
    const url =
      `${JUPITER_URL}/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountAtoms}&slippageBps=500` +
      (onlyDirectRoutes ? '&onlyDirectRoutes=true' : '')
    const res = await fetchJupWithRetry(url, { headers: jupHeaders() })
    const txt = await res.text()
    if (!res.ok) return { ok: false, status: res.status, error: txt.slice(0, 160) }
    const json = JSON.parse(txt) as {
      outAmount?: string
      routePlan?: { swapInfo?: { label?: string; ammKey?: string }; percent?: number }[]
    }
    const routeLabels = (json.routePlan ?? []).map(
      (r) => `${r.swapInfo?.label ?? '?'}:${(r.swapInfo?.ammKey ?? '').slice(0, 8)}(${r.percent ?? 100}%)`,
    )
    return { ok: Boolean(json.outAmount), status: res.status, outAmount: json.outAmount, routeLabels }
  } catch (e) {
    return { ok: false, status: 0, error: (e as Error).message }
  }
}

async function simulateOrSendJupiterSwap(
  conn: Connection,
  quoteResponse: Record<string, unknown>,
  payer: Keypair,
  dryRun: boolean,
  label: string,
): Promise<{ sig: string | null; unitsConsumed?: number; txBytes: number }> {
  const swapRes = await fetchJupWithRetry(`${JUPITER_URL}/swap/v1/swap`, {
    method: 'POST',
    headers: jupHeaders(),
    body: JSON.stringify({
      quoteResponse,
      userPublicKey: payer.publicKey.toBase58(),
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: 10_000,
    }),
  })
  const swapTxt = await swapRes.text()
  if (!swapRes.ok) throw new Error(`Jupiter /swap failed (${swapRes.status}): ${swapTxt.slice(0, 240)}`)
  const swapJson = JSON.parse(swapTxt) as { swapTransaction: string; lastValidBlockHeight: number }
  const vtx = VersionedTransaction.deserialize(Buffer.from(swapJson.swapTransaction, 'base64'))
  vtx.sign([payer])
  const rawTx = Buffer.from(vtx.serialize())

  const sim = await conn.simulateTransaction(vtx, { sigVerify: true, commitment: 'confirmed' })
  if (sim.value.err) {
    log(`SIM FAILED [${label}]: ${JSON.stringify(sim.value.err)}`)
    for (const l of sim.value.logs ?? []) log(`  | ${l}`)
    throw new Error(`Simulation failed for ${label}: ${JSON.stringify(sim.value.err)}`)
  }
  log(`SIM OK [${label}] bytes=${rawTx.length} cu=${sim.value.unitsConsumed ?? '?'} (${dryRun ? 'DRY-RUN' : 'BROADCASTING'})`)
  if (dryRun) return { sig: null, unitsConsumed: sim.value.unitsConsumed ?? undefined, txBytes: rawTx.length }

  const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true })
  log(`SENT [${label}] ${sig}`)
  const conf = await confirmByPolling(conn, sig, swapJson.lastValidBlockHeight, 90_000, rawTx)
  if (conf.err) throw new Error(`TX FAILED [${label}] ${sig}: ${JSON.stringify(conf.err)}`)
  log(`CONFIRMED [${label}] ${sig}`)
  return { sig, unitsConsumed: sim.value.unitsConsumed ?? undefined, txBytes: rawTx.length }
}

function grossUpT22(net: bigint, t22Bps: number, slippageBps = 200): bigint {
  if (net <= 0n) return 0n
  const afterFee = t22Bps > 0 ? (net * 10_000n + BigInt(10_000 - t22Bps) - 1n) / BigInt(10_000 - t22Bps) : net
  return (afterFee * BigInt(10_000 + slippageBps)) / 10_000n + 50_000n
}

function estimateLegacyTxBytes(ixs: TransactionInstruction[], payer: PublicKey, extraSignerCount: number): number {
  const tx = new Transaction()
  tx.feePayer = payer
  tx.recentBlockhash = '11111111111111111111111111111111'
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
    ...ixs,
  )
  return 1 + 64 * (1 + extraSignerCount) + tx.serializeMessage().length
}

async function heliusGpaV2(
  programId: string,
  opts: Record<string, unknown>,
): Promise<{ pubkey: string }[]> {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getProgramAccountsV2', params: [programId, opts] }),
  })
  const json = (await res.json()) as { result?: { accounts?: { pubkey: string }[] }; error?: unknown }
  if (json.error) throw new Error(`getProgramAccountsV2 error: ${JSON.stringify(json.error)}`)
  return json.result?.accounts ?? []
}

async function findCleanStandbyConfig(
  conn: Connection,
  expectedAuth: PublicKey,
  exclude: Set<string>,
): Promise<PublicKey> {
  const preferred = new PublicKey('sLWvboLYSsJi2uEKfwT6GcCdb5aGJZEv4qKfZgE9eW9')
  const checkOne = async (pk: PublicKey): Promise<boolean> => {
    if (exclude.has(pk.toBase58())) return false
    const info = await conn.getAccountInfo(pk, 'confirmed')
    if (!info || info.data.length < 40) return false
    const auth = new PublicKey(Buffer.from(info.data).subarray(8, 40))
    if (!auth.equals(expectedAuth)) return false
    const pools = await heliusGpaV2(ORCA_WHIRLPOOL_PROGRAM.toBase58(), {
      encoding: 'base64',
      dataSlice: { offset: 0, length: 0 },
      limit: 2,
      filters: [{ dataSize: 653 }, { memcmp: { offset: 8, bytes: pk.toBase58() } }],
    })
    return pools.length === 0
  }
  if (await checkOne(preferred)) return preferred

  const configs = await heliusGpaV2(ORCA_WHIRLPOOL_PROGRAM.toBase58(), {
    encoding: 'base64',
    dataSlice: { offset: 0, length: 0 },
    limit: 100,
    filters: [{ dataSize: 108 }, { memcmp: { offset: 8, bytes: expectedAuth.toBase58() } }],
  })
  for (const c of configs) {
    if (await checkOne(new PublicKey(c.pubkey))) return new PublicKey(c.pubkey)
    await sleep(150)
  }
  throw new Error('No clean 0-pool standby 12N WhirlpoolsConfig found!')
}

async function waitOperatorSol(
  conn: Connection,
  operator: PublicKey,
  minSol: number,
  execute: boolean,
  timeoutSec: number,
  label: string,
): Promise<{ ok: boolean; sol: number }> {
  const start = Date.now()
  while (true) {
    const sol = (await conn.getBalance(operator, 'confirmed')) / LAMPORTS_PER_SOL
    if (sol >= minSol) return { ok: true, sol }
    if (!execute) {
      log(`[guardrail-info] ${label}: 331 SOL=${sol.toFixed(4)} < ${minSol.toFixed(3)} SOL (dry-run continues)`)
      return { ok: true, sol }
    }
    const elapsed = (Date.now() - start) / 1000
    if (elapsed >= timeoutSec) {
      log(`[guardrail-pause] ${label}: 331 SOL=${sol.toFixed(4)} stayed < ${minSol.toFixed(3)} SOL for ${timeoutSec}s`)
      return { ok: false, sol }
    }
    log(`[guardrail-wait] ${label}: 331 SOL=${sol.toFixed(4)} < ${minSol.toFixed(3)} SOL — waiting 3s (${elapsed.toFixed(0)}s/${timeoutSec}s)...`)
    await sleep(3000)
  }
}

async function assertPostTxSol(conn: Connection, operator: PublicKey, label: string): Promise<number> {
  const sol = (await conn.getBalance(operator, 'confirmed')) / LAMPORTS_PER_SOL
  log(`[post-tx sol] ${label}: 331 native SOL=${sol.toFixed(4)} (hard floor=${HARD_MIN_POST_TX_SOL.toFixed(2)} SOL)`)
  if (sol < HARD_MIN_POST_TX_SOL) {
    throw new Error(`HARD GUARDRAIL BREACH [${label}]: 331 SOL=${sol.toFixed(4)} < ${HARD_MIN_POST_TX_SOL} SOL!`)
  }
  return sol
}

function loadExistingState(): GraphBridgeStateFile | null {
  try {
    if (!fs.existsSync(GRAPH_BRIDGE_RIGS_FILE)) return null
    return JSON.parse(fs.readFileSync(GRAPH_BRIDGE_RIGS_FILE, 'utf-8')) as GraphBridgeStateFile
  } catch {
    return null
  }
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const modeLabel = cli.planOnly ? 'PLAN ONLY' : cli.execute ? 'LIVE MAINNET EXECUTE' : 'DRY-RUN SIMULATION'
  log(`=== 25_graph_triangle_closures (${modeLabel}) ===`)
  if (cli.explicitExecute && !cli.execute) {
    log('[guardrail] DRY_RUN / --dry-run / --plan overrides --execute -> forcing safe mode')
  }

  const dep = loadDeployment()
  if (!dep) throw new Error('state/deployment.json not found')

  const conn = createConnection()
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const toroMint = new PublicKey(dep.mint)
  const stakePoolPk = new PublicKey(dep.stakePool)
  const toroAta = deriveAta(manager.publicKey, toroMint, TOKEN_2022_PROGRAM)

  const [sp, t22Info, solLamStart, toroBalStart] = await Promise.all([
    fetchStakePoolState(conn, stakePoolPk),
    fetchMintTransferFeeBps(conn, toroMint),
    conn.getBalance(manager.publicKey, 'confirmed'),
    getTokenBalanceAndWithheld(conn, toroAta),
  ])
  const navSol = Number(sp.totalLamports) / Number(sp.poolTokenSupply)
  const t22Bps = t22Info.bps
  log(
    `Live: NAV=${navSol.toFixed(6)} SOL (+${((navSol - 1) * 100).toFixed(2)}%), T22=${t22Bps}bp, ` +
      `331=${(solLamStart / LAMPORTS_PER_SOL).toFixed(4)} SOL, toro=${(Number(toroBalStart.spendable) / 1e9).toFixed(5)}`,
  )

  // Pick or reuse dedicated standby 12N config for Wave 11 Graph Triangle Bridges
  const existingState = loadExistingState()
  const excludeCfgs = new Set<string>()
  if (dep.orcaConfig) excludeCfgs.add(dep.orcaConfig)
  if (fs.existsSync(KINGMAKER_RIGS_FILE)) {
    const kr = JSON.parse(fs.readFileSync(KINGMAKER_RIGS_FILE, 'utf-8')) as { rigs?: { config?: string }[] }
    for (const r of kr.rigs ?? []) if (r.config) excludeCfgs.add(r.config)
  }
  if (fs.existsSync(LIVE_FLEET_SCAN_FILE)) {
    const fsJson = JSON.parse(fs.readFileSync(LIVE_FLEET_SCAN_FILE, 'utf-8')) as { pools?: { config?: string }[] }
    for (const p of fsJson.pools ?? []) if (p.config) excludeCfgs.add(p.config)
  }

  let bridgeConfig: PublicKey
  if (existingState?.bridgeConfig) {
    bridgeConfig = new PublicKey(existingState.bridgeConfig)
    log(`Reusing existing Wave 11 bridgeConfig=${bridgeConfig.toBase58()}`)
  } else {
    bridgeConfig = await findCleanStandbyConfig(conn, orcaAuth.publicKey, excludeCfgs)
    log(`Selected clean 0-pool standby 12N bridgeConfig=${bridgeConfig.toBase58()}`)
  }

  const feeTier64Pda = deriveFeeTierPda(bridgeConfig, POOL_TICK_SPACING)
  let feeTier64Exists = Boolean(await conn.getAccountInfo(feeTier64Pda, 'confirmed'))
  log(`FeeTier(ts=${POOL_TICK_SPACING})=${feeTier64Pda.toBase58()} exists=${feeTier64Exists}`)

  const stateOut: GraphBridgeStateFile = existingState ?? {
    schemaVersion: '1.0.0',
    updatedAtUtc: new Date().toISOString(),
    network: 'mainnet-beta',
    operator: manager.publicKey.toBase58(),
    orcaAuthority: orcaAuth.publicKey.toBase58(),
    toroMint: toroMint.toBase58(),
    bridgeConfig: bridgeConfig.toBase58(),
    guardrails: {
      minPostTxSol: HARD_MIN_POST_TX_SOL,
      holosolUntouched: true,
      flagshipUntouched: true,
      vaultKeysUntouched: true,
    },
    evFilterAudit: EV_FILTER_AUDIT_TABLE,
    rigs: [],
  }

  const [rentFeeTier, rentWhirlpool, rentVaultT22, rentDynTa, rentPos, rentPosMint, rentAta] = await Promise.all([
    conn.getMinimumBalanceForRentExemption(44),
    conn.getMinimumBalanceForRentExemption(653),
    conn.getMinimumBalanceForRentExemption(170),
    conn.getMinimumBalanceForRentExemption(320), // DynamicTickArray init (~148B) + 2-tick realloc (~0.0031 SOL)
    conn.getMinimumBalanceForRentExemption(216),
    conn.getMinimumBalanceForRentExemption(400),
    conn.getMinimumBalanceForRentExemption(170),
  ])

  const swapLamports = BigInt(Math.round(SWAP_SOL_PER_POOL * LAMPORTS_PER_SOL))
  let deployedCount = 0
  const dryRunSummary: Record<string, unknown>[] = []

  for (const cand of QUALIFIED_EV_CANDIDATES) {
    if (deployedCount >= cli.maxPools) break
    if (stateOut.rigs.some((r) => r.id === cand.id)) {
      log(`[skip] ${cand.id} already deployed in ${path.basename(GRAPH_BRIDGE_RIGS_FILE)}`)
      continue
    }

    const spokeMint = new PublicKey(cand.mint)
    const spokeProg = cand.isToken2022 ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM
    const [mintA, mintB] = orderMints(toroMint, spokeMint)
    const toroIsA = mintA.equals(toroMint)
    if (toroIsA) {
      throw new Error(`Unexpected canonical ordering on ${cand.symbol}: expected mintA=Spoke, mintB=toroSOL`)
    }
    const whirlpoolPda = deriveWhirlpoolPda(bridgeConfig, mintA, mintB, POOL_TICK_SPACING)
    if (whirlpoolPda.equals(PROTECTED_KEEPER_POOL)) {
      throw new Error('HARD GUARDRAIL: derived pool equals protected keeper pool!')
    }

    // Live safety verify: mint program, freezeAuth === null, 0bp T22 fee
    const mintInfo = await conn.getAccountInfo(spokeMint, 'confirmed')
    if (!mintInfo) throw new Error(`Mint ${cand.mint} missing on-chain`)
    const mintData = Buffer.from(mintInfo.data)
    if (mintData.readUInt32LE(46) !== 0) {
      throw new Error(`GUARDRAIL: ${cand.symbol} has active freezeAuthority!`)
    }
    if (cand.isToken2022) {
      const spFee = await fetchMintTransferFeeBps(conn, spokeMint)
      if (spFee.bps > 0) throw new Error(`GUARDRAIL: ${cand.symbol} has non-zero T22 fee ${spFee.bps}bp!`)
    }

    const spokeAta = deriveAta(manager.publicKey, spokeMint, spokeProg)
    const [poolAcc, spokeAtaAcc, liveToroBal] = await Promise.all([
      conn.getAccountInfo(whirlpoolPda, 'confirmed'),
      conn.getAccountInfo(spokeAta, 'confirmed'),
      getTokenBalanceAndWithheld(conn, toroAta),
    ])

    // Live Jupiter quote for SWAP_SOL_PER_POOL -> Spoke
    const quote = await fetchJupiterQuote(WSOL_MINT.toBase58(), cand.mint, swapLamports.toString(), 200)
    await sleep(400)
    const estSpokeOutAtoms = BigInt(quote.outAmount)
    const spokeUi = Number(estSpokeOutAtoms) / 10 ** cand.decimals
    const solPerSpoke = SWAP_SOL_PER_POOL / spokeUi
    const toroPerSpoke = solPerSpoke / navSol // price B/A = toroSOL per 1 Spoke
    const initSqrtPrice = priceToSqrtPriceX64(toroPerSpoke, cand.decimals, 9)
    const initTick = priceToTickIndex(toroPerSpoke, cand.decimals, 9)
    const tickLower = alignTickFloor(priceToTickIndex(toroPerSpoke * (1 - POOL_BAND_PCT), cand.decimals, 9), POOL_TICK_SPACING)
    const tickUpper = alignTickCeil(priceToTickIndex(toroPerSpoke * (1 + POOL_BAND_PCT), cand.decimals, 9), POOL_TICK_SPACING)
    if (!(tickLower < initTick && initTick < tickUpper)) {
      throw new Error(`Invalid tick band [${tickLower},${initTick},${tickUpper}] on ${cand.symbol}`)
    }
    const taStartLo = getStartTickIndex(tickLower, POOL_TICK_SPACING)
    const taStartHi = getStartTickIndex(tickUpper, POOL_TICK_SPACING)
    const uniqueTaStarts = taStartLo === taStartHi ? [taStartLo] : [taStartLo, taStartHi]

    // Planned liquidity using 96% of swapped Spoke + matching toroSOL
    const planMaxA = (estSpokeOutAtoms * 96n) / 100n
    const planLiq = computeLiquidityForAmounts(initSqrtPrice, tickLower, tickUpper, planMaxA, 10_000_000_000n)
    const neededToroGross = grossUpT22(planLiq.reqB, t22Bps, 200) + TORO_KEEP_CUSHION_ATOMS
    const toroShortfall = neededToroGross > liveToroBal.spendable ? neededToroGross - liveToroBal.spendable : 0n
    const mintSolLam =
      toroShortfall > 0n
        ? BigInt(Math.ceil((Number(toroShortfall) / 1e9) * navSol * 1.003 * LAMPORTS_PER_SOL))
        : 0n

    const needInitFt = !feeTier64Exists
    const estRentLam =
      (needInitFt ? rentFeeTier : 0) +
      (poolAcc ? 0 : rentWhirlpool + 2 * rentVaultT22 + uniqueTaStarts.length * rentDynTa) +
      rentPos +
      rentPosMint +
      rentAta +
      (spokeAtaAcc ? 0 : rentAta)
    const estRentSol = estRentLam / LAMPORTS_PER_SOL
    const estNativeSolOutflow = SWAP_SOL_PER_POOL + Number(mintSolLam) / LAMPORTS_PER_SOL + estRentSol + 0.0005

    log(
      `\n[CANDIDATE ${cand.symbol}/toroSOL] pool=${whirlpoolPda.toBase58()} (cfg=${bridgeConfig.toBase58().slice(0, 8)})\n` +
        `  24h: liq=$${cand.dexScreener24h.liqUsd} vol=$${cand.dexScreener24h.vol24hUsd} txs=${cand.dexScreener24h.tx24h} | ${cand.ownedBacking}\n` +
        `  Band ±${(POOL_BAND_PCT * 100).toFixed(0)}%: ticks=[${tickLower},${initTick},${tickUpper}] (taStarts=${uniqueTaStarts.join(',')}) | L=${planLiq.liquidity}\n` +
        `  LP: ${(Number(planLiq.reqA) / 10 ** cand.decimals).toFixed(2)} ${cand.symbol} (${SWAP_SOL_PER_POOL} SOL) + ${(Number(planLiq.reqB) / 1e9).toFixed(5)} toroSOL (mintSol=${(Number(mintSolLam) / 1e9).toFixed(4)})\n` +
        `  Est Rent: ${estRentSol.toFixed(5)} SOL | Total Native SOL Outflow: ${estNativeSolOutflow.toFixed(5)} SOL`,
    )

    if (cli.planOnly) {
      dryRunSummary.push({ id: cand.id, whirlpool: whirlpoolPda.toBase58(), estRentSol, estNativeSolOutflow })
      continue
    }

    // Strict headroom guard: wait until 331 >= HARD_MIN_POST_TX_SOL (0.22) + estNativeSolOutflow + 0.012 buffer!
    const requiredStartSol = HARD_MIN_POST_TX_SOL + estNativeSolOutflow + 0.012
    const solWait = await waitOperatorSol(
      conn,
      manager.publicKey,
      requiredStartSol,
      cli.execute,
      cli.waitSolTimeoutSec,
      `pre-${cand.symbol}`,
    )
    if (!solWait.ok) {
      log(`[graceful-stop] Skipping ${cand.symbol} & remaining pools to strictly protect 331 >= ${HARD_MIN_POST_TX_SOL} SOL floor!`)
      break
    }

    const txSigs: string[] = []
    const vaultAKp = Keypair.generate()
    const vaultBKp = Keypair.generate()
    const posMintKp = Keypair.generate()
    const posPda = derivePositionPda(posMintKp.publicKey)
    const posTokenAta = deriveAta(manager.publicKey, posMintKp.publicKey, TOKEN_2022_PROGRAM)

    // Re-check live toroSOL balance right after wait (in case Keeper redeemed during wait)
    const freshToro = (await getTokenBalanceAndWithheld(conn, toroAta)).spendable
    const freshShortfall = neededToroGross > freshToro ? neededToroGross - freshToro : 0n
    const freshMintSolLam =
      freshShortfall > 0n
        ? BigInt(Math.ceil((Number(freshShortfall) / 1e9) * navSol * 1.003 * LAMPORTS_PER_SOL))
        : 0n

    // TX 0 (optional): Sanctum 0%-fee DepositSol ONLY if 331 toroSOL < neededToroGross
    if (freshMintSolLam > 1_000_000n) {
      const res0 = await simulateOrSendTx(
        conn,
        [
          ixDepositSol({
            stakePool: stakePoolPk,
            reserveStake: sp.reserveStake,
            funder: manager.publicKey,
            destinationTokenAccount: toroAta,
            managerFeeAccount: sp.managerFeeAccount,
            referrerTokenAccount: toroAta,
            poolMint: toroMint,
            lamports: freshMintSolLam,
          }),
        ],
        manager,
        [],
        { cuLimit: 100_000, cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS, dryRun: !cli.execute, label: `${cand.symbol}:tx0-mint-toro` },
      )
      if (res0.sig) {
        txSigs.push(res0.sig)
        await assertPostTxSol(conn, manager.publicKey, `${cand.symbol}:post-tx0`)
      }
    }

    // TX 1: Jupiter Swap SWAP_SOL_PER_POOL SOL -> Spoke (creates T22 Spoke ATA automatically!)
    const freshQuote = await fetchJupiterQuote(WSOL_MINT.toBase58(), cand.mint, swapLamports.toString(), 250)
    const res1 = await simulateOrSendJupiterSwap(conn, freshQuote, manager, !cli.execute, `${cand.symbol}:tx1-jup-sol->${cand.symbol}`)
    if (res1.sig) {
      txSigs.push(res1.sig)
      await assertPostTxSol(conn, manager.publicKey, `${cand.symbol}:post-tx1-swap`)
    }

    // TX 2: [initFeeTier] + initPoolV2 + setFeeRate(3000) + setProtocolFeeRate(2500) + initDynamicTickArrays
    const tx2Ixs: TransactionInstruction[] = []
    if (needInitFt) {
      tx2Ixs.push(
        ixInitializeFeeTier({
          config: bridgeConfig,
          funder: manager.publicKey,
          feeAuthority: orcaAuth.publicKey,
          tickSpacing: POOL_TICK_SPACING,
          defaultFeeRate: POOL_FEE_RATE,
        }),
      )
    }
    if (!poolAcc) {
      tx2Ixs.push(
        ixInitializePoolV2({
          config: bridgeConfig,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenProgramA: spokeProg,
          tokenProgramB: TOKEN_2022_PROGRAM,
          funder: manager.publicKey,
          tokenVaultA: vaultAKp.publicKey,
          tokenVaultB: vaultBKp.publicKey,
          tickSpacing: POOL_TICK_SPACING,
          initialSqrtPrice: initSqrtPrice,
        }),
        ixSetFeeRate({
          config: bridgeConfig,
          whirlpool: whirlpoolPda,
          feeAuthority: orcaAuth.publicKey,
          feeRate: POOL_FEE_RATE,
        }),
        ixSetProtocolFeeRate({
          config: bridgeConfig,
          whirlpool: whirlpoolPda,
          feeAuthority: orcaAuth.publicKey,
          protocolFeeRate: POOL_PROTO_RATE,
        }),
      )
    }
    for (const st of uniqueTaStarts) {
      tx2Ixs.push(
        ixInitializeDynamicTickArray({
          whirlpool: whirlpoolPda,
          funder: manager.publicKey,
          startTickIndex: st,
          idempotent: true,
        }),
      )
    }

    const tx2ExtraSigners = poolAcc ? [] : [orcaAuth, vaultAKp, vaultBKp]
    const tx2Bytes = estimateLegacyTxBytes(tx2Ixs, manager.publicKey, tx2ExtraSigners.length)
    log(`  [tx2 wire check] ${cand.symbol}: bytes=${tx2Bytes} (<= 1232)`)
    if (tx2Bytes > 1232) throw new Error(`TX 2 too large for ${cand.symbol}: ${tx2Bytes} B`)

    const res2 = await simulateOrSendTx(conn, tx2Ixs, manager, tx2ExtraSigners, {
      cuLimit: 240_000,
      cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
      dryRun: !cli.execute,
      label: `${cand.symbol}:tx2-init-pool-30bp-25pct`,
    })
    if (res2.sig) {
      txSigs.push(res2.sig)
      feeTier64Exists = true
      await assertPostTxSol(conn, manager.publicKey, `${cand.symbol}:post-tx2-init-pool`)
    }

    // TX 3: openPositionWithTokenExtensions + increaseLiquidityV2 + ixWithdrawWithheldFromAccounts([toroAta, vaultB])
    if (!cli.execute) {
      // Dry-run: verify TX 3 exact wire bytes <= 1232 (cannot run BPF sim until TX 2 creates whirlpool on-chain)
      const tx3DryIxs: TransactionInstruction[] = [
        ixOpenPositionWithTokenExtensions({
          funder: manager.publicKey,
          owner: manager.publicKey,
          positionMint: posMintKp.publicKey,
          whirlpool: whirlpoolPda,
          tickLowerIndex: tickLower,
          tickUpperIndex: tickUpper,
          withTokenMetadata: true,
        }),
        ixIncreaseLiquidityV2({
          whirlpool: whirlpoolPda,
          tokenProgramA: spokeProg,
          tokenProgramB: TOKEN_2022_PROGRAM,
          positionAuthority: manager.publicKey,
          position: posPda,
          positionTokenAccount: posTokenAta,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenOwnerAccountA: spokeAta,
          tokenOwnerAccountB: toroAta,
          tokenVaultA: vaultAKp.publicKey,
          tokenVaultB: vaultBKp.publicKey,
          tickArrayLower: deriveTickArrayPda(whirlpoolPda, taStartLo),
          tickArrayUpper: deriveTickArrayPda(whirlpoolPda, taStartHi),
          liquidityAmount: planLiq.liquidity,
          tokenMaxA: (planLiq.reqA * 103n) / 100n + 1000n,
          tokenMaxB: grossUpT22(planLiq.reqB, t22Bps, 200),
        }),
        ixWithdrawWithheldFromAccounts({
          mint: toroMint,
          destination: toroAta,
          authority: manager.publicKey,
          sources: [toroAta, vaultBKp.publicKey],
        }),
      ]
      const tx3Bytes = estimateLegacyTxBytes(tx3DryIxs, manager.publicKey, 1)
      log(`  [tx3 dry-run wire check] ${cand.symbol}: bytes=${tx3Bytes} (<= 1232; full sigVerify=true executes right after tx2 in --execute)`)
      if (tx3Bytes > 1232) throw new Error(`TX 3 too large for ${cand.symbol}: ${tx3Bytes} B`)
      dryRunSummary.push({
        id: cand.id,
        whirlpool: whirlpoolPda.toBase58(),
        tx1Cu: res1.unitsConsumed,
        tx2Cu: res2.unitsConsumed,
        tx2Bytes,
        tx3Bytes,
        estRentSol: Number(estRentSol.toFixed(5)),
        estNativeSolOutflow: Number(estNativeSolOutflow.toFixed(5)),
      })
      deployedCount += 1
      continue
    }

    // LIVE EXECUTE TX 3: re-fetch freshly created whirlpool & post-swap Spoke balance!
    const [liveWpInfo, postSpokeBal, postToroBal] = await Promise.all([
      conn.getAccountInfo(whirlpoolPda, 'confirmed'),
      getTokenBalanceAndWithheld(conn, spokeAta),
      getTokenBalanceAndWithheld(conn, toroAta),
    ])
    if (!liveWpInfo) throw new Error(`Freshly initialized whirlpool ${whirlpoolPda.toBase58()} not found!`)
    const liveWp = parseWhirlpool(Buffer.from(liveWpInfo.data))
    const availSpoke = (postSpokeBal.spendable * 98n) / 100n
    const availToroNet =
      ((postToroBal.spendable > TORO_KEEP_CUSHION_ATOMS
        ? postToroBal.spendable - TORO_KEEP_CUSHION_ATOMS
        : postToroBal.spendable) *
        BigInt(10_000 - t22Bps - 50)) /
      10_000n
    const liveLiq = computeLiquidityForAmounts(liveWp.sqrtPrice, tickLower, tickUpper, availSpoke, availToroNet)
    if (liveLiq.liquidity <= 0n) throw new Error(`Computed liveLiq <= 0 for ${cand.symbol}`)

    const tx3Ixs: TransactionInstruction[] = [
      ixOpenPositionWithTokenExtensions({
        funder: manager.publicKey,
        owner: manager.publicKey,
        positionMint: posMintKp.publicKey,
        whirlpool: whirlpoolPda,
        tickLowerIndex: tickLower,
        tickUpperIndex: tickUpper,
        withTokenMetadata: true,
      }),
      ixIncreaseLiquidityV2({
        whirlpool: whirlpoolPda,
        tokenProgramA: spokeProg,
        tokenProgramB: TOKEN_2022_PROGRAM,
        positionAuthority: manager.publicKey,
        position: posPda,
        positionTokenAccount: posTokenAta,
        tokenMintA: mintA,
        tokenMintB: mintB,
        tokenOwnerAccountA: spokeAta,
        tokenOwnerAccountB: toroAta,
        tokenVaultA: liveWp.tokenVaultA,
        tokenVaultB: liveWp.tokenVaultB,
        tickArrayLower: deriveTickArrayPda(whirlpoolPda, taStartLo),
        tickArrayUpper: deriveTickArrayPda(whirlpoolPda, taStartHi),
        liquidityAmount: liveLiq.liquidity,
        tokenMaxA: postSpokeBal.spendable,
        tokenMaxB: grossUpT22(liveLiq.reqB, t22Bps, 200),
      }),
      ixWithdrawWithheldFromAccounts({
        mint: toroMint,
        destination: toroAta,
        authority: manager.publicKey,
        sources: [toroAta, liveWp.tokenVaultB],
      }),
    ]

    const res3 = await simulateOrSendTx(conn, tx3Ixs, manager, [posMintKp], {
      cuLimit: 240_000,
      cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
      dryRun: false,
      label: `${cand.symbol}:tx3-open+seed+recover`,
    })
    if (res3.sig) txSigs.push(res3.sig)
    await assertPostTxSol(conn, manager.publicKey, `${cand.symbol}:post-tx3-seed`)

    // Verify on-chain L > 0 & inRange
    const [verWpInfo, verPosInfo, verVaultB] = await Promise.all([
      conn.getAccountInfo(whirlpoolPda, 'confirmed'),
      conn.getAccountInfo(posPda, 'confirmed'),
      getTokenBalanceAndWithheld(conn, liveWp.tokenVaultB),
    ])
    const verWp = parseWhirlpool(Buffer.from(verWpInfo!.data))
    const verPos = parsePosition(Buffer.from(verPosInfo!.data))
    const verAmts = computeAmountsForLiquidity(verWp.sqrtPrice, verPos.tickLowerIndex, verPos.tickUpperIndex, verPos.liquidity)
    const inRange = verPos.tickLowerIndex <= verWp.tickCurrentIndex && verWp.tickCurrentIndex < verPos.tickUpperIndex
    log(
      `[VERIFIED LIVE ${cand.symbol}/toroSOL] pool=${whirlpoolPda.toBase58()} pos=${posPda.toBase58()} ` +
        `ticks=[${verPos.tickLowerIndex},${verWp.tickCurrentIndex},${verPos.tickUpperIndex}] inRange=${inRange} ` +
        `L=${verPos.liquidity} poolL=${verWp.liquidity} fee=${verWp.feeRate / 100}bp proto=${verWp.protocolFeeRate / 100}% vaultWh=${verVaultB.withheld}`,
    )
    if (!inRange || verPos.liquidity <= 0n || verWp.liquidity <= 0n) {
      throw new Error(`Post-deploy on-chain verification failed on ${cand.symbol}!`)
    }

    const rec: GraphBridgeRigRecord = {
      id: cand.id,
      symbol: cand.symbol,
      pair: `${cand.symbol} / toroSOL`,
      status: 'live',
      config: bridgeConfig.toBase58(),
      whirlpool: whirlpoolPda.toBase58(),
      feeTier: feeTier64Pda.toBase58(),
      tickSpacing: POOL_TICK_SPACING,
      feeRate: verWp.feeRate,
      feeBps: verWp.feeRate / 100,
      protocolFeeRate: verWp.protocolFeeRate,
      tokenMintA: mintA.toBase58(),
      tokenMintB: mintB.toBase58(),
      tokenSymbolA: cand.symbol,
      tokenSymbolB: 'toroSOL',
      tokenProgramA: spokeProg.toBase58(),
      tokenProgramB: TOKEN_2022_PROGRAM.toBase58(),
      tokenVaultA: liveWp.tokenVaultA.toBase58(),
      tokenVaultB: liveWp.tokenVaultB.toBase58(),
      position: posPda.toBase58(),
      positionMint: posMintKp.publicKey.toBase58(),
      positionTokenAccount: posTokenAta.toBase58(),
      tickLower: verPos.tickLowerIndex,
      tickUpper: verPos.tickUpperIndex,
      currentTick: verWp.tickCurrentIndex,
      liquidity: verPos.liquidity.toString(),
      poolLiquidity: verWp.liquidity.toString(),
      depositedA: verAmts.reqA.toString(),
      depositedB: verAmts.reqB.toString(),
      depositedUiA: Number((Number(verAmts.reqA) / 10 ** cand.decimals).toFixed(6)),
      depositedUiB: Number((Number(verAmts.reqB) / 1e9).toFixed(9)),
      swapSolSpent: SWAP_SOL_PER_POOL,
      estRentSol: Number(estRentSol.toFixed(5)),
      ownedBacking: cand.ownedBacking,
      dexScreener24h: cand.dexScreener24h,
      txSigs,
      deployedAtUtc: new Date().toISOString(),
    }

    stateOut.rigs.push(rec)
    stateOut.updatedAtUtc = new Date().toISOString()
    fs.mkdirSync(STATE_DIR, { recursive: true })
    fs.writeFileSync(GRAPH_BRIDGE_RIGS_FILE, JSON.stringify(stateOut, null, 2) + '\n')
    log(`Persisted ${cand.id} -> ${path.relative(process.cwd(), GRAPH_BRIDGE_RIGS_FILE)}`)
    deployedCount += 1
  }

  // Post-execute Jupiter 2-way routing check across newly deployed pools
  if (cli.execute && stateOut.rigs.length > 0) {
    log('\n=== Post-Deploy Jupiter Routing Check (waiting 8s for Jupiter pool indexer...) ===')
    await sleep(8000)
    const toroStr = toroMint.toBase58()
    for (const r of stateOut.rigs) {
      const amtSpoke = String(Math.max(1, Math.floor(Number(r.depositedA) * 0.25)))
      const directBuy = await probeJupiterRoute(r.tokenMintA, toroStr, amtSpoke, true)
      await sleep(700)
      const directSell = await probeJupiterRoute(toroStr, r.tokenMintA, '3000000', true)
      await sleep(700)
      const multiBuy = await probeJupiterRoute(r.tokenMintA, toroStr, amtSpoke, false)
      await sleep(700)
      const multiSell = await probeJupiterRoute(toroStr, r.tokenMintA, '3000000', false)
      await sleep(700)
      r.jupiterVerification = { directBuy, directSell, multiBuy, multiSell }
      log(
        `  [JUP ${r.symbol}] directBuy=${directBuy.status}(${JSON.stringify(directBuy.routeLabels ?? directBuy.error)}) ` +
          `directSell=${directSell.status}(${JSON.stringify(directSell.routeLabels ?? directSell.error)}) | ` +
          `multiBuy=${multiBuy.status} multiSell=${multiSell.status}`,
      )
    }
    stateOut.updatedAtUtc = new Date().toISOString()
    fs.writeFileSync(GRAPH_BRIDGE_RIGS_FILE, JSON.stringify(stateOut, null, 2) + '\n')
  }

  const endSol = (await conn.getBalance(manager.publicKey, 'confirmed')) / LAMPORTS_PER_SOL
  log(`\n=== SUMMARY (${modeLabel}) | endSol=${endSol.toFixed(4)} SOL ===`)
  console.log(
    JSON.stringify(
      {
        mode: modeLabel,
        bridgeConfig: bridgeConfig.toBase58(),
        startSol: Number((solLamStart / LAMPORTS_PER_SOL).toFixed(5)),
        endSol: Number(endSol.toFixed(5)),
        deployedCount,
        dryRunSummary: cli.execute ? undefined : dryRunSummary,
        liveRigs: cli.execute ? stateOut.rigs : undefined,
      },
      null,
      2,
    ),
  )
}

main().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
