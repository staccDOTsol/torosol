#!/usr/bin/env bun
/**
 * 61_v22_accept_managers.ts — Transfer live LaunchedLst StakePool managers (stacc, toroLST-ARpP,
 * and any future EOA-managed LaunchedLst) into 0-custody LaunchedLst PDA ownership via toro-protocol
 * v2.2 Instruction 56 (`accept_stake_pool_manager`, #1003 / #1010 / #1034).
 *
 * Exact 7-Account Wire Spec (programs/toro-protocol/src/launchpad.rs:2905-2995):
 *   Program: toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG
 *   Data:    Buffer.from([56])  (1-byte Anchor v2 discriminator)
 *   Keys:
 *     0. current_manager        (signer, ro)   — 331n (stacc) or 12N (toroLST-ARpP)
 *     1. launched_lst           (ns, w)        — PDA ["launched_lst", mint]
 *     2. lst_stake_pool_program (ns, ro)       — SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY
 *     3. lst_stake_pool         (ns, w)        — e.g. 3xuoskUu... / 75h5aG9V...
 *     4. new_manager_fee_ata    (ns, ro)       — canonical Token-2022 ATA(owner=launched_lst, mint)
 *     5. event_authority        (ns, ro)       — PDA ["__event_authority"]
 *     6. program                (ns, ro)       — toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG
 *
 * Preceded in the same atomic tx by idempotent ATA creation for `new_manager_fee_ata` funded by 12N
 * (Keeper-isolated payer: 331n native SOL stays untouched!).
 *
 * Hard Guardrails:
 *   - DRY_RUN=1 by default; live broadcast requires BOTH `DRY_RUN=0` AND `--execute`.
 *   - Fail-closed CLI parser (rejects unknown flags / invalid pubkeys / invalid floors).
 *   - Strict pre-tx & post-sim SOL floor >= 0.25 SOL on BOTH 331n and 12N.
 *   - Every tx simulates with `sigVerify: true, replaceRecentBlockhash: false` before broadcast.
 *   - Post-tx on-chain verification confirms StakePool.manager === launchedLstPda AND
 *     StakePool.managerFeeAccount === newManagerFeeAta.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/61_v22_accept_managers.ts
 *   DRY_RUN=1 bun run src/61_v22_accept_managers.ts --mint <lst_mint_pubkey>
 *   DRY_RUN=0 bun run src/61_v22_accept_managers.ts --execute
 */
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { createAssociatedTokenAccountIdempotentInstruction } from '@solana/spl-token'
import {
  loadManagerKeypair,
  loadOrcaAuthKeypair,
  RPC_URL,
  TOKEN_2022_PROGRAM,
} from './config'
import { deriveAta } from './whirlpool'
import { parseStakePoolData } from './sanctum'
import { discoverProtocolSnapshot, TORO_PROTOCOL_PROGRAM_ID } from './lib/underlying_safety'
import { confirmByPolling, log } from './tx'

export const DISC_ACCEPT_STAKE_POOL_MANAGER = 56
export const HARD_MIN_SOL_FLOOR = 0.25
export const DEFAULT_PRIO_MICROLAMPORTS = 5_000
export const MAX_TX_BYTES = 1_232

export interface AcceptManagersCliOptions {
  execute: boolean
  onlyMint: PublicKey | null
  floorSol: number
  prioMicroLamports: number
}

export function deriveEventAuthorityPda(
  programId: PublicKey = TORO_PROTOCOL_PROGRAM_ID,
): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], programId)[0]
}

export function deriveLaunchedLstPda(
  mint: PublicKey,
  programId: PublicKey = TORO_PROTOCOL_PROGRAM_ID,
): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('launched-lst'), mint.toBuffer()], programId)[0]
}

export function parseAcceptManagersCli(
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): AcceptManagersCliOptions {
  let executeFlag = false
  let onlyMint: PublicKey | null = null
  let floorSol = HARD_MIN_SOL_FLOOR
  let prioMicroLamports = DEFAULT_PRIO_MICROLAMPORTS

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === '--execute') {
      executeFlag = true
    } else if (a === '--dry-run') {
      executeFlag = false
    } else if (a === '--mint') {
      const next = argv[++i]
      if (!next) throw new Error('Missing pubkey after --mint')
      try {
        onlyMint = new PublicKey(next)
      } catch {
        throw new Error(`Invalid --mint pubkey: ${next}`)
      }
    } else if (a === '--floor-sol') {
      const next = Number(argv[++i])
      if (!Number.isFinite(next) || next < HARD_MIN_SOL_FLOOR || next > 10) {
        throw new Error(`Invalid --floor-sol (must be in [${HARD_MIN_SOL_FLOOR}, 10]): ${next}`)
      }
      floorSol = next
    } else if (a === '--prio') {
      const next = Number(argv[++i])
      if (!Number.isFinite(next) || next < 0 || next > 2_000_000) {
        throw new Error(`Invalid --prio microLamports: ${next}`)
      }
      prioMicroLamports = Math.round(next)
    } else {
      throw new Error(`Unknown CLI flag: ${a}`)
    }
  }

  const dryEnv = (env.DRY_RUN ?? '1').trim().toLowerCase()
  if (executeFlag && dryEnv !== '0' && dryEnv !== 'false') {
    throw new Error('Refusing --execute without DRY_RUN=0 (fail-closed safety gate)')
  }

  return {
    execute: executeFlag && (dryEnv === '0' || dryEnv === 'false'),
    onlyMint,
    floorSol,
    prioMicroLamports,
  }
}

/**
 * Build the exact 7-account v2.2 Instruction 56 (`accept_stake_pool_manager`) wire instruction.
 * Matches `programs/toro-protocol/src/launchpad.rs:2905-2995` and `cross_module_e2e_v21.rs:2382-2394`.
 */
export function buildAcceptStakePoolManagerIx(args: {
  currentManager: PublicKey
  launchedLstPda: PublicKey
  lstStakePoolProgram: PublicKey
  lstStakePool: PublicKey
  newManagerFeeAta: PublicKey
  programId?: PublicKey
}): TransactionInstruction {
  const programId = args.programId ?? TORO_PROTOCOL_PROGRAM_ID
  const eventAuthority = deriveEventAuthorityPda(programId)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: args.currentManager, isSigner: true, isWritable: false },
      { pubkey: args.launchedLstPda, isSigner: false, isWritable: true },
      { pubkey: args.lstStakePoolProgram, isSigner: false, isWritable: false },
      { pubkey: args.lstStakePool, isSigner: false, isWritable: true },
      { pubkey: args.newManagerFeeAta, isSigner: false, isWritable: false },
      { pubkey: eventAuthority, isSigner: false, isWritable: false },
      { pubkey: programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([DISC_ACCEPT_STAKE_POOL_MANAGER]),
  })
}

export function buildAcceptManagerTxInstructions(args: {
  payer: PublicKey
  currentManager: PublicKey
  lstMint: PublicKey
  launchedLstPda: PublicKey
  lstStakePoolProgram: PublicKey
  lstStakePool: PublicKey
  prioMicroLamports: number
  programId?: PublicKey
}): { ixs: TransactionInstruction[]; newManagerFeeAta: PublicKey } {
  const newManagerFeeAta = deriveAta(args.launchedLstPda, args.lstMint, TOKEN_2022_PROGRAM)
  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: args.prioMicroLamports }),
    createAssociatedTokenAccountIdempotentInstruction(
      args.payer,
      newManagerFeeAta,
      args.launchedLstPda,
      args.lstMint,
      TOKEN_2022_PROGRAM,
    ),
    buildAcceptStakePoolManagerIx({
      currentManager: args.currentManager,
      launchedLstPda: args.launchedLstPda,
      lstStakePoolProgram: args.lstStakePoolProgram,
      lstStakePool: args.lstStakePool,
      newManagerFeeAta,
      programId: args.programId,
    }),
  ]
  return { ixs, newManagerFeeAta }
}

async function main() {
  const opts = parseAcceptManagersCli()
  const conn: Connection = new Connection(RPC_URL, 'confirmed')
  const manager: Keypair = loadManagerKeypair() // 331n
  const orcaAuth: Keypair = loadOrcaAuthKeypair() // 12N (Keeper-isolated fee payer!)

  const [bal331Lam, bal12NLam, snap] = await Promise.all([
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getBalance(orcaAuth.publicKey, 'confirmed'),
    discoverProtocolSnapshot(conn),
  ])

  const bal331Sol = bal331Lam / LAMPORTS_PER_SOL
  const bal12NSol = bal12NLam / LAMPORTS_PER_SOL
  log(
    `=== 61_v22_accept_managers (${opts.execute ? 'LIVE EXECUTE' : 'DRY-RUN'}) | ` +
      `331n=${bal331Sol.toFixed(4)} SOL | 12N=${bal12NSol.toFixed(4)} SOL | floor=${opts.floorSol} SOL | ` +
      `launchedLsts=${snap.launchedLstByMint.size} ===`,
  )

  if (bal331Sol < opts.floorSol) {
    throw new Error(`PRE-TX FLOOR BLOCK: 331n=${bal331Sol.toFixed(4)} SOL < ${opts.floorSol} SOL`)
  }
  if (bal12NSol < opts.floorSol) {
    throw new Error(`PRE-TX FLOOR BLOCK: 12N=${bal12NSol.toFixed(4)} SOL < ${opts.floorSol} SOL`)
  }

  let transferred = 0
  let alreadyDone = 0
  let skipped = 0

  for (const [mintStr, lst] of snap.launchedLstByMint.entries()) {
    if (opts.onlyMint && mintStr !== opts.onlyMint.toBase58()) continue

    const mintPk = new PublicKey(mintStr)
    const expectedPda = deriveLaunchedLstPda(mintPk)
    if (!expectedPda.equals(lst.address)) {
      throw new Error(`LaunchedLst PDA mismatch for ${mintStr}: expected ${expectedPda.toBase58()}, got ${lst.address.toBase58()}`)
    }

    const spAcc = await conn.getAccountInfo(lst.stakePool, 'confirmed')
    if (!spAcc) {
      log(`[skip] ${mintStr.slice(0, 8)} StakePool ${lst.stakePool.toBase58()} not found`)
      skipped++
      continue
    }
    const sp = parseStakePoolData(spAcc.data)
    const newManagerFeeAta = deriveAta(lst.address, mintPk, TOKEN_2022_PROGRAM)

    if (sp.manager.equals(lst.address) && sp.managerFeeAccount.equals(newManagerFeeAta)) {
      log(
        `[ok:already] ${mintStr.slice(0, 8)} StakePool=${lst.stakePool.toBase58().slice(0, 8)} ` +
          `ALREADY PDA-managed (${lst.address.toBase58().slice(0, 8)}) with feeAta=${newManagerFeeAta.toBase58().slice(0, 8)}`,
      )
      alreadyDone++
      continue
    }

    let curMgrKp: Keypair | null = null
    let curMgrLabel = ''
    if (sp.manager.equals(manager.publicKey)) {
      curMgrKp = manager
      curMgrLabel = '331n'
    } else if (sp.manager.equals(orcaAuth.publicKey)) {
      curMgrKp = orcaAuth
      curMgrLabel = '12N'
    } else {
      log(
        `[skip:external-mgr] ${mintStr.slice(0, 8)} StakePool=${lst.stakePool.toBase58().slice(0, 8)} ` +
          `currentManager=${sp.manager.toBase58()} (not 331n or 12N)`,
      )
      skipped++
      continue
    }

    // Use 12N as fee payer so 331n native SOL is NEVER disturbed while Keeper runs
    const payer = orcaAuth
    const signers = payer.publicKey.equals(curMgrKp.publicKey) ? [payer] : [payer, curMgrKp]
    const { ixs } = buildAcceptManagerTxInstructions({
      payer: payer.publicKey,
      currentManager: curMgrKp.publicKey,
      lstMint: mintPk,
      launchedLstPda: lst.address,
      lstStakePoolProgram: lst.stakePoolProgram,
      lstStakePool: lst.stakePool,
      prioMicroLamports: opts.prioMicroLamports,
    })

    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
    const msg = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: blockhash,
      instructions: ixs,
    }).compileToV0Message()
    const tx = new VersionedTransaction(msg)
    tx.sign(signers)

    const rawBytes = tx.serialize()
    if (rawBytes.length > MAX_TX_BYTES) {
      throw new Error(`Tx exceeds ${MAX_TX_BYTES} B limit: ${rawBytes.length} B`)
    }

    const sim = await conn.simulateTransaction(tx, {
      sigVerify: true,
      replaceRecentBlockhash: false,
      commitment: 'confirmed',
      accounts: {
        encoding: 'base64',
        addresses: [manager.publicKey.toBase58(), orcaAuth.publicKey.toBase58()],
      },
    })

    const post331Lam = Number(sim.value.accounts?.[0]?.lamports ?? 0)
    const post12NLam = Number(sim.value.accounts?.[1]?.lamports ?? 0)
    const post331Sol = post331Lam / LAMPORTS_PER_SOL
    const post12NSol = post12NLam / LAMPORTS_PER_SOL

    if (sim.value.err) {
      const errJson = JSON.stringify(sim.value.err)
      const logsTail = (sim.value.logs ?? []).slice(-6).join(' | ')
      const isPreV22Disc56Missing =
        !opts.execute &&
        /"InstructionError":\[3,"InvalidInstructionData"\]|InstructionFallbackNotFound|Custom":101/i.test(
          errJson + ' ' + logsTail,
        ) &&
        (sim.value.logs ?? []).some((l) => l.includes('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL success'))
      if (isPreV22Disc56Missing) {
        log(
          `[dry-run:awaiting-v2.2] ${mintStr.slice(0, 8)} (${curMgrLabel} -> PDA ${lst.address.toBase58().slice(0, 8)}, ` +
            `feeAta=${newManagerFeeAta.toBase58().slice(0, 8)}, bytes=${rawBytes.length}) ` +
            `— sigVerify=true PASS, CreateIdempotent ATA PASS, ix[3] disc 56 awaiting v2.2 deploy (${errJson})`,
        )
        continue
      }
      throw new Error(
        `SIM FAILED [accept-manager:${mintStr.slice(0, 8)}] err=${errJson} logs=${logsTail}`,
      )
    }

    if (post331Sol < opts.floorSol) {
      throw new Error(`POST-SIM FLOOR BLOCK: 331n=${post331Sol.toFixed(4)} < ${opts.floorSol}`)
    }
    if (post12NSol < opts.floorSol) {
      throw new Error(`POST-SIM FLOOR BLOCK: 12N=${post12NSol.toFixed(4)} < ${opts.floorSol}`)
    }

    log(
      `SIM OK [accept-manager:${mintStr.slice(0, 8)}] ${curMgrLabel} -> PDA(${lst.address.toBase58().slice(0, 8)}) ` +
        `feeAta=${newManagerFeeAta.toBase58().slice(0, 8)} bytes=${rawBytes.length} cu=${sim.value.unitsConsumed ?? 0} ` +
        `post331=${post331Sol.toFixed(5)} post12N=${post12NSol.toFixed(5)} (${opts.execute ? 'BROADCASTING' : 'DRY-RUN'})`,
    )

    if (!opts.execute) continue

    const sig = await conn.sendRawTransaction(rawBytes, {
      skipPreflight: true,
      maxRetries: 3,
      preflightCommitment: 'confirmed',
    })
    log(`SENT [accept-manager:${mintStr.slice(0, 8)}] ${sig}`)
    const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, Buffer.from(rawBytes))
    if (conf.err) {
      throw new Error(`TX FAILED ON-CHAIN [accept-manager:${mintStr.slice(0, 8)}] ${sig}: ${JSON.stringify(conf.err)}`)
    }

    // Post-tx on-chain verification
    const spAfterAcc = await conn.getAccountInfo(lst.stakePool, 'confirmed')
    if (!spAfterAcc) throw new Error(`Missing StakePool after tx: ${lst.stakePool.toBase58()}`)
    const spAfter = parseStakePoolData(spAfterAcc.data)
    if (!spAfter.manager.equals(lst.address) || !spAfter.managerFeeAccount.equals(newManagerFeeAta)) {
      throw new Error(
        `POST-TX ASSERT FAILED for ${mintStr}: manager=${spAfter.manager.toBase58()} feeAcc=${spAfter.managerFeeAccount.toBase58()}`,
      )
    }
    log(
      `CONFIRMED & VERIFIED [accept-manager:${mintStr.slice(0, 8)}] ${sig} | ` +
        `manager=${spAfter.manager.toBase58()} | feeAta=${spAfter.managerFeeAccount.toBase58()}`,
    )
    transferred++
  }

  log(`=== Done: transferred=${transferred} alreadyDone=${alreadyDone} skipped=${skipped} ===`)
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('[61_v22_accept_managers ERROR]', (err as Error)?.message ?? err)
    process.exit(1)
  })
}
