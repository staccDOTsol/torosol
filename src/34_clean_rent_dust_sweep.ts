#!/usr/bin/env bun
/**
 * 34_clean_rent_dust_sweep.ts — Jackpot #3 Clean Rent, Native Dust, Vote & Stake Reclaimer
 *
 * Strictly fail-closed (DRY_RUN=1 by default). Live broadcast requires BOTH:
 *   DRY_RUN=0 bun run src/34_clean_rent_dust_sweep.ts --execute
 *
 * Hard OPSEC & Safety Guardrails:
 *   - NEVER touches leaked wallet 89VB5Umv... (hard-blocked across all lanes).
 *   - feePayer === 331n (~/hooked.json) AND recipient === 331n on EVERY instruction.
 *   - Clean vault signers loaded strictly in-memory via CLAIMS_VAULT_DIR / os.homedir();
 *     ZERO private keys logged, printed, or persisted to disk.
 *   - Protects ALL active 331n ATAs (toroSOL, WSOL, USDC, USDT, LSTs, side rigs, graph bridges)
 *     so Keeper v2.64 / Fleet v2.68 zero-rent fee claimers NEVER lose an open ATA.
 *   - Re-verifies EVERY ATA (amount===0, state!==frozen, T22 withheld===0), native EOA
 *     (SystemProgram, dataLen===0), Vote account (0 votes/epochCredits), and Stake account
 *     (deactivationEpoch < currentEpoch, no active lockup) LIVE on-chain before building.
 *   - Every tx simulated with sigVerify: true, replaceRecentBlockhash: false before send.
 *   - Credits 70/30 Beat #5 recordNonToroFleetHarvest ONLY on confirmed live txs (0 dry-run mutation).
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  StakeProgram,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  VoteProgram,
} from '@solana/web3.js'
import { createCloseAccountInstruction } from '@solana/spl-token'
import {
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
} from './config'
import { recordNonToroFleetHarvest } from './lib_fleet_to_floor'
import { log } from './tx'

const AUDIT_FILE = path.join(STATE_DIR, 'creative_treasure_audit.json')
const STATE_OUT = path.join(STATE_DIR, 'clean_rent_dust_sweep_state.json')
const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
const GRAPH_BRIDGE_RIGS_FILE = path.join(STATE_DIR, 'graph_bridge_rigs.json')

const MIN_OPERATOR_SOL = 0.185
const MIN_NATIVE_SWEEP_LAMPORTS = 50_000 // >= 10x base tx fee
const MAX_ATA_CLOSES_PER_TX = 20
const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.SWEEP_PRIO_FEE ?? '2000')

// Hard-blocked leaked wallet (NEVER touch!)
const BLOCKED_LEAKED_PUBKEYS = new Set<string>([
  '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
])

// Base protected mints on 331n so Keeper v2.64 / Fleet v2.68 active ATAs are NEVER closed
const BASE_PROTECTED_331_MINTS = [
  WSOL_MINT.toBase58(),
  USDC_MINT.toBase58(),
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', // mSOL
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm', // INF
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1', // bSOL
  'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v', // jupSOL
  'FcrChwb4uneNCGcydadz2VDwhdpv6JAai9JRyEt4pump', // BUCKINGHAM
  'BgKtxB44DWf2zMtQpjwVNwjWCjKgAupoVdGVDuR9pump', // LIQENG
  'EVULoNF4DeMBN4dGiZiDfpiiTfNZgoCvXWWgaV3epump', // TOKEN
]

// Default clean targets (merged dynamically with state/creative_treasure_audit.json)
const DEFAULT_ATA_WALLETS = [
  'WzMaL78srutrF6CsxEkWuhMaDF5HZA6jNRaEPengqpb',
  'GnTdsyRzW2pdAeWbfWwU2Uut6ghLfW6R1dsDUyDEUHUU',
  'D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE',
  '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2',
  '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth',
]
const DEFAULT_NATIVE_EOAS = [
  'WzMaL78srutrF6CsxEkWuhMaDF5HZA6jNRaEPengqpb',
  'D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE',
]
const DEFAULT_VOTE_TARGETS = [
  {
    pubkey: 'BqXRkWA3XTDE9q7xL2T5nKVxg3oqTJCrXTPK1NoMxrH9',
    authorizedWithdrawer: '9JNNM2Ak7RQSMj4mtxfdFu52bs6LSL3UdTw15CB7F1i8',
  },
]
const DEFAULT_STAKE_TARGETS = [
  {
    pubkey: 'DHNjpPt4CKtKTYfxDGuv1rxaomhZTbyhG28L9Q7TKBvb',
    withdrawer: 'DDGbigvGH49guY7PaaSdaNd3FiF5fyMzywzkF35bjZz7',
  },
]

// ------------------------------------------------------------------- zero-leak in-memory signer resolver
class InMemoryVaultResolver {
  private readonly cache = new Map<string, Keypair>()
  private readonly missed = new Set<string>()
  private readonly vaultDir: string
  private readonly vaultCache = new Map<string, Record<string, { secret_b64?: string; file?: string }>>()

  constructor(manager: Keypair, orcaAuth: Keypair) {
    this.cache.set(manager.publicKey.toBase58(), manager)
    this.cache.set(orcaAuth.publicKey.toBase58(), orcaAuth)
    this.vaultDir = process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')
  }

  resolve(pubkeyStr: string): Keypair | null {
    if (BLOCKED_LEAKED_PUBKEYS.has(pubkeyStr)) return null
    const hit = this.cache.get(pubkeyStr)
    if (hit) return hit
    if (this.missed.has(pubkeyStr)) return null
    this.missed.add(pubkeyStr)

    if (!fs.existsSync(this.vaultDir)) return null
    const vaultFiles = fs
      .readdirSync(this.vaultDir)
      .filter((f) => f.endsWith('_vault.json'))
      .sort()
    for (const vf of vaultFiles) {
      const full = path.join(this.vaultDir, vf)
      let solMap = this.vaultCache.get(vf)
      if (!solMap) {
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as {
            sol?: Record<string, { secret_b64?: string; file?: string }>
          }
          solMap = parsed.sol ?? {}
          this.vaultCache.set(vf, solMap)
        } catch {
          solMap = {}
          this.vaultCache.set(vf, solMap)
        }
      }
      const entry = solMap[pubkeyStr]
      if (!entry) continue
      let kp: Keypair | null = null
      try {
        if (typeof entry.secret_b64 === 'string') {
          const bytes = Buffer.from(entry.secret_b64, 'base64')
          if (bytes.length === 64) kp = Keypair.fromSecretKey(bytes)
          else if (bytes.length === 32) kp = Keypair.fromSeed(bytes)
        } else if (typeof entry.file === 'string' && fs.existsSync(entry.file)) {
          const raw = JSON.parse(fs.readFileSync(entry.file, 'utf8')) as number[]
          if (Array.isArray(raw) && raw.length === 64) {
            kp = Keypair.fromSecretKey(Uint8Array.from(raw))
          }
        }
      } catch {
        kp = null
      }
      if (kp && kp.publicKey.toBase58() === pubkeyStr) {
        this.cache.set(pubkeyStr, kp)
        this.missed.delete(pubkeyStr)
        return kp
      }
    }
    return null
  }
}

interface LaneTxResult {
  laneId: string
  category: 'empty_atas' | 'native_sol' | 'vote_withdraw' | 'stake_withdraw'
  wallet: string
  itemCount: number
  expectedGrossLamports: number
  txBytes: number
  feeLamports: number
  simOk: boolean
  unitsConsumed: number | null
  simNetDelta331Lamports: number | null
  simSourceZeroed: boolean
  simErr: string | null
  signature: string | null
  confirmed: boolean
}

interface SkippedItem {
  category: string
  wallet: string
  pubkey: string
  lamports: number
  reason: string
}

function parseCliArgs() {
  const args = process.argv.slice(2)
  const hasExecute = args.includes('--execute')
  const flagDry = args.includes('--dry-run')
  const envRaw = (process.env.DRY_RUN ?? '1').trim().toLowerCase()
  const envExplicitLive = envRaw === '0' || envRaw === 'false'
  const dryRun = flagDry || !hasExecute || !envExplicitLive
  return { dryRun, hasExecute, envRaw }
}

function loadProtected331Mints(): Set<string> {
  const set = new Set<string>(BASE_PROTECTED_331_MINTS)
  const dep = loadDeployment()
  if (dep?.mint) set.add(dep.mint)
  for (const rf of [KINGMAKER_RIGS_FILE, GRAPH_BRIDGE_RIGS_FILE]) {
    if (!fs.existsSync(rf)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(rf, 'utf8')) as { rigs?: Record<string, unknown>[] }
      for (const r of parsed.rigs ?? []) {
        if (typeof r.tokenMintA === 'string') set.add(r.tokenMintA)
        if (typeof r.tokenMintB === 'string') set.add(r.tokenMintB)
      }
    } catch {
      /* ignore */
    }
  }
  return set
}

function loadAuditTargets() {
  const ataWallets = new Set<string>(DEFAULT_ATA_WALLETS)
  const nativeEoas = new Set<string>(DEFAULT_NATIVE_EOAS)
  const votes = new Map<string, { pubkey: string; authorizedWithdrawer: string }>()
  for (const v of DEFAULT_VOTE_TARGETS) votes.set(v.pubkey, v)
  const stakes = new Map<string, { pubkey: string; withdrawer: string }>()
  for (const s of DEFAULT_STAKE_TARGETS) stakes.set(s.pubkey, s)

  if (fs.existsSync(AUDIT_FILE)) {
    try {
      const audit = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8')) as {
        pillar5_reclaimableRentAndStrandedSol?: {
          non331CleanNativeSolWallets?: { pubkey: string }[]
          emptyClosableAtas?: { byWallet?: { wallet: string; is89?: boolean }[] }
          reclaimableOwnedVoteAccounts?: { pubkey: string; authorizedWithdrawer: string }[]
          ownedStakeAccountsOnCoreWallets?: { items?: { pubkey: string; withdrawer: string; is89?: boolean }[] }
        }
      }
      const p5 = audit.pillar5_reclaimableRentAndStrandedSol
      for (const w of p5?.emptyClosableAtas?.byWallet ?? []) {
        if (w.wallet && !w.is89 && !BLOCKED_LEAKED_PUBKEYS.has(w.wallet)) ataWallets.add(w.wallet)
      }
      for (const w of p5?.non331CleanNativeSolWallets ?? []) {
        if (w.pubkey && !BLOCKED_LEAKED_PUBKEYS.has(w.pubkey)) nativeEoas.add(w.pubkey)
      }
      for (const v of p5?.reclaimableOwnedVoteAccounts ?? []) {
        if (v.pubkey && v.authorizedWithdrawer && !BLOCKED_LEAKED_PUBKEYS.has(v.authorizedWithdrawer)) {
          votes.set(v.pubkey, { pubkey: v.pubkey, authorizedWithdrawer: v.authorizedWithdrawer })
        }
      }
      for (const s of p5?.ownedStakeAccountsOnCoreWallets?.items ?? []) {
        if (s.pubkey && s.withdrawer && !s.is89 && !BLOCKED_LEAKED_PUBKEYS.has(s.withdrawer)) {
          stakes.set(s.pubkey, { pubkey: s.pubkey, withdrawer: s.withdrawer })
        }
      }
    } catch (err) {
      log(`[audit] parse warning on creative_treasure_audit.json: ${(err as Error)?.message ?? err}`)
    }
  }

  return {
    ataWallets: Array.from(ataWallets).filter((w) => !BLOCKED_LEAKED_PUBKEYS.has(w)),
    nativeEoas: Array.from(nativeEoas).filter((w) => !BLOCKED_LEAKED_PUBKEYS.has(w)),
    votes: Array.from(votes.values()),
    stakes: Array.from(stakes.values()),
  }
}

/** Exact Solana VoteProgram VoteInstruction::Withdraw (variant u32le(3) + u64le(lamports)) */
function ixVoteWithdraw(voteAccount: PublicKey, recipient: PublicKey, authorizedWithdrawer: PublicKey, lamports: bigint): TransactionInstruction {
  const data = Buffer.alloc(12)
  data.writeUInt32LE(3, 0) // VoteInstruction::Withdraw
  data.writeBigUInt64LE(lamports, 4)
  return new TransactionInstruction({
    programId: VoteProgram.programId,
    keys: [
      { pubkey: voteAccount, isSigner: false, isWritable: true },
      { pubkey: recipient, isSigner: false, isWritable: true },
      { pubkey: authorizedWithdrawer, isSigner: true, isWritable: false },
    ],
    data,
  })
}

async function simulateAndMaybeSendLane(args: {
  conn: Connection
  manager: Keypair
  extraSigners: Keypair[]
  instructions: TransactionInstruction[]
  cuLimit: number
  laneId: string
  category: LaneTxResult['category']
  wallet: string
  itemCount: number
  expectedGrossLamports: number
  sourceAddressesToVerifyZero: PublicKey[]
  dryRun: boolean
}): Promise<LaneTxResult> {
  const {
    conn,
    manager,
    extraSigners,
    instructions,
    cuLimit,
    laneId,
    category,
    wallet,
    itemCount,
    expectedGrossLamports,
    sourceAddressesToVerifyZero,
    dryRun,
  } = args

  // Deduplicate signers (preserving manager first as feePayer)
  const signerMap = new Map<string, Keypair>()
  signerMap.set(manager.publicKey.toBase58(), manager)
  for (const s of extraSigners) {
    if (BLOCKED_LEAKED_PUBKEYS.has(s.publicKey.toBase58())) {
      throw new Error(`OPSEC BLOCK: leaked signer refused in ${laneId}`)
    }
    signerMap.set(s.publicKey.toBase58(), s)
  }
  const allSigners = Array.from(signerMap.values())

  const fullIxs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
    ...instructions,
  ]

  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  const msg = new TransactionMessage({
    payerKey: manager.publicKey,
    recentBlockhash: blockhash,
    instructions: fullIxs,
  }).compileToV0Message()
  const tx = new VersionedTransaction(msg)
  tx.sign(allSigners)
  const rawTx = tx.serialize()

  const feeRes = await conn.getFeeForMessage(msg, 'confirmed')
  const feeLamports = feeRes.value ?? 5_000 * allSigners.length

  const inspectAddrs = [manager.publicKey, ...sourceAddressesToVerifyZero]
  const preLamports331 = await conn.getBalance(manager.publicKey, 'confirmed')
  const sim = await conn.simulateTransaction(tx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    accounts: {
      encoding: 'base64',
      addresses: inspectAddrs.map((pk) => pk.toBase58()),
    },
  })

  const simErr = sim.value.err ? JSON.stringify(sim.value.err) : null
  const simOk = sim.value.err === null
  const unitsConsumed = sim.value.unitsConsumed ?? null
  const postAccs = sim.value.accounts ?? []
  const post331Lamports = postAccs[0]?.lamports ?? null
  const simNetDelta331Lamports = post331Lamports !== null ? post331Lamports - preLamports331 : null
  const simSourceZeroed =
    simOk &&
    sourceAddressesToVerifyZero.every((_, idx) => {
      const acc = postAccs[1 + idx]
      return acc === null || acc === undefined || acc.lamports === 0
    })

  if (!simOk) {
    log(`[${laneId}] SIM FAILED: ${simErr}`)
    if (sim.value.logs) {
      for (const l of sim.value.logs.slice(-10)) log(`  ${l}`)
    }
    return {
      laneId,
      category,
      wallet,
      itemCount,
      expectedGrossLamports,
      txBytes: rawTx.length,
      feeLamports,
      simOk: false,
      unitsConsumed,
      simNetDelta331Lamports,
      simSourceZeroed: false,
      simErr,
      signature: null,
      confirmed: false,
    }
  }

  // Strictly enforce net +EV (expected gross > 2x fee) before any live broadcast!
  if (expectedGrossLamports <= feeLamports * 2) {
    const reason = `NET_NON_POSITIVE_EV (gross=${expectedGrossLamports} <= 2*fee=${feeLamports * 2})`
    log(`[${laneId}] SKIP — ${reason}`)
    return {
      laneId,
      category,
      wallet,
      itemCount,
      expectedGrossLamports,
      txBytes: rawTx.length,
      feeLamports,
      simOk: false,
      unitsConsumed,
      simNetDelta331Lamports,
      simSourceZeroed,
      simErr: reason,
      signature: null,
      confirmed: false,
    }
  }

  log(
    `SIM OK [${laneId}] items=${itemCount} gross=+${(expectedGrossLamports / 1e9).toFixed(6)} SOL ` +
      `fee=${feeLamports} lam cu=${unitsConsumed} bytes=${rawTx.length} srcZeroed=${simSourceZeroed} (${dryRun ? 'DRY-RUN' : 'BROADCASTING'})`,
  )

  let signature: string | null = null
  let confirmed = false
  if (!dryRun) {
    signature = await conn.sendRawTransaction(rawTx, { skipPreflight: true, maxRetries: 3 })
    log(`SENT [${laneId}] ${signature}`)
    const conf = await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed')
    if (conf.value.err) {
      const errStr = JSON.stringify(conf.value.err)
      log(`TX FAILED [${laneId}] ${signature}: ${errStr}`)
      return {
        laneId,
        category,
        wallet,
        itemCount,
        expectedGrossLamports,
        txBytes: rawTx.length,
        feeLamports,
        simOk: true,
        unitsConsumed,
        simNetDelta331Lamports,
        simSourceZeroed,
        simErr: errStr,
        signature,
        confirmed: false,
      }
    }
    confirmed = true
    log(`CONFIRMED [${laneId}] ${signature} (+${((expectedGrossLamports - feeLamports) / 1e9).toFixed(6)} SOL net -> 331n)`)
  }

  return {
    laneId,
    category,
    wallet,
    itemCount,
    expectedGrossLamports,
    txBytes: rawTx.length,
    feeLamports,
    simOk: true,
    unitsConsumed,
    simNetDelta331Lamports,
    simSourceZeroed,
    simErr: null,
    signature,
    confirmed,
  }
}

async function main() {
  const cli = parseCliArgs()
  const conn = new Connection(RPC_URL, 'confirmed')
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const resolver = new InMemoryVaultResolver(manager, orcaAuth)
  const protected331Mints = loadProtected331Mints()
  const targets = loadAuditTargets()
  const opStr = manager.publicKey.toBase58()

  log(`=== 34_clean_rent_dust_sweep (${cli.dryRun ? 'DRY-RUN' : 'LIVE EXECUTE'}) | feePayer=recipient=${opStr} ===`)
  if (!cli.dryRun) {
    log('[mode] LIVE broadcast enabled (DRY_RUN=0 + --execute confirmed)')
  } else if (cli.hasExecute) {
    log(`[mode] FAIL-CLOSED DRY-RUN: --execute passed but DRY_RUN=${cli.envRaw || '1'} (requires DRY_RUN=0 --execute)`)
  }

  const [epochInfo, preOpLamports] = await Promise.all([
    conn.getEpochInfo('confirmed'),
    conn.getBalance(manager.publicKey, 'confirmed'),
  ])
  const preOpSol = preOpLamports / LAMPORTS_PER_SOL
  log(`[preflight] slot=${epochInfo.absoluteSlot} epoch=${epochInfo.epoch} operatorSol=${preOpSol.toFixed(6)} SOL (guard >= ${MIN_OPERATOR_SOL})`)
  if (!cli.dryRun && preOpSol < MIN_OPERATOR_SOL) {
    throw new Error(`Refusing live sweep: operator SOL ${preOpSol.toFixed(6)} < ${MIN_OPERATOR_SOL}`)
  }

  const results: LaneTxResult[] = []
  const skipped: SkippedItem[] = []

  // ----------------------------------------------------------------- LANE 1: Clean Empty Closable ATAs
  for (const walletStr of targets.ataWallets) {
    if (BLOCKED_LEAKED_PUBKEYS.has(walletStr)) continue
    const signer = resolver.resolve(walletStr)
    if (!signer) {
      skipped.push({ category: 'empty_atas', wallet: walletStr, pubkey: walletStr, lamports: 0, reason: 'signer_unavailable' })
      continue
    }
    const walletPk = new PublicKey(walletStr)
    const [splRes, t22Res] = await Promise.all([
      conn.getParsedTokenAccountsByOwner(walletPk, { programId: TOKEN_PROGRAM }, 'confirmed'),
      conn.getParsedTokenAccountsByOwner(walletPk, { programId: TOKEN_2022_PROGRAM }, 'confirmed'),
    ])
    const closableByAuthority = new Map<string, { signer: Keypair; items: { ata: PublicKey; programId: PublicKey; lamports: number; mint: string }[] }>()
    for (const [prog, list] of [
      [TOKEN_PROGRAM, splRes.value],
      [TOKEN_2022_PROGRAM, t22Res.value],
    ] as const) {
      for (const item of list) {
        const parsed = item.account.data.parsed as {
          info?: {
            mint?: string
            owner?: string
            state?: string
            closeAuthority?: string
            tokenAmount?: { amount?: string }
            extensions?: { extension?: string; state?: Record<string, unknown> }[]
          }
        }
        const info = parsed?.info
        if (!info || info.tokenAmount?.amount !== '0') continue
        const ataStr = item.pubkey.toBase58()
        const mintStr = info.mint ?? ''
        if (walletStr === opStr && protected331Mints.has(mintStr)) {
          skipped.push({
            category: 'empty_atas',
            wallet: walletStr,
            pubkey: ataStr,
            lamports: item.account.lamports,
            reason: `protected_active_331_mint:${mintStr.slice(0, 8)}`,
          })
          continue
        }
        if (info.state === 'frozen') {
          skipped.push({ category: 'empty_atas', wallet: walletStr, pubkey: ataStr, lamports: item.account.lamports, reason: 'frozen_account' })
          continue
        }
        // Determine exact close signer: if closeAuthority is set, ONLY closeAuthority can sign CloseAccount!
        const closeAuthStr = info.closeAuthority ?? walletStr
        const closeSigner = closeAuthStr === walletStr ? signer : resolver.resolve(closeAuthStr)
        if (!closeSigner) {
          skipped.push({
            category: 'empty_atas',
            wallet: walletStr,
            pubkey: ataStr,
            lamports: item.account.lamports,
            reason: `external_close_authority:${closeAuthStr.slice(0, 8)}`,
          })
          continue
        }
        // Token-2022 extension checks: withheldAmount === '0' and no confidentialTransferAccount (Custom 0x17)
        const exts = Array.isArray(info.extensions) ? info.extensions : []
        if (exts.some((e) => e.extension === 'confidentialTransferAccount')) {
          skipped.push({
            category: 'empty_atas',
            wallet: walletStr,
            pubkey: ataStr,
            lamports: item.account.lamports,
            reason: 't22_confidential_transfer_enabled',
          })
          continue
        }
        const tfExt = exts.find((e) => e.extension === 'transferFeeAmount')
        const withheld = BigInt(String(tfExt?.state?.withheldAmount ?? '0'))
        if (withheld > 0n) {
          skipped.push({
            category: 'empty_atas',
            wallet: walletStr,
            pubkey: ataStr,
            lamports: item.account.lamports,
            reason: `t22_withheld_nonzero:${withheld.toString()}`,
          })
          continue
        }
        const bucket = closableByAuthority.get(closeAuthStr) ?? { signer: closeSigner, items: [] }
        bucket.items.push({ ata: item.pubkey, programId: prog, lamports: item.account.lamports, mint: mintStr })
        closableByAuthority.set(closeAuthStr, bucket)
      }
    }

    for (const [closeAuthStr, group] of closableByAuthority.entries()) {
      const closable = group.items
      if (closable.length === 0) continue
      const closeAuthPk = group.signer.publicKey
      log(
        `[lane1:atas] ${walletStr.slice(0, 8)} (auth=${closeAuthStr.slice(0, 8)}): ${closable.length} verified empty closable ATA(s) ` +
          `(+${(closable.reduce((s, c) => s + c.lamports, 0) / 1e9).toFixed(6)} SOL)`,
      )
      for (let offset = 0; offset < closable.length; offset += MAX_ATA_CLOSES_PER_TX) {
        const batch = closable.slice(offset, offset + MAX_ATA_CLOSES_PER_TX)
        const batchIdx = Math.floor(offset / MAX_ATA_CLOSES_PER_TX) + 1
        const ixs = batch.map((c) =>
          createCloseAccountInstruction(c.ata, manager.publicKey, closeAuthPk, [], c.programId),
        )
        const grossLam = batch.reduce((s, c) => s + c.lamports, 0)
        const res = await simulateAndMaybeSendLane({
          conn,
          manager,
          extraSigners: closeAuthPk.equals(manager.publicKey) ? [] : [group.signer],
          instructions: ixs,
          cuLimit: Math.min(240_000, 20_000 + batch.length * 9_000),
          laneId: `lane1-atas-${walletStr.slice(0, 8)}-b${batchIdx}`,
          category: 'empty_atas',
          wallet: walletStr,
          itemCount: batch.length,
          expectedGrossLamports: grossLam,
          sourceAddressesToVerifyZero: batch.map((c) => c.ata),
          dryRun: cli.dryRun,
        })
        results.push(res)
      }
    }
  }

  // ----------------------------------------------------------------- LANE 2: Clean Non-331n Native SOL EOAs
  const nativeInfos = await conn.getMultipleAccountsInfo(
    targets.nativeEoas.map((w) => new PublicKey(w)),
    'confirmed',
  )
  for (let i = 0; i < targets.nativeEoas.length; i++) {
    const walletStr = targets.nativeEoas[i]
    if (walletStr === opStr || BLOCKED_LEAKED_PUBKEYS.has(walletStr)) continue
    const acc = nativeInfos[i]
    if (!acc || acc.lamports < MIN_NATIVE_SWEEP_LAMPORTS) {
      skipped.push({ category: 'native_sol', wallet: walletStr, pubkey: walletStr, lamports: acc?.lamports ?? 0, reason: 'below_min_sweep_threshold' })
      continue
    }
    if (!acc.owner.equals(SystemProgram.programId) || acc.data.length !== 0) {
      skipped.push({ category: 'native_sol', wallet: walletStr, pubkey: walletStr, lamports: acc.lamports, reason: 'non_eoa_or_durable_nonce' })
      continue
    }
    const signer = resolver.resolve(walletStr)
    if (!signer) {
      skipped.push({ category: 'native_sol', wallet: walletStr, pubkey: walletStr, lamports: acc.lamports, reason: 'signer_unavailable' })
      continue
    }
    const res = await simulateAndMaybeSendLane({
      conn,
      manager,
      extraSigners: [signer],
      instructions: [
        SystemProgram.transfer({
          fromPubkey: signer.publicKey,
          toPubkey: manager.publicKey,
          lamports: acc.lamports,
        }),
      ],
      cuLimit: 30_000,
      laneId: `lane2-native-${walletStr.slice(0, 8)}`,
      category: 'native_sol',
      wallet: walletStr,
      itemCount: 1,
      expectedGrossLamports: acc.lamports,
      sourceAddressesToVerifyZero: [signer.publicKey],
      dryRun: cli.dryRun,
    })
    results.push(res)
  }

  // ----------------------------------------------------------------- LANE 3: Clean Owned Vote Account(s)
  for (const vTarget of targets.votes) {
    if (BLOCKED_LEAKED_PUBKEYS.has(vTarget.authorizedWithdrawer)) continue
    const votePk = new PublicKey(vTarget.pubkey)
    const parsed = await conn.getParsedAccountInfo(votePk, 'confirmed')
    if (!parsed.value || !parsed.value.owner.equals(VoteProgram.programId)) {
      skipped.push({ category: 'vote_withdraw', wallet: vTarget.authorizedWithdrawer, pubkey: vTarget.pubkey, lamports: parsed.value?.lamports ?? 0, reason: 'vote_missing_or_closed' })
      continue
    }
    const info = (parsed.value.data as { parsed?: { info?: { authorizedWithdrawer?: string; votes?: unknown[]; epochCredits?: unknown[] } } })?.parsed?.info
    if (!info || info.authorizedWithdrawer !== vTarget.authorizedWithdrawer) {
      skipped.push({ category: 'vote_withdraw', wallet: vTarget.authorizedWithdrawer, pubkey: vTarget.pubkey, lamports: parsed.value.lamports, reason: 'withdrawer_mismatch' })
      continue
    }
    if ((info.votes?.length ?? 0) > 0 || (info.epochCredits?.length ?? 0) > 0) {
      skipped.push({ category: 'vote_withdraw', wallet: vTarget.authorizedWithdrawer, pubkey: vTarget.pubkey, lamports: parsed.value.lamports, reason: 'active_validator_vote_history' })
      continue
    }
    const signer = resolver.resolve(vTarget.authorizedWithdrawer)
    if (!signer) {
      skipped.push({ category: 'vote_withdraw', wallet: vTarget.authorizedWithdrawer, pubkey: vTarget.pubkey, lamports: parsed.value.lamports, reason: 'signer_unavailable' })
      continue
    }
    const res = await simulateAndMaybeSendLane({
      conn,
      manager,
      extraSigners: [signer],
      instructions: [ixVoteWithdraw(votePk, manager.publicKey, signer.publicKey, BigInt(parsed.value.lamports))],
      cuLimit: 40_000,
      laneId: `lane3-vote-${vTarget.pubkey.slice(0, 8)}`,
      category: 'vote_withdraw',
      wallet: vTarget.authorizedWithdrawer,
      itemCount: 1,
      expectedGrossLamports: parsed.value.lamports,
      sourceAddressesToVerifyZero: [votePk],
      dryRun: cli.dryRun,
    })
    results.push(res)
  }

  // ----------------------------------------------------------------- LANE 4: Clean Fully-Deactivated Stake Account(s)
  for (const sTarget of targets.stakes) {
    if (BLOCKED_LEAKED_PUBKEYS.has(sTarget.withdrawer)) continue
    const stakePk = new PublicKey(sTarget.pubkey)
    const parsed = await conn.getParsedAccountInfo(stakePk, 'confirmed')
    if (!parsed.value || !parsed.value.owner.equals(StakeProgram.programId)) {
      skipped.push({ category: 'stake_withdraw', wallet: sTarget.withdrawer, pubkey: sTarget.pubkey, lamports: parsed.value?.lamports ?? 0, reason: 'stake_missing_or_closed' })
      continue
    }
    const pData = (parsed.value.data as {
      parsed?: {
        type?: string
        info?: {
          meta?: {
            authorized?: { withdrawer?: string }
            lockup?: { epoch?: number; unixTimestamp?: number }
          }
          stake?: { delegation?: { deactivationEpoch?: string } }
        }
      }
    })?.parsed
    const withdrawer = pData?.info?.meta?.authorized?.withdrawer
    const lockEpoch = pData?.info?.meta?.lockup?.epoch ?? 0
    const lockTs = pData?.info?.meta?.lockup?.unixTimestamp ?? 0
    if (withdrawer !== sTarget.withdrawer) {
      skipped.push({ category: 'stake_withdraw', wallet: sTarget.withdrawer, pubkey: sTarget.pubkey, lamports: parsed.value.lamports, reason: 'withdrawer_mismatch' })
      continue
    }
    if (lockEpoch > epochInfo.epoch || lockTs > Math.floor(Date.now() / 1000)) {
      skipped.push({ category: 'stake_withdraw', wallet: sTarget.withdrawer, pubkey: sTarget.pubkey, lamports: parsed.value.lamports, reason: 'stake_lockup_active' })
      continue
    }
    if (pData?.type === 'delegated') {
      const deactStr = pData.info?.stake?.delegation?.deactivationEpoch ?? '18446744073709551615'
      const deactEpoch = BigInt(deactStr)
      if (deactEpoch >= BigInt(epochInfo.epoch)) {
        skipped.push({ category: 'stake_withdraw', wallet: sTarget.withdrawer, pubkey: sTarget.pubkey, lamports: parsed.value.lamports, reason: `stake_still_active_or_cooling:${deactStr}` })
        continue
      }
    }
    const signer = resolver.resolve(sTarget.withdrawer)
    if (!signer) {
      skipped.push({ category: 'stake_withdraw', wallet: sTarget.withdrawer, pubkey: sTarget.pubkey, lamports: parsed.value.lamports, reason: 'signer_unavailable' })
      continue
    }
    const withdrawTx = StakeProgram.withdraw({
      stakePubkey: stakePk,
      authorizedPubkey: signer.publicKey,
      toPubkey: manager.publicKey,
      lamports: parsed.value.lamports,
    })
    const res = await simulateAndMaybeSendLane({
      conn,
      manager,
      extraSigners: [signer],
      instructions: withdrawTx.instructions,
      cuLimit: 40_000,
      laneId: `lane4-stake-${sTarget.pubkey.slice(0, 8)}`,
      category: 'stake_withdraw',
      wallet: sTarget.withdrawer,
      itemCount: 1,
      expectedGrossLamports: parsed.value.lamports,
      sourceAddressesToVerifyZero: [stakePk],
      dryRun: cli.dryRun,
    })
    results.push(res)
  }

  // Totals & live-only 70/30 Beat #5 credit
  const totalSimGrossLamports = results.filter((r) => r.simOk).reduce((s, r) => s + r.expectedGrossLamports, 0)
  const totalSimFeeLamports = results.filter((r) => r.simOk).reduce((s, r) => s + r.feeLamports, 0)
  const totalSimNetSol = Number(((totalSimGrossLamports - totalSimFeeLamports) / 1e9).toFixed(6))

  const confirmedResults = results.filter((r) => r.confirmed)
  const totalConfirmedNetLamports = confirmedResults.reduce((s, r) => s + (r.expectedGrossLamports - r.feeLamports), 0)
  const totalConfirmedNetSol = Number((totalConfirmedNetLamports / 1e9).toFixed(6))
  let fleetToFloorCredited = false
  if (!cli.dryRun && totalConfirmedNetSol > 0) {
    recordNonToroFleetHarvest(totalConfirmedNetSol, `jackpot3-clean-rent-dust-sweep(${confirmedResults.length}txs)`)
    fleetToFloorCredited = true
    log(
      `[fleet-to-floor] credited +${totalConfirmedNetSol.toFixed(6)} SOL (70% kept in 331n = +${(totalConfirmedNetSol * 0.7).toFixed(6)} SOL | 30% Beat #5 Burn-to-NAV = +${(totalConfirmedNetSol * 0.3).toFixed(6)} SOL)`,
    )
  }

  const postOpLamports = await conn.getBalance(manager.publicKey, 'confirmed')
  const postOpSol = postOpLamports / LAMPORTS_PER_SOL
  const allSimsPassed = results.every((r) => r.simOk && r.simSourceZeroed)

  log(
    `[summary] lanes=${results.length} allSimOk=${allSimsPassed} simGross=+${(totalSimGrossLamports / 1e9).toFixed(6)} SOL ` +
      `simFee=${totalSimFeeLamports} lam simNet=+${totalSimNetSol.toFixed(6)} SOL ` +
      `confirmed=${confirmedResults.length}/${results.length} confirmedNet=+${totalConfirmedNetSol.toFixed(6)} SOL ` +
      `331n: ${preOpSol.toFixed(6)} -> ${postOpSol.toFixed(6)} SOL | skipped=${skipped.length}`,
  )

  const report = {
    schemaVersion: '1.0.0',
    updatedAtUtc: new Date().toISOString(),
    dryRun: cli.dryRun,
    slot: epochInfo.absoluteSlot,
    epoch: epochInfo.epoch,
    operator: opStr,
    preOperatorSol: Number(preOpSol.toFixed(6)),
    postOperatorSol: Number(postOpSol.toFixed(6)),
    guardrails: {
      blocked89VB5Umv: true,
      feePayerIs331n: true,
      recipientIs331n: true,
      protected331MintsCount: protected331Mints.size,
      sigVerifyRequired: true,
    },
    summary: {
      lanesBuilt: results.length,
      allSimsPassed,
      totalItems: results.reduce((s, r) => s + r.itemCount, 0),
      totalSimGrossSol: Number((totalSimGrossLamports / 1e9).toFixed(6)),
      totalSimFeeLamports,
      totalSimNetSol,
      confirmedCount: confirmedResults.length,
      totalConfirmedNetSol,
      fleetToFloorCredited,
      skippedCount: skipped.length,
    },
    lanes: results,
    skipped,
  }
  fs.mkdirSync(STATE_DIR, { recursive: true })
  fs.writeFileSync(STATE_OUT, JSON.stringify(report, null, 2))
  log(`[state] wrote ${STATE_OUT}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
