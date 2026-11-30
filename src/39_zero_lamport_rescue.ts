#!/usr/bin/env bun
/**
 * 39_zero_lamport_rescue.ts — Clean 0-Lamport Signature-History Wallet Rescue Sweeper (Wave 1)
 *
 * Recovers ~1.26+ SOL (~$90+) from 54 verified clean 0-lamport owned wallets discovered via
 * Step B signature-history sweep (invisible to prior balance-only scans!):
 *   - Lane 1 (`empty-atas`): Closes ~129 verified empty closable SPL & Token-2022 ATAs
 *     (`+~0.2635 SOL` pure rent, batched up to 12 closes/tx, `feePayer = recipient = 331n`).
 *   - Lane 2 (`swap-tokens`): Atomically swaps stranded liquid tokens (USDC, USDS, BONK,
 *     9q9D8wjC, GRsxdsww, GVwpWU5P, FjdeBSp8, 7pG1dvdq, v62Jv9pw, B2oEUCmC) directly from
 *     each 0-lamport wallet into a fresh EPHEMERAL WSOL account (funded by 331n, owned by the
 *     source wallet for Jupiter Route authority checks, avoiding both Keeper's canonical 331n
 *     WSOL ATA and any hijacked source-wallet WSOL ATA!) and closes BOTH the source token ATA
 *     AND the ephemeral WSOL account straight into native SOL on 331n in the EXACT same atomic
 *     v0 tx (`+~1.00+ SOL` net to `331n`, `0` double T22 transfer fees, `0` stranded ATA rent!).
 *
 * HARD GUARDRAILS:
 *   1. STRICTLY FAIL-CLOSED: Live broadcast requires ALL THREE:
 *        DRY_RUN=0  AND  --execute  AND  NO --dry-run
 *      (--dry-run ALWAYS overrides --execute and DRY_RUN=0).
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes state/zero_lamport_rescue_state.json,
 *      proceeds_split_*.json, or any lockfile during dry-run!
 *   3. STRICT OPSEC & ACTIVE-POOL PROTECTION:
 *      - HARD-BLOCKS leaked 89VB5Umv, operator 331n, 12Nqk2jy, and ANY non-zero-data
 *        account (nonce-hijacked or Token-2022 mint wallets!).
 *      - HARD-BLOCKS toroSOL mint and Holosol / active StakePool LST mints!
 *      - Resolves clean wallet keypairs strictly IN-MEMORY via CLAIMS_VAULT_DIR; NEVER
 *        prints, logs, or persists secrets or local paths.
 *      - EVERY tx simulated with `sigVerify: true, replaceRecentBlockhash: false` and strict
 *        `val.accounts` presence check asserting `deltaWallet === 0` (no null-masking!),
 *        `simDelta331 > 0`, and `post331 >= 0.25 SOL`!
 *      - Proper `confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawBytes)` checking
 *        `if (conf.err)` so failed txs NEVER falsely confirm or accrue splits.
 *   4. Wires `lib_proceeds_split.ts` v2 (`accruePendingProceedsSplit` + post-run
 *      `flushCombinedProceedsSplits` at `>= $1.10 USD` Swig-safe threshold) ONLY on confirmed
 *      live SOL gains!
 *
 * Usage:
 *   DRY_RUN=1 bun run src/39_zero_lamport_rescue.ts --lane all
 *   DRY_RUN=1 bun run src/39_zero_lamport_rescue.ts --lane empty-atas
 *   DRY_RUN=1 bun run src/39_zero_lamport_rescue.ts --lane swap-tokens
 *   DRY_RUN=0 bun run src/39_zero_lamport_rescue.ts --lane all --execute
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  JUPITER_API_KEY,
  loadManagerKeypair,
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  WSOL_MINT,
} from './config'
import { accruePendingProceedsSplit, flushCombinedProceedsSplits } from './lib_proceeds_split'
import { confirmByPolling, createConnection, log, sleep } from './tx'

// ---------------------------------------------------------------- Constants
const MAX_WIRE_BYTES = 1232
const MIN_POST_331_SOL = 0.25
const STATE_FILE = path.join(STATE_DIR, 'zero_lamport_rescue_state.json')
const PROCEEDS_SOURCE = 'zero_lamport_rescue'
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')

const BLOCKED_WALLETS = new Set<string>([
  '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY', // Leaked Hp2BK1-hijacked wallet
  '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth', // Active operator
  '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2', // Active Orca authority
])

const BLOCKED_MINTS = new Set<string>([
  'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt', // toroSOL (NEVER touch!)
  '6K4xdfEk5rvySM496rxm4x8AgC9wVt7N4C7mFFpNAj5f', // Owned StakePool LST
  'pSYRpDqr847kB2nD5ZhjcPsHLV2ZpUxweXm1MwiSTcc', // Owned StakePool LST
])

// Clean verified 0-lamport-with-history target wallets (from Step B/C audit — dynamically re-verified on-chain!)
const CLEAN_ZERO_LAMPORT_WALLETS: readonly string[] = [
  '14HnfzZD2YQHXX4a5rLw2AYM3YAqQpJFn5QqjfRRrkn4',
  '2Jvj8CZCnnCiQR57iS7Sxz1xm5HWqmavk5hSDuoZtSVV',
  '2fBzix5Npnr7qDeawyzPkn3BP3gGcNEinpohh55atFYZ',
  '2r5TXx47hG57HjzFznWnBjaGsTjq97you95Vbk7sheCJ',
  '4AoZUozXMfxCVqZZjAHkHYpmdavXonMfhpTtn3ciGKcK',
  '4Jb4NFFPaJAVFWrxSTtwRfqLv4T3MLtGWh3MuCKVGuE9',
  '4TePzqqH2vFPY5jLkKP96oDzg4Vwv7jo87cF3F2SFNqv',
  '4bdsBL3Mm8vCYStwdMrD3iskdnbpciSPFRLyUUERYPcG',
  '4h5cyU7ens6PDragMVmQnCAt7CADv6Mz9mhndR45nvQU',
  '4rcDe4j2mzKfh1eG3Tejd8tzMkLRmo9AGiyGGbeciSk2',
  '55NkFNjVueg6uwHrupgPHECfZ3zreTaWERzm6Yb23BSB',
  '55czxZwmPTaBoyBfMGS8j6umef6BzQMxAn3FZA5AHmPT',
  '5J6ZtRJ6pvt4Jxd7f3Npp3ACDYoRmxvpa5LmNMAt1Byb',
  '5hi5UBfzSfLZ9SsM4B6mXp825QaHncxay3X9fa8YkNrj',
  '5oPCx9PLMKqXGHsmufCyjEquLvmyVoALhB9mtMw8kQtj',
  '5wyRsepEaokKpV3hrBqA4jisi29AZxp1W4B84theMna7',
  '6NvKjD476zgAjNavzhpQ1jD2ZAE6hBfdGKDbn5FrjbWw',
  '6XFoiNAtDXR59xsc8BU9YiVPHEurvREQfa5J957DfCzW',
  '7Sjza2QVoRqLx3d2QkmLXkF5uwa6ajRjqTjTaYK9HKGn',
  '7d6u6wePozoSkwwkHxqjrgca29N6zBJHy1zCiPKHg6Pb',
  '7kNUpdM1tgd3LLd6Xvp8dw2UzCSD67fyKuLx9kSNij4s',
  '7vhdptyYra9KXT91YzkREhHY8zaWD3fkVjfrUpSf5qTK',
  '7yrP9nfZcfhrRwAz6EKuLBJoZgtXHrquKjMrRjnJ7Gv1',
  '8AA2ZaGjEY55MmqTSNaZqELDFNbR3uDR2P9zCGmemSaG',
  '8Ht4SRsZP7Ye31EZXEhWzkJnTPMoYkrTqyeRF7HQZWfo',
  '8Pf3R9pqxiT69EzFURnAzXsQcuzGsvjDKajmCNMiDF35',
  '8kUWHrUy6fpz2mrhLztbJEKd2QQPAecX3xqkq7jQ7hN4',
  '9LHv5G11W7DLJyAEQReBjbithV8R3GNZ7TaruRFRbi43',
  '9XULcACvrWq52dPu8kDZJtdBZ9VYY7RsV6Qy4iSn411d',
  '9xPnr6dg5PX8NPWq8GRh7mjB9rtLsb4HWC38dMeMqDcy',
  'Ba1CYT6U5SvH8GtSh6KSyEydgrLrTW2yJV5Prbq2S7Mk',
  'CRYwy1bAaAhFYNBqsNXeJ9inaSABJmspsV8ng8m2tPon',
  'DCD4YkokBWgTfzLpekiRdfaBkGKeffrDkhStXs1T6dRt',
  'E624b1kekAcrBx77DnubrL6g4zBLWvqEC6HbNWpDXwwY',
  'EWpw3pUQNdVqmLrk6iKQ518G4DAchf5phJvGXLMbS7Kh',
  'EakdS4HTPt54TCkyjAHCmNy5ftpfsbSi1CBZvj7qBfhh',
  'Ej699FxCwYwSNMf9gPqN7sioKcxqJtPtBT26uKeb8vk5',
  'F1XGbTF6ELqGkTDsVuTd1Prq2z3AFm1Kro6sbnHscGcq',
  'FBsUu3aVZ4nyRawwdA7WG9CpCuvjfUkXSnQnd1VHPWp8',
  'FDAUwdMqN2LQP3ebkuHN4S6crEE6uaJDSwoRSgWYVged',
  'FdeY3yFCeoiuDvqVsnMNLfZvuhTSTBfcY5whseRUY53b',
  'Ff7EmnYRhGMBjvQ91mkKWQzfzWTWZVdfECMZdFZQv5Xw',
  'FgMTEd8BAiNrfUUKnMqvbwMzsKGjG7eC4G5b5n236nGA',
  'GNjpeZ4EYpjTqPNHnsZUqRu5Z92d29Ys3JsvGz6hbVr',
  'Gd3iBt12cYrLFpk1uRNCVqHaxw2K19FXQwbA5xGmwCHX',
  'Gpbb9me43vkBa3mprjLQgGRUuPo6QQE1Q1XmtNvNFEip',
  'GpfyNym6HH4rLnwqoAjTBWdDgQWEEYJpieC1sWGegqqc',
  'GqP3EPDvYUE1LwNbPKNcGztjCNT6pbcivvAuNV2EnFGH',
  'Gt7i3UN52jBG8v9je7GB36D5dYd2S1prCzedMZjNgBxy',
  'Gx4HcxPuayBJMJ215K6YoJ9DDeVx7amsbV4aZaJ2V2dd',
  'HVX8usFQ2bV7pwvLRLzRwMc6j3jCLVQDTE4eAX2Er6fD',
  'HukdyEuEU8LF99nbJPmboZzGoZSQBEiE5CLiZZkxERZ9',
  'WzMaL78srutrF6CsxEkWuhMaDF5HZA6jNRaEPengqpb',
  'uRSVX5Rx1gfEgvfCdSw2QJw9BKWyCeU9cRYx2rpZkUz',
]

// Explicit allowlist of verified liquid stranded token mints for Lane 2 atomic swap -> SOL
const ALLOWED_SWAP_MINTS = new Set<string>([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA', // USDS
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', // BONK
  '9q9D8wjCkWYsuYiD5uRVWEyZ2PkNkM1ZXPrEiG5Ypump', // T22 liquid (~0.25 SOL)
  'GRsxdswwrr7pDj2QfpjTG8vdV4mXcgRb4P3VoqD2pump', // T22 liquid (~0.22 SOL)
  'GVwpWU5PtJFHS1mH35sHmsRN1XWUwRV3Qo94h5Lepump', // SPL liquid (~0.12 SOL)
  'FjdeBSp8iy76664Am9n8wAKFMmNictYaL8MAsM5xWpGj', // T22 liquid (~0.12 SOL)
  '7pG1dvdqmUpZmT6EnvUWnmnsDsi3vWTwGaEVjmvopump', // T22 liquid (~0.017 SOL)
  'v62Jv9pwMTREWV9f6TetZfMafV254vo99p7HSF25BPr', // SPL liquid (~0.011 SOL)
  'B2oEUCmCGktPXPkQEzFTPYjnWpUPCotqzaT2eoPopump', // SPL liquid (~0.004 SOL)
])

const VAULT_FILENAMES = [
  'gmail_vault.json',
  'local_vault.json',
  'local_p2_vault.json',
  'blindspot_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
] as const

type LaneMode = 'all' | 'empty-atas' | 'swap-tokens'

interface CliConfig {
  lane: LaneMode
  isLive: boolean
  dryRunReason: string
  cuPriceMicroLamports: number
  slippageBps: number
}

interface EmptyAtaTarget {
  wallet: string
  ata: string
  mint: string
  tokenProgram: PublicKey
  lamports: number
}

interface SwapTokenTarget {
  wallet: string
  ata: string
  mint: string
  tokenProgram: PublicKey
  amount: string
  decimals: number
  uiAmount: number
  lamports: number
  closableAfterSwap: boolean
}

interface TxRecord {
  lane: 'empty-atas' | 'swap-tokens'
  label: string
  wallet: string
  wireBytes: number
  unitsConsumed: number
  simDelta331Lamports: number
  simDeltaWalletLamports: number
  sig: string | null
  txFeeLamports?: number
  status: 'SIM_OK' | 'CONFIRMED' | 'FAILED' | 'SKIPPED'
  error?: string
  timestampUtc: string
}

// ---------------------------------------------------------------- Helpers
function round(n: number, d = 6): number {
  if (!Number.isFinite(n)) return 0
  const f = 10 ** d
  return Math.round(n * f) / f
}

function parseArgs(argv: string[]): CliConfig {
  const getArg = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag)
    if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1]
    const eq = argv.find((a) => a.startsWith(`${flag}=`))
    return eq ? eq.slice(flag.length + 1) : undefined
  }

  const rawLane = (getArg('--lane') ?? 'all').trim().toLowerCase()
  if (rawLane !== 'all' && rawLane !== 'empty-atas' && rawLane !== 'swap-tokens') {
    throw new Error(`Invalid --lane "${rawLane}". Expected: all, empty-atas, swap-tokens`)
  }

  const hasExecute = argv.includes('--execute')
  const hasDryRun = argv.includes('--dry-run')
  const envDryRun = process.env.DRY_RUN

  let isLive = false
  let dryRunReason = 'default fail-closed DRY_RUN'
  if (hasDryRun) {
    isLive = false
    dryRunReason = '--dry-run overrides execution'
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

  const cuPriceMicroLamports = Math.max(
    0,
    Math.min(250_000, Math.floor(Number(getArg('--cu-price') ?? '10000') || 10_000)),
  )
  const slippageBps = Math.max(50, Math.min(1000, Math.floor(Number(getArg('--slippage-bps') ?? '400') || 400)))

  return { lane: rawLane as LaneMode, isLive, dryRunReason, cuPriceMicroLamports, slippageBps }
}

class InMemoryVaultResolver {
  private readonly vaultDir: string
  private readonly cache = new Map<string, Keypair>()
  private readonly attempted = new Set<string>()
  private readonly vaultCache = new Map<string, Record<string, { secret_b64?: string; file?: string }>>()

  constructor() {
    this.vaultDir = process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')
  }

  resolve(pubkeyStr: string): Keypair | null {
    if (BLOCKED_WALLETS.has(pubkeyStr)) {
      throw new Error(`OPSEC HARD BLOCK: Forbidden wallet ${pubkeyStr.slice(0, 8)}`)
    }
    const cached = this.cache.get(pubkeyStr)
    if (cached) return cached
    if (this.attempted.has(pubkeyStr)) return null
    this.attempted.add(pubkeyStr)
    if (!fs.existsSync(this.vaultDir)) return null

    for (const vf of VAULT_FILENAMES) {
      const full = path.join(this.vaultDir, vf)
      if (!fs.existsSync(full)) continue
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
          if (Array.isArray(raw) && raw.length === 64) kp = Keypair.fromSecretKey(Uint8Array.from(raw))
        }
      } catch {
        kp = null
      }
      if (kp && kp.publicKey.toBase58() === pubkeyStr) {
        this.cache.set(pubkeyStr, kp)
        return kp
      }
    }
    return null
  }
}

function ixCloseTokenAccount(
  account: PublicKey,
  destination: PublicKey,
  authority: PublicKey,
  tokenProgram: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: tokenProgram,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([9]), // SPL Token / Token-2022 CloseAccount
  })
}

function getAta(owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey = TOKEN_PROGRAM): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  )[0]
}

function ixTransferChecked(
  source: PublicKey,
  mint: PublicKey,
  destination: PublicKey,
  authority: PublicKey,
  amount: bigint,
  decimals: number,
  tokenProgram: PublicKey,
): TransactionInstruction {
  const data = Buffer.alloc(10)
  data[0] = 12 // SPL Token / Token-2022 TransferChecked
  data.writeBigUInt64LE(amount, 1)
  data[9] = decimals
  return new TransactionInstruction({
    programId: tokenProgram,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data,
  })
}

function ixCreateAtaIdempotent(
  payer: PublicKey,
  ata: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
  tokenProgram: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // CreateIdempotent
  })
}

function ixInitializeAccount3(account: PublicKey, mint: PublicKey, owner: PublicKey): TransactionInstruction {
  const data = Buffer.alloc(33)
  data[0] = 18 // SPL Token InitializeAccount3
  owner.toBuffer().copy(data, 1)
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
    ],
    data,
  })
}

async function rpcBatch(calls: { id: number; method: string; params: unknown[] }[]): Promise<any[]> {
  for (let a = 0; a < 7; a++) {
    try {
      const res = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(calls.map((c) => ({ jsonrpc: '2.0', id: c.id, method: c.method, params: c.params }))),
      })
      if (res.status === 429 || res.status >= 500) {
        await sleep(500 * (a + 1) + Math.random() * 250)
        continue
      }
      const txt = await res.text()
      if (!res.ok) {
        await sleep(500 * (a + 1))
        continue
      }
      const parsed = JSON.parse(txt)
      if (Array.isArray(parsed)) {
        const m = new Map<number, any>()
        for (const it of parsed) m.set(it.id, it)
        return calls.map((c) => m.get(c.id))
      }
    } catch {
      await sleep(500 * (a + 1))
    }
  }
  return []
}

let lastJupCallMs = 0
async function fetchJupJson(url: string, init?: RequestInit): Promise<any> {
  const headers: Record<string, string> = { ...(init?.headers as Record<string, string> | undefined) }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  for (let a = 0; a < 10; a++) {
    const wait = Math.max(0, 1450 - (Date.now() - lastJupCallMs))
    if (wait > 0) await sleep(wait)
    lastJupCallMs = Date.now()
    try {
      const res = await fetch(url, { ...init, headers })
      const txt = await res.text()
      // Do NOT burn 55s retrying deterministic Jupiter HTTP 500s (e.g. hijacked source WSOL ATA owned by third party)
      if (res.status === 500 && (txt.includes('instead of the user') || txt.includes('owned by'))) {
        return { _httpErr: 500, _body: txt.slice(0, 200) }
      }
      if (res.status === 429 || res.status >= 500) {
        const backoff = Math.min(6000, 1400 * (a + 1)) + Math.random() * 500
        await sleep(backoff)
        continue
      }
      if (!res.ok) return { _httpErr: res.status, _body: txt.slice(0, 200) }
      return JSON.parse(txt)
    } catch {
      await sleep(Math.min(5000, 1400 * (a + 1)))
    }
  }
  return { _httpErr: 429, _body: 'exhausted retries' }
}

function decodeJupIx(raw: any): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(raw.programId),
    keys: (raw.accounts || []).map((k: any) => ({
      pubkey: new PublicKey(k.pubkey),
      isSigner: Boolean(k.isSigner),
      isWritable: Boolean(k.isWritable),
    })),
    data: Buffer.from(raw.data, 'base64'),
  })
}

async function fetchAlts(conn: Connection, addrs: string[]): Promise<AddressLookupTableAccount[]> {
  if (!addrs.length) return []
  const infos = await conn.getMultipleAccountsInfo(
    addrs.map((a) => new PublicKey(a)),
    'confirmed',
  )
  const out: AddressLookupTableAccount[] = []
  for (let i = 0; i < addrs.length; i++) {
    const inf = infos[i]
    if (!inf) continue
    out.push(
      new AddressLookupTableAccount({
        key: new PublicKey(addrs[i]),
        state: AddressLookupTableAccount.deserialize(inf.data),
      }),
    )
  }
  return out
}

/**
 * Verify wallet OPSEC on-chain: strictly on-curve SystemProgram EOA with dataLen === 0 (never nonce-hijacked or mint!).
 */
async function filterCleanEoaWallets(conn: Connection, wallets: readonly string[]): Promise<string[]> {
  const unique = [...new Set(wallets)].filter((w) => !BLOCKED_WALLETS.has(w))
  const clean: string[] = []
  for (let i = 0; i < unique.length; i += 100) {
    const slice = unique.slice(i, i + 100)
    const infos = await conn.getMultipleAccountsInfo(
      slice.map((w) => new PublicKey(w)),
      'confirmed',
    )
    for (let j = 0; j < slice.length; j++) {
      const w = slice[j]
      const pk = new PublicKey(w)
      if (!PublicKey.isOnCurve(pk.toBytes())) continue
      const inf = infos[j]
      if (!inf) {
        clean.push(w) // 0-lamport uninitialized EOA — strictly clean!
      } else if (inf.owner.equals(SystemProgram.programId) && inf.data.length === 0 && !inf.executable) {
        clean.push(w)
      } else {
        log(
          `[OPSEC SKIP] ${w.slice(0, 8)} is NOT clean EOA (owner=${inf.owner.toBase58().slice(0, 8)} len=${inf.data.length} exec=${inf.executable})`,
        )
      }
    }
    await sleep(60)
  }
  return clean
}

/**
 * Dynamically scan live SPL + Token-2022 token accounts across all verified clean wallets.
 */
async function scanLiveTokenTargets(cleanWallets: string[]): Promise<{
  emptyAtas: EmptyAtaTarget[]
  swapTokens: SwapTokenTarget[]
}> {
  const emptyAtas: EmptyAtaTarget[] = []
  const swapTokens: SwapTokenTarget[] = []

  const BATCH = 10
  for (let i = 0; i < cleanWallets.length; i += BATCH) {
    const slice = cleanWallets.slice(i, i + BATCH)
    const calls: { id: number; method: string; params: unknown[] }[] = []
    slice.forEach((w, idx) => {
      calls.push({
        id: idx * 2,
        method: 'getTokenAccountsByOwner',
        params: [w, { programId: TOKEN_PROGRAM.toBase58() }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      })
      calls.push({
        id: idx * 2 + 1,
        method: 'getTokenAccountsByOwner',
        params: [w, { programId: TOKEN_2022_PROGRAM.toBase58() }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      })
    })
    const res = await rpcBatch(calls)
    for (let j = 0; j < slice.length; j++) {
      const w = slice[j]
      for (const [pIdx, tokProg] of [
        [0, TOKEN_PROGRAM],
        [1, TOKEN_2022_PROGRAM],
      ] as const) {
        const vals = res[j * 2 + pIdx]?.result?.value ?? []
        for (const a of vals) {
          const info = a.account?.data?.parsed?.info
          if (!info) continue
          const mint: string = info.mint
          if (BLOCKED_MINTS.has(mint)) continue
          const amt: string = info.tokenAmount?.amount ?? '0'
          const dec = Number(info.tokenAmount?.decimals ?? 0)
          const ui = Number(info.tokenAmount?.uiAmount ?? 0)
          const lamports = Number(a.account?.lamports ?? 0)
          const closeAuth: string | null = info.closeAuthority ?? null
          const state: string = info.state ?? 'initialized'
          if (state === 'frozen') continue

          let withheldAtoms = '0'
          let hasConfidential = false
          for (const ex of info.extensions ?? []) {
            if (ex.extension === 'transferFeeAmount' && ex.state?.withheldAmount) {
              withheldAtoms = String(ex.state.withheldAmount)
            }
            if (ex.extension === 'confidentialTransferAccount') hasConfidential = true
          }
          const closable = (!closeAuth || closeAuth === w) && withheldAtoms === '0' && !hasConfidential

          if (amt === '0') {
            if (closable) {
              emptyAtas.push({ wallet: w, ata: a.pubkey, mint, tokenProgram: tokProg, lamports })
            }
          } else if (ALLOWED_SWAP_MINTS.has(mint) && BigInt(amt) > 0n) {
            swapTokens.push({
              wallet: w,
              ata: a.pubkey,
              mint,
              tokenProgram: tokProg,
              amount: amt,
              decimals: dec,
              uiAmount: ui,
              lamports,
              closableAfterSwap: closable,
            })
          }
        }
      }
    }
    await sleep(80)
  }

  emptyAtas.sort((a, b) => a.wallet.localeCompare(b.wallet) || a.ata.localeCompare(b.ata))
  swapTokens.sort((a, b) => b.uiAmount - a.uiAmount)
  return { emptyAtas, swapTokens }
}

/**
 * Strictly simulate (sigVerify: true, replaceRecentBlockhash: false, bracketed race guard,
 * non-null accounts assertion, deltaWallet === 0, simDelta331 > 0, post331 >= 0.25 SOL) and
 * optionally broadcast + confirm with proper lastValidBlockHeight & conf.err check.
 */
async function simulateAndMaybeSend(
  conn: Connection,
  lane: 'empty-atas' | 'swap-tokens',
  label: string,
  buildTxFn: (recentBlockhash: string) => { vtx: VersionedTransaction; wireBytes: number },
  feePayer: Keypair,
  walletPk: PublicKey,
  cfg: CliConfig,
): Promise<TxRecord> {
  const fpStr = feePayer.publicKey.toBase58()
  const wStr = walletPk.toBase58()

  let built!: { vtx: VersionedTransaction; wireBytes: number }
  let lastValidBlockHeight = 0
  let simDelta331 = 0
  let simDeltaWal = 0
  let simUnits = 0

  for (let simTry = 0; simTry < 4; simTry++) {
    const bh = await conn.getLatestBlockhash('confirmed')
    lastValidBlockHeight = bh.lastValidBlockHeight
    built = buildTxFn(bh.blockhash)
    if (built.wireBytes > MAX_WIRE_BYTES) {
      return {
        lane,
        label,
        wallet: wStr,
        wireBytes: built.wireBytes,
        unitsConsumed: 0,
        simDelta331Lamports: 0,
        simDeltaWalletLamports: 0,
        sig: null,
        status: 'FAILED',
        error: `TX_TOO_LARGE:${built.wireBytes}>${MAX_WIRE_BYTES}`,
        timestampUtc: new Date().toISOString(),
      }
    }

    const [preBeforeFp, preBeforeWal] = await conn.getMultipleAccountsInfo([feePayer.publicKey, walletPk], 'confirmed')
    const preFpLam = preBeforeFp?.lamports ?? 0
    const preWalLam = preBeforeWal?.lamports ?? 0

    const sim = await conn.simulateTransaction(built.vtx, {
      sigVerify: true,
      replaceRecentBlockhash: false,
      commitment: 'confirmed',
      accounts: { encoding: 'base64', addresses: [fpStr, wStr] },
    })

    const [preAfterFp, preAfterWal] = await conn.getMultipleAccountsInfo([feePayer.publicKey, walletPk], 'confirmed')
    const concurrentMoved = (preAfterFp?.lamports ?? 0) !== preFpLam || (preAfterWal?.lamports ?? 0) !== preWalLam

    if (sim.value.err) {
      const errStr = JSON.stringify(sim.value.err)
      log(`SIM FAILED [${label}] bytes=${built.wireBytes}: ${errStr}`)
      for (const l of (sim.value.logs ?? []).slice(-10)) log(`  | ${l}`)
      return {
        lane,
        label,
        wallet: wStr,
        wireBytes: built.wireBytes,
        unitsConsumed: sim.value.unitsConsumed ?? 0,
        simDelta331Lamports: 0,
        simDeltaWalletLamports: 0,
        sig: null,
        status: 'FAILED',
        error: errStr,
        timestampUtc: new Date().toISOString(),
      }
    }

    if (concurrentMoved) {
      if (simTry < 3) {
        log(`  [${label}] Concurrent balance move during sim — retrying (${simTry + 1}/3)...`)
        await sleep(400)
        continue
      }
      return {
        lane,
        label,
        wallet: wStr,
        wireBytes: built.wireBytes,
        unitsConsumed: sim.value.unitsConsumed ?? 0,
        simDelta331Lamports: 0,
        simDeltaWalletLamports: 0,
        sig: null,
        status: 'FAILED',
        error: 'CONCURRENT_BALANCE_MOVED',
        timestampUtc: new Date().toISOString(),
      }
    }

    // Strict accounts presence check (no null-masking of drained wallets!)
    if (!Array.isArray(sim.value.accounts) || sim.value.accounts.length < 2 || !sim.value.accounts[0]) {
      throw new Error(`SIM_POST_ACCOUNTS_MISSING on ${label}`)
    }
    const postFpLam = sim.value.accounts[0].lamports
    const postWalLam = sim.value.accounts[1] ? sim.value.accounts[1].lamports : 0
    simDelta331 = postFpLam - preFpLam
    simDeltaWal = postWalLam - preWalLam
    simUnits = sim.value.unitsConsumed ?? 0

    if (simDeltaWal !== 0) {
      throw new Error(`OPSEC_ASSERT_FAILED [${label}]: deltaWallet=${simDeltaWal} (expected 0)`)
    }
    if (simDelta331 <= 0) {
      return {
        lane,
        label,
        wallet: wStr,
        wireBytes: built.wireBytes,
        unitsConsumed: simUnits,
        simDelta331Lamports: simDelta331,
        simDeltaWalletLamports: simDeltaWal,
        sig: null,
        status: 'SKIPPED',
        error: `NON_POSITIVE_NET:${simDelta331}`,
        timestampUtc: new Date().toISOString(),
      }
    }
    if (postFpLam < Math.floor(MIN_POST_331_SOL * LAMPORTS_PER_SOL)) {
      throw new Error(`FLOOR_GUARD [${label}]: post331=${postFpLam} < ${MIN_POST_331_SOL} SOL`)
    }
    break
  }

  if (!cfg.isLive) {
    log(
      `[DRY-RUN SIM OK] ${label} bytes=${built.wireBytes}/${MAX_WIRE_BYTES} cu=${simUnits} ` +
        `simDelta331=+${simDelta331} lam (+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL) deltaWallet=${simDeltaWal}`,
    )
    return {
      lane,
      label,
      wallet: wStr,
      wireBytes: built.wireBytes,
      unitsConsumed: simUnits,
      simDelta331Lamports: simDelta331,
      simDeltaWalletLamports: simDeltaWal,
      sig: null,
      status: 'SIM_OK',
      timestampUtc: new Date().toISOString(),
    }
  }

  // LIVE BROADCAST (strictly gated behind DRY_RUN=0 + --execute + no --dry-run)
  const rawBytes = Buffer.from(built.vtx.serialize())
  const sig = await conn.sendRawTransaction(rawBytes, { skipPreflight: true, maxRetries: 3 })
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawBytes)
  if (conf.err) {
    const errStr = typeof conf.err === 'string' ? conf.err : JSON.stringify(conf.err)
    log(`LIVE TX FAILED [${label}]: ${sig} err=${errStr}`)
    return {
      lane,
      label,
      wallet: wStr,
      wireBytes: built.wireBytes,
      unitsConsumed: simUnits,
      simDelta331Lamports: simDelta331,
      simDeltaWalletLamports: simDeltaWal,
      sig,
      status: 'FAILED',
      error: errStr,
      timestampUtc: new Date().toISOString(),
    }
  }

  let txFeeLamports = 15_000
  for (let t = 0; t < 4; t++) {
    const txInfo = await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 })
    if (txInfo?.meta?.fee !== undefined) {
      txFeeLamports = txInfo.meta.fee
      break
    }
    await sleep(350)
  }

  // Accrue 1% proceeds split ONLY on confirmed live net positive SOL!
  accruePendingProceedsSplit({
    source: PROCEEDS_SOURCE,
    grossLamports: BigInt(simDelta331),
    label: `${lane}:${label}`,
    dryRun: false,
    quiet: true,
  })

  log(
    `[LIVE CONFIRMED] ${label} bytes=${built.wireBytes} cu=${simUnits} fee=${txFeeLamports} lam ` +
      `net331=+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL deltaWallet=0 sig=${sig}`,
  )
  return {
    lane,
    label,
    wallet: wStr,
    wireBytes: built.wireBytes,
    unitsConsumed: simUnits,
    simDelta331Lamports: simDelta331,
    simDeltaWalletLamports: simDeltaWal,
    sig,
    txFeeLamports,
    status: 'CONFIRMED',
    timestampUtc: new Date().toISOString(),
  }
}

async function runEmptyAtasLane(
  conn: Connection,
  emptyAtas: EmptyAtaTarget[],
  feePayer: Keypair,
  vault: InMemoryVaultResolver,
  cfg: CliConfig,
): Promise<TxRecord[]> {
  // Group empty ATAs by wallet; pack up to 12 closes per tx (guaranteed <= 1,232 bytes!)
  const byWallet = new Map<string, EmptyAtaTarget[]>()
  for (const a of emptyAtas) {
    const list = byWallet.get(a.wallet) ?? []
    list.push(a)
    byWallet.set(a.wallet, list)
  }

  const records: TxRecord[] = []
  let txIdx = 0
  for (const [wallet, atas] of byWallet) {
    const walletKp = vault.resolve(wallet)
    if (!walletKp) {
      log(`[SKIP] Missing in-memory keypair for ${wallet.slice(0, 8)} (${atas.length} empty ATAs)`)
      continue
    }
    for (let i = 0; i < atas.length; i += 12) {
      const batch = atas.slice(i, i + 12)
      txIdx++
      const label = `empty-atas#${txIdx}:${wallet.slice(0, 8)}(n=${batch.length})`
      const cuLimit = Math.min(200_000, Math.max(25_000, batch.length * 8_000 + 10_000))
      const ixs: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit })]
      if (cfg.cuPriceMicroLamports > 0) {
        ixs.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.cuPriceMicroLamports }))
      }
      for (const a of batch) {
        ixs.push(ixCloseTokenAccount(new PublicKey(a.ata), feePayer.publicKey, walletKp.publicKey, a.tokenProgram))
      }

      const rec = await simulateAndMaybeSend(
        conn,
        'empty-atas',
        label,
        (recentBlockhash) => {
          const msg = new TransactionMessage({
            payerKey: feePayer.publicKey,
            recentBlockhash,
            instructions: ixs,
          }).compileToV0Message()
          const vtx = new VersionedTransaction(msg)
          vtx.sign([feePayer, walletKp])
          return { vtx, wireBytes: vtx.serialize().length }
        },
        feePayer,
        walletKp.publicKey,
        cfg,
      )
      records.push(rec)
      await sleep(cfg.isLive ? 250 : 120)
    }
  }
  return records
}

/**
 * Atomic 331n-relayed swap fallback for zero-transfer-fee tokens when direct walletKp swap
 * cannot run (e.g. source wallet's canonical WSOL ATA is hijacked by a third party like
 * WzMaL78s, or PumpSwap SellV2 requires 0.001346 SOL rent from userPublicKey for a
 * user_volume_accumulator PDA!).
 *
 * Strictly ONE atomic v0 tx:
 *   1. Verify mint has ZERO transferFeeConfig on-chain & 331n has NO pre-existing ATA for mint.
 *   2. CreateIdempotent(331n temp ATA) -> transferChecked(srcAta -> 331n temp ATA) -> close(srcAta -> 331n).
 *   3. Create ephemeral WSOL account (never touching 331n's canonical WSOL ATA!).
 *   4. Jupiter swap(userPublicKey = 331n, canonical331nWsolAta -> ephemWsol).
 *   5. Close(331n temp ATA -> 331n) + close(any temp intermediate ATAs -> 331n) + close(ephemWsol -> 331n).
 * Preserves deltaWallet === 0 strictly AND leaves zero leftover ATAs on 331n!
 */
async function try331nRelayedSwap(
  conn: Connection,
  t: SwapTokenTarget,
  walletKp: Keypair,
  feePayer: Keypair,
  quote: any,
  rentForTokenAcc: number,
  label: string,
  cfg: CliConfig,
): Promise<TxRecord | null> {
  const mintPk = new PublicKey(t.mint)
  const srcAtaPk = new PublicKey(t.ata)

  // Fail-closed: verify zero transferFeeConfig on-chain so relay transfer loses 0 atoms
  const mintInfo = await conn.getParsedAccountInfo(mintPk, 'confirmed')
  const mintParsed: any = (mintInfo.value?.data as any)?.parsed?.info
  const exts: any[] = mintParsed?.extensions ?? []
  if (exts.some((e: any) => e?.extension === 'transferFeeConfig')) {
    log(`  [${label}:331n-relay] Refused: mint has transferFeeConfig extension`)
    return null
  }

  // Fail-closed: only use temporary 331n ATA when it does NOT already exist (never touch pre-existing 331n balances!)
  const fpSrcAta = getAta(feePayer.publicKey, mintPk, t.tokenProgram)
  const existingFpSrc = await conn.getAccountInfo(fpSrcAta, 'confirmed')
  if (existingFpSrc) {
    log(`  [${label}:331n-relay] Refused: 331n already has an ATA for ${t.mint.slice(0, 8)}`)
    return null
  }

  const swapResp = await fetchJupJson('https://api.jup.ag/swap/v1/swap-instructions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      quoteResponse: quote,
      userPublicKey: feePayer.publicKey.toBase58(),
      wrapAndUnwrapSol: false,
      useSharedAccounts: false,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: 0,
    }),
  })
  if (!swapResp?.swapInstruction) {
    log(`  [${label}:331n-relay] swap-instructions failed: ${JSON.stringify(swapResp).slice(0, 140)}`)
    return null
  }

  const alts = await fetchAlts(conn, swapResp.addressLookupTableAddresses ?? [])
  const ephemWsol = Keypair.generate()
  const canonicalFpWsolAta = getAta(feePayer.publicKey, WSOL_MINT, TOKEN_PROGRAM)

  const rawSwapIx = decodeJupIx(swapResp.swapInstruction)
  const jupSwapIx = new TransactionInstruction({
    programId: rawSwapIx.programId,
    keys: rawSwapIx.keys.map((k) => ({
      pubkey: k.pubkey.equals(canonicalFpWsolAta) ? ephemWsol.publicKey : k.pubkey,
      isSigner: k.isSigner,
      isWritable: k.isWritable,
    })),
    data: rawSwapIx.data,
  })

  const extraSetupIxs: TransactionInstruction[] = []
  const extraCloseIxs: TransactionInstruction[] = []
  for (const raw of swapResp.setupInstructions ?? []) {
    const ix = decodeJupIx(raw)
    if (ix.programId.equals(ComputeBudgetProgram.programId)) continue
    if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) && ix.keys.length >= 6) {
      const ataPk = ix.keys[1].pubkey
      const setupMintPk = ix.keys[3].pubkey
      const tokProgPk = ix.keys[5].pubkey
      if (setupMintPk.equals(WSOL_MINT)) continue // replaced by ephemWsol!
      if (ataPk.equals(fpSrcAta)) continue // created by our ixCreateAtaIdempotent before transfer!
      const exists = await conn.getAccountInfo(ataPk, 'confirmed')
      if (!exists) {
        extraSetupIxs.push(ix)
        extraCloseIxs.push(ixCloseTokenAccount(ataPk, feePayer.publicKey, feePayer.publicKey, tokProgPk))
      }
      continue
    }
    extraSetupIxs.push(ix)
  }

  const buildRelayIxs = (): TransactionInstruction[] => {
    const ixs: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 })]
    if (cfg.cuPriceMicroLamports > 0) {
      ixs.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.cuPriceMicroLamports }))
    }
    ixs.push(ixCreateAtaIdempotent(feePayer.publicKey, fpSrcAta, feePayer.publicKey, mintPk, t.tokenProgram))
    ixs.push(
      ixTransferChecked(srcAtaPk, mintPk, fpSrcAta, walletKp.publicKey, BigInt(t.amount), t.decimals, t.tokenProgram),
    )
    if (t.closableAfterSwap) {
      ixs.push(ixCloseTokenAccount(srcAtaPk, feePayer.publicKey, walletKp.publicKey, t.tokenProgram))
    }
    ixs.push(
      SystemProgram.createAccount({
        fromPubkey: feePayer.publicKey,
        newAccountPubkey: ephemWsol.publicKey,
        lamports: rentForTokenAcc,
        space: 165,
        programId: TOKEN_PROGRAM,
      }),
    )
    ixs.push(ixInitializeAccount3(ephemWsol.publicKey, WSOL_MINT, feePayer.publicKey))
    for (const s of extraSetupIxs) ixs.push(s)
    ixs.push(jupSwapIx)
    ixs.push(ixCloseTokenAccount(fpSrcAta, feePayer.publicKey, feePayer.publicKey, t.tokenProgram))
    for (const c of extraCloseIxs) ixs.push(c)
    ixs.push(ixCloseTokenAccount(ephemWsol.publicKey, feePayer.publicKey, feePayer.publicKey, TOKEN_PROGRAM))
    return ixs
  }

  return simulateAndMaybeSend(
    conn,
    'swap-tokens',
    `${label}:331n-relay`,
    (recentBlockhash) => {
      const ixs = buildRelayIxs()
      const msg = new TransactionMessage({
        payerKey: feePayer.publicKey,
        recentBlockhash,
        instructions: ixs,
      }).compileToV0Message(alts)
      const vtx = new VersionedTransaction(msg)
      vtx.sign([feePayer, walletKp, ephemWsol])
      return { vtx, wireBytes: vtx.serialize().length }
    },
    feePayer,
    walletKp.publicKey,
    cfg,
  )
}

async function runSwapTokensLane(
  conn: Connection,
  swapTokens: SwapTokenTarget[],
  feePayer: Keypair,
  vault: InMemoryVaultResolver,
  cfg: CliConfig,
): Promise<TxRecord[]> {
  const records: TxRecord[] = []
  const rentForTokenAcc = await conn.getMinimumBalanceForRentExemption(165, 'confirmed')
  const fpUsdcAta = getAta(feePayer.publicKey, USDC_MINT, TOKEN_PROGRAM)
  const fpUsdcInfo = await conn.getAccountInfo(fpUsdcAta, 'confirmed')
  const hasFpUsdcAta = Boolean(fpUsdcInfo && fpUsdcInfo.owner.equals(TOKEN_PROGRAM))

  for (let i = 0; i < swapTokens.length; i++) {
    const t = swapTokens[i]
    const walletKp = vault.resolve(t.wallet)
    if (!walletKp) {
      log(`[SKIP] Missing in-memory keypair for ${t.wallet.slice(0, 8)} (${t.mint.slice(0, 8)})`)
      continue
    }
    const label = `swap#${i + 1}:${t.wallet.slice(0, 8)}:${t.mint.slice(0, 8)}`
    const srcAtaPk = new PublicKey(t.ata)
    const mintPk = new PublicKey(t.mint)
    const canonicalSrcAta = getAta(walletKp.publicKey, mintPk, t.tokenProgram)
    const canonicalWsolAta = getAta(walletKp.publicKey, WSOL_MINT, TOKEN_PROGRAM)

    // 1. Fetch fresh Jupiter quote (token -> WSOL); retry with compact maxAccounts if first route exceeds 1232 bytes
    const routeModes = ['', '&maxAccounts=28', '&onlyDirectRoutes=true']
    let settled: TxRecord | null = null

    for (let modeIdx = 0; modeIdx < routeModes.length; modeIdx++) {
      const extraQuery = routeModes[modeIdx]
      const quoteUrl =
        `https://api.jup.ag/swap/v1/quote?inputMint=${t.mint}&outputMint=${WSOL_MINT.toBase58()}` +
        `&amount=${t.amount}&slippageBps=${cfg.slippageBps}${extraQuery}`
      const quote = await fetchJupJson(quoteUrl)

      if (!quote?.outAmount || BigInt(quote.outAmount) <= 50_000n) {
        // Dust USDC rescue fallback: transferChecked dust USDC -> 331n's USDC ATA + close source ATA to reclaim 0.00203 SOL rent!
        if (modeIdx === 0 && t.mint === USDC_MINT.toBase58() && t.closableAfterSwap && hasFpUsdcAta) {
          const dustLabel = `${label}:dust-sweep`
          const dustIxs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 40_000 }),
            ...(cfg.cuPriceMicroLamports > 0
              ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.cuPriceMicroLamports })]
              : []),
            ixTransferChecked(srcAtaPk, USDC_MINT, fpUsdcAta, walletKp.publicKey, BigInt(t.amount), t.decimals, TOKEN_PROGRAM),
            ixCloseTokenAccount(srcAtaPk, feePayer.publicKey, walletKp.publicKey, TOKEN_PROGRAM),
          ]
          settled = await simulateAndMaybeSend(
            conn,
            'swap-tokens',
            dustLabel,
            (recentBlockhash) => {
              const msg = new TransactionMessage({
                payerKey: feePayer.publicKey,
                recentBlockhash,
                instructions: dustIxs,
              }).compileToV0Message()
              const vtx = new VersionedTransaction(msg)
              vtx.sign([feePayer, walletKp])
              return { vtx, wireBytes: vtx.serialize().length }
            },
            feePayer,
            walletKp.publicKey,
            cfg,
          )
          break
        }
        if (modeIdx === 0) {
          log(`[SKIP ${label}] No profitable Jupiter quote (out=${quote?.outAmount ?? quote?._httpErr ?? 'none'})`)
          settled = {
            lane: 'swap-tokens',
            label,
            wallet: t.wallet,
            wireBytes: 0,
            unitsConsumed: 0,
            simDelta331Lamports: 0,
            simDeltaWalletLamports: 0,
            sig: null,
            status: 'SKIPPED',
            error: `NO_PROFITABLE_QUOTE:${quote?.outAmount ?? quote?._httpErr ?? 'none'}`,
            timestampUtc: new Date().toISOString(),
          }
          break
        }
        continue
      }

      // 2. Fetch Jupiter swap instructions (standard Route, no destinationTokenAccount; we substitute canonicalWsolAta -> ephemWsol!)
      const swapResp = await fetchJupJson('https://api.jup.ag/swap/v1/swap-instructions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          quoteResponse: quote,
          userPublicKey: walletKp.publicKey.toBase58(),
          wrapAndUnwrapSol: false,
          useSharedAccounts: false,
          dynamicComputeUnitLimit: true,
          prioritizationFeeLamports: 0,
        }),
      })

      if (!swapResp?.swapInstruction) {
        log(
          `[INFO ${label}] Direct swap-instructions failed (${JSON.stringify(swapResp).slice(0, 120)}) — attempting atomic 331n relay...`,
        )
        const relayed = await try331nRelayedSwap(conn, t, walletKp, feePayer, quote, rentForTokenAcc, label, cfg)
        if (relayed && (relayed.status === 'SIM_OK' || relayed.status === 'CONFIRMED')) {
          settled = relayed
          break
        }
        if (relayed?.error?.startsWith('TX_TOO_LARGE:') && modeIdx + 1 < routeModes.length) {
          log(`  [${label}:331n-relay] ${relayed.error} — retrying with compact route (${routeModes[modeIdx + 1]})...`)
          await sleep(500)
          continue
        }
        settled = relayed ?? {
          lane: 'swap-tokens',
          label,
          wallet: t.wallet,
          wireBytes: 0,
          unitsConsumed: 0,
          simDelta331Lamports: 0,
          simDeltaWalletLamports: 0,
          sig: null,
          status: 'FAILED',
          error: 'SWAP_IX_BUILD_FAILED',
          timestampUtc: new Date().toISOString(),
        }
        break
      }

      const alts = await fetchAlts(conn, swapResp.addressLookupTableAddresses ?? [])
      const ephemWsol = Keypair.generate()

      // Substitute wallet's canonical WSOL ATA -> fresh ephemeral WSOL account (owned by walletKp; closed to 331n at end of tx!)
      // Also substitute canonical source ATA -> actual token account when sweeping non-ATA token accounts (e.g. 6NvKjD47's 2nd USDC account)
      const rawSwapIx = decodeJupIx(swapResp.swapInstruction)
      const jupSwapIx = new TransactionInstruction({
        programId: rawSwapIx.programId,
        keys: rawSwapIx.keys.map((k) => {
          let pk = k.pubkey
          if (pk.equals(canonicalWsolAta)) pk = ephemWsol.publicKey
          else if (!srcAtaPk.equals(canonicalSrcAta) && pk.equals(canonicalSrcAta)) pk = srcAtaPk
          return { pubkey: pk, isSigner: k.isSigner, isWritable: k.isWritable }
        }),
        data: rawSwapIx.data,
      })

      // Rewrite any required non-WSOL intermediate ATA setup instructions so 331n pays rent AND closes them in the exact same tx!
      const extraSetupIxs: TransactionInstruction[] = []
      const extraCloseIxs: TransactionInstruction[] = []
      let unsafeSetupFound = false
      for (const raw of swapResp.setupInstructions ?? []) {
        const ix = decodeJupIx(raw)
        if (ix.programId.equals(ComputeBudgetProgram.programId)) continue
        if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) && ix.keys.length >= 6) {
          const ataPk = ix.keys[1].pubkey
          const ownerPk = ix.keys[2].pubkey
          const setupMintPk = ix.keys[3].pubkey
          const tokProgPk = ix.keys[5].pubkey
          if (setupMintPk.equals(WSOL_MINT)) continue // replaced by ephemWsol!
          if (ataPk.equals(srcAtaPk) || ataPk.equals(canonicalSrcAta)) continue // already exists!
          if (!ownerPk.equals(walletKp.publicKey)) {
            unsafeSetupFound = true
            break
          }
          const exists = await conn.getAccountInfo(ataPk, 'confirmed')
          if (!exists) {
            const rewrittenKeys = ix.keys.map((k, idx) =>
              idx === 0 ? { pubkey: feePayer.publicKey, isSigner: true, isWritable: true } : k,
            )
            extraSetupIxs.push(
              new TransactionInstruction({ programId: ix.programId, keys: rewrittenKeys, data: ix.data }),
            )
            extraCloseIxs.push(ixCloseTokenAccount(ataPk, feePayer.publicKey, walletKp.publicKey, tokProgPk))
          }
          continue
        }
        // Any other setup instruction that attempts to spend walletKp lamports is rejected fail-closed
        if (ix.keys[0]?.pubkey.equals(walletKp.publicKey) && ix.keys[0]?.isWritable) {
          unsafeSetupFound = true
          break
        }
        extraSetupIxs.push(ix)
      }

      if (unsafeSetupFound) {
        log(`[SKIP ${label}] Rejected unsafe setupInstruction on routeMode=${modeIdx}`)
        continue
      }

      const cuLimit = 400_000
      const buildIxs = (includeCloseSrc: boolean): TransactionInstruction[] => {
        const ixs: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit })]
        if (cfg.cuPriceMicroLamports > 0) {
          ixs.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.cuPriceMicroLamports }))
        }
        // Create & initialize ephemeral WSOL account funded by 331n, owned by walletKp (satisfies Jupiter Route authority!)
        ixs.push(
          SystemProgram.createAccount({
            fromPubkey: feePayer.publicKey,
            newAccountPubkey: ephemWsol.publicKey,
            lamports: rentForTokenAcc,
            space: 165,
            programId: TOKEN_PROGRAM,
          }),
        )
        ixs.push(ixInitializeAccount3(ephemWsol.publicKey, WSOL_MINT, walletKp.publicKey))
        for (const s of extraSetupIxs) ixs.push(s)
        ixs.push(jupSwapIx)
        // Close source token account -> 331n (reclaiming rent in the exact same atomic tx!)
        if (includeCloseSrc && t.closableAfterSwap) {
          ixs.push(ixCloseTokenAccount(srcAtaPk, feePayer.publicKey, walletKp.publicKey, t.tokenProgram))
        }
        // Close any temporary intermediate ATAs back to 331n
        for (const c of extraCloseIxs) ixs.push(c)
        // Unwrap & close ephemeral WSOL account straight into native SOL on 331n (deltaWallet === 0, 0 stranded rent!)
        ixs.push(ixCloseTokenAccount(ephemWsol.publicKey, feePayer.publicKey, walletKp.publicKey, TOKEN_PROGRAM))
        return ixs
      }

      const buildVtx = (includeCloseSrc: boolean) => (recentBlockhash: string) => {
        const ixs = buildIxs(includeCloseSrc)
        const msg = new TransactionMessage({
          payerKey: feePayer.publicKey,
          recentBlockhash,
          instructions: ixs,
        }).compileToV0Message(alts)
        const vtx = new VersionedTransaction(msg)
        vtx.sign([feePayer, walletKp, ephemWsol])
        return { vtx, wireBytes: vtx.serialize().length }
      }

      let rec = await simulateAndMaybeSend(
        conn,
        'swap-tokens',
        label,
        buildVtx(true),
        feePayer,
        walletKp.publicKey,
        cfg,
      )

      // If route exceeded 1232 wire bytes, retry with compact maxAccounts/direct route!
      if (rec.status === 'FAILED' && rec.error?.startsWith('TX_TOO_LARGE:') && modeIdx + 1 < routeModes.length) {
        log(`  [${label}] ${rec.error} — retrying with compact route (${routeModes[modeIdx + 1]})...`)
        await sleep(500)
        continue
      }

      // If direct swap failed (e.g. PumpSwap SellV2 requires 0.001346 SOL rent from 0-lamport user!), try atomic 331n relay!
      if (rec.status === 'FAILED') {
        log(`  [${label}] Direct sim failed (${rec.error}) — attempting atomic 331n relay...`)
        const relayed = await try331nRelayedSwap(conn, t, walletKp, feePayer, quote, rentForTokenAcc, label, cfg)
        if (relayed && (relayed.status === 'SIM_OK' || relayed.status === 'CONFIRMED')) {
          settled = relayed
          break
        }
        if (relayed?.error?.startsWith('TX_TOO_LARGE:') && modeIdx + 1 < routeModes.length) {
          log(`  [${label}:331n-relay] ${relayed.error} — retrying with compact route (${routeModes[modeIdx + 1]})...`)
          await sleep(500)
          continue
        }
        // Fallback: if T22 close-after-swap was the only issue, retry without closing srcAta
        if (t.closableAfterSwap && t.tokenProgram.equals(TOKEN_2022_PROGRAM)) {
          log(`  [${label}] Retrying Token-2022 swap without closing source ATA...`)
          rec = await simulateAndMaybeSend(
            conn,
            'swap-tokens',
            `${label}:no-close-src`,
            buildVtx(false),
            feePayer,
            walletKp.publicKey,
            cfg,
          )
        }
      }

      settled = rec
      break
    }

    if (settled) records.push(settled)
    await sleep(cfg.isLive ? 700 : 450)
  }

  return records
}

async function main() {
  const cfg = parseArgs(process.argv.slice(2))
  const conn = createConnection()
  const feePayer = loadManagerKeypair()
  const fpStr = feePayer.publicKey.toBase58()
  const vault = new InMemoryVaultResolver()

  log(
    `=== 39_zero_lamport_rescue | lane=${cfg.lane} | mode=${cfg.isLive ? 'LIVE_EXECUTE' : 'DRY_RUN'} (${cfg.dryRunReason}) ===`,
  )
  log(`feePayer/recipient=${fpStr} | cuPrice=${cfg.cuPriceMicroLamports} uLam/CU | slippage=${cfg.slippageBps}bp`)

  const pre331Lam = await conn.getBalance(feePayer.publicKey, 'confirmed')
  const cleanWallets = await filterCleanEoaWallets(conn, CLEAN_ZERO_LAMPORT_WALLETS)
  log(
    `OPSEC PASS: ${cleanWallets.length}/${CLEAN_ZERO_LAMPORT_WALLETS.length} clean SystemProgram EOAs verified | 331n=${round(pre331Lam / LAMPORTS_PER_SOL, 6)} SOL`,
  )

  const { emptyAtas, swapTokens } = await scanLiveTokenTargets(cleanWallets)
  const estEmptySol = round(emptyAtas.reduce((s, a) => s + a.lamports, 0) / LAMPORTS_PER_SOL, 6)
  log(
    `LIVE SCAN: emptyClosableAtas=${emptyAtas.length} (${estEmptySol} SOL rent) | liquidSwapTargets=${swapTokens.length}`,
  )

  const allRecords: TxRecord[] = []
  if (cfg.lane === 'all' || cfg.lane === 'empty-atas') {
    const r1 = await runEmptyAtasLane(conn, emptyAtas, feePayer, vault, cfg)
    allRecords.push(...r1)
  }
  if (cfg.lane === 'all' || cfg.lane === 'swap-tokens') {
    const r2 = await runSwapTokensLane(conn, swapTokens, feePayer, vault, cfg)
    allRecords.push(...r2)
  }

  const passed = allRecords.filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED')
  const failed = allRecords.filter((r) => r.status === 'FAILED')
  const skipped = allRecords.filter((r) => r.status === 'SKIPPED')
  const totalNetLam = passed.reduce((s, r) => s + r.simDelta331Lamports, 0)
  const emptyLaneLam = passed.filter((r) => r.lane === 'empty-atas').reduce((s, r) => s + r.simDelta331Lamports, 0)
  const swapLaneLam = passed.filter((r) => r.lane === 'swap-tokens').reduce((s, r) => s + r.simDelta331Lamports, 0)

  let flushSummary: any = null
  if (cfg.isLive && totalNetLam > 0) {
    // Flush combined proceeds split cleanly via lib_proceeds_split v2 (>= $1.10 Swig-safe!)
    flushSummary = await flushCombinedProceedsSplits({
      conn,
      manager: feePayer,
      floorSol: MIN_POST_331_SOL,
      dryRun: false,
      label: 'zero-lamport-rescue-wave1',
    })
  }

  const post331Lam = await conn.getBalance(feePayer.publicKey, 'confirmed')
  const report = {
    schemaVersion: '1.0.0',
    generatedAtUtc: new Date().toISOString(),
    lane: cfg.lane,
    isLive: cfg.isLive,
    recipient: fpStr,
    pre331Sol: round(pre331Lam / LAMPORTS_PER_SOL, 6),
    post331Sol: round(post331Lam / LAMPORTS_PER_SOL, 6),
    summary: {
      totalTxsAttempted: allRecords.length,
      passedOrConfirmed: passed.length,
      failed: failed.length,
      skipped: skipped.length,
      emptyAtasNetSol: round(emptyLaneLam / LAMPORTS_PER_SOL, 6),
      swapTokensNetSol: round(swapLaneLam / LAMPORTS_PER_SOL, 6),
      combinedNetSol: round(totalNetLam / LAMPORTS_PER_SOL, 6),
      allWalletDeltasZero: passed.every((r) => r.simDeltaWalletLamports === 0),
    },
    proceedsSplitFlush: flushSummary
      ? {
          flushed: flushSummary.flushed,
          sentLamports: flushSummary.sentLamports?.toString?.() ?? '0',
          sig: flushSummary.signature ?? null,
          reason: flushSummary.reason ?? null,
        }
      : null,
    records: allRecords,
  }

  // Strictly ZERO state mutation in DRY_RUN!
  if (cfg.isLive) {
    fs.mkdirSync(STATE_DIR, { recursive: true })
    const tmp = `${STATE_FILE}.tmp.${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(report, null, 2) + '\n', 'utf8')
    fs.renameSync(tmp, STATE_FILE)
  }

  log(
    `=== DONE (${cfg.isLive ? 'LIVE' : 'DRY-RUN'}) | pass=${passed.length} fail=${failed.length} skip=${skipped.length} | ` +
      `emptyAtas=+${report.summary.emptyAtasNetSol} SOL | swapTokens=+${report.summary.swapTokensNetSol} SOL | ` +
      `TOTAL=+${report.summary.combinedNetSol} SOL | allWalletDeltasZero=${report.summary.allWalletDeltasZero} ===`,
  )
  if (failed.length > 0) process.exit(1)
}

main().catch((e) => {
  console.error('FATAL:', e instanceof Error ? e.message : e)
  process.exit(1)
})
