#!/usr/bin/env bun
/**
 * 29_unbrick_transfer_hooks.ts — Unbrick Token-2022 mints trapped behind closed TransferHook programs.
 *
 * Strictly fail-closed (DRY_RUN=1 by default). Live broadcast requires BOTH:
 *   DRY_RUN=0 bun run src/29_unbrick_transfer_hooks.ts --execute
 *
 * Pre-flight invariants (per mint):
 *   1. Account owner === TOKEN_2022_PROGRAM.
 *   2. TransferHook extension present with authority === 331n (feePayer / ~/hooked.json).
 *   3. TransferHook.programId !== PublicKey.default (not already None).
 *   4. TransferHook.programId is provably CLOSED or non-executable (for BPFLoaderUpgradeable,
 *      verifies its ProgramData account at data[4..36] is closed / missing / 0 bytes).
 *      NEVER strips an active executable TransferHook program.
 *   5. Simulates with sigVerify: true & replaceRecentBlockhash: false, and decodes post-sim
 *      mint account data to verify TransferHook.programId === PublicKey.default (None).
 *
 * Also inspects BD1NZPQ7 (DZVfZHdt/USDC, ~$59.95 USDC locked splash pool under 12Nqk2jy config)
 * and runs a strictly read-only chained simulation proving SwapV2 succeeds immediately post-unbrick.
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  ComputeBudgetProgram,
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createUpdateTransferHookInstruction,
  getTransferHook,
  unpackMint,
} from '@solana/spl-token'
import {
  loadManagerKeypair,
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
} from './config'
import { log } from './tx'
import {
  deriveAta,
  deriveOraclePda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixSwapV2,
  parsePosition,
  parseWhirlpool,
  tickIndexToSqrtPriceX64,
} from './whirlpool'

const BPF_LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')
const WHIRLPOOL_PROGRAM = new PublicKey('whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc')
const BD1NZPQ7_POOL = new PublicKey('BD1NZPQ7ezLK3FKnxcaPDkrqsy3CSQbQs4SA8ogAnrWb')
const MIN_OPERATOR_SOL = 0.185
const STATE_OUT = path.join(STATE_DIR, 'unbrick_transfer_hooks_state.json')

const DEFAULT_TARGET_MINTS: { label: string; mint: string }[] = [
  { label: 'DZVfZHdt', mint: 'DZVfZHdtS266p4qpTR7vFXxXbrBku18nt9Uxp4KD9bsi' },
  { label: '5oCpEpFo', mint: '5oCpEpFo17kqmcs3454dYFsLGhSNdoPsmSaDRxh5YCzd' },
]

interface HookProgramStatus {
  programId: string
  exists: boolean
  executable: boolean
  owner: string | null
  programDataPubkey: string | null
  programDataExists: boolean
  programDataLen: number
  isClosedOrDead: boolean
  reason: string
}

interface MintPreflightResult {
  label: string
  mint: string
  decimals: number | null
  supply: string | null
  isToken2022: boolean
  hookAuthority: string | null
  hookAuthorityIs331: boolean
  hookProgramId: string | null
  hookProgramStatus: HookProgramStatus | null
  eligible: boolean
  status:
    | 'eligible_closed_hook'
    | 'already_unbricked'
    | 'skip_missing_mint'
    | 'skip_not_token2022'
    | 'skip_no_transfer_hook'
    | 'skip_wrong_authority'
    | 'skip_hook_program_still_live'
  postSimHookProgramId?: string | null
  postSimClearedToNone?: boolean
}

interface PoolAuditResult {
  pool: string
  config: string
  configFeeAuthority: string | null
  configCollectProtocolAuthority: string | null
  mintA: string
  mintB: string
  feeRateHundredthsBp: number
  feeBps: number
  protocolFeeRateBps: number
  tickSpacing: number
  tickCurrentIndex: number
  liquidity: string
  vaultA: string
  vaultB: string
  vaultAUi: string
  vaultBUi: string
  protocolFeeOwedA: string
  protocolFeeOwedB: string
  positions: {
    pubkey: string
    positionMint: string
    positionMintSupply: string
    lpOwner: string | null
    lpNftStatus: 'owned' | 'burned_permanent_lp'
    hasLockConfig: boolean
    tickLower: number
    tickUpper: number
    liquidity: string
    feeOwedA: string
    feeOwedB: string
  }[]
  jupiterBeforeUnbrick: {
    buyStatus: number
    sellStatus: number
    buySnippet: string
    sellSnippet: string
  }
  postUnbrickSwapProof: {
    tested: boolean
    baselineBlockedWithoutUnbrick: boolean
    baselineError: string | null
    chainedUnbrickThenSwapOk: boolean
    chainedUnbrickThenSwapCu: number | null
    chainedError: string | null
    swapAmountUsdcUi: number
  }
}

function parseCliArgs() {
  const args = process.argv.slice(2)
  const hasExecute = args.includes('--execute')
  const flagDry = args.includes('--dry-run')
  const envRaw = (process.env.DRY_RUN ?? '1').trim().toLowerCase()
  const envExplicitLive = envRaw === '0' || envRaw === 'false'
  // Strictly fail-closed: live requires BOTH --execute AND DRY_RUN=0 (and no --dry-run)
  const dryRun = flagDry || !hasExecute || !envExplicitLive

  let auditJsonPath: string | null = null
  const extraMints: { label: string; mint: string }[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--audit-json' && args[i + 1]) {
      auditJsonPath = args[++i]
    } else if (args[i] === '--mint' && args[i + 1]) {
      const m = args[++i]
      extraMints.push({ label: m.slice(0, 8), mint: m })
    }
  }
  return { dryRun, hasExecute, envRaw, auditJsonPath, extraMints }
}

function extractClosedHookMintsFromAuditJson(
  filePath: string,
  operatorPubkey: string,
): { label: string; mint: string }[] {
  if (!fs.existsSync(filePath)) {
    log(`[audit-json] file not found (skipping gracefully): ${filePath}`)
    return []
  }
  const found: { label: string; mint: string }[] = []
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown
    const visited = new Set<unknown>()
    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object' || visited.has(node)) return
      visited.add(node)
      if (Array.isArray(node)) {
        for (const item of node) walk(item)
        return
      }
      const rec = node as Record<string, unknown>
      const mintStr = (rec.mint ?? rec.mintAddress ?? rec.address) as string | undefined
      const authStr = (rec.transferHookAuthority ?? rec.hookAuthority ?? rec.hookAuth) as string | undefined
      const hookProgStr = (rec.hookProgram ?? rec.hookProgramId ?? rec.transferHookProgramId) as string | undefined
      if (typeof mintStr === 'string' && typeof authStr === 'string' && authStr === operatorPubkey) {
        if (typeof hookProgStr === 'string' && hookProgStr !== PublicKey.default.toBase58()) {
          try {
            new PublicKey(mintStr)
            found.push({ label: String(rec.symbol ?? rec.label ?? mintStr.slice(0, 8)), mint: mintStr })
          } catch {
            /* ignore invalid pubkey */
          }
        }
      }
      for (const val of Object.values(rec)) walk(val)
    }
    walk(raw)
  } catch (err) {
    log(`[audit-json] parse warning on ${filePath}: ${(err as Error)?.message ?? err}`)
  }
  return found
}

async function inspectHookProgram(conn: Connection, programId: PublicKey): Promise<HookProgramStatus> {
  const acc = await conn.getAccountInfo(programId, 'confirmed')
  if (!acc) {
    return {
      programId: programId.toBase58(),
      exists: false,
      executable: false,
      owner: null,
      programDataPubkey: null,
      programDataExists: false,
      programDataLen: 0,
      isClosedOrDead: true,
      reason: 'Program account does not exist on-chain',
    }
  }
  if (!acc.executable) {
    return {
      programId: programId.toBase58(),
      exists: true,
      executable: false,
      owner: acc.owner.toBase58(),
      programDataPubkey: null,
      programDataExists: false,
      programDataLen: 0,
      isClosedOrDead: true,
      reason: 'Program account is non-executable',
    }
  }
  if (acc.owner.equals(BPF_LOADER_UPGRADEABLE) && acc.data.length >= 36) {
    const tag = acc.data.readUInt32LE(0)
    const progDataPk = new PublicKey(acc.data.subarray(4, 36))
    const pdAcc = await conn.getAccountInfo(progDataPk, 'confirmed')
    const closed = tag !== 2 || !pdAcc || pdAcc.data.length === 0
    return {
      programId: programId.toBase58(),
      exists: true,
      executable: acc.executable,
      owner: acc.owner.toBase58(),
      programDataPubkey: progDataPk.toBase58(),
      programDataExists: Boolean(pdAcc),
      programDataLen: pdAcc?.data.length ?? 0,
      isClosedOrDead: closed,
      reason: closed
        ? `CLOSED_PROGRAM (BPFLoaderUpgradeable ProgramData ${progDataPk.toBase58().slice(0, 8)} is closed/missing)`
        : `LIVE executable BPFLoaderUpgradeable program (${pdAcc!.data.length} bytes)`,
    }
  }
  return {
    programId: programId.toBase58(),
    exists: true,
    executable: true,
    owner: acc.owner.toBase58(),
    programDataPubkey: null,
    programDataExists: true,
    programDataLen: acc.data.length,
    isClosedOrDead: false,
    reason: 'LIVE executable non-upgradeable program',
  }
}

async function preflightMint(
  conn: Connection,
  operatorPk: PublicKey,
  target: { label: string; mint: string },
): Promise<MintPreflightResult> {
  const mintPk = new PublicKey(target.mint)
  const acc = await conn.getAccountInfo(mintPk, 'confirmed')
  if (!acc) {
    return {
      label: target.label,
      mint: target.mint,
      decimals: null,
      supply: null,
      isToken2022: false,
      hookAuthority: null,
      hookAuthorityIs331: false,
      hookProgramId: null,
      hookProgramStatus: null,
      eligible: false,
      status: 'skip_missing_mint',
    }
  }
  if (!acc.owner.equals(TOKEN_2022_PROGRAM)) {
    return {
      label: target.label,
      mint: target.mint,
      decimals: null,
      supply: null,
      isToken2022: false,
      hookAuthority: null,
      hookAuthorityIs331: false,
      hookProgramId: null,
      hookProgramStatus: null,
      eligible: false,
      status: 'skip_not_token2022',
    }
  }
  const unpacked = unpackMint(mintPk, acc, TOKEN_2022_PROGRAM)
  const th = getTransferHook(unpacked)
  if (!th) {
    return {
      label: target.label,
      mint: target.mint,
      decimals: unpacked.decimals,
      supply: unpacked.supply.toString(),
      isToken2022: true,
      hookAuthority: null,
      hookAuthorityIs331: false,
      hookProgramId: null,
      hookProgramStatus: null,
      eligible: false,
      status: 'skip_no_transfer_hook',
    }
  }
  const authStr = th.authority.toBase58()
  const authIs331 = th.authority.equals(operatorPk)
  const progStr = th.programId.toBase58()
  if (th.programId.equals(PublicKey.default)) {
    return {
      label: target.label,
      mint: target.mint,
      decimals: unpacked.decimals,
      supply: unpacked.supply.toString(),
      isToken2022: true,
      hookAuthority: authStr,
      hookAuthorityIs331: authIs331,
      hookProgramId: null,
      hookProgramStatus: null,
      eligible: false,
      status: 'already_unbricked',
    }
  }
  if (!authIs331) {
    return {
      label: target.label,
      mint: target.mint,
      decimals: unpacked.decimals,
      supply: unpacked.supply.toString(),
      isToken2022: true,
      hookAuthority: authStr,
      hookAuthorityIs331: false,
      hookProgramId: progStr,
      hookProgramStatus: null,
      eligible: false,
      status: 'skip_wrong_authority',
    }
  }
  const hookProgramStatus = await inspectHookProgram(conn, th.programId)
  return {
    label: target.label,
    mint: target.mint,
    decimals: unpacked.decimals,
    supply: unpacked.supply.toString(),
    isToken2022: true,
    hookAuthority: authStr,
    hookAuthorityIs331: true,
    hookProgramId: progStr,
    hookProgramStatus,
    eligible: hookProgramStatus.isClosedOrDead,
    status: hookProgramStatus.isClosedOrDead ? 'eligible_closed_hook' : 'skip_hook_program_still_live',
  }
}

async function auditBd1nzpq7Pool(
  conn: Connection,
  manager: ReturnType<typeof loadManagerKeypair>,
  dzvfEligibleForUnbrick: boolean,
): Promise<PoolAuditResult> {
  const wpAcc = await conn.getAccountInfo(BD1NZPQ7_POOL, 'confirmed')
  if (!wpAcc) throw new Error('BD1NZPQ7 whirlpool account not found')
  const wp = parseWhirlpool(wpAcc.data)
  const [cfgAcc, vA, vB, posAccs] = await Promise.all([
    conn.getAccountInfo(wp.whirlpoolsConfig, 'confirmed'),
    conn.getTokenAccountBalance(wp.tokenVaultA, 'confirmed'),
    conn.getTokenAccountBalance(wp.tokenVaultB, 'confirmed'),
    conn.getProgramAccounts(WHIRLPOOL_PROGRAM, {
      commitment: 'confirmed',
      filters: [{ dataSize: 216 }, { memcmp: { offset: 8, bytes: BD1NZPQ7_POOL.toBase58() } }],
    }),
  ])

  const configFeeAuthority = cfgAcc && cfgAcc.data.length >= 72 ? new PublicKey(cfgAcc.data.subarray(8, 40)).toBase58() : null
  const configCollectProtocolAuthority =
    cfgAcc && cfgAcc.data.length >= 72 ? new PublicKey(cfgAcc.data.subarray(40, 72)).toBase58() : null

  const positions: PoolAuditResult['positions'] = []
  for (const pa of posAccs) {
    const pos = parsePosition(pa.account.data)
    const [largest, lockAcc, pmAcc] = await Promise.all([
      conn.getTokenLargestAccounts(pos.positionMint, 'confirmed'),
      conn.getAccountInfo(
        PublicKey.findProgramAddressSync([Buffer.from('lock_config'), pa.pubkey.toBuffer()], WHIRLPOOL_PROGRAM)[0],
        'confirmed',
      ),
      conn.getAccountInfo(pos.positionMint, 'confirmed'),
    ])
    const supply = pmAcc && pmAcc.data.length >= 44 ? pmAcc.data.readBigUInt64LE(36).toString() : '0'
    let lpOwner: string | null = null
    const holder = largest.value.find((v) => v.amount === '1')
    if (holder) {
      const hAcc = await conn.getAccountInfo(holder.address, 'confirmed')
      if (hAcc && hAcc.data.length >= 64) {
        lpOwner = new PublicKey(hAcc.data.subarray(32, 64)).toBase58()
      }
    }
    positions.push({
      pubkey: pa.pubkey.toBase58(),
      positionMint: pos.positionMint.toBase58(),
      positionMintSupply: supply,
      lpOwner,
      lpNftStatus: lpOwner ? 'owned' : 'burned_permanent_lp',
      hasLockConfig: Boolean(lockAcc),
      tickLower: pos.tickLowerIndex,
      tickUpper: pos.tickUpperIndex,
      liquidity: pos.liquidity.toString(),
      feeOwedA: pos.feeOwedA.toString(),
      feeOwedB: pos.feeOwedB.toString(),
    })
  }

  let buyStatus = 0
  let sellStatus = 0
  let buySnippet = ''
  let sellSnippet = ''
  try {
    const [bRes, sRes] = await Promise.all([
      fetch(
        `https://lite-api.jup.ag/swap/v1/quote?inputMint=${USDC_MINT.toBase58()}&outputMint=${wp.tokenMintA.toBase58()}&amount=1000000&slippageBps=100`,
      ),
      fetch(
        `https://lite-api.jup.ag/swap/v1/quote?inputMint=${wp.tokenMintA.toBase58()}&outputMint=${USDC_MINT.toBase58()}&amount=100000000000&slippageBps=100`,
      ),
    ])
    buyStatus = bRes.status
    sellStatus = sRes.status
    buySnippet = (await bRes.text()).slice(0, 180)
    sellSnippet = (await sRes.text()).slice(0, 180)
  } catch (err) {
    buySnippet = `fetch error: ${(err as Error)?.message ?? err}`
  }

  // Strictly read-only dry-run swap proof (NEVER broadcast!): compare swap BEFORE vs AFTER Update(None)
  const swapProof: PoolAuditResult['postUnbrickSwapProof'] = {
    tested: false,
    baselineBlockedWithoutUnbrick: false,
    baselineError: null,
    chainedUnbrickThenSwapOk: false,
    chainedUnbrickThenSwapCu: null,
    chainedError: null,
    swapAmountUsdcUi: 0.01,
  }
  const usdcAta = deriveAta(manager.publicKey, USDC_MINT, TOKEN_PROGRAM)
  const dzvfAta = deriveAta(manager.publicKey, wp.tokenMintA, TOKEN_2022_PROGRAM)
  const usdcAcc = await conn.getAccountInfo(usdcAta, 'confirmed')
  const usdcAtoms = usdcAcc && usdcAcc.data.length >= 72 ? usdcAcc.data.readBigUInt64LE(64) : 0n
  const testUsdcAtoms = 10_000n // $0.01 USDC read-only sim only
  if (usdcAtoms >= testUsdcAtoms && wp.liquidity > 0n) {
    swapProof.tested = true
    const ta0Start = getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing, 0)
    const ta0 = deriveTickArrayPda(BD1NZPQ7_POOL, ta0Start)
    // Splash pool (ts=32896): single tick array covers full range [-427648, 427648]
    const swapIx = ixSwapV2({
      tokenProgramA: TOKEN_2022_PROGRAM,
      tokenProgramB: TOKEN_PROGRAM,
      tokenAuthority: manager.publicKey,
      whirlpool: BD1NZPQ7_POOL,
      tokenMintA: wp.tokenMintA,
      tokenMintB: wp.tokenMintB,
      tokenOwnerAccountA: dzvfAta,
      tokenVaultA: wp.tokenVaultA,
      tokenOwnerAccountB: usdcAta,
      tokenVaultB: wp.tokenVaultB,
      tickArray0: ta0,
      tickArray1: ta0,
      tickArray2: ta0,
      oracle: deriveOraclePda(BD1NZPQ7_POOL),
      amount: testUsdcAtoms,
      otherAmountThreshold: 0n,
      sqrtPriceLimit: tickIndexToSqrtPriceX64(wp.tickCurrentIndex + 5000),
      amountSpecifiedIsInput: true,
      aToB: false, // USDC (B) -> DZVfZHdt (A) triggers Token-2022 TransferHook on DZVfZHdt transfer!
    })
    const createDzvfAtaIx = createAssociatedTokenAccountIdempotentInstruction(
      manager.publicKey,
      dzvfAta,
      manager.publicKey,
      wp.tokenMintA,
      TOKEN_2022_PROGRAM,
    )
    const { blockhash } = await conn.getLatestBlockhash('confirmed')

    // Baseline: SwapV2 WITHOUT Update(None)
    const baseMsg = new TransactionMessage({
      payerKey: manager.publicKey,
      recentBlockhash: blockhash,
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
        createDzvfAtaIx,
        swapIx,
      ],
    }).compileToV0Message()
    const baseTx = new VersionedTransaction(baseMsg)
    baseTx.sign([manager])
    const baseSim = await conn.simulateTransaction(baseTx, {
      sigVerify: true,
      replaceRecentBlockhash: false,
      commitment: 'confirmed',
    })
    swapProof.baselineBlockedWithoutUnbrick = Boolean(baseSim.value.err)
    swapProof.baselineError = baseSim.value.err ? JSON.stringify(baseSim.value.err) : null

    // Chained: Update(None) + SwapV2 in the same dry-run sim tx (or direct SwapV2 if already unbricked!)
    const chainIxs: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: 220_000 })]
    if (dzvfEligibleForUnbrick) {
      chainIxs.push(
        createUpdateTransferHookInstruction(
          wp.tokenMintA,
          manager.publicKey,
          PublicKey.default,
          [],
          TOKEN_2022_PROGRAM,
        ),
      )
    }
    chainIxs.push(createDzvfAtaIx, swapIx)
    const chainMsg = new TransactionMessage({
      payerKey: manager.publicKey,
      recentBlockhash: blockhash,
      instructions: chainIxs,
    }).compileToV0Message()
    const chainTx = new VersionedTransaction(chainMsg)
    chainTx.sign([manager])
    const chainSim = await conn.simulateTransaction(chainTx, {
      sigVerify: true,
      replaceRecentBlockhash: false,
      commitment: 'confirmed',
    })
    swapProof.chainedUnbrickThenSwapOk = chainSim.value.err === null
    swapProof.chainedUnbrickThenSwapCu = chainSim.value.unitsConsumed ?? null
    swapProof.chainedError = chainSim.value.err ? JSON.stringify(chainSim.value.err) : null
  }

  return {
    pool: BD1NZPQ7_POOL.toBase58(),
    config: wp.whirlpoolsConfig.toBase58(),
    configFeeAuthority,
    configCollectProtocolAuthority,
    mintA: wp.tokenMintA.toBase58(),
    mintB: wp.tokenMintB.toBase58(),
    feeRateHundredthsBp: wp.feeRate,
    feeBps: wp.feeRate / 100,
    protocolFeeRateBps: wp.protocolFeeRate,
    tickSpacing: wp.tickSpacing,
    tickCurrentIndex: wp.tickCurrentIndex,
    liquidity: wp.liquidity.toString(),
    vaultA: wp.tokenVaultA.toBase58(),
    vaultB: wp.tokenVaultB.toBase58(),
    vaultAUi: vA.value.uiAmountString ?? '0',
    vaultBUi: vB.value.uiAmountString ?? '0',
    protocolFeeOwedA: wp.protocolFeeOwedA.toString(),
    protocolFeeOwedB: wp.protocolFeeOwedB.toString(),
    positions,
    jupiterBeforeUnbrick: { buyStatus, sellStatus, buySnippet, sellSnippet },
    postUnbrickSwapProof: swapProof,
  }
}

async function main() {
  const cli = parseCliArgs()
  const conn = new Connection(RPC_URL, 'confirmed')
  const manager = loadManagerKeypair()
  const opPubkeyStr = manager.publicKey.toBase58()

  log(
    `=== 29_unbrick_transfer_hooks (${cli.dryRun ? 'DRY-RUN' : 'LIVE EXECUTE'}) | feePayer=${opPubkeyStr} ===`,
  )
  if (!cli.dryRun) {
    log('[mode] LIVE broadcast enabled (DRY_RUN=0 + --execute confirmed)')
  } else if (cli.hasExecute) {
    log(`[mode] FAIL-CLOSED DRY-RUN: --execute passed but DRY_RUN=${cli.envRaw || '1'} (requires DRY_RUN=0 --execute)`)
  }

  const [slot, opLamports] = await Promise.all([
    conn.getSlot('confirmed'),
    conn.getBalance(manager.publicKey, 'confirmed'),
  ])
  const opSol = opLamports / LAMPORTS_PER_SOL
  log(`[preflight] slot=${slot} operatorSol=${opSol.toFixed(6)} SOL (guard >= ${MIN_OPERATOR_SOL} SOL)`)
  if (!cli.dryRun && opSol < MIN_OPERATOR_SOL) {
    throw new Error(`Refusing live unbrick: operator SOL ${opSol.toFixed(6)} < ${MIN_OPERATOR_SOL} SOL floor`)
  }

  // Merge built-in targets + optional --mint + optional --audit-json
  const merged = new Map<string, { label: string; mint: string }>()
  for (const t of DEFAULT_TARGET_MINTS) merged.set(t.mint, t)
  for (const t of cli.extraMints) merged.set(t.mint, t)
  if (cli.auditJsonPath) {
    const auditMints = extractClosedHookMintsFromAuditJson(cli.auditJsonPath, opPubkeyStr)
    log(`[audit-json] extracted ${auditMints.length} candidate TransferHook mint(s) owned by 331n from ${cli.auditJsonPath}`)
    for (const t of auditMints) {
      if (!merged.has(t.mint)) merged.set(t.mint, t)
    }
  }

  const preflights: MintPreflightResult[] = []
  for (const target of merged.values()) {
    const pf = await preflightMint(conn, manager.publicKey, target)
    preflights.push(pf)
    log(
      `[mint] ${pf.label} (${pf.mint}): status=${pf.status} auth331=${pf.hookAuthorityIs331} ` +
        `hookProg=${pf.hookProgramId ?? 'None'} (${pf.hookProgramStatus?.reason ?? 'n/a'})`,
    )
  }

  const eligible = preflights.filter((p) => p.eligible)
  let simOk = true
  let simUnits: number | null = null
  let simErr: string | null = null
  let txSignature: string | null = null
  let txBytes: number | null = null
  let txFeeLamports: number | null = null

  if (eligible.length > 0) {
    const ixs = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 30_000 + eligible.length * 25_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 4_000 }),
      ...eligible.map((m) =>
        createUpdateTransferHookInstruction(
          new PublicKey(m.mint),
          manager.publicKey,
          PublicKey.default, // TransferHook::Update(None) -> 32 zero bytes!
          [],
          TOKEN_2022_PROGRAM,
        ),
      ),
    ]
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
    const msg = new TransactionMessage({
      payerKey: manager.publicKey,
      recentBlockhash: blockhash,
      instructions: ixs,
    }).compileToV0Message()
    const tx = new VersionedTransaction(msg)
    tx.sign([manager])
    const rawTx = tx.serialize()
    txBytes = rawTx.length

    const feeRes = await conn.getFeeForMessage(msg, 'confirmed')
    txFeeLamports = feeRes.value ?? 5_000

    const sim = await conn.simulateTransaction(tx, {
      sigVerify: true,
      replaceRecentBlockhash: false,
      commitment: 'confirmed',
      accounts: {
        encoding: 'base64',
        addresses: eligible.map((m) => m.mint),
      },
    })
    simUnits = sim.value.unitsConsumed ?? null
    simErr = sim.value.err ? JSON.stringify(sim.value.err) : null
    simOk = sim.value.err === null

    if (!simOk) {
      log(`[sim] FAILED: ${simErr}`)
      if (sim.value.logs) {
        for (const l of sim.value.logs) log(`  ${l}`)
      }
      throw new Error(`TransferHook::Update(None) simulation failed: ${simErr}`)
    }

    // Cryptographically verify every post-simulation mint account has TransferHook.programId === None!
    const postAccs = sim.value.accounts ?? []
    for (let i = 0; i < eligible.length; i++) {
      const m = eligible[i]
      const postRaw = postAccs[i]
      if (!postRaw || !Array.isArray(postRaw.data)) {
        throw new Error(`Missing post-simulation account data for ${m.label}`)
      }
      const postBuf = Buffer.from(postRaw.data[0], 'base64')
      const postUnpacked = unpackMint(
        new PublicKey(m.mint),
        {
          data: postBuf,
          executable: false,
          lamports: postRaw.lamports,
          owner: new PublicKey(postRaw.owner),
          rentEpoch: postRaw.rentEpoch,
        },
        TOKEN_2022_PROGRAM,
      )
      const postTh = getTransferHook(postUnpacked)
      const cleared = Boolean(postTh && postTh.programId.equals(PublicKey.default))
      m.postSimHookProgramId = postTh ? postTh.programId.toBase58() : null
      m.postSimClearedToNone = cleared
      if (!cleared) {
        throw new Error(`Post-sim check failed for ${m.label}: hookProgramId=${m.postSimHookProgramId}`)
      }
      log(
        `[post-sim-verify] ${m.label}: TransferHook.programId -> ${m.postSimHookProgramId} (None=${cleared}, auth=${postTh!.authority.toBase58().slice(0, 8)})`,
      )
    }

    log(
      `SIM OK [unbrick:TransferHook::Update(None) x${eligible.length}] cu=${simUnits} bytes=${txBytes} fee=${txFeeLamports} lamports (${cli.dryRun ? 'DRY-RUN' : 'BROADCASTING'})`,
    )

    if (!cli.dryRun) {
      const sig = await conn.sendRawTransaction(rawTx, { skipPreflight: true, maxRetries: 3 })
      log(`SENT [unbrick:TransferHook::Update(None)] ${sig}`)
      const conf = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed')
      if (conf.value.err) {
        throw new Error(`TX FAILED ${sig}: ${JSON.stringify(conf.value.err)}`)
      }
      txSignature = sig
      log(`CONFIRMED [unbrick:TransferHook::Update(None)] ${sig}`)
      // Re-read on-chain post-confirmation to verify live state
      for (const m of eligible) {
        const liveAcc = await conn.getAccountInfo(new PublicKey(m.mint), 'confirmed')
        const liveUnpacked = unpackMint(new PublicKey(m.mint), liveAcc!, TOKEN_2022_PROGRAM)
        const liveTh = getTransferHook(liveUnpacked)
        log(
          `[live-verify] ${m.label}: on-chain TransferHook.programId=${liveTh?.programId.toBase58() ?? 'None'} (cleared=${Boolean(liveTh?.programId.equals(PublicKey.default))})`,
        )
      }
    }
  } else {
    log('[unbrick] 0 eligible closed-hook mints remaining (all already unbricked or skipped)')
  }

  // Audit BD1NZPQ7 (DZVfZHdt/USDC) + prove post-unbrick Orca SwapV2 works
  const dzvfEligible = eligible.some((m) => m.mint === 'DZVfZHdtS266p4qpTR7vFXxXbrBku18nt9Uxp4KD9bsi') && cli.dryRun
  const bd1Audit = await auditBd1nzpq7Pool(conn, manager, dzvfEligible)
  log(
    `[pool:BD1NZPQ7] DZVfZHdt/USDC vaults=${bd1Audit.vaultAUi} DZVf + ${bd1Audit.vaultBUi} USDC | ` +
      `fee=${bd1Audit.feeBps}bp proto=${bd1Audit.protocolFeeRateBps / 100}% (12N=${bd1Audit.configCollectProtocolAuthority?.slice(0, 8)}) | ` +
      `protoOwed=${bd1Audit.protocolFeeOwedA} A / ${bd1Audit.protocolFeeOwedB} B | ` +
      `LP=${bd1Audit.positions[0]?.lpNftStatus ?? 'none'} | ` +
      `swapProof: baselineBlocked=${bd1Audit.postUnbrickSwapProof.baselineBlockedWithoutUnbrick} -> postUnbrickSwapOk=${bd1Audit.postUnbrickSwapProof.chainedUnbrickThenSwapOk} (cu=${bd1Audit.postUnbrickSwapProof.chainedUnbrickThenSwapCu})`,
  )

  const report = {
    schemaVersion: '1.0.0',
    updatedAtUtc: new Date().toISOString(),
    dryRun: cli.dryRun,
    slot,
    operator: opPubkeyStr,
    operatorSol: Number(opSol.toFixed(6)),
    eligibleCount: eligible.length,
    txProof: {
      sigVerify: true,
      replaceRecentBlockhash: false,
      simOk,
      unitsConsumed: simUnits,
      txBytes,
      feeLamports: txFeeLamports,
      signature: txSignature,
    },
    mints: preflights,
    bd1nzpq7Audit: bd1Audit,
  }
  fs.mkdirSync(STATE_DIR, { recursive: true })
  fs.writeFileSync(STATE_OUT, JSON.stringify(report, null, 2))
  log(`[state] wrote ${STATE_OUT}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
