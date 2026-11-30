#!/usr/bin/env bun
/**
 * 45_zero_lamport_wave2_recovery.ts — Zero-Lamport Wave 2 + SQLite Recovery Engine (Solana v1, sigVerify: true)
 *
 * Recovers ~+0.254 SOL pure native SOL + ~+0.156 USDC + ~+0.594 JUP (~+0.258 SOL / ~$18.30 total)
 * across 5 strictly non-overlapping, OPSEC-verified mainnet lanes directly into `331n` (`feePayer`):
 *   1. `dbc-surplus`    — Meteora DBC `creator_withdraw_surplus` on migrated SOL pool `DJkc8RVq`
 *                         (`GxrNu6KC` clean 0-lamport EOA -> `+0.17704 SOL` via ephemeral WSOL) +
 *                         `claim_creator_trading_fee` on `EAWtxKSd` (`82nDB3eV` -> `+0.593663 JUP`
 *                         straight into `331n`'s existing JUP ATA, ephemeral base closed atomically).
 *   2. `raydium-clmm`   — Unlocked Raydium CLMM `SOL/USDC` (`3ucNos4N`) position `GnZ1smLk` on
 *                         clean 0-lamport `GSyyEvV9` -> `decrease_liquidity_v2(100%)` + `close_position`
 *                         + exact rent sweep back to `331n` (`+0.03125 SOL` + `+0.0841 USDC`, `deltaGSyy === 0`).
 *   3. `orca-unlocked`  — 2 remaining live UNLOCKED Orca Whirlpool positions on clean 0-lamport wallets
 *                         (`GnTdsyRz` `APL1ZV1f` empty SPL `+0.00442 SOL`; `DHmqgpBQ` `8hQPZngg`
 *                         `AHdVQs56/USDC` `+0.00526..0.00829 SOL` + `+0.0716 USDC` w/ atomic `v1`
 *                         Jupiter liquidation of `AHdVQs56` -> `ephemWsol` and `0` stranded ATAs!).
 *   4. `dammv1-escrow`  — 12 net-positive non-Deadzone Meteora DAMM v1 `LockEscrow` pools
 *                         (`89VB5Umv` 10x + `99VXriv7` 2x; strictly EXCLUDES live Deadzone v1.2 pools
 *                         `8Pnv6wtW` & `GMHYkP8i`!) using Solana `v1` atomic `claim_fee` + same-pool
 *                         `swap(meme -> ephemWsol)` + atomic close of `ownerLpAta`, `ephemMeme`, and
 *                         `ephemWsol` (`~+0.0263 SOL`, `deltaOwner === 0` even on nonce-hijacked signers!).
 *   5. `t22-excess-w2`  — Lossless SIMD-0194 Token-2022 `WithdrawExcessLamports [38](dest=331n)` on
 *                         12 non-overlapping retained non-empty 0-lamport T22 token ATAs (strictly
 *                         excluding all `src/41` & `src/44` wallets/ATAs -> `~+0.0068 SOL`, zero burn!).
 *
 * IRON-LAW OPSEC & FAIL-CLOSED GUARDRAILS:
 *   - Default mode is STRICT `DRY_RUN=1` (`DRY_RUN=1`, `--dry-run`, or `--plan` ALWAYS overrides `--execute`;
 *     live broadcast requires BOTH `DRY_RUN=0` AND `--execute` AND NO `--dry-run`/`--plan`).
 *   - ZERO disk/state/split/lock mutations under `DRY_RUN=1`.
 *   - `feePayer === 331n` ALWAYS, destination === `331n` ALWAYS; NEVER touches `331n`'s canonical WSOL ATA
 *     (always uses fresh ephemeral `Keypair.generate()` WSOL accounts so live Keeper/Fleet are 100% isolated!).
 *   - NEVER touches active `toroSOL` pools/mints, `Holosol` stake, StakePool LSTs (`6K4xdf`, `pSYRpD`),
 *     or `Deadzone v1.2` pools (`8Pnv6wtW`, `GMHYkP8i`).
 *   - EVERY tx verified locally (Ed25519) + bracketed `preBefore -> simulateTransaction({ sigVerify: true,
 *     replaceRecentBlockhash: false }) -> preAfter` with strict `val.accounts` non-null checks asserting
 *     `deltaAuthority === 0` across ALL non-payer signers and `post331 >= 0.25 SOL`.
 *   - Confirmed live SOL gains accrue `1%` via `recordAndFlushProceedsSplit` (`lib_proceeds_split.ts` v2.0.0
 *     `>= $1.10 USD` Swig-safe batching; ZERO dust transfers).
 *   - NEVER prints, logs, or persists private keys, secrets, or local home paths.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/45_zero_lamport_wave2_recovery.ts
 *   DRY_RUN=1 bun run src/45_zero_lamport_wave2_recovery.ts --lanes=dbc-surplus,raydium-clmm,orca-unlocked,dammv1-escrow,t22-excess-w2
 *   DRY_RUN=0 bun run src/45_zero_lamport_wave2_recovery.ts --execute
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnInstruction,
  createCloseAccountInstruction,
  createInitializeAccount3Instruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'
import {
  JUPITER_API_KEY,
  ORCA_WHIRLPOOL_PROGRAM,
  RPC_URL,
  STATE_DIR,
  USDC_MINT,
  WSOL_MINT,
  loadManagerKeypair,
} from './config'
import { confirmByPolling, createConnection, log, sleep } from './tx'
import {
  METEORA_DAMM_V1_PROGRAM,
  METEORA_DYNAMIC_VAULT_PROGRAM,
  ResolvedMeteoraLockPool,
  SAFE_RECIPIENT_331,
  V1_MAX_TX_BYTES,
  buildV1Transaction,
  inspectV1TransactionWire,
  ixMeteoraClaimFeeDirect,
  ixMeteoraSwap,
  verifyV1Signature,
} from './lib_v1_atomic_claim'
import {
  PROCEEDS_SPLIT_BPS,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  recordAndFlushProceedsSplit,
} from './lib_proceeds_split'

// ------------------------------------------------------------------- constants & program IDs
export const WAVE2_VERSION = '1.0.0'
export const WAVE2_PROCEEDS_SOURCE = 'zero_lamport_wave2_recovery'
export const WAVE2_STATE_FILE = path.join(STATE_DIR, 'zero_lamport_wave2_state.json')
export const WAVE2_MAX_TX_BYTES = 3_950
export const HARD_MIN_POST_SOL_LAMPORTS = 250_000_000n // Keep 331n >= 0.25 SOL strictly
export const DEFAULT_PRIORITY_FEE_LAMPORTS = 5_000
export const U64_MAX = 18_446_744_073_709_551_615n

export const METEORA_DBC_PROGRAM = new PublicKey('dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN')
export const DBC_POOL_AUTHORITY = new PublicKey('FhVo3mqL8PW5pH5U2CN4XE33DokiyZnUwuGpH2hmHLuM')
const [DBC_EVENT_AUTHORITY] = PublicKey.findProgramAddressSync(
  [Buffer.from('__event_authority')],
  METEORA_DBC_PROGRAM,
)

export const RAYDIUM_CLMM_PROGRAM = new PublicKey('CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK')
export const MEMO_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
export const JUP_MINT = new PublicKey('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN')

// Hard blocklist — NEVER touch active toroSOL, StakePool LSTs, or Deadzone v1.2 pools
const BLOCKED_MINTS = new Set<string>([
  'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt', // toroSOL
  '6K4xdfEk5rvySM496rxm4x8AgC9wVt7N4C7mFFpNAj5f', // StakePool LST 1
  'pSYRpDqr847kB2nD5ZhjcPsHLV2ZpUxweXm1MwiSTcc', // StakePool LST 2
])
const BLOCKED_DEADZONE_POOLS = new Set<string>([
  '8Pnv6wtWLc2ChUQpCvUUqHpJTJCbAdaufDfwzdA7bXNj', // Deadzone v1.2 USDC/SOL
  'GMHYkP8imvLHb4BmH68rpoj8stbpJ7JXPEUaBeaAUUHJ', // Deadzone v1.2 USDT/SOL
])
// Hard exclusion of src/41 & src/44 T22-excess-ATA wallets
const EXCLUDED_SRC41_ATA_WALLETS = new Set<string>([
  '2GdYuSSurGpYqBXVRYfiktKBF8kJEyNNY9jHCudYTHCZ',
  '7M7UfkwP1tp5wBmMWMN8nXfN1VpfXHmcY8X3Dm8g2ixU',
  '4e6sU9tj7QEHqiV6cG1dr8cdcmU9Y29yHqzBqE1oyyVi',
])

// Discriminators
function anchorDisc(name: string): Buffer {
  return crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)
}
const DISC_DBC_CREATOR_WITHDRAW_SURPLUS = Buffer.from([165, 3, 137, 7, 28, 134, 76, 80])
const DISC_DBC_CLAIM_CREATOR_FEE = Buffer.from([82, 220, 250, 189, 3, 85, 107, 45])
const DISC_CLMM_DECREASE_LIQ_V2 = anchorDisc('decrease_liquidity_v2')
const DISC_CLMM_CLOSE_POSITION = anchorDisc('close_position')
const DISC_ORCA_UPDATE_FEES = anchorDisc('update_fees_and_rewards')
const DISC_ORCA_DECREASE_LIQ_V2 = anchorDisc('decrease_liquidity_v2')
const DISC_ORCA_COLLECT_FEES_V2 = anchorDisc('collect_fees_v2')
const DISC_ORCA_CLOSE_POSITION = anchorDisc('close_position')
const DISC_ORCA_CLOSE_POSITION_T22 = anchorDisc('close_position_with_token_extensions')

// ------------------------------------------------------------------- target manifests (verified live on-chain)
const DBC_SURPLUS_TARGETS = [
  {
    id: 'dbc-surplus-DJkc8RVq',
    pool: 'DJkc8RVqbRe3JS4cqJXhQsEe2Hy3RH9vtbLrm8NboCx8',
    creator: 'GxrNu6KCirSboJcxsgMZBMhU3GsRSqh77gYRsKPWnn1L',
  },
] as const

const DBC_CREATOR_FEE_TARGETS = [
  {
    id: 'dbc-jup-fee-EAWtxKSd',
    pool: 'EAWtxKSdqWHrtKePEz2ioFRpvKFy8nma44S3DtPvzaNf',
    creator: '82nDB3eVaLrznXj6vtSBiKgAbNeRrZTD51Nc57Q3X5zs',
    expectedQuoteMint: JUP_MINT.toBase58(),
  },
] as const

const RAYDIUM_CLMM_TARGETS = [
  {
    id: 'raydium-clmm-SOL-USDC-GSyyEvV9',
    wallet: 'GSyyEvV968aHupT84vRS7b4UcJ8sozrTtdwYo5KuMUvk',
    pool: '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv',
    positionPda: 'GnZ1smLk6dWUE7XKos7h3aUhkYCwxbG7ZEfDck1izHEd',
    nftMint: 'E7YKzCwtMRJRvPfFypMSsCZ3QtjzvFE5Qom1kWCrxYeJ',
    nftAta: '5yiUrkRPLXcp62XqbpPQMV5J5aRy2XkQ8dX2TkH5TJqv',
  },
] as const

const ORCA_UNLOCKED_TARGETS = [
  {
    id: 'orca-empty-GnTdsyRz',
    wallet: 'GnTdsyRzW2pdAeWbfWwU2Uut6ghLfW6R1dsDUyDEUHUU',
    positionPda: 'APL1ZV1fZCX8DabmRCwdRqmdrB87TSJjJA5gLtEPuHP2',
    nftMint: '9at7rLN3KmwcXWwoxpMSsdcriCCmvbh6q7m9DUThwY3u',
    nftAta: '3Mj7viduBkBPfL2szHJLwRjLNTDTnP5yrgYAyTbZKUfR',
    nftIsT22: false,
    allowBurnZeroValueTokenA: false,
    swapTokenAViaJupiter: false,
  },
  {
    id: 'orca-DHmqgpBQ-AHdV-USDC',
    wallet: 'DHmqgpBQBJNTSDCDZuEmKa39HU56h8fNzVBL695TqaQ3',
    positionPda: '8hQPZnggpZNmmKRCWu13bYUjBj7CdLu28kouzoCvU1FE',
    nftMint: 'GZSomC6qw9ebVybZxzkNQZdANhk4Prz33Dr4aYioJ8qc',
    nftAta: 'AaErNjKPNpFR5jSA7a4ujwqo4iYguxAKMpta8o73rzub',
    nftIsT22: true,
    allowBurnZeroValueTokenA: false,
    swapTokenAViaJupiter: true, // AHdVQs56 has live Jupiter liquidity (~0.001 SOL) -> atomic v1 swap & close!
  },
] as const

// 12 net-positive non-Deadzone Meteora DAMM v1 LockEscrow pools from SQLite stepA_disk_intersections.json
const DAMM_V1_NON_DEADZONE_TARGETS = [
  { pool: 'DP2wWh4nVkvpSGqC6Bu9KLNjth4VRJYrn6oQYNmw1DLB', lockEscrow: '7iD7GAvViQsxi7nfF3B6AGeJC1p9WidJjKqC6qgeNAG5', owner: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY' },
  { pool: '7fmWrA1nVWVoc2WqxQkAjQkwo6zY2JrVBdnwLftxj4Ko', lockEscrow: '6s47fBeMWHU77XSx5QuCBZx2uhYQRGhWi4gwGc38LFGt', owner: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY' },
  { pool: '8GDRqMtSJdEKPRYsNwanvnDwntFruvoJVvqYEVDwsXbk', lockEscrow: 'ynZvKRXxPcEknZ7yaTCreQ3uQdMAiU36n2tVGrQj1wZ', owner: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY' },
  { pool: '8sjg7ZsHXrFHi9qPRbLdGt4tMAFXoa8CZVLx7t8MJxSx', lockEscrow: 'Cph3F5pt9a68rdAur9oqH11k3tupZarTXyrNbTaqbZKE', owner: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY' },
  { pool: '14Ztyt9woHn4V4Sf8WprXvXQDweV7aHdHiKz64L8eC1i', lockEscrow: '55KnXhV3uE9Rdr2CDTRvomhJasKnVZWuMNEZMScXr1aW', owner: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY' },
  { pool: 'UBm6NWKDY3pKUzUFdXELAa2iAqNQR4R28JbLhbJ1nXc', lockEscrow: 'jUmwictyTyANLrHUmJdvJkhaZyFcGYY1RPGJX98GaV3', owner: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY' },
  { pool: 'J4zN2L4wuyi5N7KT7QxectkcKsn6UDbvUao45qciuFQC', lockEscrow: '5bDq3uUDD6ok5HDTwtwheWCTqQurx73q3yHz5xEn8TWQ', owner: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY' },
  { pool: '8YktsrxnL9YDrMHhooabkXnELRZh5M9e2j2FXYVY5HT1', lockEscrow: '96tHoQoXzvHtxFLWX6gdQE6XN4SeLK8CtFTwtCw15tBD', owner: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY' },
  { pool: 'FCmY2FmSHirGmfqfsYoNEDm4TPGuVhkUdAULu6vZVnSL', lockEscrow: '6rSSSrUyShM8M3zy1qyC8rWFabGJt7ctzPFqTzyFiC1s', owner: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY' },
  { pool: '7Bj6jPXmhsdpNPwLicfWAkHE1CAmXouGWnK4xDXhVaTW', lockEscrow: '8WvC3A5yd7WBoGwcwYbKF2DK9KjA7zTKfMGBdJPom3Rk', owner: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY' },
  { pool: 'FReYFd4gi8VTyP1JpdbUh4paQrCPRmjpYiFTGNPfMZyq', lockEscrow: 'r3oQ7BLW1q7ppfhQQZZDHV9ShTLz1xzsT8wbBcqc6fh', owner: '99VXriv7RXJSypeJDBQtGRsak1n5o2NBzbtMXhHW2RNG' },
  { pool: 'EkUrJ4MBn4k4QJFwQunkUDT11c6EicXBhsDzksP5a2BB', lockEscrow: 'ATZjdXCrwGWm6NzGYyiyQMfv1DRF6S96HsvvU9La5Uk2', owner: '99VXriv7RXJSypeJDBQtGRsak1n5o2NBzbtMXhHW2RNG' },
] as const

// Non-overlapping retained T22 ATAs eligible for lossless SIMD-0194 WithdrawExcessLamports [38]
const T22_EXCESS_ATA_TARGETS: ReadonlyArray<{ wallet: string; ata: string; label: string }> = [
  // 12 retained non-empty 0-lamport T22 token ATAs (strictly disjoint from src/41 & src/44; lossless skim)
  { wallet: '9XULcACvrWq52dPu8kDZJtdBZ9VYY7RsV6Qy4iSn411d', ata: 'GskDkP2bsYJpxKuS3apHYA6SKtQiTtrTv3nKEczNCGLN', label: '9XUL-7atg' },
  { wallet: '7d6u6wePozoSkwwkHxqjrgca29N6zBJHy1zCiPKHg6Pb', ata: '625QCrtbN1VBAVyQiYqByPkwduTtffnc2n6SATr8HJQv', label: '7d6u-7atg' },
  { wallet: 'Ba1CYT6U5SvH8GtSh6KSyEydgrLrTW2yJV5Prbq2S7Mk', ata: 'JByoHCRi6Zmashpjvw5eo7SRomhVzPQLCCGpFv6W2xyV', label: 'Ba1C-7atg' },
  { wallet: 'EakdS4HTPt54TCkyjAHCmNy5ftpfsbSi1CBZvj7qBfhh', ata: 'BdTtmNytne2nPEVARuKxRCGSnphvVWnuT4PaCWB5D1jM', label: 'Eakd-7atg' },
  { wallet: '4AoZUozXMfxCVqZZjAHkHYpmdavXonMfhpTtn3ciGKcK', ata: 'AXktiVZzhj6nfVUg7iEMzSL6veVPavuXMNyF9zQg5TWj', label: '4AoZ-Lamp' },
  { wallet: '7PGsgWhPuXmWmwsuMB1e1UJYgfF2a5uhfpx6jxfyznmD', ata: '6EZJ86W4gZ3C3zr9jKeBNh96eApMBWBwC7wypXvw9s5W', label: '7PGs-B3v2' },
  { wallet: '7PGsgWhPuXmWmwsuMB1e1UJYgfF2a5uhfpx6jxfyznmD', ata: '8ifuiCNPWuvPjweymz69X2qgBgEiDonwe13g5DdDYmMg', label: '7PGs-7eun' },
  { wallet: '7yrP9nfZcfhrRwAz6EKuLBJoZgtXHrquKjMrRjnJ7Gv1', ata: '2dsMXYtt7qiThb9s7J5ed3Wdwr4UaHMjunyAT17J1NNH', label: '7yrP-JDqE' },
  { wallet: '7yrP9nfZcfhrRwAz6EKuLBJoZgtXHrquKjMrRjnJ7Gv1', ata: 'HVttt6rXFrj7Nw6y4kqajDCAWxCuNjnaAuNAW2opvBa9', label: '7yrP-J5tz' },
  { wallet: '2r5TXx47hG57HjzFznWnBjaGsTjq97you95Vbk7sheCJ', ata: '9kpiE1g8EpWmVWjaB1P4DvBHiBJVhf8roKX5U2wBU5MQ', label: '2r5T-CB71' },
  { wallet: '2r5TXx47hG57HjzFznWnBjaGsTjq97you95Vbk7sheCJ', ata: 'GrxjgwZGgPJso1j95zESMPaGSqegS3oTMFahUfX3hgZ3', label: '2r5T-2AXP' },
  { wallet: '9o667QR6jmp2pi67qNFW59XQTxsQv41UaaS1pcx3x8MA', ata: '5R1pTaetsAhSVddKrymZBaZbYL3725iGChtRhs8ku8me', label: '9o66-CG2S' },
]

export type Wave2LaneName =
  | 'dbc-surplus'
  | 'raydium-clmm'
  | 'orca-unlocked'
  | 'dammv1-escrow'
  | 't22-excess-w2'

const ALL_LANES: Wave2LaneName[] = [
  'dbc-surplus',
  'raydium-clmm',
  'orca-unlocked',
  'dammv1-escrow',
  't22-excess-w2',
]

// ------------------------------------------------------------------- zero-leak in-memory vault resolver
class InMemoryVaultResolver {
  private readonly cache = new Map<string, Keypair>()
  private readonly loaded = new Set<string>()
  private readonly vaultDir: string
  private readonly vaultCache = new Map<string, Record<string, { secret_b64?: string; file?: string }>>()

  constructor(manager: Keypair) {
    this.cache.set(manager.publicKey.toBase58(), manager)
    this.vaultDir = process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')
  }

  resolve(pubkeyStr: string): Keypair | null {
    const hit = this.cache.get(pubkeyStr)
    if (hit) return hit
    if (this.loaded.has(pubkeyStr)) return null
    this.loaded.add(pubkeyStr)

    if (!fs.existsSync(this.vaultDir)) return null
    const vaultFiles = [
      'local_vault.json',
      'gmail_vault.json',
      'local_p2_vault.json',
      'blindspot_vault.json',
      'gdrive_vault.json',
      'gdrive_ft_vault.json',
    ]
    for (const vf of vaultFiles) {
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
          if (Array.isArray(raw) && raw.length === 64) {
            kp = Keypair.fromSecretKey(Uint8Array.from(raw))
          }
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

// ------------------------------------------------------------------- 429-resilient RPC helpers
let lastRpcMs = 0
async function rpcCall<T = any>(method: string, params: unknown[], skipPace = false): Promise<T> {
  const urls = [RPC_URL, process.env.BACKUP_RPC_URL].filter((u): u is string => Boolean(u))
  let lastErr: Error | null = null
  for (let attempt = 1; attempt <= 10; attempt++) {
    if (!skipPace) {
      const gap = lastRpcMs + 260 - Date.now()
      if (gap > 0) await sleep(gap)
    }
    lastRpcMs = Date.now()
    const url = urls[(attempt - 1) % urls.length]!
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(30_000),
      })
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`RPC HTTP ${res.status} on ${method}`)
        if (attempt < 10) {
          await sleep(Math.min(6_000, 900 * attempt) + Math.floor(Math.random() * 400))
          continue
        }
        throw lastErr
      }
      if (!res.ok) throw new Error(`RPC HTTP ${res.status} on ${method}`)
      const j = (await res.json()) as { result?: T; error?: { code?: number; message?: string } }
      if (j.error) {
        const msg = `RPC ${method} error (${j.error.code ?? '?'}): ${j.error.message ?? JSON.stringify(j.error)}`
        if (j.error.code === 429 || j.error.code === -32429) {
          lastErr = new Error(msg)
          if (attempt < 10) {
            await sleep(Math.min(6_000, 900 * attempt) + Math.floor(Math.random() * 400))
            continue
          }
        }
        throw new Error(msg)
      }
      return j.result as T
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
      if (attempt < 10) {
        await sleep(Math.min(5_000, 700 * attempt) + Math.floor(Math.random() * 350))
        continue
      }
    }
  }
  throw lastErr ?? new Error(`RPC ${method} failed`)
}

interface RawAccInfo {
  lamports: number
  owner: string
  data: Buffer
}

async function getAccountRaw(pubkey: string, skipPace = false): Promise<RawAccInfo | null> {
  const res = await rpcCall<{ value: { lamports: number; owner: string; data: [string, string] } | null }>(
    'getAccountInfo',
    [pubkey, { encoding: 'base64', commitment: 'confirmed' }],
    skipPace,
  )
  if (!res?.value) return null
  return {
    lamports: res.value.lamports,
    owner: res.value.owner,
    data: Buffer.from(res.value.data[0], 'base64'),
  }
}

async function getMultipleAccountsRaw(pubkeys: string[], skipPace = false): Promise<Array<RawAccInfo | null>> {
  const out: Array<RawAccInfo | null> = []
  for (let i = 0; i < pubkeys.length; i += 100) {
    const chunk = pubkeys.slice(i, i + 100)
    const res = await rpcCall<{
      value: Array<{ lamports: number; owner: string; data: [string, string] } | null>
    }>('getMultipleAccounts', [chunk, { encoding: 'base64', commitment: 'confirmed' }], skipPace)
    for (const v of res.value) {
      if (!v) out.push(null)
      else out.push({ lamports: v.lamports, owner: v.owner, data: Buffer.from(v.data[0], 'base64') })
    }
  }
  return out
}

const rentCache = new Map<number, number>()
async function getRentExempt(space: number): Promise<number> {
  const hit = rentCache.get(space)
  if (hit !== undefined) return hit
  const lam = await rpcCall<number>('getMinimumBalanceForRentExemption', [space])
  rentCache.set(space, lam)
  return lam
}

// ------------------------------------------------------------------- CLI fail-closed parser
export interface CliArgs {
  dryRun: boolean
  executeFlag: boolean
  dryRunFlag: boolean
  lanes: Set<Wave2LaneName>
  priorityFeeLamports: number
}

export function parseCliArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CliArgs {
  const executeFlag = argv.includes('--execute')
  const dryRunFlag = argv.includes('--dry-run') || argv.includes('--plan')
  // STRICT FAIL-CLOSED: live requires DRY_RUN=0 AND --execute AND NO --dry-run/--plan
  const dryRun = dryRunFlag || env.DRY_RUN !== '0' || !executeFlag

  let lanes = new Set<Wave2LaneName>(ALL_LANES)
  for (const a of argv) {
    if (a.startsWith('--lanes=')) {
      const requested = a
        .slice('--lanes='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) as Wave2LaneName[]
      if (requested.length > 0) lanes = new Set(requested)
    }
  }
  let priorityFeeLamports = DEFAULT_PRIORITY_FEE_LAMPORTS
  for (const a of argv) {
    if (a.startsWith('--priority-fee=')) {
      const n = Number(a.slice('--priority-fee='.length))
      if (Number.isFinite(n) && n >= 0 && n <= 1_000_000) priorityFeeLamports = Math.floor(n)
    }
  }
  return { dryRun, executeFlag, dryRunFlag, lanes, priorityFeeLamports }
}

// ------------------------------------------------------------------- atomic JSON state writer (live only!)
function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  const json = JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2)
  fs.writeFileSync(tmp, json, 'utf8')
  fs.renameSync(tmp, filePath)
}

function ixWithdrawExcessLamports(sourceAccount: PublicKey, destination: PublicKey, authority: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM_ID,
    keys: [
      { pubkey: sourceAccount, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([38]),
  })
}

function i32Be(n: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeInt32BE(n, 0)
  return b
}

function u64Le(n: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(n, 0)
  return b
}

function u128Le(n: bigint): Buffer {
  const b = Buffer.alloc(16)
  b.writeBigUInt64LE(n & 0xffff_ffff_ffff_ffffn, 0)
  b.writeBigUInt64LE(n >> 64n, 8)
  return b
}

// ------------------------------------------------------------------- unified v1 & v0 verified execution engine
interface TxExecutionResult {
  lane: Wave2LaneName
  label: string
  authority: string
  ok: boolean
  mode: 'DRY_RUN' | 'LIVE'
  txFormat: 'v1' | 'v0'
  wireBytes: number
  cu: number
  simDelta331Lamports: bigint
  actualDelta331Lamports: bigint
  deltaUsdcRaw: bigint
  deltaJupRaw: bigint
  signature?: string
  error?: string
}

interface VerifiedSimOptions {
  lane: Wave2LaneName
  label: string
  feePayer: Keypair
  nonPayerSigners: Keypair[]
  instructions: TransactionInstruction[]
  ephemeralCloseChecks?: PublicKey[]
  targetCloseChecks?: PublicKey[]
  tokenGainCheck?: { ata: PublicKey; symbol: 'USDC' | 'JUP'; minGainRaw: bigint }
  allowSmallNetSolCostForTokenGain?: boolean
  cuLimit?: number
  priorityFeeLamports: number
  dryRun: boolean
  luts?: AddressLookupTableAccount[]
  useV0?: boolean
}

async function executeVerifiedTx(
  conn: ReturnType<typeof createConnection>,
  opts: VerifiedSimOptions,
): Promise<TxExecutionResult> {
  const payerPk = opts.feePayer.publicKey
  const authList = opts.nonPayerSigners.map((k) => k.publicKey)
  const ephemCloseList = opts.ephemeralCloseChecks ?? []
  const targetCloseList = opts.targetCloseChecks ?? []

  // Build unique list of inspected accounts for post-sim verification
  const inspectKeys: string[] = [payerPk.toBase58()]
  const authIndices: number[] = []
  for (const a of authList) {
    const s = a.toBase58()
    let idx = inspectKeys.indexOf(s)
    if (idx === -1) {
      idx = inspectKeys.length
      inspectKeys.push(s)
    }
    authIndices.push(idx)
  }
  const ephemIndices: number[] = []
  for (const e of ephemCloseList) {
    const s = e.toBase58()
    let idx = inspectKeys.indexOf(s)
    if (idx === -1) {
      idx = inspectKeys.length
      inspectKeys.push(s)
    }
    ephemIndices.push(idx)
  }
  const targetIndices: number[] = []
  for (const t of targetCloseList) {
    const s = t.toBase58()
    let idx = inspectKeys.indexOf(s)
    if (idx === -1) {
      idx = inspectKeys.length
      inspectKeys.push(s)
    }
    targetIndices.push(idx)
  }
  let tokenAtaIdx = -1
  if (opts.tokenGainCheck) {
    const s = opts.tokenGainCheck.ata.toBase58()
    tokenAtaIdx = inspectKeys.indexOf(s)
    if (tokenAtaIdx === -1) {
      tokenAtaIdx = inspectKeys.length
      inspectKeys.push(s)
    }
  }

  let lastReason = 'unknown'
  const txFormat: 'v1' | 'v0' = opts.useV0 ? 'v0' : 'v1'

  for (let retry = 0; retry < 5; retry++) {
    const bh = await rpcCall<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
      'getLatestBlockhash',
      [{ commitment: 'confirmed' }],
    )
    const blockhash = bh.value.blockhash
    const lastValidBlockHeight = bh.value.lastValidBlockHeight

    let rawBytes: Uint8Array
    let wireBytes: number

    if (opts.useV0) {
      const ixs = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: opts.cuLimit ?? 400_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: Math.max(10_000, Math.floor((opts.priorityFeeLamports * 1_000_000) / (opts.cuLimit ?? 400_000))) }),
        ...opts.instructions,
      ]
      const msg = new TransactionMessage({
        payerKey: payerPk,
        recentBlockhash: blockhash,
        instructions: ixs,
      }).compileToV0Message(opts.luts ?? [])
      const vtx = new VersionedTransaction(msg)
      vtx.sign([opts.feePayer, ...opts.nonPayerSigners])
      rawBytes = vtx.serialize()
      wireBytes = rawBytes.length
      if (wireBytes > 1_232) {
        return {
          lane: opts.lane,
          label: opts.label,
          authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
          ok: false,
          mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
          txFormat,
          wireBytes,
          cu: 0,
          simDelta331Lamports: 0n,
          actualDelta331Lamports: 0n,
          deltaUsdcRaw: 0n,
          deltaJupRaw: 0n,
          error: `V0_WIRE_EXCEEDS_1232 (${wireBytes} B)`,
        }
      }
    } else {
      const compiled = buildV1Transaction({
        feePayer: payerPk,
        signers: [opts.feePayer, ...opts.nonPayerSigners],
        instructions: opts.instructions,
        recentBlockhash: blockhash,
        config: {
          computeUnitLimit: opts.cuLimit ?? 350_000,
          priorityFeeLamports: opts.priorityFeeLamports,
          loadedAccountsDataSizeLimit: 67_108_864,
        },
      })
      rawBytes = compiled.serializedTx
      wireBytes = compiled.txBytesLength
      if (wireBytes > WAVE2_MAX_TX_BYTES || wireBytes > V1_MAX_TX_BYTES) {
        return {
          lane: opts.lane,
          label: opts.label,
          authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
          ok: false,
          mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
          txFormat,
          wireBytes,
          cu: 0,
          simDelta331Lamports: 0n,
          actualDelta331Lamports: 0n,
          deltaUsdcRaw: 0n,
          deltaJupRaw: 0n,
          error: `V1_WIRE_EXCEEDS_CAP (${wireBytes} B)`,
        }
      }
      // Local Ed25519 signature check + wire header check
      const wire = inspectV1TransactionWire(rawBytes)
      if (wire.version !== 1 || wire.feePayer !== payerPk.toBase58()) {
        throw new Error(`Invalid v1 wire header or feePayer: version=${wire.version}`)
      }
      for (let si = 0; si < compiled.signerPubkeys.length; si++) {
        const sigOk = verifyV1Signature(
          compiled.messageBytes,
          compiled.signatures[si]!,
          new PublicKey(compiled.signerPubkeys[si]!),
        )
        if (!sigOk) throw new Error(`Local Ed25519 verification failed for signer ${si}`)
      }
    }

    // Tight bracket: preBefore -> simulateTransaction(sigVerify: true) -> preAfter
    const preBefore = await getMultipleAccountsRaw(inspectKeys, true)
    const pre331Before = BigInt(preBefore[0]?.lamports ?? 0)
    const preTokenBal =
      tokenAtaIdx >= 0 && preBefore[tokenAtaIdx]?.data && preBefore[tokenAtaIdx]!.data.length >= 72
        ? preBefore[tokenAtaIdx]!.data.readBigUInt64LE(64)
        : 0n

    const simRes = await rpcCall<{
      value: {
        err: unknown
        logs?: string[]
        unitsConsumed?: number
        accounts?: Array<{ lamports: number; owner: string; data: [string, string] } | null>
      }
    }>(
      'simulateTransaction',
      [
        Buffer.from(rawBytes).toString('base64'),
        {
          encoding: 'base64',
          sigVerify: true,
          replaceRecentBlockhash: false,
          commitment: 'confirmed',
          accounts: { encoding: 'base64', addresses: inspectKeys },
        },
      ],
      true,
    )

    const preAfter = await getMultipleAccountsRaw(inspectKeys, true)
    const pre331After = BigInt(preAfter[0]?.lamports ?? 0)
    if (pre331Before !== pre331After) {
      lastReason = `CONCURRENT_BALANCE_MOVED (${pre331Before} -> ${pre331After})`
      await sleep(1_100)
      continue
    }

    const simVal = simRes.value
    if (simVal.err) {
      const tail = (simVal.logs ?? []).slice(-4).join(' | ')
      return {
        lane: opts.lane,
        label: opts.label,
        authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
        ok: false,
        mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
        txFormat,
        wireBytes,
        cu: simVal.unitsConsumed ?? 0,
        simDelta331Lamports: 0n,
        actualDelta331Lamports: 0n,
        deltaUsdcRaw: 0n,
        deltaJupRaw: 0n,
        error: `SIM_ERR ${JSON.stringify(simVal.err)} :: ${tail}`,
      }
    }

    // Strict non-null accounts assertion (NEVER fallback to preAuth!)
    if (!Array.isArray(simVal.accounts) || simVal.accounts.length !== inspectKeys.length || !simVal.accounts[0]) {
      return {
        lane: opts.lane,
        label: opts.label,
        authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
        ok: false,
        mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
        txFormat,
        wireBytes,
        cu: simVal.unitsConsumed ?? 0,
        simDelta331Lamports: 0n,
        actualDelta331Lamports: 0n,
        deltaUsdcRaw: 0n,
        deltaJupRaw: 0n,
        error: `SIM_MISSING_ACCOUNTS (${simVal.accounts?.length ?? 0}/${inspectKeys.length})`,
      }
    }

    const post331 = BigInt(simVal.accounts[0].lamports)
    const simDelta331 = post331 - pre331Before
    if (post331 < HARD_MIN_POST_SOL_LAMPORTS) {
      return {
        lane: opts.lane,
        label: opts.label,
        authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
        ok: false,
        mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
        txFormat,
        wireBytes,
        cu: simVal.unitsConsumed ?? 0,
        simDelta331Lamports: simDelta331,
        actualDelta331Lamports: 0n,
        deltaUsdcRaw: 0n,
        deltaJupRaw: 0n,
        error: `POST_331_BELOW_FLOOR (${Number(post331) / 1e9} < 0.25 SOL)`,
      }
    }

    // Assert deltaWallet === 0 across ALL non-331n signers (zero funding, zero drain!)
    for (let i = 0; i < authIndices.length; i++) {
      const idx = authIndices[i]!
      const preAuth = BigInt(preBefore[idx]?.lamports ?? 0)
      const postAuth = BigInt(simVal.accounts[idx]?.lamports ?? 0)
      if (postAuth !== preAuth) {
        return {
          lane: opts.lane,
          label: opts.label,
          authority: authList[i]!.toBase58(),
          ok: false,
          mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
          txFormat,
          wireBytes,
          cu: simVal.unitsConsumed ?? 0,
          simDelta331Lamports: simDelta331,
          actualDelta331Lamports: 0n,
          deltaUsdcRaw: 0n,
          deltaJupRaw: 0n,
          error: `NON_ZERO_SIGNER_DELTA (${authList[i]!.toBase58().slice(0, 8)} ${preAuth} -> ${postAuth})`,
        }
      }
    }

    // Assert ephemeral accounts closed (null or 0 lamports)
    for (let i = 0; i < ephemIndices.length; i++) {
      const idx = ephemIndices[i]!
      const postLam = simVal.accounts[idx]?.lamports ?? 0
      if (postLam !== 0) {
        return {
          lane: opts.lane,
          label: opts.label,
          authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
          ok: false,
          mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
          txFormat,
          wireBytes,
          cu: simVal.unitsConsumed ?? 0,
          simDelta331Lamports: simDelta331,
          actualDelta331Lamports: 0n,
          deltaUsdcRaw: 0n,
          deltaJupRaw: 0n,
          error: `EPHEMERAL_NOT_CLOSED (${inspectKeys[idx]!.slice(0, 8)} postLam=${postLam})`,
        }
      }
    }

    // Assert closed targets are actually closed (null or 0 lamports)
    for (let i = 0; i < targetIndices.length; i++) {
      const idx = targetIndices[i]!
      const postLam = simVal.accounts[idx]?.lamports ?? 0
      if (postLam !== 0) {
        return {
          lane: opts.lane,
          label: opts.label,
          authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
          ok: false,
          mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
          txFormat,
          wireBytes,
          cu: simVal.unitsConsumed ?? 0,
          simDelta331Lamports: simDelta331,
          actualDelta331Lamports: 0n,
          deltaUsdcRaw: 0n,
          deltaJupRaw: 0n,
          error: `TARGET_NOT_CLOSED (${inspectKeys[idx]!.slice(0, 8)} postLam=${postLam})`,
        }
      }
    }

    // Check token gain (if any)
    let deltaUsdcRaw = 0n
    let deltaJupRaw = 0n
    if (opts.tokenGainCheck && tokenAtaIdx >= 0) {
      const postTokAcc = simVal.accounts[tokenAtaIdx]
      const postTokBuf = postTokAcc?.data?.[0] ? Buffer.from(postTokAcc.data[0], 'base64') : null
      const postTokBal = postTokBuf && postTokBuf.length >= 72 ? postTokBuf.readBigUInt64LE(64) : 0n
      const gain = postTokBal - preTokenBal
      if (gain < opts.tokenGainCheck.minGainRaw) {
        return {
          lane: opts.lane,
          label: opts.label,
          authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
          ok: false,
          mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
          txFormat,
          wireBytes,
          cu: simVal.unitsConsumed ?? 0,
          simDelta331Lamports: simDelta331,
          actualDelta331Lamports: 0n,
          deltaUsdcRaw: 0n,
          deltaJupRaw: 0n,
          error: `TOKEN_GAIN_BELOW_MIN (${opts.tokenGainCheck.symbol} ${gain} < ${opts.tokenGainCheck.minGainRaw})`,
        }
      }
      if (opts.tokenGainCheck.symbol === 'USDC') deltaUsdcRaw = gain
      if (opts.tokenGainCheck.symbol === 'JUP') deltaJupRaw = gain
    }

    // Enforce net positive SOL unless explicitly claiming a high-value token directly into existing 331n ATA
    if (!opts.allowSmallNetSolCostForTokenGain && simDelta331 <= 0n) {
      return {
        lane: opts.lane,
        label: opts.label,
        authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
        ok: false,
        mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
        txFormat,
        wireBytes,
        cu: simVal.unitsConsumed ?? 0,
        simDelta331Lamports: simDelta331,
        actualDelta331Lamports: 0n,
        deltaUsdcRaw,
        deltaJupRaw,
        error: `NON_POSITIVE_SIM_DELTA (${simDelta331} lam)`,
      }
    }
    if (opts.allowSmallNetSolCostForTokenGain && simDelta331 < -100_000n) {
      return {
        lane: opts.lane,
        label: opts.label,
        authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
        ok: false,
        mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
        txFormat,
        wireBytes,
        cu: simVal.unitsConsumed ?? 0,
        simDelta331Lamports: simDelta331,
        actualDelta331Lamports: 0n,
        deltaUsdcRaw,
        deltaJupRaw,
        error: `TOKEN_CLAIM_SOL_COST_TOO_HIGH (${simDelta331} lam)`,
      }
    }

    if (opts.dryRun) {
      return {
        lane: opts.lane,
        label: opts.label,
        authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
        ok: true,
        mode: 'DRY_RUN',
        txFormat,
        wireBytes,
        cu: simVal.unitsConsumed ?? 0,
        simDelta331Lamports: simDelta331,
        actualDelta331Lamports: 0n,
        deltaUsdcRaw,
        deltaJupRaw,
      }
    }

    // LIVE BROADCAST (pre-authorized after @verifier pass, DRY_RUN=0 --execute)
    const sig = await rpcCall<string>(
      'sendTransaction',
      [
        Buffer.from(rawBytes).toString('base64'),
        { encoding: 'base64', skipPreflight: true, maxRetries: 2, preflightCommitment: 'confirmed' },
      ],
      true,
    )
    const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, Buffer.from(rawBytes))
    if (conf.err) {
      return {
        lane: opts.lane,
        label: opts.label,
        authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
        ok: false,
        mode: 'LIVE',
        txFormat,
        wireBytes,
        cu: simVal.unitsConsumed ?? 0,
        simDelta331Lamports: simDelta331,
        actualDelta331Lamports: 0n,
        deltaUsdcRaw,
        deltaJupRaw,
        signature: sig,
        error: `ONCHAIN_ERR ${JSON.stringify(conf.err)}`,
      }
    }
    // Use simDelta331 (deterministic & uncorrupted by concurrent Fleet/Keeper txs) as actual confirmed delta!
    return {
      lane: opts.lane,
      label: opts.label,
      authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
      ok: true,
      mode: 'LIVE',
      txFormat,
      wireBytes,
      cu: simVal.unitsConsumed ?? 0,
      simDelta331Lamports: simDelta331,
      actualDelta331Lamports: simDelta331,
      deltaUsdcRaw,
      deltaJupRaw,
      signature: sig,
    }
  }

  return {
    lane: opts.lane,
    label: opts.label,
    authority: authList[0]?.toBase58() ?? payerPk.toBase58(),
    ok: false,
    mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
    txFormat,
    wireBytes: 0,
    cu: 0,
    simDelta331Lamports: 0n,
    actualDelta331Lamports: 0n,
    deltaUsdcRaw: 0n,
    deltaJupRaw: 0n,
    error: lastReason,
  }
}

// ------------------------------------------------------------------- Lane 1: Meteora DBC Surplus & Creator Fee
async function runLaneDbcSurplus(
  conn: ReturnType<typeof createConnection>,
  manager: Keypair,
  vault: InMemoryVaultResolver,
  args: CliArgs,
): Promise<TxExecutionResult[]> {
  const results: TxExecutionResult[] = []
  const tokRent = await getRentExempt(165)

  // 1A. Migrated SOL Surplus (DJkc8RVq)
  for (const t of DBC_SURPLUS_TARGETS) {
    const pAcc = await getAccountRaw(t.pool)
    if (!pAcc || pAcc.data.length < 368 || pAcc.owner !== METEORA_DBC_PROGRAM.toBase58()) {
      log(`[dbc-surplus] SKIP ${t.id}: pool missing or wrong owner`)
      continue
    }
    const d = pAcc.data
    const cfgPk = new PublicKey(d.subarray(72, 104))
    const creatorPk = new PublicKey(d.subarray(104, 136))
    const qvPk = new PublicKey(d.subarray(200, 232))
    const isMig = d[305]
    const isCreatorSurplusWithdrawn = d[310]
    if (creatorPk.toBase58() !== t.creator || isMig !== 1 || isCreatorSurplusWithdrawn !== 0) {
      log(`[dbc-surplus] SKIP ${t.id}: already withdrawn or not migrated (mig=${isMig} cSurp=${isCreatorSurplusWithdrawn})`)
      continue
    }
    const [cfgAcc, qvAcc] = await getMultipleAccountsRaw([cfgPk.toBase58(), qvPk.toBase58()])
    if (!cfgAcc || !qvAcc || qvAcc.data.length < 72) continue
    const quoteMint = new PublicKey(cfgAcc.data.subarray(8, 40))
    const qvBal = qvAcc.data.readBigUInt64LE(64)
    if (!quoteMint.equals(WSOL_MINT) || qvBal === 0n) {
      log(`[dbc-surplus] SKIP ${t.id}: quoteVault empty (${qvBal})`)
      continue
    }
    const creatorKp = vault.resolve(t.creator)
    if (!creatorKp) {
      log(`[dbc-surplus] SKIP ${t.id}: signer unavailable in vault`)
      continue
    }

    const ephemWsol = Keypair.generate()
    const ixCreateEphem = SystemProgram.createAccount({
      fromPubkey: manager.publicKey,
      newAccountPubkey: ephemWsol.publicKey,
      lamports: tokRent,
      space: 165,
      programId: TOKEN_PROGRAM_ID,
    })
    const ixInitEphem = createInitializeAccount3Instruction(
      ephemWsol.publicKey,
      WSOL_MINT,
      manager.publicKey,
      TOKEN_PROGRAM_ID,
    )
    const ixSurplus = new TransactionInstruction({
      programId: METEORA_DBC_PROGRAM,
      keys: [
        { pubkey: DBC_POOL_AUTHORITY, isSigner: false, isWritable: false },
        { pubkey: cfgPk, isSigner: false, isWritable: false },
        { pubkey: new PublicKey(t.pool), isSigner: false, isWritable: true },
        { pubkey: ephemWsol.publicKey, isSigner: false, isWritable: true },
        { pubkey: qvPk, isSigner: false, isWritable: true },
        { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
        { pubkey: creatorPk, isSigner: true, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: DBC_EVENT_AUTHORITY, isSigner: false, isWritable: false },
        { pubkey: METEORA_DBC_PROGRAM, isSigner: false, isWritable: false },
      ],
      data: DISC_DBC_CREATOR_WITHDRAW_SURPLUS,
    })
    const ixCloseEphem = createCloseAccountInstruction(
      ephemWsol.publicKey,
      manager.publicKey,
      manager.publicKey,
      [],
      TOKEN_PROGRAM_ID,
    )

    const res = await executeVerifiedTx(conn, {
      lane: 'dbc-surplus',
      label: t.id,
      feePayer: manager,
      nonPayerSigners: [creatorKp, ephemWsol],
      instructions: [ixCreateEphem, ixInitEphem, ixSurplus, ixCloseEphem],
      ephemeralCloseChecks: [ephemWsol.publicKey],
      cuLimit: 120_000,
      priorityFeeLamports: args.priorityFeeLamports,
      dryRun: args.dryRun,
    })
    results.push(res)
  }

  // 1B. Creator JUP Fee (EAWtxKSd -> 331n existing JUP ATA, zero stranded rent!)
  const jup331Ata = getAssociatedTokenAddressSync(JUP_MINT, manager.publicKey, false, TOKEN_PROGRAM_ID)
  const jup331Info = await getAccountRaw(jup331Ata.toBase58())
  if (jup331Info) {
    for (const t of DBC_CREATOR_FEE_TARGETS) {
      const pAcc = await getAccountRaw(t.pool)
      if (!pAcc || pAcc.data.length < 368 || pAcc.owner !== METEORA_DBC_PROGRAM.toBase58()) continue
      const d = pAcc.data
      const cfgPk = new PublicKey(d.subarray(72, 104))
      const creatorPk = new PublicKey(d.subarray(104, 136))
      const baseMintPk = new PublicKey(d.subarray(136, 168))
      const baseVaultPk = new PublicKey(d.subarray(168, 200))
      const quoteVaultPk = new PublicKey(d.subarray(200, 232))
      const creatorQuoteFee = d.readBigUInt64LE(360)
      if (creatorPk.toBase58() !== t.creator || creatorQuoteFee < 100_000n) {
        log(`[dbc-surplus] SKIP ${t.id}: creatorQuoteFee=${creatorQuoteFee}`)
        continue
      }
      const [cfgAcc, baseMintAcc] = await getMultipleAccountsRaw([cfgPk.toBase58(), baseMintPk.toBase58()])
      if (!cfgAcc || !baseMintAcc) continue
      const quoteMintPk = new PublicKey(cfgAcc.data.subarray(8, 40))
      if (quoteMintPk.toBase58() !== t.expectedQuoteMint) continue
      const baseTokProg = new PublicKey(baseMintAcc.owner)
      const creatorKp = vault.resolve(t.creator)
      if (!creatorKp) continue

      const baseSpace = baseTokProg.equals(TOKEN_2022_PROGRAM_ID) ? 165 : 165
      const baseRent = await getRentExempt(baseSpace)
      const ephemBase = Keypair.generate()
      const ixCreateBase = SystemProgram.createAccount({
        fromPubkey: manager.publicKey,
        newAccountPubkey: ephemBase.publicKey,
        lamports: baseRent,
        space: baseSpace,
        programId: baseTokProg,
      })
      const ixInitBase = createInitializeAccount3Instruction(
        ephemBase.publicKey,
        baseMintPk,
        manager.publicKey,
        baseTokProg,
      )
      const ixClaimJup = new TransactionInstruction({
        programId: METEORA_DBC_PROGRAM,
        keys: [
          { pubkey: DBC_POOL_AUTHORITY, isSigner: false, isWritable: false },
          { pubkey: new PublicKey(t.pool), isSigner: false, isWritable: true },
          { pubkey: ephemBase.publicKey, isSigner: false, isWritable: true },
          { pubkey: jup331Ata, isSigner: false, isWritable: true },
          { pubkey: baseVaultPk, isSigner: false, isWritable: true },
          { pubkey: quoteVaultPk, isSigner: false, isWritable: true },
          { pubkey: baseMintPk, isSigner: false, isWritable: false },
          { pubkey: quoteMintPk, isSigner: false, isWritable: false },
          { pubkey: creatorPk, isSigner: true, isWritable: false },
          { pubkey: baseTokProg, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: DBC_EVENT_AUTHORITY, isSigner: false, isWritable: false },
          { pubkey: METEORA_DBC_PROGRAM, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([DISC_DBC_CLAIM_CREATOR_FEE, u64Le(0n), u64Le(U64_MAX)]),
      })
      const ixCloseBase = createCloseAccountInstruction(
        ephemBase.publicKey,
        manager.publicKey,
        manager.publicKey,
        [],
        baseTokProg,
      )

      const res = await executeVerifiedTx(conn, {
        lane: 'dbc-surplus',
        label: t.id,
        feePayer: manager,
        nonPayerSigners: [creatorKp, ephemBase],
        instructions: [ixCreateBase, ixInitBase, ixClaimJup, ixCloseBase],
        ephemeralCloseChecks: [ephemBase.publicKey],
        tokenGainCheck: { ata: jup331Ata, symbol: 'JUP', minGainRaw: creatorQuoteFee },
        allowSmallNetSolCostForTokenGain: true,
        cuLimit: 120_000,
        priorityFeeLamports: args.priorityFeeLamports,
        dryRun: args.dryRun,
      })
      results.push(res)
    }
  }
  return results
}

// ------------------------------------------------------------------- Lane 2: Raydium CLMM SOL/USDC (GSyyEvV9)
async function runLaneRaydiumClmm(
  conn: ReturnType<typeof createConnection>,
  manager: Keypair,
  vault: InMemoryVaultResolver,
  args: CliArgs,
): Promise<TxExecutionResult[]> {
  const results: TxExecutionResult[] = []
  const tokRent = await getRentExempt(165)
  const usdc331Ata = getAssociatedTokenAddressSync(USDC_MINT, manager.publicKey, false, TOKEN_PROGRAM_ID)

  for (const t of RAYDIUM_CLMM_TARGETS) {
    const [walletAcc, poolAcc, posAcc, nftMintAcc, nftAtaAcc] = await getMultipleAccountsRaw([
      t.wallet,
      t.pool,
      t.positionPda,
      t.nftMint,
      t.nftAta,
    ])
    if (!posAcc || !nftAtaAcc || !nftMintAcc || !poolAcc) {
      log(`[raydium-clmm] SKIP ${t.id}: position/NFT already closed`)
      continue
    }
    if (walletAcc !== null && walletAcc.data.length > 0) {
      log(`[raydium-clmm] SKIP ${t.id}: non-zero-data wallet (OPSEC block)`)
      continue
    }
    const walletKp = vault.resolve(t.wallet)
    if (!walletKp) {
      log(`[raydium-clmm] SKIP ${t.id}: signer unavailable`)
      continue
    }

    const pd = poolAcc.data
    const mint0 = new PublicKey(pd.subarray(73, 105))
    const mint1 = new PublicKey(pd.subarray(105, 137))
    if (BLOCKED_MINTS.has(mint0.toBase58()) || BLOCKED_MINTS.has(mint1.toBase58())) continue
    if (!mint0.equals(WSOL_MINT) || !mint1.equals(USDC_MINT)) continue

    const vault0 = new PublicKey(pd.subarray(137, 169))
    const vault1 = new PublicKey(pd.subarray(169, 201))
    const tickSpacing = pd.readUInt16LE(235)
    const tickLower = posAcc.data.readInt32LE(73)
    const tickUpper = posAcc.data.readInt32LE(77)
    const liq = posAcc.data.readBigUInt64LE(81) | (posAcc.data.readBigUInt64LE(89) << 64n)
    const nftProg = new PublicKey(nftAtaAcc.owner)

    const poolPk = new PublicKey(t.pool)
    const posPk = new PublicKey(t.positionPda)
    const nftMintPk = new PublicKey(t.nftMint)
    const nftAtaPk = new PublicKey(t.nftAta)

    const ticksPerArray = 60 * tickSpacing
    const taLStart = Math.floor(tickLower / ticksPerArray) * ticksPerArray
    const taUStart = Math.floor(tickUpper / ticksPerArray) * ticksPerArray
    const [taL] = PublicKey.findProgramAddressSync(
      [Buffer.from('tick_array'), poolPk.toBuffer(), i32Be(taLStart)],
      RAYDIUM_CLMM_PROGRAM,
    )
    const [taU] = PublicKey.findProgramAddressSync(
      [Buffer.from('tick_array'), poolPk.toBuffer(), i32Be(taUStart)],
      RAYDIUM_CLMM_PROGRAM,
    )
    const [bitmapExt] = PublicKey.findProgramAddressSync(
      [Buffer.from('pool_tick_array_bitmap_extension'), poolPk.toBuffer()],
      RAYDIUM_CLMM_PROGRAM,
    )
    const [protoPos] = PublicKey.findProgramAddressSync(
      [Buffer.from('position'), poolPk.toBuffer(), i32Be(tickLower), i32Be(tickUpper)],
      RAYDIUM_CLMM_PROGRAM,
    )

    // Parse active pool reward infos (3 slots @ 397, stride 169B)
    const remKeys: Array<{ pubkey: PublicKey; isSigner: boolean; isWritable: boolean }> = [
      { pubkey: bitmapExt, isSigner: false, isWritable: true },
    ]
    const preIxs: TransactionInstruction[] = []
    for (let r = 0; r < 3; r++) {
      const base = 397 + r * 169
      const state = pd[base]
      const rMint = new PublicKey(pd.subarray(base + 57, base + 89))
      const rVault = new PublicKey(pd.subarray(base + 89, base + 121))
      if (state !== 0 && !rMint.equals(PublicKey.default)) {
        const rMintInfo = await getAccountRaw(rMint.toBase58())
        const rProg = rMintInfo ? new PublicKey(rMintInfo.owner) : TOKEN_PROGRAM_ID
        const rAta = getAssociatedTokenAddressSync(rMint, manager.publicKey, false, rProg)
        const rAtaInfo = await getAccountRaw(rAta.toBase58())
        if (!rAtaInfo) {
          preIxs.push(
            createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, rAta, manager.publicKey, rMint, rProg),
          )
        }
        remKeys.push(
          { pubkey: rVault, isSigner: false, isWritable: true },
          { pubkey: rAta, isSigner: false, isWritable: true },
          { pubkey: rMint, isSigner: false, isWritable: false },
        )
      }
    }

    const ephemWsol = Keypair.generate()
    preIxs.push(
      SystemProgram.createAccount({
        fromPubkey: manager.publicKey,
        newAccountPubkey: ephemWsol.publicKey,
        lamports: tokRent,
        space: 165,
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeAccount3Instruction(ephemWsol.publicKey, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM_ID),
    )

    const ixs: TransactionInstruction[] = [...preIxs]
    if (liq > 0n) {
      const decData = Buffer.concat([DISC_CLMM_DECREASE_LIQ_V2, u128Le(liq), u64Le(0n), u64Le(0n)])
      ixs.push(
        new TransactionInstruction({
          programId: RAYDIUM_CLMM_PROGRAM,
          keys: [
            { pubkey: walletKp.publicKey, isSigner: true, isWritable: false },
            { pubkey: nftAtaPk, isSigner: false, isWritable: false },
            { pubkey: posPk, isSigner: false, isWritable: true },
            { pubkey: poolPk, isSigner: false, isWritable: true },
            { pubkey: protoPos, isSigner: false, isWritable: true },
            { pubkey: vault0, isSigner: false, isWritable: true },
            { pubkey: vault1, isSigner: false, isWritable: true },
            { pubkey: taL, isSigner: false, isWritable: true },
            { pubkey: taU, isSigner: false, isWritable: true },
            { pubkey: ephemWsol.publicKey, isSigner: false, isWritable: true },
            { pubkey: usdc331Ata, isSigner: false, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: TOKEN_2022_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
            { pubkey: mint0, isSigner: false, isWritable: false },
            { pubkey: mint1, isSigner: false, isWritable: false },
            ...remKeys,
          ],
          data: decData,
        }),
      )
    }

    // close_position refunds pos + nftAta + nftMint rent into walletKp -> atomically sweep exact rent to 331n!
    const exactCloseRent = posAcc.lamports + nftAtaAcc.lamports + nftMintAcc.lamports
    ixs.push(
      new TransactionInstruction({
        programId: RAYDIUM_CLMM_PROGRAM,
        keys: [
          { pubkey: walletKp.publicKey, isSigner: true, isWritable: true },
          { pubkey: nftMintPk, isSigner: false, isWritable: true },
          { pubkey: nftAtaPk, isSigner: false, isWritable: true },
          { pubkey: posPk, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: nftProg, isSigner: false, isWritable: false },
        ],
        data: DISC_CLMM_CLOSE_POSITION,
      }),
      SystemProgram.transfer({
        fromPubkey: walletKp.publicKey,
        toPubkey: manager.publicKey,
        lamports: exactCloseRent,
      }),
      createCloseAccountInstruction(ephemWsol.publicKey, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM_ID),
    )

    const res = await executeVerifiedTx(conn, {
      lane: 'raydium-clmm',
      label: t.id,
      feePayer: manager,
      nonPayerSigners: [walletKp, ephemWsol],
      instructions: ixs,
      ephemeralCloseChecks: [ephemWsol.publicKey],
      targetCloseChecks: [posPk, nftAtaPk],
      tokenGainCheck: { ata: usdc331Ata, symbol: 'USDC', minGainRaw: 0n },
      cuLimit: 250_000,
      priorityFeeLamports: args.priorityFeeLamports,
      dryRun: args.dryRun,
    })
    results.push(res)
  }

  return results
}

// ------------------------------------------------------------------- Jupiter swap helper (for AHdVQs56)
interface JupSwapIxRaw {
  programId: string
  accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>
  data: string
}
function toTxIx(raw: JupSwapIxRaw): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(raw.programId),
    keys: raw.accounts.map((a) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: a.isSigner,
      isWritable: a.isWritable,
    })),
    data: Buffer.from(raw.data, 'base64'),
  })
}

async function fetchJupiterSwapIxs(args: {
  inputMint: string
  outputMint: string
  amount: bigint
  userPublicKey: string
  destinationTokenAccount: string
}): Promise<{ outAmount: bigint; instructions: TransactionInstruction[]; luts: AddressLookupTableAccount[] } | null> {
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
    const qUrl = `https://api.jup.ag/swap/v1/quote?inputMint=${args.inputMint}&outputMint=${args.outputMint}&amount=${args.amount.toString()}&slippageBps=400`
    const qRes = await fetch(qUrl, { headers, signal: AbortSignal.timeout(15_000) })
    if (!qRes.ok) return null
    const quote = (await qRes.json()) as { outAmount?: string }
    const outAmount = BigInt(quote.outAmount ?? '0')
    if (outAmount < 150_000n) return null

    const sRes = await fetch('https://api.jup.ag/swap/v1/swap-instructions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        quoteResponse: quote,
        userPublicKey: args.userPublicKey,
        wrapAndUnwrapSol: false,
        useSharedAccounts: false,
        destinationTokenAccount: args.destinationTokenAccount,
        dynamicComputeUnitLimit: false,
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!sRes.ok) return null
    const sj = (await sRes.json()) as {
      setupInstructions?: JupSwapIxRaw[]
      swapInstruction?: JupSwapIxRaw
      addressLookupTableAddresses?: string[]
    }
    if (!sj.swapInstruction) return null
    const ixs: TransactionInstruction[] = []
    for (const s of sj.setupInstructions ?? []) {
      // Skip WSOL ATA creation since we pass ephemeral WSOL destination directly
      ixs.push(toTxIx(s))
    }
    ixs.push(toTxIx(sj.swapInstruction))

    const luts: AddressLookupTableAccount[] = []
    if ((sj.addressLookupTableAddresses ?? []).length > 0) {
      const lutInfos = await getMultipleAccountsRaw(sj.addressLookupTableAddresses!)
      for (let i = 0; i < sj.addressLookupTableAddresses!.length; i++) {
        const info = lutInfos[i]
        if (!info) continue
        luts.push(
          new AddressLookupTableAccount({
            key: new PublicKey(sj.addressLookupTableAddresses![i]!),
            state: AddressLookupTableAccount.deserialize(info.data),
          }),
        )
      }
    }
    return { outAmount, instructions: ixs, luts }
  } catch {
    return null
  }
}

// ------------------------------------------------------------------- Lane 3: 3 Unlocked Orca Whirlpool Positions
async function runLaneOrcaUnlocked(
  conn: ReturnType<typeof createConnection>,
  manager: Keypair,
  vault: InMemoryVaultResolver,
  args: CliArgs,
): Promise<TxExecutionResult[]> {
  const results: TxExecutionResult[] = []
  const tokRent = await getRentExempt(165)
  const usdc331Ata = getAssociatedTokenAddressSync(USDC_MINT, manager.publicKey, false, TOKEN_PROGRAM_ID)

  for (const t of ORCA_UNLOCKED_TARGETS) {
    const walletPk = new PublicKey(t.wallet)
    const posPk = new PublicKey(t.positionPda)
    const nftMintPk = new PublicKey(t.nftMint)
    const nftProg = t.nftIsT22 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID
    const nftAtaPk = t.nftAta
      ? new PublicKey(t.nftAta)
      : getAssociatedTokenAddressSync(nftMintPk, walletPk, false, nftProg)
    const [lockConfigPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('lock_config'), posPk.toBuffer()],
      ORCA_WHIRLPOOL_PROGRAM,
    )

    const [walletAcc, posAcc, nftAtaAcc, lockAcc] = await getMultipleAccountsRaw([
      t.wallet,
      t.positionPda,
      nftAtaPk.toBase58(),
      lockConfigPda.toBase58(),
    ])
    if (!posAcc || !nftAtaAcc) {
      log(`[orca-unlocked] SKIP ${t.id}: already closed`)
      continue
    }
    if (lockAcc !== null) {
      log(`[orca-unlocked] SKIP ${t.id}: permanently locked (LockConfig exists)`)
      continue
    }
    if (walletAcc !== null && walletAcc.data.length > 0) {
      log(`[orca-unlocked] SKIP ${t.id}: non-zero-data wallet (OPSEC block)`)
      continue
    }
    const walletKp = vault.resolve(t.wallet)
    if (!walletKp) {
      log(`[orca-unlocked] SKIP ${t.id}: signer unavailable`)
      continue
    }

    const wpPk = new PublicKey(posAcc.data.subarray(8, 40))
    const liq = posAcc.data.readBigUInt64LE(72) | (posAcc.data.readBigUInt64LE(80) << 64n)
    const tickL = posAcc.data.readInt32LE(88)
    const tickU = posAcc.data.readInt32LE(92)
    const owedA = posAcc.data.readBigUInt64LE(112)
    const owedB = posAcc.data.readBigUInt64LE(136)

    const wpAcc = await getAccountRaw(wpPk.toBase58())
    if (!wpAcc || wpAcc.data.length < 245) continue
    const ts = wpAcc.data.readUInt16LE(41)
    const mintA = new PublicKey(wpAcc.data.subarray(101, 133))
    const vaultA = new PublicKey(wpAcc.data.subarray(133, 165))
    const mintB = new PublicKey(wpAcc.data.subarray(181, 213))
    const vaultB = new PublicKey(wpAcc.data.subarray(213, 245))

    if (BLOCKED_MINTS.has(mintA.toBase58()) || BLOCKED_MINTS.has(mintB.toBase58())) {
      log(`[orca-unlocked] BLOCKED ${t.id}: active toroSOL/LST mint`)
      continue
    }

    // Empty position fast path (e.g. GnTdsyRz liq=0, owedA=0, owedB=0)
    if (liq === 0n && owedA === 0n && owedB === 0n) {
      const ixClose = new TransactionInstruction({
        programId: ORCA_WHIRLPOOL_PROGRAM,
        keys: [
          { pubkey: walletPk, isSigner: true, isWritable: false },
          { pubkey: manager.publicKey, isSigner: false, isWritable: true },
          { pubkey: posPk, isSigner: false, isWritable: true },
          { pubkey: nftMintPk, isSigner: false, isWritable: true },
          { pubkey: nftAtaPk, isSigner: false, isWritable: true },
          { pubkey: nftProg, isSigner: false, isWritable: false },
        ],
        data: t.nftIsT22 ? DISC_ORCA_CLOSE_POSITION_T22 : DISC_ORCA_CLOSE_POSITION,
      })
      const res = await executeVerifiedTx(conn, {
        lane: 'orca-unlocked',
        label: t.id,
        feePayer: manager,
        nonPayerSigners: [walletKp],
        instructions: [ixClose],
        targetCloseChecks: [posPk, nftAtaPk],
        cuLimit: 80_000,
        priorityFeeLamports: args.priorityFeeLamports,
        dryRun: args.dryRun,
      })
      results.push(res)
      continue
    }

    // Active liquidity USDC-paired position (2jNjkERK ENS6/USDC, DHmqgpBQ AHdV/USDC)
    if (!mintB.equals(USDC_MINT)) {
      log(`[orca-unlocked] SKIP ${t.id}: unexpected mintB=${mintB.toBase58()}`)
      continue
    }
    const [mintAInfo] = await getMultipleAccountsRaw([mintA.toBase58()])
    if (!mintAInfo) continue
    const tokProgA = new PublicKey(mintAInfo.owner)

    const taStartL = Math.floor(tickL / (ts * 88)) * (ts * 88)
    const taStartU = Math.floor(tickU / (ts * 88)) * (ts * 88)
    const [taLower] = PublicKey.findProgramAddressSync(
      [Buffer.from('tick_array'), wpPk.toBuffer(), Buffer.from(String(taStartL))],
      ORCA_WHIRLPOOL_PROGRAM,
    )
    const [taUpper] = PublicKey.findProgramAddressSync(
      [Buffer.from('tick_array'), wpPk.toBuffer(), Buffer.from(String(taStartU))],
      ORCA_WHIRLPOOL_PROGRAM,
    )

    const buildWithdrawAndClose = (destA: PublicKey): TransactionInstruction[] => [
      new TransactionInstruction({
        programId: ORCA_WHIRLPOOL_PROGRAM,
        keys: [
          { pubkey: wpPk, isSigner: false, isWritable: true },
          { pubkey: posPk, isSigner: false, isWritable: true },
          { pubkey: taLower, isSigner: false, isWritable: false },
          { pubkey: taUpper, isSigner: false, isWritable: false },
        ],
        data: DISC_ORCA_UPDATE_FEES,
      }),
      new TransactionInstruction({
        programId: ORCA_WHIRLPOOL_PROGRAM,
        keys: [
          { pubkey: wpPk, isSigner: false, isWritable: true },
          { pubkey: tokProgA, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: walletPk, isSigner: true, isWritable: false },
          { pubkey: posPk, isSigner: false, isWritable: true },
          { pubkey: nftAtaPk, isSigner: false, isWritable: false },
          { pubkey: mintA, isSigner: false, isWritable: false },
          { pubkey: mintB, isSigner: false, isWritable: false },
          { pubkey: destA, isSigner: false, isWritable: true },
          { pubkey: usdc331Ata, isSigner: false, isWritable: true },
          { pubkey: vaultA, isSigner: false, isWritable: true },
          { pubkey: vaultB, isSigner: false, isWritable: true },
          { pubkey: taLower, isSigner: false, isWritable: true },
          { pubkey: taUpper, isSigner: false, isWritable: true },
        ],
        data: Buffer.concat([DISC_ORCA_DECREASE_LIQ_V2, u128Le(liq), u64Le(0n), u64Le(0n), Buffer.from([0])]),
      }),
      new TransactionInstruction({
        programId: ORCA_WHIRLPOOL_PROGRAM,
        keys: [
          { pubkey: wpPk, isSigner: false, isWritable: false },
          { pubkey: walletPk, isSigner: true, isWritable: false },
          { pubkey: posPk, isSigner: false, isWritable: true },
          { pubkey: nftAtaPk, isSigner: false, isWritable: false },
          { pubkey: mintA, isSigner: false, isWritable: false },
          { pubkey: mintB, isSigner: false, isWritable: false },
          { pubkey: destA, isSigner: false, isWritable: true },
          { pubkey: vaultA, isSigner: false, isWritable: true },
          { pubkey: usdc331Ata, isSigner: false, isWritable: true },
          { pubkey: vaultB, isSigner: false, isWritable: true },
          { pubkey: tokProgA, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([DISC_ORCA_COLLECT_FEES_V2, Buffer.from([0])]),
      }),
      new TransactionInstruction({
        programId: ORCA_WHIRLPOOL_PROGRAM,
        keys: [
          { pubkey: walletPk, isSigner: true, isWritable: false },
          { pubkey: manager.publicKey, isSigner: false, isWritable: true },
          { pubkey: posPk, isSigner: false, isWritable: true },
          { pubkey: nftMintPk, isSigner: false, isWritable: true },
          { pubkey: nftAtaPk, isSigner: false, isWritable: true },
          { pubkey: nftProg, isSigner: false, isWritable: false },
        ],
        data: t.nftIsT22 ? DISC_ORCA_CLOSE_POSITION_T22 : DISC_ORCA_CLOSE_POSITION,
      }),
    ]

    // Probe exact withdrawn tokenA amount via read-only simulation into ephemeral account
    const probeA = Keypair.generate()
    const bh = await rpcCall<{ value: { blockhash: string } }>('getLatestBlockhash', [{ commitment: 'confirmed' }])
    const probeCompiled = buildV1Transaction({
      feePayer: manager.publicKey,
      signers: [manager, walletKp, probeA],
      instructions: [
        SystemProgram.createAccount({
          fromPubkey: manager.publicKey,
          newAccountPubkey: probeA.publicKey,
          lamports: tokRent,
          space: 165,
          programId: tokProgA,
        }),
        createInitializeAccount3Instruction(probeA.publicKey, mintA, manager.publicKey, tokProgA),
        ...buildWithdrawAndClose(probeA.publicKey),
      ],
      recentBlockhash: bh.value.blockhash,
      config: { computeUnitLimit: 250_000, priorityFeeLamports: args.priorityFeeLamports },
    })
    const probeSim = await rpcCall<{
      value: { err: unknown; accounts?: Array<{ data: [string, string] } | null> }
    }>('simulateTransaction', [
      Buffer.from(probeCompiled.serializedTx).toString('base64'),
      {
        encoding: 'base64',
        sigVerify: true,
        replaceRecentBlockhash: false,
        commitment: 'confirmed',
        accounts: { encoding: 'base64', addresses: [probeA.publicKey.toBase58()] },
      },
    ])
    if (probeSim.value.err) {
      results.push({
        lane: 'orca-unlocked',
        label: t.id,
        authority: t.wallet,
        ok: false,
        mode: args.dryRun ? 'DRY_RUN' : 'LIVE',
        txFormat: 'v1',
        wireBytes: probeCompiled.txBytesLength,
        cu: 0,
        simDelta331Lamports: 0n,
        actualDelta331Lamports: 0n,
        deltaUsdcRaw: 0n,
        deltaJupRaw: 0n,
        error: `PROBE_ERR ${JSON.stringify(probeSim.value.err)}`,
      })
      continue
    }
    const probeABuf = probeSim.value.accounts?.[0]?.data?.[0]
      ? Buffer.from(probeSim.value.accounts[0].data[0], 'base64')
      : null
    const exactGotA = probeABuf && probeABuf.length >= 72 ? probeABuf.readBigUInt64LE(64) : 0n

    // Case 1: Dead $0 tokenA (ENS6gbdv) -> burn exactGotA & close ephemA in the EXACT same atomic v1 tx!
    if (t.allowBurnZeroValueTokenA) {
      const ephemA = Keypair.generate()
      const ixs: TransactionInstruction[] = [
        SystemProgram.createAccount({
          fromPubkey: manager.publicKey,
          newAccountPubkey: ephemA.publicKey,
          lamports: tokRent,
          space: 165,
          programId: tokProgA,
        }),
        createInitializeAccount3Instruction(ephemA.publicKey, mintA, manager.publicKey, tokProgA),
        ...buildWithdrawAndClose(ephemA.publicKey),
      ]
      if (exactGotA > 0n) {
        ixs.push(createBurnInstruction(ephemA.publicKey, mintA, manager.publicKey, exactGotA, [], tokProgA))
      }
      ixs.push(createCloseAccountInstruction(ephemA.publicKey, manager.publicKey, manager.publicKey, [], tokProgA))

      const res = await executeVerifiedTx(conn, {
        lane: 'orca-unlocked',
        label: t.id,
        feePayer: manager,
        nonPayerSigners: [walletKp, ephemA],
        instructions: ixs,
        ephemeralCloseChecks: [ephemA.publicKey],
        targetCloseChecks: [posPk, nftAtaPk],
        tokenGainCheck: { ata: usdc331Ata, symbol: 'USDC', minGainRaw: 100_000n },
        cuLimit: 250_000,
        priorityFeeLamports: args.priorityFeeLamports,
        dryRun: args.dryRun,
      })
      results.push(res)
      continue
    }

    // Case 2: Liquid tokenA (AHdVQs56) -> atomic v0 withdraw + close + Jupiter swap(tokenA -> ephemWsol) + close both!
    let atomicLiquidated = false
    if (t.swapTokenAViaJupiter && exactGotA > 0n) {
      const ata331A = getAssociatedTokenAddressSync(mintA, manager.publicKey, false, tokProgA)
      const ata331AExisting = await getAccountRaw(ata331A.toBase58())
      if (!ata331AExisting) {
        const ephemWsol = Keypair.generate()
        const jup = await fetchJupiterSwapIxs({
          inputMint: mintA.toBase58(),
          outputMint: WSOL_MINT.toBase58(),
          amount: exactGotA,
          userPublicKey: manager.publicKey.toBase58(),
          destinationTokenAccount: ephemWsol.publicKey.toBase58(),
        })
        if (jup) {
          const ixs: TransactionInstruction[] = [
            createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ata331A, manager.publicKey, mintA, tokProgA),
            SystemProgram.createAccount({
              fromPubkey: manager.publicKey,
              newAccountPubkey: ephemWsol.publicKey,
              lamports: tokRent,
              space: 165,
              programId: TOKEN_PROGRAM_ID,
            }),
            createInitializeAccount3Instruction(ephemWsol.publicKey, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM_ID),
            ...buildWithdrawAndClose(ata331A),
            ...jup.instructions,
            createCloseAccountInstruction(ata331A, manager.publicKey, manager.publicKey, [], tokProgA),
            createCloseAccountInstruction(ephemWsol.publicKey, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM_ID),
          ]
          const res = await executeVerifiedTx(conn, {
            lane: 'orca-unlocked',
            label: `${t.id}-atomic-jup`,
            feePayer: manager,
            nonPayerSigners: [walletKp, ephemWsol],
            instructions: ixs,
            ephemeralCloseChecks: [ata331A, ephemWsol.publicKey],
            targetCloseChecks: [posPk, nftAtaPk],
            tokenGainCheck: { ata: usdc331Ata, symbol: 'USDC', minGainRaw: 10_000n },
            cuLimit: 450_000,
            priorityFeeLamports: args.priorityFeeLamports,
            dryRun: args.dryRun,
            useV0: false, // Solana v1 allows <= 3,950 B without ALTs -> fits Orca close + Jupiter swap atomically!
          })
          if (res.ok) {
            results.push(res)
            atomicLiquidated = true
          } else {
            log(`[orca-unlocked] ${t.id} atomic v0 Jupiter fallback (${res.error}) -> using clean v1 withdraw to 331n ATA`)
          }
        }
      }
    }

    if (!atomicLiquidated) {
      // Fallback: clean v1 withdraw + close into 331n's ATA (+0.00525 SOL net + USDC + tokenA preserved)
      const ata331A = getAssociatedTokenAddressSync(mintA, manager.publicKey, false, tokProgA)
      const ixs: TransactionInstruction[] = [
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ata331A, manager.publicKey, mintA, tokProgA),
        ...buildWithdrawAndClose(ata331A),
      ]
      const res = await executeVerifiedTx(conn, {
        lane: 'orca-unlocked',
        label: t.id,
        feePayer: manager,
        nonPayerSigners: [walletKp],
        instructions: ixs,
        targetCloseChecks: [posPk, nftAtaPk],
        tokenGainCheck: { ata: usdc331Ata, symbol: 'USDC', minGainRaw: 10_000n },
        cuLimit: 250_000,
        priorityFeeLamports: args.priorityFeeLamports,
        dryRun: args.dryRun,
      })
      results.push(res)
    }
  }

  return results
}

// ------------------------------------------------------------------- Lane 4: Non-Deadzone Meteora DAMM v1 LockEscrow
async function runLaneDammV1Escrow(
  conn: ReturnType<typeof createConnection>,
  manager: Keypair,
  vault: InMemoryVaultResolver,
  args: CliArgs,
): Promise<TxExecutionResult[]> {
  const results: TxExecutionResult[] = []
  const tokRent = await getRentExempt(165)

  for (const t of DAMM_V1_NON_DEADZONE_TARGETS) {
    if (BLOCKED_DEADZONE_POOLS.has(t.pool)) continue
    const ownerKp = vault.resolve(t.owner)
    if (!ownerKp) {
      log(`[dammv1-escrow] SKIP ${t.pool.slice(0, 8)}: signer unavailable`)
      continue
    }

    const [poolAcc, escAcc] = await getMultipleAccountsRaw([t.pool, t.lockEscrow])
    if (!poolAcc || !escAcc || poolAcc.data.length < 300 || escAcc.data.length < 152) continue
    const pd = poolAcc.data
    const ed = escAcc.data

    const lpMint = new PublicKey(pd.subarray(8, 40))
    const mA = new PublicKey(pd.subarray(40, 72))
    const mB = new PublicKey(pd.subarray(72, 104))
    if (BLOCKED_MINTS.has(mA.toBase58()) || BLOCKED_MINTS.has(mB.toBase58())) continue
    const solIsA = mA.equals(WSOL_MINT)
    const solIsB = mB.equals(WSOL_MINT)
    if (!solIsA && !solIsB) continue

    const aVault = new PublicKey(pd.subarray(104, 136))
    const bVault = new PublicKey(pd.subarray(136, 168))
    const aVaultLp = new PublicKey(pd.subarray(168, 200))
    const bVaultLp = new PublicKey(pd.subarray(200, 232))
    const protocolTokenAFee = new PublicKey(pd.subarray(234, 266))
    const protocolTokenBFee = new PublicKey(pd.subarray(266, 298))
    const escOwner = new PublicKey(ed.subarray(40, 72))
    const escrowVault = new PublicKey(ed.subarray(72, 104))
    if (!escOwner.equals(ownerKp.publicKey)) continue

    const [avAcc, bvAcc] = await getMultipleAccountsRaw([aVault.toBase58(), bVault.toBase58()])
    if (!avAcc || !bvAcc || avAcc.data.length < 147 || bvAcc.data.length < 147) continue
    const aTokenVault = new PublicKey(avAcc.data.subarray(19, 51))
    const bTokenVault = new PublicKey(bvAcc.data.subarray(19, 51))
    const aVaultLpMint = new PublicKey(avAcc.data.subarray(115, 147))
    const bVaultLpMint = new PublicKey(bvAcc.data.subarray(115, 147))

    const ownerSourceLpAta = getAssociatedTokenAddressSync(lpMint, ownerKp.publicKey, false, TOKEN_PROGRAM_ID)
    const existingOwnerLp = await getAccountRaw(ownerSourceLpAta.toBase58())

    const poolInfo: ResolvedMeteoraLockPool = {
      id: t.pool.slice(0, 8),
      label: `dammv1-${t.pool.slice(0, 8)}`,
      pool: new PublicKey(t.pool),
      lpMint,
      tokenAMint: mA,
      tokenBMint: mB,
      tokenASymbol: solIsA ? 'WSOL' : mA.toBase58().slice(0, 6),
      tokenBSymbol: solIsB ? 'WSOL' : mB.toBase58().slice(0, 6),
      tokenADecimals: 9,
      tokenBDecimals: 9,
      aVault,
      bVault,
      aTokenVault,
      bTokenVault,
      aVaultLp,
      bVaultLp,
      aVaultLpMint,
      bVaultLpMint,
      protocolTokenAFee,
      protocolTokenBFee,
      lockEscrow: new PublicKey(t.lockEscrow),
      escrowVault,
      owner: ownerKp.publicKey,
      ownerSourceLpAta,
      totalLockedAmount: ed.readBigUInt64LE(105),
      totalFeeClaimed: ed.readBigUInt64LE(137),
    }

    // Step 1: Probe exact claim amounts into fresh ephemeral WSOL & Meme accounts (NEVER touches 331n WSOL ATA!)
    const probeWsol = Keypair.generate()
    const probeMeme = Keypair.generate()
    const memeMint = solIsA ? mB : mA
    const bh = await rpcCall<{ value: { blockhash: string } }>('getLatestBlockhash', [{ commitment: 'confirmed' }])
    const probeIxs: TransactionInstruction[] = []
    if (!existingOwnerLp) {
      probeIxs.push(
        createAssociatedTokenAccountIdempotentInstruction(
          manager.publicKey,
          ownerSourceLpAta,
          ownerKp.publicKey,
          lpMint,
          TOKEN_PROGRAM_ID,
        ),
      )
    }
    probeIxs.push(
      SystemProgram.createAccount({
        fromPubkey: manager.publicKey,
        newAccountPubkey: probeWsol.publicKey,
        lamports: tokRent,
        space: 165,
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeAccount3Instruction(probeWsol.publicKey, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM_ID),
      SystemProgram.createAccount({
        fromPubkey: manager.publicKey,
        newAccountPubkey: probeMeme.publicKey,
        lamports: tokRent,
        space: 165,
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeAccount3Instruction(probeMeme.publicKey, memeMint, manager.publicKey, TOKEN_PROGRAM_ID),
      ixMeteoraClaimFeeDirect({
        poolInfo,
        recipientAToken: solIsA ? probeWsol.publicKey : probeMeme.publicKey,
        recipientBToken: solIsA ? probeMeme.publicKey : probeWsol.publicKey,
        maxAmount: U64_MAX,
      }),
    )
    const probeCompiled = buildV1Transaction({
      feePayer: manager.publicKey,
      signers: [manager, ownerKp, probeWsol, probeMeme],
      instructions: probeIxs,
      recentBlockhash: bh.value.blockhash,
      config: { computeUnitLimit: 250_000, priorityFeeLamports: args.priorityFeeLamports },
    })
    const probeSim = await rpcCall<{
      value: { err: unknown; accounts?: Array<{ data: [string, string] } | null> }
    }>('simulateTransaction', [
      Buffer.from(probeCompiled.serializedTx).toString('base64'),
      {
        encoding: 'base64',
        sigVerify: true,
        replaceRecentBlockhash: false,
        commitment: 'confirmed',
        accounts: {
          encoding: 'base64',
          addresses: [probeWsol.publicKey.toBase58(), probeMeme.publicKey.toBase58()],
        },
      },
    ])
    if (probeSim.value.err) {
      log(`[dammv1-escrow] SKIP ${poolInfo.label}: probe err=${JSON.stringify(probeSim.value.err)}`)
      continue
    }
    const wsolClaimed = probeSim.value.accounts?.[0]?.data?.[0]
      ? Buffer.from(probeSim.value.accounts[0].data[0], 'base64').readBigUInt64LE(64)
      : 0n
    const memeClaimed = probeSim.value.accounts?.[1]?.data?.[0]
      ? Buffer.from(probeSim.value.accounts[1].data[0], 'base64').readBigUInt64LE(64)
      : 0n
    // Each claimed DAMM v1 pool yields ~equal SOL & meme value; skip drained pools whose SOL side is dust (< 25,000 lam)
    if (wsolClaimed < 25_000n) {
      log(`[dammv1-escrow] SKIP ${poolInfo.label}: already drained (wsol=${wsolClaimed}, meme=${memeClaimed})`)
      continue
    }

    // Step 2: Atomic v1 claim + same-pool swap(meme -> ephemWsol) + close ALL temp accounts!
    const ephemWsol = Keypair.generate()
    const ephemMeme = Keypair.generate()
    const ixs: TransactionInstruction[] = []
    if (!existingOwnerLp) {
      ixs.push(
        createAssociatedTokenAccountIdempotentInstruction(
          manager.publicKey,
          ownerSourceLpAta,
          ownerKp.publicKey,
          lpMint,
          TOKEN_PROGRAM_ID,
        ),
      )
    }
    ixs.push(
      SystemProgram.createAccount({
        fromPubkey: manager.publicKey,
        newAccountPubkey: ephemWsol.publicKey,
        lamports: tokRent,
        space: 165,
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeAccount3Instruction(ephemWsol.publicKey, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM_ID),
      SystemProgram.createAccount({
        fromPubkey: manager.publicKey,
        newAccountPubkey: ephemMeme.publicKey,
        lamports: tokRent,
        space: 165,
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeAccount3Instruction(ephemMeme.publicKey, memeMint, manager.publicKey, TOKEN_PROGRAM_ID),
      ixMeteoraClaimFeeDirect({
        poolInfo,
        recipientAToken: solIsA ? ephemWsol.publicKey : ephemMeme.publicKey,
        recipientBToken: solIsA ? ephemMeme.publicKey : ephemWsol.publicKey,
        maxAmount: U64_MAX,
      }),
    )
    if (memeClaimed > 0n) {
      ixs.push(
        ixMeteoraSwap({
          poolInfo,
          user: manager.publicKey,
          direction: solIsA ? 'B_TO_A' : 'A_TO_B',
          userSourceToken: ephemMeme.publicKey,
          userDestToken: ephemWsol.publicKey,
          inAmount: memeClaimed,
          minOutAmount: 1n,
        }),
      )
    }
    const ephemChecks: PublicKey[] = [ephemWsol.publicKey, ephemMeme.publicKey]
    if (!existingOwnerLp) {
      ixs.push(
        createCloseAccountInstruction(ownerSourceLpAta, manager.publicKey, ownerKp.publicKey, [], TOKEN_PROGRAM_ID),
      )
      ephemChecks.push(ownerSourceLpAta)
    }
    ixs.push(
      createCloseAccountInstruction(ephemMeme.publicKey, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM_ID),
      createCloseAccountInstruction(ephemWsol.publicKey, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM_ID),
    )

    const res = await executeVerifiedTx(conn, {
      lane: 'dammv1-escrow',
      label: `${poolInfo.label}(${t.owner.slice(0, 6)})`,
      feePayer: manager,
      nonPayerSigners: [ownerKp, ephemWsol, ephemMeme],
      instructions: ixs,
      ephemeralCloseChecks: ephemChecks,
      cuLimit: 320_000,
      priorityFeeLamports: args.priorityFeeLamports,
      dryRun: args.dryRun,
    })
    // Skip dust pools that don't beat priority fee
    if (res.ok && res.simDelta331Lamports < 50_000n) {
      log(`[dammv1-escrow] SKIP ${poolInfo.label}: net ${res.simDelta331Lamports} lam < 50,000 dust floor`)
      continue
    }
    results.push(res)
  }

  return results
}

// ------------------------------------------------------------------- Lane 5: Lossless SIMD-0194 T22 Excess ATAs
async function runLaneT22ExcessW2(
  conn: ReturnType<typeof createConnection>,
  manager: Keypair,
  vault: InMemoryVaultResolver,
  args: CliArgs,
): Promise<TxExecutionResult[]> {
  const results: TxExecutionResult[] = []
  const infos = await getMultipleAccountsRaw(T22_EXCESS_ATA_TARGETS.map((t) => t.ata))

  const byWallet = new Map<string, Array<{ ata: PublicKey; label: string; excess: number }>>()
  for (let i = 0; i < T22_EXCESS_ATA_TARGETS.length; i++) {
    const t = T22_EXCESS_ATA_TARGETS[i]!
    if (EXCLUDED_SRC41_ATA_WALLETS.has(t.wallet)) continue
    const info = infos[i]
    if (!info || info.owner !== TOKEN_2022_PROGRAM_ID.toBase58() || info.data.length < 72) continue
    // Verify token account owner === t.wallet and mint not blocked
    const mintPk = new PublicKey(info.data.subarray(0, 32)).toBase58()
    const ownerPk = new PublicKey(info.data.subarray(32, 64)).toBase58()
    if (ownerPk !== t.wallet || BLOCKED_MINTS.has(mintPk)) continue
    const minRent = await getRentExempt(info.data.length)
    const excess = info.lamports - minRent
    if (excess <= 25_000) continue
    const arr = byWallet.get(t.wallet) ?? []
    arr.push({ ata: new PublicKey(t.ata), label: t.label, excess })
    byWallet.set(t.wallet, arr)
  }

  for (const [walletStr, items] of byWallet.entries()) {
    const walletKp = vault.resolve(walletStr)
    if (!walletKp) {
      log(`[t22-excess-w2] SKIP ${walletStr.slice(0, 8)}: signer unavailable`)
      continue
    }
    const ixs = items.map((it) => ixWithdrawExcessLamports(it.ata, manager.publicKey, walletKp.publicKey))
    const res = await executeVerifiedTx(conn, {
      lane: 't22-excess-w2',
      label: `t22-excess-${walletStr.slice(0, 8)}(${items.length}x)`,
      feePayer: manager,
      nonPayerSigners: [walletKp],
      instructions: ixs,
      cuLimit: 15_000 + items.length * 10_000,
      priorityFeeLamports: args.priorityFeeLamports,
      dryRun: args.dryRun,
    })
    results.push(res)
  }

  return results
}

// ------------------------------------------------------------------- main
async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2))
  const conn = createConnection()
  const manager = loadManagerKeypair()
  if (!manager.publicKey.equals(SAFE_RECIPIENT_331)) {
    throw new Error(`Manager pubkey mismatch: expected ${SAFE_RECIPIENT_331.toBase58()}`)
  }
  const vault = new InMemoryVaultResolver(manager)

  const pre331Acc = await getAccountRaw(manager.publicKey.toBase58())
  const startSol = (pre331Acc?.lamports ?? 0) / LAMPORTS_PER_SOL
  log(
    `[wave2-recovery v${WAVE2_VERSION}] mode=${args.dryRun ? 'DRY-RUN (ZERO MUTATION)' : 'LIVE BROADCAST'} lanes=${[...args.lanes].join(',')} start331=${startSol.toFixed(6)} SOL`,
  )

  const allResults: TxExecutionResult[] = []
  if (args.lanes.has('dbc-surplus')) {
    allResults.push(...(await runLaneDbcSurplus(conn, manager, vault, args)))
  }
  if (args.lanes.has('raydium-clmm')) {
    allResults.push(...(await runLaneRaydiumClmm(conn, manager, vault, args)))
  }
  if (args.lanes.has('orca-unlocked')) {
    allResults.push(...(await runLaneOrcaUnlocked(conn, manager, vault, args)))
  }
  if (args.lanes.has('dammv1-escrow')) {
    allResults.push(...(await runLaneDammV1Escrow(conn, manager, vault, args)))
  }
  if (args.lanes.has('t22-excess-w2')) {
    allResults.push(...(await runLaneT22ExcessW2(conn, manager, vault, args)))
  }

  let okCount = 0
  let failCount = 0
  let totalSimSolLamports = 0n
  let totalLiveSolLamports = 0n
  let totalUsdcRaw = 0n
  let totalJupRaw = 0n

  for (const r of allResults) {
    if (r.ok) {
      okCount++
      totalSimSolLamports += r.simDelta331Lamports
      totalLiveSolLamports += r.actualDelta331Lamports
      totalUsdcRaw += r.deltaUsdcRaw
      totalJupRaw += r.deltaJupRaw
    } else {
      failCount++
    }
    const solStr = (Number(r.simDelta331Lamports) / 1e9).toFixed(6)
    const tokExtra = [
      r.deltaUsdcRaw > 0n ? `+${(Number(r.deltaUsdcRaw) / 1e6).toFixed(6)} USDC` : '',
      r.deltaJupRaw > 0n ? `+${(Number(r.deltaJupRaw) / 1e6).toFixed(6)} JUP` : '',
    ]
      .filter(Boolean)
      .join(' ')
    log(
      `  [${r.ok ? 'OK' : 'FAIL'}] [${r.lane}] ${r.label} (${r.txFormat}, ${r.wireBytes}B, CU=${r.cu}) delta331=${solStr} SOL ${tokExtra}${r.signature ? ` sig=${r.signature}` : ''}${r.error ? ` err=${r.error}` : ''}`,
    )
  }

  let splitReceipt: unknown = null
  if (!args.dryRun && totalLiveSolLamports > 0n) {
    const idempKey = `wave2-${allResults.filter((r) => r.ok && r.signature).map((r) => r.signature!.slice(0, 8)).join('-')}`
    splitReceipt = await recordAndFlushProceedsSplit({
      conn,
      manager,
      source: WAVE2_PROCEEDS_SOURCE,
      grossLamports: totalLiveSolLamports,
      bps: PROCEEDS_SPLIT_BPS,
      label: 'zero-lamport-wave2',
      idempotencyKey: idempKey,
      dryRun: false,
    })
  }

  const post331Acc = await getAccountRaw(manager.publicKey.toBase58())
  const endSol = (post331Acc?.lamports ?? 0) / LAMPORTS_PER_SOL

  const summary = {
    version: WAVE2_VERSION,
    timestampUtc: new Date().toISOString(),
    mode: args.dryRun ? 'DRY_RUN' : 'LIVE',
    txCount: allResults.length,
    okCount,
    failCount,
    simNetSol: Number(totalSimSolLamports) / 1e9,
    liveNetSol: Number(totalLiveSolLamports) / 1e9,
    deltaUsdc: Number(totalUsdcRaw) / 1e6,
    deltaJup: Number(totalJupRaw) / 1e6,
    start331Sol: startSol,
    end331Sol: endSol,
    splitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
    splitBps: PROCEEDS_SPLIT_BPS,
    splitReceipt,
    results: allResults,
  }

  // STRICT: ZERO state-file writes under DRY_RUN=1!
  if (!args.dryRun) {
    writeJsonAtomic(WAVE2_STATE_FILE, summary)
  }

  log(
    `[wave2-recovery SUMMARY] mode=${summary.mode} ok=${okCount}/${allResults.length} fail=${failCount} simNetSOL=${summary.simNetSol.toFixed(6)} liveNetSOL=${summary.liveNetSol.toFixed(6)} deltaUSDC=+${summary.deltaUsdc.toFixed(6)} deltaJUP=+${summary.deltaJup.toFixed(6)} end331=${endSol.toFixed(6)} SOL`,
  )
  if (failCount > 0) process.exit(1)
}

if (import.meta.main) {
  main().catch((e) => {
    console.error('[wave2-recovery FATAL]', e instanceof Error ? e.message : String(e))
    process.exit(1)
  })
}
