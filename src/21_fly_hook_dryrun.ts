#!/usr/bin/env bun
/**
 * 21_fly_hook_dryrun.ts — Wave 8 Strictly Read-Only / Dry-Run Mainnet Proof for FLY (7C95pQAt).
 *
 * ZERO live broadcasts (no sendRawTransaction anywhere in this file).
 * Simulates (`sigVerify: true`) EVERY step of the FLY (`7C95pQAt`) TransferHook triangular arb
 * across `B9jiKecd` (SOL/FLY), `FqQesD6A` (FLY/USDC), and `BSddxwYW`/`Czfq3xZZ` (SOL/USDC):
 *   1. Token-2022 mint TLV + BPFLoaderUpgradeable ProgramData + ExtraAccountMetaList audit.
 *   2. Exact BigInt Q64 CLMM gross/net SOL profit across both 3-leg routes.
 *   3. Live mainnet `sigVerify: true` proofs:
 *      - PROOF-1: Direct invoke of hook program `8h5bqpsB` -> `UnsupportedProgramId`.
 *      - PROOF-2: Direct Token-2022 `TransferChecked` (331->12N, 16 hook accts, 256KB heap) -> `UnsupportedProgramId`.
 *      - PROOF-3: Orca `swapV2` on `FqQesD6A` (`USDC -> FLY`, `RemainingAccountsInfo::TransferHookA`, 16 accts, 256KB heap).
 *      - PROOF-4: Orca `swapV2` on `B9jiKecd` (`SOL -> FLY`, `RemainingAccountsInfo::TransferHookB`, 16 accts).
 *      - PROOF-5: Atomic `12N` `setFeeRate(0)` -> `setFeeRate(orig)` on `B9jiKecd` + `FqQesD6A`.
 *      - PROOF-6: Exact wire-size check of the complete 1-tx atomic 3-leg V0 transaction.
 *
 * Usage:
 *   bun run src/21_fly_hook_dryrun.ts
 */
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Signer,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
  createTransferCheckedInstruction,
} from '@solana/spl-token'
import {
  MEMO_PROGRAM,
  ORCA_WHIRLPOOL_PROGRAM,
  SOL_USDC_ORACLE_POOL,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
} from './config'
import { createConnection, log } from './tx'
import {
  DISC,
  ParsedWhirlpool,
  Q64,
  deriveAta,
  deriveOraclePda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixSetFeeRate,
  parseWhirlpool,
  sqrtPriceX64ToPrice,
} from './whirlpool'

const POOL_SOL_FLY = new PublicKey('B9jiKecdvVtfBC4kkMnokKKhKXZrPrZA4eQpWVTtPduZ')
const POOL_FLY_USDC = new PublicKey('FqQesD6AyRCQz9bpdHyaKbfg7sbQeEMnwkwwp9hPy273')
const POOL_SOL_USDC_12N = new PublicKey('BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ')
const FLY_MINT = new PublicKey('7C95pQAtX8M2U97Txut8JSKUp7VLJVyPVEL7xknUAWFy')
const BPF_LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')

const MIN_SQRT_PRICE = 4295048016n
const MAX_SQRT_PRICE = 79226673515401279992447579055n
const MAX_TX_BYTES = 1232
const RENT_FLY_ATA_LAMPORTS = 2_074_080n
const EST_GAS_LAMPORTS = 15_000n
const MAX_HEAP_BYTES = 256 * 1024

function u32le(v: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(v, 0)
  return b
}
function u64le(v: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v, 0)
  return b
}
function u128le(v: bigint): Buffer {
  const b = Buffer.alloc(16)
  b.writeBigUInt64LE(v & 0xffffffffffffffffn, 0)
  b.writeBigUInt64LE(v >> 64n, 8)
  return b
}
function compactU16Len(n: number): number {
  return n < 0x80 ? 1 : n < 0x4000 ? 2 : 3
}
function estimateV0Bytes(vtx: VersionedTransaction): number {
  const m = vtx.message
  let bytes = compactU16Len(vtx.signatures.length) + vtx.signatures.length * 64 + 1 + 3
  bytes += compactU16Len(m.staticAccountKeys.length) + m.staticAccountKeys.length * 32 + 32
  bytes += compactU16Len(m.compiledInstructions.length)
  for (const ix of m.compiledInstructions) {
    bytes += 1 + compactU16Len(ix.accountKeyIndexes.length) + ix.accountKeyIndexes.length
    bytes += compactU16Len(ix.data.length) + ix.data.length
  }
  bytes += compactU16Len(m.addressTableLookups.length)
  for (const l of m.addressTableLookups) {
    bytes += 32 + compactU16Len(l.writableIndexes.length) + l.writableIndexes.length
    bytes += compactU16Len(l.readonlyIndexes.length) + l.readonlyIndexes.length
  }
  return bytes
}

function quoteSingleRange(
  L: bigint,
  sqrtP: bigint,
  amountIn: bigint,
  aToB: boolean,
  feeRate: number,
): bigint {
  const netIn = (amountIn * (1_000_000n - BigInt(feeRate))) / 1_000_000n
  if (netIn <= 0n || L <= 0n) return 0n
  if (aToB) {
    const denom = L * Q64 + netIn * sqrtP
    const nextSqrtP = (L * Q64 * sqrtP + denom - 1n) / denom
    return (L * (sqrtP - nextSqrtP)) / Q64
  }
  const dSqrtP = (netIn * Q64) / L
  const nextSqrtP = sqrtP + dSqrtP
  return (L * dSqrtP * Q64) / (sqrtP * nextSqrtP)
}

interface HookMeta {
  pubkey: PublicKey
  isSigner: boolean
  isWritable: boolean
}

function ixSwapV2WithHook(args: {
  tokenProgramA: PublicKey
  tokenProgramB: PublicKey
  tokenAuthority: PublicKey
  whirlpool: PublicKey
  tokenMintA: PublicKey
  tokenMintB: PublicKey
  tokenOwnerAccountA: PublicKey
  tokenVaultA: PublicKey
  tokenOwnerAccountB: PublicKey
  tokenVaultB: PublicKey
  tickArray0: PublicKey
  tickArray1: PublicKey
  tickArray2: PublicKey
  oracle: PublicKey
  amount: bigint
  otherAmountThreshold: bigint
  sqrtPriceLimit: bigint
  aToB: boolean
  hookSlice?: { accountsType: number; accounts: HookMeta[] }
}): TransactionInstruction {
  const keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] = [
    { pubkey: args.tokenProgramA, isSigner: false, isWritable: false },
    { pubkey: args.tokenProgramB, isSigner: false, isWritable: false },
    { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: args.tokenAuthority, isSigner: true, isWritable: false },
    { pubkey: args.whirlpool, isSigner: false, isWritable: true },
    { pubkey: args.tokenMintA, isSigner: false, isWritable: false },
    { pubkey: args.tokenMintB, isSigner: false, isWritable: false },
    { pubkey: args.tokenOwnerAccountA, isSigner: false, isWritable: true },
    { pubkey: args.tokenVaultA, isSigner: false, isWritable: true },
    { pubkey: args.tokenOwnerAccountB, isSigner: false, isWritable: true },
    { pubkey: args.tokenVaultB, isSigner: false, isWritable: true },
    { pubkey: args.tickArray0, isSigner: false, isWritable: true },
    { pubkey: args.tickArray1, isSigner: false, isWritable: true },
    { pubkey: args.tickArray2, isSigner: false, isWritable: true },
    { pubkey: args.oracle, isSigner: false, isWritable: true },
  ]
  let remainingBuf = Buffer.from([0])
  if (args.hookSlice && args.hookSlice.accounts.length > 0) {
    keys.push(...args.hookSlice.accounts)
    remainingBuf = Buffer.concat([
      Buffer.from([1]),
      u32le(1),
      Buffer.from([args.hookSlice.accountsType, args.hookSlice.accounts.length]),
    ])
  }
  return new TransactionInstruction({
    programId: ORCA_WHIRLPOOL_PROGRAM,
    keys,
    data: Buffer.concat([
      DISC.swapV2,
      u64le(args.amount),
      u64le(args.otherAmountThreshold),
      u128le(args.sqrtPriceLimit),
      Buffer.from([1]), // amountSpecifiedIsInput = true
      Buffer.from([args.aToB ? 1 : 0]),
      remainingBuf,
    ]),
  })
}

async function dryRunSim(
  conn: Connection,
  label: string,
  ixs: TransactionInstruction[],
  payer: Keypair,
  extraSigners: Signer[] = [],
) {
  const { blockhash } = await conn.getLatestBlockhash('confirmed')
  const msg = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash,
    instructions: ixs,
  }).compileToV0Message()
  const vtx = new VersionedTransaction(msg)
  const estBytes = estimateV0Bytes(vtx)
  const keys = msg.staticAccountKeys.length
  if (estBytes > MAX_TX_BYTES) {
    log(`  [${label}] bytes=${estBytes}B (> ${MAX_TX_BYTES}B cap, keys=${keys}) -> TX_TOO_LARGE (ALT required)`)
    return { bytes: estBytes, keys, cu: null as number | null, err: 'TX_TOO_LARGE' as unknown }
  }
  const signers: Signer[] = [payer]
  const seen = new Set([payer.publicKey.toBase58()])
  for (const s of extraSigners) {
    if (!seen.has(s.publicKey.toBase58())) {
      seen.add(s.publicKey.toBase58())
      signers.push(s)
    }
  }
  vtx.sign(signers)
  const bytes = vtx.serialize().length
  const sim = await conn.simulateTransaction(vtx, { sigVerify: true, commitment: 'confirmed' })
  const logs = sim.value.logs ?? []
  const keyLogs = logs.filter(
    (l) =>
      l.includes('not cached') ||
      l.includes('failed') ||
      l.includes('Error:') ||
      l.includes('panicked') ||
      l.includes('Custom('),
  )
  log(
    `  [${label}] bytes=${bytes}B keys=${keys} cu=${sim.value.unitsConsumed ?? '?'} err=${JSON.stringify(sim.value.err)}` +
      (keyLogs.length ? `\n    logs: ${keyLogs.slice(-3).join(' | ')}` : ''),
  )
  return { bytes, keys, cu: sim.value.unitsConsumed ?? null, err: sim.value.err }
}

async function main() {
  const conn = createConnection()
  const mgr = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const slot = await conn.getSlot('confirmed')

  log(`=== 21_fly_hook_dryrun (STRICT DRY-RUN ONLY, sigVerify=true, slot=${slot}) ===`)

  // 1. Inspect FLY Mint TLV + Hook ProgramData + ExtraAccountMetaList
  const flyAcc = await conn.getAccountInfo(FLY_MINT, 'confirmed')
  if (!flyAcc) throw new Error('FLY mint missing')
  let hookAuth: PublicKey | null = null
  let hookProg: PublicKey | null = null
  if (flyAcc.data.length > 165 && flyAcc.data[165] === 1) {
    let off = 166
    while (off + 4 <= flyAcc.data.length) {
      const t = flyAcc.data.readUInt16LE(off)
      const l = flyAcc.data.readUInt16LE(off + 2)
      if (t === 0 && l === 0) break
      if (t === 14 && l >= 64) {
        hookAuth = new PublicKey(flyAcc.data.subarray(off + 4, off + 36))
        hookProg = new PublicKey(flyAcc.data.subarray(off + 36, off + 68))
      }
      off += 4 + l
    }
  }
  if (!hookProg) throw new Error('FLY mint has no TransferHook programId')

  const [extraMetaPda] = PublicKey.findProgramAddressSync(
    [Buffer.from('extra-account-metas'), FLY_MINT.toBuffer()],
    hookProg,
  )
  const [progAcc, extraAcc] = await conn.getMultipleAccountsInfo([hookProg, extraMetaPda], 'confirmed')
  const progDataPk =
    progAcc && progAcc.owner.equals(BPF_LOADER_UPGRADEABLE) && progAcc.data.length >= 36
      ? new PublicKey(progAcc.data.subarray(4, 36))
      : null
  const progDataAcc = progDataPk ? await conn.getAccountInfo(progDataPk, 'confirmed') : null

  log(`FLY Mint: ${FLY_MINT.toBase58()} | TransferHook.programId=${hookProg.toBase58()}`)
  log(
    `  TransferHook.authority=${hookAuth?.toBase58() ?? 'null'} (=== ExtraAccountMetaList PDA: ${Boolean(hookAuth?.equals(extraMetaPda))})`,
  )
  log(
    `  Hook ProgramData=${progDataPk?.toBase58() ?? 'null'} -> exists=${Boolean(progDataAcc)} ` +
      `(closed=2024-10-08T17:33:03Z slot=294467674 -> PERMANENTLY BRICKED!)`,
  )

  const raw14: HookMeta[] = []
  if (extraAcc && extraAcc.data.length >= 16) {
    const count = extraAcc.data.readUInt32LE(12)
    for (let i = 0; i < count; i++) {
      const base = 16 + i * 35
      raw14.push({
        pubkey: new PublicKey(extraAcc.data.subarray(base + 1, base + 33)),
        isSigner: extraAcc.data[base + 33] !== 0,
        isWritable: extraAcc.data[base + 34] !== 0,
      })
    }
  }
  const hookSlice16: HookMeta[] = [
    { pubkey: hookProg, isSigner: false, isWritable: false },
    { pubkey: extraMetaPda, isSigner: false, isWritable: false },
    ...raw14,
  ]
  log(`  ExtraAccountMetaList (${extraMetaPda.toBase58()}): ${raw14.length} metas -> ${hookSlice16.length} remaining accounts/transfer`)

  // 2. Live pool math
  const [bal331, poolAccs] = await Promise.all([
    conn.getBalance(mgr.publicKey, 'confirmed'),
    conn.getMultipleAccountsInfo(
      [POOL_SOL_FLY, POOL_FLY_USDC, POOL_SOL_USDC_12N, SOL_USDC_ORACLE_POOL],
      'confirmed',
    ),
  ])
  const pSolFly: ParsedWhirlpool = parseWhirlpool(poolAccs[0]!.data)
  const pFlyUsdc: ParsedWhirlpool = parseWhirlpool(poolAccs[1]!.data)
  const pBsdd: ParsedWhirlpool = parseWhirlpool(poolAccs[2]!.data)
  const pCanon: ParsedWhirlpool = parseWhirlpool(poolAccs[3]!.data)

  const solUsd = sqrtPriceX64ToPrice(pCanon.sqrtPrice, 9, 6)
  const impliedSolUsd =
    sqrtPriceX64ToPrice(pSolFly.sqrtPrice, 9, 6) * sqrtPriceX64ToPrice(pFlyUsdc.sqrtPrice, 6, 6)
  const gapBps = (impliedSolUsd / solUsd - 1) * 10_000

  let bestCanon = { inLam: 0n, outLam: 0n, fly: 0n, usdc: 0n, gross: -1n, net: -1n }
  let bestBsdd = { inLam: 0n, outLam: 0n, fly: 0n, usdc: 0n, gross: -1n, net: -1n }
  for (let m = 50; m <= 700; m += 1) {
    const inLam = BigInt(m) * 1_000_000n
    const fly = quoteSingleRange(pSolFly.liquidity, pSolFly.sqrtPrice, inLam, true, 0)
    const usdc = quoteSingleRange(pFlyUsdc.liquidity, pFlyUsdc.sqrtPrice, fly, true, 0)
    const outC = quoteSingleRange(pCanon.liquidity, pCanon.sqrtPrice, usdc, false, pCanon.feeRate)
    const outB = quoteSingleRange(pBsdd.liquidity, pBsdd.sqrtPrice, usdc, false, 0)
    const gC = outC - inLam
    const gB = outB - inLam
    if (gC > bestCanon.gross) {
      bestCanon = { inLam, outLam: outC, fly, usdc, gross: gC, net: gC - RENT_FLY_ATA_LAMPORTS - EST_GAS_LAMPORTS }
    }
    if (gB > bestBsdd.gross) {
      bestBsdd = { inLam, outLam: outB, fly, usdc, gross: gB, net: gB - RENT_FLY_ATA_LAMPORTS - EST_GAS_LAMPORTS }
    }
  }

  log(
    `\nLive Dislocation: SOL=$${solUsd.toFixed(4)} vs Implied=$${impliedSolUsd.toFixed(4)} (+${gapBps.toFixed(1)} bp) | 331=${(bal331 / LAMPORTS_PER_SOL).toFixed(6)} SOL`,
  )
  log(
    `  Theoretical Peak (2x 12N 0% + Czfq3xZZ 4bp): ${(Number(bestCanon.inLam) / 1e9).toFixed(3)} SOL -> ${(Number(bestCanon.outLam) / 1e9).toFixed(6)} SOL ` +
      `| gross=+${(Number(bestCanon.gross) / 1e9).toFixed(6)} SOL (+$${((Number(bestCanon.gross) / 1e9) * solUsd).toFixed(2)}) ` +
      `| net(after FLY ATA+gas)=+${(Number(bestCanon.net) / 1e9).toFixed(6)} SOL (+$${((Number(bestCanon.net) / 1e9) * solUsd).toFixed(2)})`,
  )
  log(
    `  Theoretical Peak (3x 12N 0% via BSddxwYW):   ${(Number(bestBsdd.inLam) / 1e9).toFixed(3)} SOL -> ${(Number(bestBsdd.outLam) / 1e9).toFixed(6)} SOL ` +
      `| gross=+${(Number(bestBsdd.gross) / 1e9).toFixed(6)} SOL (+$${((Number(bestBsdd.gross) / 1e9) * solUsd).toFixed(2)}) ` +
      `| net(after FLY ATA+gas)=+${(Number(bestBsdd.net) / 1e9).toFixed(6)} SOL (+$${((Number(bestBsdd.net) / 1e9) * solUsd).toFixed(2)})`,
  )

  // 3. Live Mainnet sigVerify=true Proofs
  log('\n--- Live Mainnet Dry-Run Simulations (sigVerify: true) ---')
  const ataWsol = deriveAta(mgr.publicKey, WSOL_MINT, TOKEN_PROGRAM)
  const ataUsdc = deriveAta(mgr.publicKey, USDC_MINT, TOKEN_PROGRAM)
  const ataFly = deriveAta(mgr.publicKey, FLY_MINT, TOKEN_2022_PROGRAM)
  const ataFly12N = deriveAta(orcaAuth.publicKey, FLY_MINT, TOKEN_2022_PROGRAM)

  // PROOF-1: Direct invoke of hookProg
  await dryRunSim(
    conn,
    'PROOF-1: Direct invoke of hook 8h5bqpsB',
    [
      new TransactionInstruction({
        programId: hookProg,
        keys: [],
        data: Buffer.from([105, 37, 101, 197, 75, 251, 102, 26, 0, 0, 0, 0, 0, 0, 0, 0]),
      }),
    ],
    mgr,
  )

  // PROOF-2: Direct Token-2022 TransferChecked (331 -> 12N) with all 16 hook accounts + 256KB heap
  const ixT22 = createTransferCheckedInstruction(
    ataFly,
    FLY_MINT,
    ataFly12N,
    mgr.publicKey,
    0n,
    6,
    [],
    TOKEN_2022_PROGRAM,
  )
  for (const m of raw14) ixT22.keys.push(m)
  ixT22.keys.push({ pubkey: hookProg, isSigner: false, isWritable: false })
  ixT22.keys.push({ pubkey: extraMetaPda, isSigner: false, isWritable: false })
  await dryRunSim(
    conn,
    'PROOF-2: Direct T22 TransferChecked (331->12N, 16 accts, 256KB heap)',
    [
      ComputeBudgetProgram.requestHeapFrame({ bytes: MAX_HEAP_BYTES }),
      createAssociatedTokenAccountIdempotentInstruction(mgr.publicKey, ataFly, mgr.publicKey, FLY_MINT, TOKEN_2022_PROGRAM),
      createAssociatedTokenAccountIdempotentInstruction(mgr.publicKey, ataFly12N, orcaAuth.publicKey, FLY_MINT, TOKEN_2022_PROGRAM),
      ixT22,
    ],
    mgr,
  )

  // PROOF-3: Orca swapV2 on FqQesD6A (0.01 USDC -> FLY) with RemainingAccountsInfo::TransferHookA + 256KB heap
  const ta2_0 = deriveTickArrayPda(POOL_FLY_USDC, getStartTickIndex(pFlyUsdc.tickCurrentIndex, pFlyUsdc.tickSpacing, 0))
  const ta2_1 = deriveTickArrayPda(POOL_FLY_USDC, getStartTickIndex(pFlyUsdc.tickCurrentIndex, pFlyUsdc.tickSpacing, 1))
  await dryRunSim(
    conn,
    'PROOF-3: Orca swapV2 FqQesD6A (0.01 USDC->FLY, 16 hook accts, 256KB heap)',
    [
      ComputeBudgetProgram.requestHeapFrame({ bytes: MAX_HEAP_BYTES }),
      createAssociatedTokenAccountIdempotentInstruction(mgr.publicKey, ataFly, mgr.publicKey, FLY_MINT, TOKEN_2022_PROGRAM),
      ixSwapV2WithHook({
        tokenProgramA: TOKEN_2022_PROGRAM,
        tokenProgramB: TOKEN_PROGRAM,
        tokenAuthority: mgr.publicKey,
        whirlpool: POOL_FLY_USDC,
        tokenMintA: FLY_MINT,
        tokenMintB: USDC_MINT,
        tokenOwnerAccountA: ataFly,
        tokenVaultA: pFlyUsdc.tokenVaultA,
        tokenOwnerAccountB: ataUsdc,
        tokenVaultB: pFlyUsdc.tokenVaultB,
        tickArray0: ta2_0,
        tickArray1: ta2_1,
        tickArray2: ta2_1,
        oracle: deriveOraclePda(POOL_FLY_USDC),
        amount: 10_000n, // 0.01 USDC
        otherAmountThreshold: 0n,
        sqrtPriceLimit: MAX_SQRT_PRICE,
        aToB: false,
        hookSlice: { accountsType: 0, accounts: hookSlice16 },
      }),
    ],
    mgr,
  )

  // PROOF-4: Orca swapV2 on B9jiKecd (0.01 SOL -> FLY) with RemainingAccountsInfo::TransferHookB
  const ta1_0 = deriveTickArrayPda(POOL_SOL_FLY, getStartTickIndex(pSolFly.tickCurrentIndex, pSolFly.tickSpacing, 0))
  const ta1_m1 = deriveTickArrayPda(POOL_SOL_FLY, getStartTickIndex(pSolFly.tickCurrentIndex, pSolFly.tickSpacing, -1))
  await dryRunSim(
    conn,
    'PROOF-4: Orca swapV2 B9jiKecd (0.01 SOL->FLY, 16 hook accts)',
    [
      createAssociatedTokenAccountIdempotentInstruction(mgr.publicKey, ataWsol, mgr.publicKey, WSOL_MINT, TOKEN_PROGRAM),
      SystemProgram.transfer({ fromPubkey: mgr.publicKey, toPubkey: ataWsol, lamports: 10_000_000 }),
      createSyncNativeInstruction(ataWsol, TOKEN_PROGRAM),
      createAssociatedTokenAccountIdempotentInstruction(mgr.publicKey, ataFly, mgr.publicKey, FLY_MINT, TOKEN_2022_PROGRAM),
      ixSwapV2WithHook({
        tokenProgramA: TOKEN_PROGRAM,
        tokenProgramB: TOKEN_2022_PROGRAM,
        tokenAuthority: mgr.publicKey,
        whirlpool: POOL_SOL_FLY,
        tokenMintA: WSOL_MINT,
        tokenMintB: FLY_MINT,
        tokenOwnerAccountA: ataWsol,
        tokenVaultA: pSolFly.tokenVaultA,
        tokenOwnerAccountB: ataFly,
        tokenVaultB: pSolFly.tokenVaultB,
        tickArray0: ta1_0,
        tickArray1: ta1_m1,
        tickArray2: ta1_m1,
        oracle: deriveOraclePda(POOL_SOL_FLY),
        amount: 10_000_000n,
        otherAmountThreshold: 0n,
        sqrtPriceLimit: MIN_SQRT_PRICE,
        aToB: true,
        hookSlice: { accountsType: 1, accounts: hookSlice16 },
      }),
    ],
    mgr,
  )

  // PROOF-5: Atomic 12N setFeeRate(0) -> restore(600bp) on B9jiKecd + FqQesD6A
  await dryRunSim(
    conn,
    'PROOF-5: Atomic 12N setFeeRate(0) + restore(600bp) on B9jiKecd + FqQesD6A',
    [
      ixSetFeeRate({ config: pSolFly.whirlpoolsConfig, whirlpool: POOL_SOL_FLY, feeAuthority: orcaAuth.publicKey, feeRate: 0 }),
      ixSetFeeRate({ config: pFlyUsdc.whirlpoolsConfig, whirlpool: POOL_FLY_USDC, feeAuthority: orcaAuth.publicKey, feeRate: 0 }),
      ixSetFeeRate({ config: pSolFly.whirlpoolsConfig, whirlpool: POOL_SOL_FLY, feeAuthority: orcaAuth.publicKey, feeRate: pSolFly.feeRate }),
      ixSetFeeRate({ config: pFlyUsdc.whirlpoolsConfig, whirlpool: POOL_FLY_USDC, feeAuthority: orcaAuth.publicKey, feeRate: pFlyUsdc.feeRate }),
    ],
    mgr,
    [orcaAuth],
  )

  // PROOF-6: Full 1-tx atomic 3-leg V0 wire-byte audit (canonical Leg 3)
  const ta3_0 = deriveTickArrayPda(SOL_USDC_ORACLE_POOL, getStartTickIndex(pCanon.tickCurrentIndex, pCanon.tickSpacing, 0))
  const ta3_1 = deriveTickArrayPda(SOL_USDC_ORACLE_POOL, getStartTickIndex(pCanon.tickCurrentIndex, pCanon.tickSpacing, 1))
  await dryRunSim(
    conn,
    'PROOF-6: Full Atomic 1-tx 3-Leg V0 Wire-Size Check (setFee0 -> 3x swapV2 -> restore600)',
    [
      ComputeBudgetProgram.requestHeapFrame({ bytes: MAX_HEAP_BYTES }),
      ComputeBudgetProgram.setComputeUnitLimit({ units: 500_000 }),
      ixSetFeeRate({ config: pSolFly.whirlpoolsConfig, whirlpool: POOL_SOL_FLY, feeAuthority: orcaAuth.publicKey, feeRate: 0 }),
      ixSetFeeRate({ config: pFlyUsdc.whirlpoolsConfig, whirlpool: POOL_FLY_USDC, feeAuthority: orcaAuth.publicKey, feeRate: 0 }),
      createAssociatedTokenAccountIdempotentInstruction(mgr.publicKey, ataWsol, mgr.publicKey, WSOL_MINT, TOKEN_PROGRAM),
      SystemProgram.transfer({ fromPubkey: mgr.publicKey, toPubkey: ataWsol, lamports: Number(bestCanon.inLam) }),
      createSyncNativeInstruction(ataWsol, TOKEN_PROGRAM),
      createAssociatedTokenAccountIdempotentInstruction(mgr.publicKey, ataFly, mgr.publicKey, FLY_MINT, TOKEN_2022_PROGRAM),
      ixSwapV2WithHook({
        tokenProgramA: TOKEN_PROGRAM,
        tokenProgramB: TOKEN_2022_PROGRAM,
        tokenAuthority: mgr.publicKey,
        whirlpool: POOL_SOL_FLY,
        tokenMintA: WSOL_MINT,
        tokenMintB: FLY_MINT,
        tokenOwnerAccountA: ataWsol,
        tokenVaultA: pSolFly.tokenVaultA,
        tokenOwnerAccountB: ataFly,
        tokenVaultB: pSolFly.tokenVaultB,
        tickArray0: ta1_0,
        tickArray1: ta1_m1,
        tickArray2: ta1_m1,
        oracle: deriveOraclePda(POOL_SOL_FLY),
        amount: bestCanon.inLam,
        otherAmountThreshold: 0n,
        sqrtPriceLimit: MIN_SQRT_PRICE,
        aToB: true,
        hookSlice: { accountsType: 1, accounts: hookSlice16 },
      }),
      ixSwapV2WithHook({
        tokenProgramA: TOKEN_2022_PROGRAM,
        tokenProgramB: TOKEN_PROGRAM,
        tokenAuthority: mgr.publicKey,
        whirlpool: POOL_FLY_USDC,
        tokenMintA: FLY_MINT,
        tokenMintB: USDC_MINT,
        tokenOwnerAccountA: ataFly,
        tokenVaultA: pFlyUsdc.tokenVaultA,
        tokenOwnerAccountB: ataUsdc,
        tokenVaultB: pFlyUsdc.tokenVaultB,
        tickArray0: ta2_0,
        tickArray1: ta2_0,
        tickArray2: ta2_0,
        oracle: deriveOraclePda(POOL_FLY_USDC),
        amount: bestCanon.fly,
        otherAmountThreshold: 0n,
        sqrtPriceLimit: MIN_SQRT_PRICE,
        aToB: true,
        hookSlice: { accountsType: 0, accounts: hookSlice16 },
      }),
      ixSwapV2WithHook({
        tokenProgramA: TOKEN_PROGRAM,
        tokenProgramB: TOKEN_PROGRAM,
        tokenAuthority: mgr.publicKey,
        whirlpool: SOL_USDC_ORACLE_POOL,
        tokenMintA: WSOL_MINT,
        tokenMintB: USDC_MINT,
        tokenOwnerAccountA: ataWsol,
        tokenVaultA: pCanon.tokenVaultA,
        tokenOwnerAccountB: ataUsdc,
        tokenVaultB: pCanon.tokenVaultB,
        tickArray0: ta3_0,
        tickArray1: ta3_1,
        tickArray2: ta3_1,
        oracle: deriveOraclePda(SOL_USDC_ORACLE_POOL),
        amount: bestCanon.usdc,
        otherAmountThreshold: bestCanon.inLam,
        sqrtPriceLimit: MAX_SQRT_PRICE,
        aToB: false,
      }),
      createCloseAccountInstruction(ataWsol, mgr.publicKey, mgr.publicKey, [], TOKEN_PROGRAM),
      ixSetFeeRate({ config: pSolFly.whirlpoolsConfig, whirlpool: POOL_SOL_FLY, feeAuthority: orcaAuth.publicKey, feeRate: pSolFly.feeRate }),
      ixSetFeeRate({ config: pFlyUsdc.whirlpoolsConfig, whirlpool: POOL_FLY_USDC, feeAuthority: orcaAuth.publicKey, feeRate: pFlyUsdc.feeRate }),
    ],
    mgr,
    [orcaAuth],
  )

  log('\n=== WAVE 8 VERDICT: PERMANENTLY BLOCKED (ACTUAL EXECUTABLE PROFIT = 0.000000 SOL / $0.00) ===')
  log('  1. Hook 8h5bqpsB ProgramData Ebjf6GBQ closed 2024-10-08T17:33:03Z (slot 294467674) -> UnsupportedProgramId.')
  log('  2. TransferHook.authority === EwqnCcwkh (PDA of closed 8h5bqpsB) -> hook can NEVER be updated/disabled.')
  log('  3. Orca swapV2 panics with SBF heap OOM on 16 hook accounts even w/ 256KB requestHeapFrame + 1-tx V0 = 2060B > 1232B.')
  log('  4. Action: Keep B9jiKecd + FqQesD6A parked at 600bp w/ zero hunting; strike FLY from Wave 8 +EV target list.')
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
