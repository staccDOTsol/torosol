#!/usr/bin/env bun
/**
 * 20_wave8_proto_harvest.ts — Zero-Rent-Waste Legacy Orca Protocol Fee Harvester + Jupiter SOL Liquidator.
 *
 * Executes Wave 8 zero-stranded-rent protocol fee harvests across 19 legacy 12N Orca pools:
 *   Phase A (Zero-Swap Stables/SOL/LST — atomic createTempAta -> collectProtocolFeesV2 -> burnDeadDust -> closeTempAta):
 *     - 64POOLS (7GdXnb) x 6 pools -> USDC, USDT, JitoSOL (into 331's existing ATAs)
 *     - 4yCRhA x 8 pools           -> SOL, USDC, USDT, JitoSOL, mSOL (into 331's existing ATAs + atomic WSOL unwrap)
 *     - DSsdDoR6 (USDC / HbDKK7)   -> USDC (with permissionless HarvestWithheldTokensToMint + burn + close)
 *   Phase B (Liquidatable Blue-Chip/Meme — atomic collect + burnDeadDust + closeDeadAta -> Jupiter -> SOL -> closeInputAta):
 *     - 7gszZqsJ (cbBTC / 7GdXnb)  -> cbBTC -> Jupiter -> native SOL -> close cbBTC ATA
 *     - 6RS4Z3SQ (NAwxoz / Bonk)   -> Bonk  -> Jupiter -> native SOL -> close Bonk ATA
 *     - Eke1nUfs (NAwxoz / $WIF)   -> $WIF  -> Jupiter -> native SOL -> close $WIF ATA
 *     - CCWNRuE2 (NAwxoz / Pnut)   -> Pnut  -> Jupiter -> native SOL -> close Pnut ATA
 *
 * HARD GUARDRAILS:
 *   - NEVER touches Holosol stake or toroSOL keeper pools (3m5V1Ufe..., 559rsvoX...) or toroSOL mint.
 *   - Waits/checks 331 native SOL >= 0.210 SOL before opening ANY temporary ATA (keeper reserve is 0.180 SOL).
 *   - ALWAYS simulates every legacy & versioned transaction with sigVerify: true before broadcasting.
 *   - Closes EVERY temporary ATA cleanly so stranded ATA rent = 0.000000 SOL.
 *   - Dry-run by default (--dry-run always overrides --execute).
 *
 * Usage:
 *   bun run src/20_wave8_proto_harvest.ts --dry-run
 *   bun run src/20_wave8_proto_harvest.ts --execute
 */
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnCheckedInstruction,
  createCloseAccountInstruction,
} from '@solana/spl-token'
import {
  JUPITER_API_KEY,
  JUPITER_URL,
  RPC_URL,
  SOL_USDC_ORACLE_POOL,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
} from './config'
import { confirmByPolling, log, simulateOrSendTx, sleep } from './tx'
import { deriveAta, ixCollectProtocolFeesV2, parseWhirlpool, sqrtPriceX64ToPrice } from './whirlpool'

// ------------------------------------------------------------------- constants & guardrails
const MIN_SOL_BEFORE_TEMP_ATA = 0.21 // Strictly >= 0.21 SOL before opening any temp ATA
const HARD_MIN_SOL_FLOOR = 0.18 // Never dip below toroSOL keeper MIN_SOL_RESERVE
const WAIT_SOL_TIMEOUT_MS = 180_000
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.PRIO_FEE ?? '3000')
const MIN_JUP_OUT_SOL = 0.0005 // Refuse liquidatable pool unless Jupiter quotes >= 0.0005 SOL (>25x gas)
const JUP_SLIPPAGE_BPS = 150

const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
const JITOSOL_MINT = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn'
const MSOL_MINT = 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So'
const INF_MINT = '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm'

const DEAD_64POOLS = '7GdXnbXCxahGiMf62ngWS1Wg3aQeCXGJXVEmFLNxHnzv'
const DEAD_4YCRHA = '4yCRhAneWCKtGfW8tj2KX1Lmaw8K16KPZbNi3yv3jfG7'
const DEAD_NAWXOZ = 'NAwxoz3UGmPBZU9W1oNAkEjiHuD9PUq8HQ2GZAM61Wp'
const DEAD_HBDKK7 = 'HbDKK7reJfnQP8j5sivVHcsW2U53eWC7AyjZ8qt61Hkp'

const CBBTC_MINT = 'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij'
const BONK_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
const WIF_MINT = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm'
const PNUT_MINT = '2qEHjDLDLbuBgRYvsxhc5D6uDWAivNFZGan56P1tpump'

const FORBIDDEN_POOLS = new Set([
  '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up',
  '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3',
])
const FORBIDDEN_MINTS = new Set(['Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt'])

interface AtomicDustBatchSpec {
  label: string
  deadMint: string
  pools: string[]
}

const PHASE_A_BATCHES: AtomicDustBatchSpec[] = [
  {
    label: '64POOLS-batch1(USDC+USDT)',
    deadMint: DEAD_64POOLS,
    pools: [
      '5b7mTUTRBZxqiXVStALp45EQPJBVxTfBfHaZXWHksSWS', // USDC ~$0.188
      'EhrRivDTxT9JQkFXWEjvAAAkFTYiN1RV3bxSjDi8Ri7h', // USDT ~$0.094
      '5Upwxqap9SYw9uHEQAZbxxHRbq1hBwYHuNXZPFa3zV9H', // USDT ~$0.062
    ],
  },
  {
    label: '64POOLS-batch2(USDC+USDT+JitoSOL)',
    deadMint: DEAD_64POOLS,
    pools: [
      '5krEJLMXegyEhhXsEz6QVu3PWgsoH7jpa7dyRzCPvGgG', // USDC ~$0.054
      'CNKPXf84t992SwAiDNrKjVDvV4CtGFrDegXHff1sxGFE', // USDT ~$0.019
      '5gsy98RemJP64Fy2LJENTTno2AAgXUUVCHRC65cRHiui', // JitoSOL ~$0.012
    ],
  },
  {
    label: '4yCRhA-batch1(USDT+SOL)',
    deadMint: DEAD_4YCRHA,
    pools: [
      '6YaYo5eEiiDkX4dQoSRQAhvcEBcxC66is6ppE4PRaLah', // USDT ~$0.017
      'DvUXWFn6m4Zibd6jw8pgGsK37FrcDeAgutJcdVggV5Kv', // SOL  ~$0.016
      '58qe28FbBLrxwJvV2Z4zhxT8s8eCxvRto94MUmyRCEG9', // USDT ~$0.011
    ],
  },
  {
    label: '4yCRhA-batch2(USDC+USDT+mSOL)',
    deadMint: DEAD_4YCRHA,
    pools: [
      '58xxRZzw7w8G3VTQUWRmkgrp8czZ1mYngepEL6U91J8U', // USDC ~$0.010
      'EggnPtf36r8C44914P44V1RBNjmWeSFJ12PxrKvqKE31', // USDT ~$0.008
      '6dzgKdN2NiGEJnG7ub7z3JcixDZGpZAPNP7dKJbxJxT9', // mSOL ~$0.007
    ],
  },
  {
    label: '4yCRhA-batch3(mSOL+JitoSOL)',
    deadMint: DEAD_4YCRHA,
    pools: [
      '4yhQqcNECgACvZFRULjQuQFSpjbPAoiW9F9wyMvpfD5j', // mSOL ~$0.005
      '7u68vjTpmV8TS2kh1JdJmL5RZ1KjZrsrn5ogMveSqeBH', // JitoSOL ~$0.004
    ],
  },
  {
    label: 'HbDKK7(USDC)',
    deadMint: DEAD_HBDKK7,
    pools: [
      'DSsdDoR6QUCybgEiEpJoqh9fV7f4XDoBVjpzkvrBCiCt', // USDC ~$0.061
    ],
  },
]

interface LiquidatePoolSpec {
  label: string
  pool: string
  deadMint: string
  liquidMint: string
  symbol: string
}

const PHASE_B_POOLS: LiquidatePoolSpec[] = [
  {
    label: '7gszZqsJ(cbBTC)',
    pool: '7gszZqsJu3iitfFePkEEwpkm1pyFBSrosYr44LBzkFUo',
    deadMint: DEAD_64POOLS,
    liquidMint: CBBTC_MINT,
    symbol: 'cbBTC',
  },
  {
    label: '6RS4Z3SQ(Bonk)',
    pool: '6RS4Z3SQsAMPHWznwmtAwiLeF7GXWJpeEcsyfhyUvwcD',
    deadMint: DEAD_NAWXOZ,
    liquidMint: BONK_MINT,
    symbol: 'Bonk',
  },
  {
    label: 'Eke1nUfs(WIF)',
    pool: 'Eke1nUfsEdR3KMZKQ3SAoEsXbTiJpc6noTw5jrWTKDuf',
    deadMint: DEAD_NAWXOZ,
    liquidMint: WIF_MINT,
    symbol: 'WIF',
  },
  {
    label: 'CCWNRuE2(Pnut)',
    pool: 'CCWNRuE2WeuarLVVwyHi4cHhdRquwUdL1JpLLbhA7Lae',
    deadMint: DEAD_NAWXOZ,
    liquidMint: PNUT_MINT,
    symbol: 'Pnut',
  },
]

// ------------------------------------------------------------------- helpers
function createRpc(): Connection {
  return new Connection(RPC_URL, {
    commitment: 'confirmed',
    wsEndpoint: 'wss://localhost:1',
    disableRetryOnRateLimit: false,
    confirmTransactionInitialTimeout: 60_000,
  })
}

/** Token-2022 permissionless HarvestWithheldTokensToMint (TransferFeeInstruction::HarvestWithheldTokensToMint = [26, 4]). */
function ixHarvestWithheldTokensToMint(mint: PublicKey, sourceAccount: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: sourceAccount, isSigner: false, isWritable: true },
    ],
    data: Buffer.from([26, 4]),
  })
}

interface MintInfo {
  program: PublicKey
  decimals: number
  hasTransferFee: boolean
  transferFeeBps: number
  maxTransferFee: bigint
}

async function fetchMintInfoMap(conn: Connection, mints: string[]): Promise<Map<string, MintInfo>> {
  const uniq = [...new Set(mints)]
  const epoch = (await conn.getEpochInfo('confirmed')).epoch
  const accs = await conn.getMultipleAccountsInfo(uniq.map((m) => new PublicKey(m)), 'confirmed')
  const map = new Map<string, MintInfo>()
  uniq.forEach((m, i) => {
    const acc = accs[i]
    if (!acc) throw new Error(`Missing mint account ${m}`)
    const d = acc.data
    let hasTransferFee = false
    let transferFeeBps = 0
    let maxTransferFee = 0n
    if (acc.owner.equals(TOKEN_2022_PROGRAM) && d.length > 165 && d[165] === 1) {
      let off = 166
      while (off + 4 <= d.length) {
        const type = d.readUInt16LE(off)
        const len = d.readUInt16LE(off + 2)
        if (type === 0) break
        if (type === 1 && len >= 108) {
          const body = d.subarray(off + 4, off + 4 + len)
          const olderBps = body.readUInt16LE(88)
          const olderMax = body.readBigUInt64LE(80)
          const newerEpoch = body.readBigUInt64LE(90)
          const newerMax = body.readBigUInt64LE(98)
          const newerBps = body.readUInt16LE(106)
          hasTransferFee = true
          if (BigInt(epoch) >= newerEpoch) {
            transferFeeBps = newerBps
            maxTransferFee = newerMax
          } else {
            transferFeeBps = olderBps
            maxTransferFee = olderMax
          }
        }
        off += 4 + len
      }
    }
    map.set(m, {
      program: acc.owner,
      decimals: d[44]!,
      hasTransferFee,
      transferFeeBps,
      maxTransferFee,
    })
  })
  return map
}

function calcT22ReceivedAfterFee(rawAmount: bigint, info: MintInfo): bigint {
  if (!info.hasTransferFee || info.transferFeeBps === 0 || rawAmount === 0n) return rawAmount
  // Token-2022 ceil(amount * bps / 10_000) capped at maxTransferFee
  const fee = (rawAmount * BigInt(info.transferFeeBps) + 9999n) / 10_000n
  const capped = fee > info.maxTransferFee ? info.maxTransferFee : fee
  return rawAmount > capped ? rawAmount - capped : 0n
}

async function waitForSolGuard(conn: Connection, wallet: PublicKey, minSol: number, execute: boolean): Promise<number> {
  const start = Date.now()
  while (true) {
    const bal = (await conn.getBalance(wallet, 'confirmed')) / LAMPORTS_PER_SOL
    if (bal >= minSol) return bal
    if (!execute) {
      log(`[guard] dry-run note: 331 SOL=${bal.toFixed(6)} (< ${minSol.toFixed(3)} live gate)`)
      return bal
    }
    const elapsed = Date.now() - start
    if (elapsed >= WAIT_SOL_TIMEOUT_MS) {
      throw new Error(`331 SOL stayed at ${bal.toFixed(6)} (< ${minSol.toFixed(3)}) for ${WAIT_SOL_TIMEOUT_MS / 1000}s; aborting`)
    }
    log(`[guard] waiting for keeper post-snipe SOL window: 331=${bal.toFixed(6)} < ${minSol.toFixed(3)} (${Math.round(elapsed / 1000)}s)...`)
    await sleep(4_000)
  }
}

interface BalanceSnap {
  sol: number
  usdc: number
  usdt: number
  jito: number
  msol: number
  inf: number
  toro: number
}

async function snapshotWallet(conn: Connection, owner: PublicKey): Promise<BalanceSnap> {
  const [balLam, spl, t22] = await Promise.all([
    conn.getBalance(owner, 'confirmed'),
    conn.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM }, 'confirmed'),
    conn.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_2022_PROGRAM }, 'confirmed'),
  ])
  const m = new Map<string, number>()
  for (const a of [...spl.value, ...t22.value]) {
    const info = a.account.data.parsed.info
    m.set(info.mint, Number(info.tokenAmount.uiAmountString ?? '0'))
  }
  return {
    sol: balLam / LAMPORTS_PER_SOL,
    usdc: m.get(USDC_MINT.toBase58()) ?? 0,
    usdt: m.get(USDT_MINT) ?? 0,
    jito: m.get(JITOSOL_MINT) ?? 0,
    msol: m.get(MSOL_MINT) ?? 0,
    inf: m.get(INF_MINT) ?? 0,
    toro: m.get('Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt') ?? 0,
  }
}

function jupHeaders(): Record<string, string> {
  return JUPITER_API_KEY ? { 'x-api-key': JUPITER_API_KEY, 'content-type': 'application/json' } : { 'content-type': 'application/json' }
}
function jupSwapBase(): string {
  return JUPITER_API_KEY ? `${JUPITER_URL}/swap/v1` : 'https://lite-api.jup.ag/swap/v1'
}

async function fetchJupiterQuote(inputMint: string, amountRaw: bigint): Promise<any | null> {
  const url =
    `${jupSwapBase()}/quote?inputMint=${inputMint}&outputMint=${WSOL_MINT.toBase58()}` +
    `&amount=${amountRaw.toString()}&slippageBps=${JUP_SLIPPAGE_BPS}&restrictIntermediateTokens=true`
  const r = await fetch(url, { headers: jupHeaders(), signal: AbortSignal.timeout(10_000) })
  if (!r.ok) return null
  return (await r.json()) as any
}

async function executeJupiterSwapToSol(
  conn: Connection,
  payer: Keypair,
  quoteResponse: any,
  label: string,
  execute: boolean,
): Promise<{ sig: string | null; unitsConsumed?: number }> {
  const r = await fetch(`${jupSwapBase()}/swap`, {
    method: 'POST',
    headers: jupHeaders(),
    body: JSON.stringify({
      quoteResponse,
      userPublicKey: payer.publicKey.toBase58(),
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: 10_000,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) {
    const txt = await r.text()
    throw new Error(`Jupiter /swap failed (${r.status}): ${txt.slice(0, 180)}`)
  }
  const j = (await r.json()) as { swapTransaction: string; lastValidBlockHeight: number }
  const vtx = VersionedTransaction.deserialize(Buffer.from(j.swapTransaction, 'base64'))
  vtx.sign([payer])

  const sim = await conn.simulateTransaction(vtx, { sigVerify: true, commitment: 'confirmed' })
  if (sim.value.err) {
    log(`SIM FAILED [${label}]: ${JSON.stringify(sim.value.err)}`)
    for (const l of (sim.value.logs ?? []).slice(-8)) log(`  | ${l}`)
    throw new Error(`Jupiter swap sim failed [${label}]: ${JSON.stringify(sim.value.err)}`)
  }
  log(`SIM OK [${label}] cu=${sim.value.unitsConsumed ?? '?'} (${execute ? 'BROADCASTING' : 'DRY-RUN'})`)
  if (!execute) return { sig: null, unitsConsumed: sim.value.unitsConsumed ?? undefined }

  const rawTx = Buffer.from(vtx.serialize())
  const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true })
  log(`SENT [${label}] ${sig}`)
  const conf = await confirmByPolling(conn, sig, j.lastValidBlockHeight, 90_000, rawTx)
  if (conf.err) throw new Error(`Jupiter swap failed [${label}] ${sig}: ${JSON.stringify(conf.err)}`)
  log(`CONFIRMED [${label}] ${sig}`)
  return { sig, unitsConsumed: sim.value.unitsConsumed ?? undefined }
}

// ------------------------------------------------------------------- main
async function main() {
  const argv = process.argv.slice(2)
  const dryRun = argv.includes('--dry-run') || !argv.includes('--execute')
  const execute = argv.includes('--execute') && !dryRun

  const conn = createRpc()
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const dep = loadDeployment()
  if (dep?.whirlpool) FORBIDDEN_POOLS.add(dep.whirlpool)
  if (dep?.usdcWhirlpool) FORBIDDEN_POOLS.add(dep.usdcWhirlpool)
  if (dep?.mint) FORBIDDEN_MINTS.add(dep.mint)

  // Safety check: confirm zero forbidden pools/mints in our plan
  const allTargetPools = [...PHASE_A_BATCHES.flatMap((b) => b.pools), ...PHASE_B_POOLS.map((p) => p.pool)]
  for (const p of allTargetPools) {
    if (FORBIDDEN_POOLS.has(p)) throw new Error(`GUARDRAIL VIOLATION: forbidden keeper pool ${p}`)
  }

  const [oracleAcc, beforeSnap] = await Promise.all([
    conn.getAccountInfo(SOL_USDC_ORACLE_POOL, 'confirmed'),
    snapshotWallet(conn, manager.publicKey),
  ])
  const solUsd = oracleAcc ? sqrtPriceX64ToPrice(parseWhirlpool(oracleAcc.data).sqrtPrice, 9, 6) : 71.7

  log(
    `=== 20_wave8_proto_harvest (${execute ? 'EXECUTE LIVE' : 'DRY-RUN'}) | SOL=$${solUsd.toFixed(4)} ` +
      `| 331=${beforeSnap.sol.toFixed(6)} SOL | USDC=${beforeSnap.usdc.toFixed(6)} | USDT=${beforeSnap.usdt.toFixed(6)} ` +
      `| Jito=${beforeSnap.jito.toFixed(6)} | mSOL=${beforeSnap.msol.toFixed(6)} ===`,
  )

  // Fetch all 19 Whirlpool accounts live
  const wpAccs = await conn.getMultipleAccountsInfo(allTargetPools.map((p) => new PublicKey(p)), 'confirmed')
  const wpMap = new Map<string, ReturnType<typeof parseWhirlpool>>()
  const allMints = new Set<string>([WSOL_MINT.toBase58()])
  allTargetPools.forEach((pk, i) => {
    const acc = wpAccs[i]
    if (!acc) throw new Error(`Missing whirlpool ${pk}`)
    const wp = parseWhirlpool(acc.data)
    if (FORBIDDEN_MINTS.has(wp.tokenMintA.toBase58()) || FORBIDDEN_MINTS.has(wp.tokenMintB.toBase58())) {
      throw new Error(`GUARDRAIL VIOLATION: forbidden keeper mint on ${pk}`)
    }
    wpMap.set(pk, wp)
    allMints.add(wp.tokenMintA.toBase58())
    allMints.add(wp.tokenMintB.toBase58())
  })
  const mintMap = await fetchMintInfoMap(conn, [...allMints])

  const txRecords: Array<{ phase: string; label: string; sig: string | null; cu?: number; note?: string }> = []

  // =========================================================================
  // PHASE A: ZERO-SWAP ATOMIC (createTempAta -> collect -> burnDeadDust -> closeTempAta)
  // =========================================================================
  log('\n--- PHASE A: ZERO-SWAP STABLES / SOL / LST ATOMIC COLLECT + BURN + CLOSE ---')
  for (const batch of PHASE_A_BATCHES) {
    const activePools = batch.pools.filter((pk) => {
      const wp = wpMap.get(pk)!
      return wp.protocolFeeOwedA > 0n || wp.protocolFeeOwedB > 0n
    })
    if (activePools.length === 0) {
      log(`[Phase A] skip ${batch.label}: already 0 owed`)
      continue
    }
    await waitForSolGuard(conn, manager.publicKey, MIN_SOL_BEFORE_TEMP_ATA, execute)

    const deadPk = new PublicKey(batch.deadMint)
    const deadInfo = mintMap.get(batch.deadMint)!
    const deadAta = deriveAta(manager.publicKey, deadPk, deadInfo.program)
    const wsolAta = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)
    const needsWsol = activePools.some((pk) => {
      const wp = wpMap.get(pk)!
      return wp.tokenMintA.equals(WSOL_MINT) || wp.tokenMintB.equals(WSOL_MINT)
    })

    const ixs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, deadAta, manager.publicKey, deadPk, deadInfo.program),
    ]
    if (needsWsol) {
      ixs.push(createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, wsolAta, manager.publicKey, WSOL_MINT, TOKEN_PROGRAM))
    }

    let burnAmount = 0n
    for (const pk of activePools) {
      const wp = wpMap.get(pk)!
      const mA = wp.tokenMintA.toBase58()
      const mB = wp.tokenMintB.toBase58()
      const infoA = mintMap.get(mA)!
      const infoB = mintMap.get(mB)!
      const rawDead = mA === batch.deadMint ? wp.protocolFeeOwedA : wp.protocolFeeOwedB
      burnAmount += calcT22ReceivedAfterFee(rawDead, deadInfo)
      ixs.push(
        ixCollectProtocolFeesV2({
          config: wp.whirlpoolsConfig,
          whirlpool: new PublicKey(pk),
          collectProtocolFeesAuthority: orcaAuth.publicKey,
          tokenMintA: wp.tokenMintA,
          tokenMintB: wp.tokenMintB,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          tokenDestinationA: deriveAta(manager.publicKey, wp.tokenMintA, infoA.program),
          tokenDestinationB: deriveAta(manager.publicKey, wp.tokenMintB, infoB.program),
          tokenProgramA: infoA.program,
          tokenProgramB: infoB.program,
        }),
      )
    }

    if (burnAmount > 0n) {
      ixs.push(createBurnCheckedInstruction(deadAta, deadPk, manager.publicKey, burnAmount, deadInfo.decimals, [], deadInfo.program))
    }
    if (deadInfo.hasTransferFee) {
      ixs.push(ixHarvestWithheldTokensToMint(deadPk, deadAta))
    }
    ixs.push(createCloseAccountInstruction(deadAta, manager.publicKey, manager.publicKey, [], deadInfo.program))
    if (needsWsol) {
      ixs.push(createCloseAccountInstruction(wsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
    }

    const res = await simulateOrSendTx(conn, ixs, manager, [orcaAuth], {
      cuLimit: 180_000 + activePools.length * 45_000,
      cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
      dryRun: !execute,
      label: `w8:phaseA:${batch.label}`,
    })
    txRecords.push({
      phase: 'A',
      label: batch.label,
      sig: res.sig,
      cu: res.unitsConsumed,
      note: `${activePools.length} pools, burn+close ${batch.deadMint.slice(0, 6)}`,
    })
  }

  // =========================================================================
  // PHASE B: COLLECT + BURN DEAD COUNTER-TOKEN -> JUPITER SWAP -> SOL -> CLOSE INPUT ATA
  // =========================================================================
  log('\n--- PHASE B: LIQUIDATABLE TOKENS (cbBTC / Bonk / WIF / Pnut) -> JUPITER -> SOL -> CLOSE ATA ---')
  for (const spec of PHASE_B_POOLS) {
    const wp = wpMap.get(spec.pool)!
    const mA = wp.tokenMintA.toBase58()
    const liqRaw = mA === spec.liquidMint ? wp.protocolFeeOwedA : wp.protocolFeeOwedB
    const deadRaw = mA === spec.deadMint ? wp.protocolFeeOwedA : wp.protocolFeeOwedB
    const liqPk = new PublicKey(spec.liquidMint)
    const liqInfo = mintMap.get(spec.liquidMint)!
    const liqAta = deriveAta(manager.publicKey, liqPk, liqInfo.program)
    const preLiqAcc = await conn.getAccountInfo(liqAta, 'confirmed')
    const preLiqBal = preLiqAcc && preLiqAcc.data.length >= 72 ? preLiqAcc.data.readBigUInt64LE(64) : 0n

    if (liqRaw === 0n && deadRaw === 0n && !preLiqAcc) {
      log(`[Phase B] skip ${spec.label}: already 0 owed and no open ATA`)
      continue
    }

    if (liqRaw > 0n || deadRaw > 0n) {
      // 1. Pre-flight Jupiter quote check: NEVER open a temp ATA unless Jupiter proves net-positive SOL!
      const preQuote = await fetchJupiterQuote(spec.liquidMint, liqRaw + preLiqBal)
      const preOutSol = preQuote ? Number(preQuote.outAmount) / LAMPORTS_PER_SOL : 0
      if (!preQuote || preOutSol < MIN_JUP_OUT_SOL) {
        log(`[Phase B] skip ${spec.label}: Jupiter quote ${preOutSol.toFixed(6)} SOL < ${MIN_JUP_OUT_SOL} min`)
        continue
      }
      log(`[Phase B] ${spec.label}: pre-quote ${liqRaw} ${spec.symbol} -> ${preOutSol.toFixed(6)} SOL (impact=${preQuote.priceImpactPct}%)`)

      await waitForSolGuard(conn, manager.publicKey, MIN_SOL_BEFORE_TEMP_ATA, execute)

      // 2. Collect pool + atomically burn & close dead counter-token ATA in same tx
      const deadPk = new PublicKey(spec.deadMint)
      const deadInfo = mintMap.get(spec.deadMint)!
      const deadAta = deriveAta(manager.publicKey, deadPk, deadInfo.program)
      const infoA = mintMap.get(wp.tokenMintA.toBase58())!
      const infoB = mintMap.get(wp.tokenMintB.toBase58())!
      const burnDead = calcT22ReceivedAfterFee(deadRaw, deadInfo)

      const collectIxs: TransactionInstruction[] = [
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, liqAta, manager.publicKey, liqPk, liqInfo.program),
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, deadAta, manager.publicKey, deadPk, deadInfo.program),
        ixCollectProtocolFeesV2({
          config: wp.whirlpoolsConfig,
          whirlpool: new PublicKey(spec.pool),
          collectProtocolFeesAuthority: orcaAuth.publicKey,
          tokenMintA: wp.tokenMintA,
          tokenMintB: wp.tokenMintB,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          tokenDestinationA: deriveAta(manager.publicKey, wp.tokenMintA, infoA.program),
          tokenDestinationB: deriveAta(manager.publicKey, wp.tokenMintB, infoB.program),
          tokenProgramA: infoA.program,
          tokenProgramB: infoB.program,
        }),
      ]
      if (burnDead > 0n) {
        collectIxs.push(createBurnCheckedInstruction(deadAta, deadPk, manager.publicKey, burnDead, deadInfo.decimals, [], deadInfo.program))
      }
      if (deadInfo.hasTransferFee) collectIxs.push(ixHarvestWithheldTokensToMint(deadPk, deadAta))
      collectIxs.push(createCloseAccountInstruction(deadAta, manager.publicKey, manager.publicKey, [], deadInfo.program))

      const colRes = await simulateOrSendTx(conn, collectIxs, manager, [orcaAuth], {
        cuLimit: 220_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: !execute,
        label: `w8:phaseB:collect(${spec.label})`,
      })
      txRecords.push({
        phase: 'B-collect',
        label: spec.label,
        sig: colRes.sig,
        cu: colRes.unitsConsumed,
        note: `collected ${spec.symbol}, burned+closed ${spec.deadMint.slice(0, 6)}`,
      })

      if (!execute) {
        log(`[Phase B] DRY-RUN verified pre-quote ${spec.symbol} -> +${preOutSol.toFixed(6)} SOL (+ close ${spec.symbol} ATA)`)
        continue
      }
    } else if (!execute) {
      continue
    }

    // 3. Read actual live balance in liqAta & liquidate via Jupiter -> native SOL (sigVerify: true)
    const liqAcc = await conn.getAccountInfo(liqAta, 'confirmed')
    const actualBal = liqAcc && liqAcc.data.length >= 72 ? liqAcc.data.readBigUInt64LE(64) : 0n
    if (actualBal > 0n) {
      const freshQuote = await fetchJupiterQuote(spec.liquidMint, actualBal)
      if (!freshQuote) throw new Error(`Fresh Jupiter quote unavailable for ${spec.symbol}`)
      const freshOutSol = Number(freshQuote.outAmount) / LAMPORTS_PER_SOL
      log(`[Phase B] swapping ${actualBal} ${spec.symbol} -> ~${freshOutSol.toFixed(6)} SOL`)
      const swapRes = await executeJupiterSwapToSol(conn, manager, freshQuote, `w8:phaseB:jup(${spec.symbol}->SOL)`, true)
      txRecords.push({
        phase: 'B-swap',
        label: `${spec.symbol}->SOL`,
        sig: swapRes.sig,
        cu: swapRes.unitsConsumed,
        note: `quoted +${freshOutSol.toFixed(6)} SOL`,
      })
    }

    // 4. Close emptied liquid ATA so 100% rent (0.00203928 SOL) returns to 331!
    const postLiqAcc = await conn.getAccountInfo(liqAta, 'confirmed')
    if (postLiqAcc) {
      const rem = postLiqAcc.data.length >= 72 ? postLiqAcc.data.readBigUInt64LE(64) : 0n
      const closeIxs: TransactionInstruction[] = []
      if (rem > 0n) {
        closeIxs.push(createBurnCheckedInstruction(liqAta, liqPk, manager.publicKey, rem, liqInfo.decimals, [], liqInfo.program))
      }
      closeIxs.push(createCloseAccountInstruction(liqAta, manager.publicKey, manager.publicKey, [], liqInfo.program))
      const closeRes = await simulateOrSendTx(conn, closeIxs, manager, [], {
        cuLimit: 40_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: false,
        label: `w8:phaseB:close(${spec.symbol})`,
      })
      txRecords.push({
        phase: 'B-close',
        label: `close(${spec.symbol})`,
        sig: closeRes.sig,
        cu: closeRes.unitsConsumed,
        note: 'rent refunded to 331',
      })
    }
  }

  // =========================================================================
  // POST-FLIGHT VERIFICATION: ZERO STRANDED TEMP ATAs + EXACT BEFORE/AFTER DELTAS
  // =========================================================================
  const tempMints = [DEAD_64POOLS, DEAD_4YCRHA, DEAD_NAWXOZ, DEAD_HBDKK7, CBBTC_MINT, BONK_MINT, WIF_MINT, PNUT_MINT, WSOL_MINT.toBase58()]
  const tempAtas = tempMints.map((m) => deriveAta(manager.publicKey, new PublicKey(m), mintMap.get(m)!.program))
  const [tempAccs, afterSnap] = await Promise.all([
    conn.getMultipleAccountsInfo(tempAtas, 'confirmed'),
    snapshotWallet(conn, manager.publicKey),
  ])
  const strandedAtas = tempMints.filter((_, i) => tempAccs[i] !== null)
  const solDelta = afterSnap.sol - beforeSnap.sol
  const usdcDelta = afterSnap.usdc - beforeSnap.usdc
  const usdtDelta = afterSnap.usdt - beforeSnap.usdt
  const jitoDelta = afterSnap.jito - beforeSnap.jito
  const msolDelta = afterSnap.msol - beforeSnap.msol
  const toroDelta = afterSnap.toro - beforeSnap.toro

  console.log(`\n=== 20_wave8_proto_harvest SUMMARY (${execute ? 'LIVE EXECUTED' : 'DRY-RUN'}) ===`)
  console.log(`  Transactions  : ${txRecords.length}`)
  for (const r of txRecords) {
    console.log(`    [${r.phase.padEnd(9)}] ${r.label.padEnd(34)} cu=${String(r.cu ?? '-').padStart(6)} sig=${r.sig ?? 'DRY-RUN'} (${r.note ?? ''})`)
  }
  console.log(`  Stranded temp ATAs : ${strandedAtas.length} (${strandedAtas.length === 0 ? '0.000000 SOL STRANDED RENT!' : strandedAtas.join(', ')})`)
  console.log(`  331 Guardrail (>= ${HARD_MIN_SOL_FLOOR} SOL): ${afterSnap.sol >= HARD_MIN_SOL_FLOOR ? 'OK' : 'WARN'} (${afterSnap.sol.toFixed(6)} SOL)`)
  console.log(`  331 BEFORE -> AFTER DELTAS:`)
  console.log(`    SOL    : ${beforeSnap.sol.toFixed(6)} -> ${afterSnap.sol.toFixed(6)} (${solDelta >= 0 ? '+' : ''}${solDelta.toFixed(6)} SOL)  [note: concurrent keeper waves also move 331 SOL/toroSOL]`)
  console.log(`    USDC   : ${beforeSnap.usdc.toFixed(6)} -> ${afterSnap.usdc.toFixed(6)} (${usdcDelta >= 0 ? '+' : ''}${usdcDelta.toFixed(6)} USDC)`)
  console.log(`    USDT   : ${beforeSnap.usdt.toFixed(6)} -> ${afterSnap.usdt.toFixed(6)} (${usdtDelta >= 0 ? '+' : ''}${usdtDelta.toFixed(6)} USDT)`)
  console.log(`    JitoSOL: ${beforeSnap.jito.toFixed(6)} -> ${afterSnap.jito.toFixed(6)} (${jitoDelta >= 0 ? '+' : ''}${jitoDelta.toFixed(6)} JitoSOL)`)
  console.log(`    mSOL   : ${beforeSnap.msol.toFixed(6)} -> ${afterSnap.msol.toFixed(6)} (${msolDelta >= 0 ? '+' : ''}${msolDelta.toFixed(6)} mSOL)`)
  console.log(`    toroSOL: ${beforeSnap.toro.toFixed(6)} -> ${afterSnap.toro.toFixed(6)} (${toroDelta >= 0 ? '+' : ''}${toroDelta.toFixed(6)} toroSOL)`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
