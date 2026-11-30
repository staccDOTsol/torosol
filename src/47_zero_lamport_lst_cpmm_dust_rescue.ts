#!/usr/bin/env bun
/**
 * 47_zero_lamport_lst_cpmm_dust_rescue.ts — 0-Lamport Hidden LST + Raydium CPMM + Worthless Dust Rescue (Wave 1C)
 *
 * Recovers ~+1.47+ SOL (~$105+ total value: ~+0.47 SOL instant liquid native SOL + ~+1.007 SOL
 * deactivating 331n-owned Stake account at 0.00% effective fee) from clean 0-lamport owned wallets
 * whose StakePool LSTs & Raydium CPMM LPs priced at $0.0000 on Jupiter:
 *
 *   - Lane 1 (`9srm-lst-cpmm`):
 *       7Sjza2QV + WzMaL78s (manager of SPoo1Ku8 StakePool `6eaFCH2y`, mint `9srmF1LG`, NAV ~1.657 SOL/LST):
 *       1A. Raydium CPMM `withdraw(100%)` on `8DbMm4E5` (`SOL/9srmF1LG`) into fresh ephemeral WSOL
 *           (closed -> 331n, +0.022 SOL) + `7Sjza2QV` 9srmF1LG ATA (+0.012 9srmF1LG) + close LP ATA.
 *       1B. `CreateIdempotent(331n 9srmF1LG ATA)` -> `SPoo1Ku8::SetManager(11)` (WzMaL78s updates closed
 *           `managerFeeAccount` -> `331n` ATA so 1% fee & 100% epoch rewards flow to 331n!) ->
 *           `UpdateValidatorListBalance(6)` + `UpdateStakePoolBalance(7)` + `CleanupRemovedValidatorEntries(8)`
 *           -> `WithdrawStake(10)` (>= 1.005 SOL active stake -> brand-new 331n-owned Stake account +
 *           `StakeProgram.deactivate` unlocking full NAV at epoch 1102 with ZERO slippage!)
 *           -> `WithdrawSol(16)` (all remaining `7Sjza2QV` 9srmF1LG -> ~+0.25+ SOL instant liquid SOL!)
 *           -> `CloseAccount(7Sjza2QV 9srmF1LG ATA -> 331n)`.
 *       1C. Live follow-up: `WithdrawSol(16)` redeeming 331n's recaptured 1% manager fee (~+0.012 SOL)
 *           while keeping 331n's 9srmF1LG ATA open as active `managerFeeAccount`.
 *   - Lane 2 (`4trH-sp12t`):
 *       6SK5rs1L (manager of SP12tWFx Token-2022 StakePool `FB9g8Qs6`, mint `4trHzxXe`, 100% liquid reserve):
 *       `SetManager(11)` (feeAccount -> 331n ATA) + `UpdateStakePoolBalance(7)` + `Cleanup(8)` +
 *       `WithdrawSol(16)` (100% of 6SK5rs1L's 0.033968 LST -> ~+0.034 SOL instant liquid) + close 6SK5rs1L ATA
 *       + live follow-up redeeming 331n's recaptured 6.9% manager fee (~+0.0021 SOL).
 *   - Lane 3 (`cpmm-3asw`):
 *       2r5TXx47 (`EoYpwnrD` `v62Jv9pw / 7CFCkhAR` Raydium CPMM LP, 100% of supply):
 *       Single atomic v0 tx: CPMM `withdraw(100%)` + close LP ATA + Jupiter swap `v62Jv9pw -> ephemWsol`
 *       + close `v62Jv9pw` temp ATA + burn worthless unquoted `7CFCkhAR` + close `ephemWsol -> 331n` (~+0.020 SOL).
 *   - Lane 4 (`dust-swap-and-burn`):
 *       22 clean 0-lamport wallets holding 58 verified non-overlapping fungible dust accounts
 *       (strictly excluding all LSTs, LP mints, Strata mints, NFTs, frozen/external-closeAuth/withheld ATAs,
 *       and all 12 `src/45` `T22_EXCESS_ATA_TARGETS`!):
 *       4A. Jupiter swap + close for tiny-value liquid tokens ($0.04-$0.18: `6mif4d2Y`, `GUxKzvR7`,
 *           `POPCAT`, `GLiB37nq`, `GOAT`, `9ceEjz32` -> ~+0.020 SOL).
 *       4B. Batched `BurnChecked + CloseAccount(dest=331n)` (`<= 6` pairs/tx) on strictly worthless
 *           (< $0.04) verified dust memecoins/spam accounts (~+0.103 SOL pure rent).
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. STRICTLY FAIL-CLOSED: Live broadcast requires ALL THREE:
 *        DRY_RUN=0  AND  --execute  AND  NO --dry-run / --plan
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes state, split, or lock files under DRY_RUN=1 / --plan.
 *   3. STRICT OPSEC & ZERO OVERLAP:
 *      - Hard-blocks 89VB5Umv, 331n, 12Nqk2jy, toroSOL, Holosol/owned LSTs, and src/45 T22_EXCESS ATAs.
 *      - In-memory vault resolution (`CLAIMS_VAULT_DIR`), zero secret/path logging.
 *      - `feePayer = recipient = 331n`, `sigVerify: true, replaceRecentBlockhash: false`, tight
 *        `preBefore === preAfter` bracket (hard-aborts on final attempt!), strict `val.accounts` non-null
 *        checks asserting `deltaWallet === 0` across ALL non-331n signers, `simDelta331 > 0`, `post331 >= 0.25 SOL`.
 *      - `confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawBytes)` + `conf.err === null` gate.
 *      - `lib_proceeds_split.ts` v2 (`accruePendingProceedsSplit` + `flushCombinedProceedsSplits` >= $1.10)
 *        using exact bracket-verified `BigInt(simDelta331)` ONLY on confirmed live SOL gains.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/47_zero_lamport_lst_cpmm_dust_rescue.ts --plan
 *   DRY_RUN=1 bun run src/47_zero_lamport_lst_cpmm_dust_rescue.ts --execute
 *   DRY_RUN=0 bun run src/47_zero_lamport_lst_cpmm_dust_rescue.ts --execute
 */

import crypto from 'node:crypto'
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
  StakeProgram,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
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
import { buildV1Transaction, verifyV1Signature } from './lib_v1_atomic_claim'
import { parseStakePoolData } from './sanctum'
import { confirmByPolling, createConnection, log, sleep } from './tx'

// ---------------------------------------------------------------- Constants
const MAX_WIRE_BYTES = 1232
const MIN_POST_331_SOL = 0.25
const STATE_FILE = path.join(STATE_DIR, 'zero_lamport_wave1c_state.json')
const PROCEEDS_SOURCE = 'zero_lamport_wave1c'

const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const CPMM_PROGRAM = new PublicKey('CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C')
const CPMM_AUTHORITY = new PublicKey('GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL')
const MEMO_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
const SPL_STAKE_POOL_PROGRAM = new PublicKey('SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy')
const SANCTUM_SP12T_PROGRAM = new PublicKey('SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY')
const CPMM_WITHDRAW_DISC = crypto.createHash('sha256').update('global:withdraw').digest().subarray(0, 8)

const BLOCKED_WALLETS = new Set<string>([
  '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY', // Leaked Hp2BK1-hijacked wallet
  '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth', // Active operator
  '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2', // Active Orca authority
])

// Strictly protected / special mints NEVER burned in Lane 4
const NEVER_BURN_MINTS = new Set<string>([
  'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt', // toroSOL
  '6K4xdfEk5rvySM496rxm4x8AgC9wVt7N4C7mFFpNAj5f', // Holosol LST
  'pSYRpDqr847kB2nD5ZhjcPsHLV2ZpUxweXm1MwiSTcc', // Owned StakePool LST
  'So11111111111111111111111111111111111111112', // WSOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA', // USDS
  '9srmF1LG3LmCjXE8bPzACQTQLCfKDMy9E5dxgJS8rLkF', // Lane 1 StakePool LST
  '83srmWghLejJ8Kg9tGrBbjgTr6tJ9VD9TrgThb8oBPNB', // Lane 1 CPMM LP
  '4trHzxXeLDhHKs4BUKQJBwyR1YU98uLn7TGJSCxcGCiE', // Lane 2 StakePool LST
  '3asWL64kdMZsRew2KmFL6gMiPVbYWMVggtphEATNbsvj', // Lane 3 CPMM LP
  'muSoLw3jb1Rz3vX2KT1QDZB7FwUCuTdhxzuvfRm5aWs', // muSOL LST
  'BnusRWsCkmWpErdqeQ3BZgy4ackEw31h5o1rb43SBFQ4', // BnusRWs
  '5jFxjWxd6d8U7CJWzAAktcfuzfCknou9oDJxSZfwwDo2', // Owned StakePool LST
  '6EXgXUUMsEL6VxvY5Tf2XY2FsESWJf7NVXipeRLspYWD', // Strata curve target (USDC reserve)
  '6vRxW2CrJTAiWxnDTB5Lmap3WkQJ3oZeEsyVnWw6GYSA', // Strata curve target
  '2AXPDvWUusTsQfngYY8k68pxHeveqzVQ1LwwAK26vQJy', // Tracked in src/42 & src/45
])

// Strictly excluded ATAs owned by src/45 `t22-excess-w2` (zero overlap!)
const SRC45_T22_EXCESS_ATAS = new Set<string>([
  'GskDkP2bsYJpxKuS3apHYA6SKtQiTtrTv3nKEczNCGLN',
  '625QCrtbN1VBAVyQiYqByPkwduTtffnc2n6SATr8HJQv',
  'JByoHCRi6Zmashpjvw5eo7SRomhVzPQLCCGpFv6W2xyV',
  'BdTtmNytne2nPEVARuKxRCGSnphvVWnuT4PaCWB5D1jM',
  'AXktiVZzhj6nfVUg7iEMzSL6veVPavuXMNyF9zQg5TWj',
  '6EZJ86W4gZ3C3zr9jKeBNh96eApMBWBwC7wypXvw9s5W',
  '8ifuiCNPWuvPjweymz69X2qgBgEiDonwe13g5DdDYmMg',
  '2dsMXYtt7qiThb9s7J5ed3Wdwr4UaHMjunyAT17J1NNH',
  'HVttt6rXFrj7Nw6y4kqajDCAWxCuNjnaAuNAW2opvBa9',
  '9kpiE1g8EpWmVWjaB1P4DvBHiBJVhf8roKX5U2wBU5MQ',
  'GrxjgwZGgPJso1j95zESMPaGSqegS3oTMFahUfX3hgZ3',
  '5R1pTaetsAhSVddKrymZBaZbYL3725iGChtRhs8ku8me',
])

// Tiny-value liquid fungible dust mints ($0.04-$0.18) -> attempt Jupiter swap first, burn+close only if unquoted!
const TINY_SWAP_DUST_MINTS = new Set<string>([
  '6mif4d2Y1AsHCniSw5Df6vt3SA3ZkDnmjWVpaPPTpump', // ~$0.18
  'GUxKzvR7QmvA5M5j2LufNynVMa6hxjWkERDM7Vnpvvii', // ~$0.12
  '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr', // POPCAT ~$0.09
  'GLiB37nqnPDghvVHFS9CJ21c5BDUQxSJS3BXBWduVoPm', // ~$0.07
  'CzLSujWBLFsSjncfkh59rUFqvafWcY5tzedWJSuypump', // GOAT ~$0.06
  '9ceEjz32cv8jBcqsppgjrryiE2tor7PCm7j9mYk8gzTk', // ~$0.055
])

// Verified clean 0-lamport wallets holding non-overlapping worthless dust ATAs (re-verified on-chain as clean EOAs!)
const ACTUAL_DUST_WALLETS: readonly string[] = [
  '2r5TXx47hG57HjzFznWnBjaGsTjq97you95Vbk7sheCJ',
  '37M6yzL9FKMsWr3X1xjtkxt85NcfHLv3JEmXtKvyLxBE',
  '3PLtUqV6RboJMiDuhq1uY9P46d9RMVr9cWQ1AeKyWXWf',
  '3vqYE9s5581CEcVeNw2cNMdWRF9nAtJokVAbSHU9z5ud',
  '4h5cyU7ens6PDragMVmQnCAt7CADv6Mz9mhndR45nvQU',
  '6NvKjD476zgAjNavzhpQ1jD2ZAE6hBfdGKDbn5FrjbWw',
  '6SK5rs1LrRYaYJDdfJJqCUfVhJq6rTGTdYFcjeCNQ9yj',
  '7yrP9nfZcfhrRwAz6EKuLBJoZgtXHrquKjMrRjnJ7Gv1',
  '8Pf3R9pqxiT69EzFURnAzXsQcuzGsvjDKajmCNMiDF35',
  '8kUWHrUy6fpz2mrhLztbJEKd2QQPAecX3xqkq7jQ7hN4',
  '94novZTLy9QtzryKjDwFCRjvSbuY6Be9G9Wn9h2RGDCB',
  '9XULcACvrWq52dPu8kDZJtdBZ9VYY7RsV6Qy4iSn411d',
  'EMu1FTLrSYWHL3rHWR6YuHMzMj7QTc3CFgzprbC6Xwt7',
  'EisX2zxX524tZtFnG9ZoXMNAcDsAsLsYVRm114Upzqn4',
  'Ej699FxCwYwSNMf9gPqN7sioKcxqJtPtBT26uKeb8vk5',
  'Gd3iBt12cYrLFpk1uRNCVqHaxw2K19FXQwbA5xGmwCHX',
  'GnTdsyRzW2pdAeWbfWwU2Uut6ghLfW6R1dsDUyDEUHUU',
  'HUXKTamNsy6Lx3M7HPbfqmRnf7Yb7zsZ2evSnjSMUK3L',
  'HkfZnmBEUrWprXUqpk3BHtVAYGuXiVc53btB1FQ254Ei',
  'HukdyEuEU8LF99nbJPmboZzGoZSQBEiE5CLiZZkxERZ9',
  'TfTfE7vvozYBRkUPFCKVSGkKXep6fijkMB4nAfF5nCH',
  'WzMaL78srutrF6CsxEkWuhMaDF5HZA6jNRaEPengqpb',
  'myYdwEWfMCNn3eqAsUpQ8tpxWAHjpZumWcud4FUPbmk',
]

const VAULT_FILENAMES = [
  'gmail_vault.json',
  'local_vault.json',
  'local_p2_vault.json',
  'blindspot_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
] as const

type LaneName = '9srm-lst-cpmm' | '4trH-sp12t' | 'cpmm-3asw' | 'dust-swap-and-burn'
const ALL_LANES: readonly LaneName[] = ['9srm-lst-cpmm', '4trH-sp12t', 'cpmm-3asw', 'dust-swap-and-burn']

interface CliConfig {
  lanes: Set<LaneName>
  isLive: boolean
  isPlan: boolean
  dryRunReason: string
  cuPriceMicroLamports: number
  slippageBps: number
}

interface TxRecord {
  lane: LaneName
  label: string
  signers: string[]
  wireBytes: number
  unitsConsumed: number
  simDelta331Lamports: number
  maxNonPayerDeltaLamports: number
  destStakeAccount?: string | null
  destStakeLamports?: number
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

function u64le(v: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v, 0)
  return b
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}`
  const text = JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n'
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, filePath)
}

function parseArgs(argv: string[]): CliConfig {
  const getArg = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag)
    if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1]
    const eq = argv.find((a) => a.startsWith(`${flag}=`))
    return eq ? eq.slice(flag.length + 1) : undefined
  }

  const rawLanes = getArg('--lanes')
  const lanes = new Set<LaneName>()
  if (!rawLanes || rawLanes.trim().toLowerCase() === 'all') {
    for (const l of ALL_LANES) lanes.add(l)
  } else {
    for (const tok of rawLanes.split(',').map((s) => s.trim())) {
      if (!ALL_LANES.includes(tok as LaneName)) {
        throw new Error(`Invalid lane "${tok}". Expected: ${ALL_LANES.join(', ')}`)
      }
      lanes.add(tok as LaneName)
    }
  }

  const hasExecute = argv.includes('--execute')
  const hasDryRun = argv.includes('--dry-run')
  const isPlan = argv.includes('--plan')
  const envDryRun = process.env.DRY_RUN

  let isLive = false
  let dryRunReason = 'default fail-closed DRY_RUN'
  if (hasDryRun) {
    isLive = false
    dryRunReason = '--dry-run overrides execution'
  } else if (isPlan) {
    isLive = false
    dryRunReason = '--plan overrides execution'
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

  return { lanes, isLive, isPlan, dryRunReason, cuPriceMicroLamports, slippageBps }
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

function getAta(owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey = TOKEN_PROGRAM): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  )[0]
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
    data: Buffer.from([1]),
  })
}

function ixInitializeAccount3(account: PublicKey, mint: PublicKey, owner: PublicKey): TransactionInstruction {
  const data = Buffer.alloc(33)
  data[0] = 18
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

function ixBurnChecked(
  account: PublicKey,
  mint: PublicKey,
  authority: PublicKey,
  amount: bigint,
  decimals: number,
  tokenProgram: PublicKey,
): TransactionInstruction {
  const data = Buffer.alloc(10)
  data[0] = 15 // SPL Token / Token-2022 BurnChecked
  data.writeBigUInt64LE(amount, 1)
  data[9] = decimals
  return new TransactionInstruction({
    programId: tokenProgram,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data,
  })
}

function ixHarvestWithheldToMint(mint: PublicKey, sourceAccount: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: sourceAccount, isSigner: false, isWritable: true },
    ],
    data: Buffer.from([26, 4]), // TransferFeeExtension::HarvestWithheldTokensToMint (permissionless!)
  })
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
    data: Buffer.from([9]),
  })
}

function ixCpmmWithdraw(args: {
  owner: PublicKey
  poolState: PublicKey
  ownerLpToken: PublicKey
  token0Account: PublicKey
  token1Account: PublicKey
  token0Vault: PublicKey
  token1Vault: PublicKey
  vault0Mint: PublicKey
  vault1Mint: PublicKey
  lpMint: PublicKey
  lpAmount: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: CPMM_PROGRAM,
    keys: [
      { pubkey: args.owner, isSigner: true, isWritable: false },
      { pubkey: CPMM_AUTHORITY, isSigner: false, isWritable: false },
      { pubkey: args.poolState, isSigner: false, isWritable: true },
      { pubkey: args.ownerLpToken, isSigner: false, isWritable: true },
      { pubkey: args.token0Account, isSigner: false, isWritable: true },
      { pubkey: args.token1Account, isSigner: false, isWritable: true },
      { pubkey: args.token0Vault, isSigner: false, isWritable: true },
      { pubkey: args.token1Vault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: args.vault0Mint, isSigner: false, isWritable: false },
      { pubkey: args.vault1Mint, isSigner: false, isWritable: false },
      { pubkey: args.lpMint, isSigner: false, isWritable: true },
      { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([CPMM_WITHDRAW_DISC, u64le(args.lpAmount), u64le(0n), u64le(0n)]),
  })
}

function ixStakePoolSetManager(
  programId: PublicKey,
  stakePool: PublicKey,
  manager: PublicKey,
  newFeeAccount: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: stakePool, isSigner: false, isWritable: true },
      { pubkey: manager, isSigner: true, isWritable: false },
      { pubkey: manager, isSigner: true, isWritable: false },
      { pubkey: newFeeAccount, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([11]),
  })
}

function ixStakePoolUpdateValList(
  programId: PublicKey,
  stakePool: PublicKey,
  wdAuth: PublicKey,
  validatorList: PublicKey,
  reserveStake: PublicKey,
  valStake: PublicKey,
  transStake: PublicKey,
): TransactionInstruction {
  const data = Buffer.alloc(6)
  data.writeUInt8(6, 0)
  data.writeUInt32LE(0, 1)
  data.writeUInt8(0, 5)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: stakePool, isSigner: false, isWritable: false },
      { pubkey: wdAuth, isSigner: false, isWritable: false },
      { pubkey: validatorList, isSigner: false, isWritable: true },
      { pubkey: reserveStake, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      { pubkey: valStake, isSigner: false, isWritable: true },
      { pubkey: transStake, isSigner: false, isWritable: true },
    ],
    data,
  })
}

function ixStakePoolUpdateBalance(
  programId: PublicKey,
  stakePool: PublicKey,
  wdAuth: PublicKey,
  validatorList: PublicKey,
  reserveStake: PublicKey,
  managerFeeAccount: PublicKey,
  poolMint: PublicKey,
  tokenProgram: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: stakePool, isSigner: false, isWritable: true },
      { pubkey: wdAuth, isSigner: false, isWritable: false },
      { pubkey: validatorList, isSigner: false, isWritable: true },
      { pubkey: reserveStake, isSigner: false, isWritable: false },
      { pubkey: managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: poolMint, isSigner: false, isWritable: true },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([7]),
  })
}

function ixStakePoolCleanup(
  programId: PublicKey,
  stakePool: PublicKey,
  validatorList: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: stakePool, isSigner: false, isWritable: false },
      { pubkey: validatorList, isSigner: false, isWritable: true },
    ],
    data: Buffer.from([8]),
  })
}

function ixStakePoolWithdrawSol(
  programId: PublicKey,
  stakePool: PublicKey,
  wdAuth: PublicKey,
  burner: PublicKey,
  burnerAta: PublicKey,
  reserveStake: PublicKey,
  recipientSol: PublicKey,
  managerFeeAccount: PublicKey,
  poolMint: PublicKey,
  tokenProgram: PublicKey,
  poolTokens: bigint,
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: stakePool, isSigner: false, isWritable: true },
      { pubkey: wdAuth, isSigner: false, isWritable: false },
      { pubkey: burner, isSigner: true, isWritable: false },
      { pubkey: burnerAta, isSigner: false, isWritable: true },
      { pubkey: reserveStake, isSigner: false, isWritable: true },
      { pubkey: recipientSol, isSigner: false, isWritable: true },
      { pubkey: managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: poolMint, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([16]), u64le(poolTokens)]),
  })
}

function ixStakePoolWithdrawStake(
  programId: PublicKey,
  stakePool: PublicKey,
  validatorList: PublicKey,
  wdAuth: PublicKey,
  valStake: PublicKey,
  destStake: PublicKey,
  destStakeAuth: PublicKey,
  burner: PublicKey,
  burnerAta: PublicKey,
  managerFeeAccount: PublicKey,
  poolMint: PublicKey,
  tokenProgram: PublicKey,
  poolTokens: bigint,
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: stakePool, isSigner: false, isWritable: true },
      { pubkey: validatorList, isSigner: false, isWritable: true },
      { pubkey: wdAuth, isSigner: false, isWritable: false },
      { pubkey: valStake, isSigner: false, isWritable: true },
      { pubkey: destStake, isSigner: false, isWritable: true },
      { pubkey: destStakeAuth, isSigner: false, isWritable: false },
      { pubkey: burner, isSigner: true, isWritable: false },
      { pubkey: burnerAta, isSigner: false, isWritable: true },
      { pubkey: managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: poolMint, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([10]), u64le(poolTokens)]),
  })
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
      if (res.status === 500 && (txt.includes('instead of the user') || txt.includes('owned by'))) {
        return { _httpErr: 500, _body: txt.slice(0, 200) }
      }
      if (res.status === 429 || res.status >= 500) {
        await sleep(Math.min(6000, 1400 * (a + 1)) + Math.random() * 500)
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

async function assertCleanEoa(conn: Connection, pk: PublicKey): Promise<boolean> {
  if (BLOCKED_WALLETS.has(pk.toBase58())) return false
  if (!PublicKey.isOnCurve(pk.toBytes())) return false
  const inf = await conn.getAccountInfo(pk, 'confirmed')
  if (!inf) return true
  return inf.owner.equals(SystemProgram.programId) && inf.data.length === 0 && !inf.executable
}

/**
 * Strictly bracketed simulation (sigVerify: true, replaceRecentBlockhash: false,
 * preBefore === preAfter with hard abort on final attempt, strict val.accounts check,
 * deltaNonPayers === 0, simDelta331 > 0, post331 >= 0.25 SOL) and optional live broadcast.
 */
async function simulateAndMaybeSend(
  conn: Connection,
  lane: LaneName,
  label: string,
  buildTxFn: (recentBlockhash: string) => { vtx: VersionedTransaction; wireBytes: number },
  feePayer: Keypair,
  nonPayerWatchWallets: PublicKey[],
  cfg: CliConfig,
  opts?: { destStakePk?: PublicKey; allowNegativeLiquidIfStake?: boolean },
): Promise<TxRecord> {
  const watchKeys = [feePayer.publicKey, ...nonPayerWatchWallets]
  if (opts?.destStakePk) watchKeys.push(opts.destStakePk)
  const watchAddrs = watchKeys.map((k) => k.toBase58())
  const nonPayerCount = nonPayerWatchWallets.length

  let built!: { vtx: VersionedTransaction; wireBytes: number }
  let lastValidBlockHeight = 0
  let simDelta331 = 0
  let maxNonPayerDelta = 0
  let destStakeLamports = 0
  let simUnits = 0

  for (let simTry = 0; simTry < 4; simTry++) {
    const bh = await conn.getLatestBlockhash('confirmed')
    lastValidBlockHeight = bh.lastValidBlockHeight
    built = buildTxFn(bh.blockhash)
    if (built.wireBytes > MAX_WIRE_BYTES) {
      return {
        lane,
        label,
        signers: nonPayerWatchWallets.map((k) => k.toBase58()),
        wireBytes: built.wireBytes,
        unitsConsumed: 0,
        simDelta331Lamports: 0,
        maxNonPayerDeltaLamports: 0,
        sig: null,
        status: 'FAILED',
        error: `TX_TOO_LARGE:${built.wireBytes}>${MAX_WIRE_BYTES}`,
        timestampUtc: new Date().toISOString(),
      }
    }

    const preBefore = await conn.getMultipleAccountsInfo(watchKeys, 'confirmed')
    const preLams = preBefore.map((a) => a?.lamports ?? 0)

    const sim = await conn.simulateTransaction(built.vtx, {
      sigVerify: true,
      replaceRecentBlockhash: false,
      commitment: 'confirmed',
      accounts: { encoding: 'base64', addresses: watchAddrs },
    })

    const preAfter = await conn.getMultipleAccountsInfo(watchKeys, 'confirmed')
    const concurrentMoved = preAfter.some((a, idx) => (a?.lamports ?? 0) !== preLams[idx])

    if (sim.value.err) {
      const errStr = JSON.stringify(sim.value.err)
      log(`SIM FAILED [${label}] bytes=${built.wireBytes}: ${errStr}`)
      for (const l of (sim.value.logs ?? []).slice(-10)) log(`  | ${l}`)
      return {
        lane,
        label,
        signers: nonPayerWatchWallets.map((k) => k.toBase58()),
        wireBytes: built.wireBytes,
        unitsConsumed: sim.value.unitsConsumed ?? 0,
        simDelta331Lamports: 0,
        maxNonPayerDeltaLamports: 0,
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
        signers: nonPayerWatchWallets.map((k) => k.toBase58()),
        wireBytes: built.wireBytes,
        unitsConsumed: sim.value.unitsConsumed ?? 0,
        simDelta331Lamports: 0,
        maxNonPayerDeltaLamports: 0,
        sig: null,
        status: 'FAILED',
        error: 'CONCURRENT_BALANCE_MOVED',
        timestampUtc: new Date().toISOString(),
      }
    }

    if (!Array.isArray(sim.value.accounts) || sim.value.accounts.length !== watchKeys.length || !sim.value.accounts[0]) {
      throw new Error(`SIM_POST_ACCOUNTS_MISSING on ${label}`)
    }
    const postFpLam = sim.value.accounts[0].lamports
    simDelta331 = postFpLam - preLams[0]
    simUnits = sim.value.unitsConsumed ?? 0

    maxNonPayerDelta = 0
    for (let j = 0; j < nonPayerCount; j++) {
      const postW = sim.value.accounts[1 + j] ? sim.value.accounts[1 + j]!.lamports : 0
      const dW = postW - preLams[1 + j]
      if (Math.abs(dW) > Math.abs(maxNonPayerDelta)) maxNonPayerDelta = dW
    }
    if (opts?.destStakePk) {
      destStakeLamports = sim.value.accounts[1 + nonPayerCount]?.lamports ?? 0
    }

    if (maxNonPayerDelta !== 0) {
      throw new Error(`OPSEC_ASSERT_FAILED [${label}]: maxNonPayerDelta=${maxNonPayerDelta} (expected 0)`)
    }
    if (!opts?.allowNegativeLiquidIfStake && simDelta331 <= 0) {
      return {
        lane,
        label,
        signers: nonPayerWatchWallets.map((k) => k.toBase58()),
        wireBytes: built.wireBytes,
        unitsConsumed: simUnits,
        simDelta331Lamports: simDelta331,
        maxNonPayerDeltaLamports: maxNonPayerDelta,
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

  const stakeNote = opts?.destStakePk
    ? ` destStake=${opts.destStakePk.toBase58().slice(0, 8)}(+${round(destStakeLamports / LAMPORTS_PER_SOL, 6)} SOL)`
    : ''

  if (!cfg.isLive) {
    log(
      `[DRY-RUN SIM OK] ${label} bytes=${built.wireBytes}/${MAX_WIRE_BYTES} cu=${simUnits} ` +
        `simDelta331=${simDelta331 >= 0 ? '+' : ''}${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL${stakeNote} deltaSigners=${maxNonPayerDelta}`,
    )
    return {
      lane,
      label,
      signers: nonPayerWatchWallets.map((k) => k.toBase58()),
      wireBytes: built.wireBytes,
      unitsConsumed: simUnits,
      simDelta331Lamports: simDelta331,
      maxNonPayerDeltaLamports: maxNonPayerDelta,
      destStakeAccount: opts?.destStakePk?.toBase58() ?? null,
      destStakeLamports: opts?.destStakePk ? destStakeLamports : undefined,
      sig: null,
      status: 'SIM_OK',
      timestampUtc: new Date().toISOString(),
    }
  }

  // LIVE BROADCAST
  const rawBytes = Buffer.from(built.vtx.serialize())
  const sig = await conn.sendRawTransaction(rawBytes, { skipPreflight: true, maxRetries: 3 })
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawBytes)
  if (conf.err) {
    const errStr = typeof conf.err === 'string' ? conf.err : JSON.stringify(conf.err)
    log(`LIVE TX FAILED [${label}]: ${sig} err=${errStr}`)
    return {
      lane,
      label,
      signers: nonPayerWatchWallets.map((k) => k.toBase58()),
      wireBytes: built.wireBytes,
      unitsConsumed: simUnits,
      simDelta331Lamports: simDelta331,
      maxNonPayerDeltaLamports: maxNonPayerDelta,
      destStakeAccount: opts?.destStakePk?.toBase58() ?? null,
      destStakeLamports: opts?.destStakePk ? destStakeLamports : undefined,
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

  // Accrue 1% proceeds split ONLY on confirmed positive liquid SOL gains (using exact bracket-verified simDelta331!)
  if (simDelta331 > 0) {
    accruePendingProceedsSplit({
      source: PROCEEDS_SOURCE,
      grossLamports: BigInt(simDelta331),
      label: `${lane}:${label}`,
      dryRun: false,
      quiet: true,
    })
  }

  log(
    `[LIVE CONFIRMED] ${label} bytes=${built.wireBytes} cu=${simUnits} fee=${txFeeLamports} lam ` +
      `net331=${simDelta331 >= 0 ? '+' : ''}${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL${stakeNote} deltaSigners=0 sig=${sig}`,
  )
  return {
    lane,
    label,
    signers: nonPayerWatchWallets.map((k) => k.toBase58()),
    wireBytes: built.wireBytes,
    unitsConsumed: simUnits,
    simDelta331Lamports: simDelta331,
    maxNonPayerDeltaLamports: maxNonPayerDelta,
    destStakeAccount: opts?.destStakePk?.toBase58() ?? null,
    destStakeLamports: opts?.destStakePk ? destStakeLamports : undefined,
    sig,
    txFeeLamports,
    status: 'CONFIRMED',
    timestampUtc: new Date().toISOString(),
  }
}

// ---------------------------------------------------------------- Lane 1: 9srmF1LG StakePool + 83srmWgh CPMM
async function runLane1_9srmLstCpmm(
  conn: Connection,
  feePayer: Keypair,
  vault: InMemoryVaultResolver,
  cfg: CliConfig,
): Promise<TxRecord[]> {
  const records: TxRecord[] = []
  const W7_STR = '7Sjza2QVoRqLx3d2QkmLXkF5uwa6ajRjqTjTaYK9HKGn'
  const WZ_STR = 'WzMaL78srutrF6CsxEkWuhMaDF5HZA6jNRaEPengqpb'
  const w7 = vault.resolve(W7_STR)
  const wWz = vault.resolve(WZ_STR)
  if (!w7 || !wWz) {
    log('[Lane 1] Missing vault keypair for 7Sjza2QV or WzMaL78s — skipping')
    return records
  }
  if (!(await assertCleanEoa(conn, w7.publicKey)) || !(await assertCleanEoa(conn, wWz.publicKey))) {
    throw new Error('OPSEC HARD BLOCK: 7Sjza2QV or WzMaL78s is not a clean EOA')
  }

  const spPk = new PublicKey('6eaFCH2yx6PLKQGYRzSiYtGQrL5pRaUWE9KF2eX8SsTc')
  const m9srm = new PublicKey('9srmF1LG3LmCjXE8bPzACQTQLCfKDMy9E5dxgJS8rLkF')
  const lpMint = new PublicKey('83srmWghLejJ8Kg9tGrBbjgTr6tJ9VD9TrgThb8oBPNB')
  const cpmmPool = new PublicKey('8DbMm4E5kbKXTyF5htNjWHVGUZxbZKvr7Gtt6jXvB75G')
  const vault0 = new PublicKey('3Z6pMcmmR5UpHojMAVnGFhaU3WM9qzJef2EBjTVSGrmG')
  const vault1 = new PublicKey('89MjFdhZzDCKZ5K3wYJkHxnLFgUhGGzTrN6xaN1TDz39')
  const valStake = new PublicKey('AMDXhmNww95khvh3towewQaY8NuA4HyyP6oV7qxWjwDi')
  const transStake = new PublicKey('7DJVCT3wzc4WQTUCNMANXjgv566idutGKhK2BvxU6CEK')

  const w7LpAta = getAta(w7.publicKey, lpMint, TOKEN_PROGRAM)
  const w79srmAta = getAta(w7.publicKey, m9srm, TOKEN_PROGRAM)
  const fp9srmAta = getAta(feePayer.publicKey, m9srm, TOKEN_PROGRAM)
  const rent165 = await conn.getMinimumBalanceForRentExemption(165, 'confirmed')
  const rent200 = await conn.getMinimumBalanceForRentExemption(200, 'confirmed')

  // Tx 1A: Withdraw 100% of 7Sjza2QV's 83srmWgh Raydium CPMM LP (SOL/9srmF1LG)
  const lpAcc = await conn.getParsedAccountInfo(w7LpAta, 'confirmed')
  const lpAmt = BigInt((lpAcc.value?.data as any)?.parsed?.info?.tokenAmount?.amount ?? '0')
  if (lpAmt > 0n) {
    const ephemWsol = Keypair.generate()
    const ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
      ...(cfg.cuPriceMicroLamports > 0
        ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.cuPriceMicroLamports })]
        : []),
      SystemProgram.createAccount({
        fromPubkey: feePayer.publicKey,
        newAccountPubkey: ephemWsol.publicKey,
        lamports: rent165,
        space: 165,
        programId: TOKEN_PROGRAM,
      }),
      ixInitializeAccount3(ephemWsol.publicKey, WSOL_MINT, w7.publicKey),
      ixCpmmWithdraw({
        owner: w7.publicKey,
        poolState: cpmmPool,
        ownerLpToken: w7LpAta,
        token0Account: ephemWsol.publicKey,
        token1Account: w79srmAta,
        token0Vault: vault0,
        token1Vault: vault1,
        vault0Mint: WSOL_MINT,
        vault1Mint: m9srm,
        lpMint,
        lpAmount: lpAmt,
      }),
      ixCloseTokenAccount(w7LpAta, feePayer.publicKey, w7.publicKey, TOKEN_PROGRAM),
      ixCloseTokenAccount(ephemWsol.publicKey, feePayer.publicKey, w7.publicKey, TOKEN_PROGRAM),
    ]
    records.push(
      await simulateAndMaybeSend(
        conn,
        '9srm-lst-cpmm',
        '1A:7Sjza2QV:8DbMm4E5-cpmm-withdraw',
        (recentBlockhash) => {
          const msg = new TransactionMessage({
            payerKey: feePayer.publicKey,
            recentBlockhash,
            instructions: ixs,
          }).compileToV0Message()
          const vtx = new VersionedTransaction(msg)
          vtx.sign([feePayer, w7, ephemWsol])
          return { vtx, wireBytes: vtx.serialize().length }
        },
        feePayer,
        [w7.publicKey],
        cfg,
      ),
    )
    if (cfg.isLive) await sleep(600)
  }

  // Tx 1B: SetManager(WzMaL78s -> fp9srmAta) + Crank + WithdrawStake (>=1.005 SOL -> 331n) + Deactivate + WithdrawSol + Close
  const w79Acc = await conn.getParsedAccountInfo(w79srmAta, 'confirmed')
  const w7Bal = BigInt((w79Acc.value?.data as any)?.parsed?.info?.tokenAmount?.amount ?? '0')
  if (w7Bal > 0n) {
    const spInf = await conn.getAccountInfo(spPk, 'confirmed')
    if (!spInf) throw new Error('6eaFCH2y StakePool not found')
    const sp = parseStakePoolData(spInf.data)
    const [wdAuth] = PublicKey.findProgramAddressSync([spPk.toBuffer(), Buffer.from('withdraw')], SPL_STAKE_POOL_PROGRAM)

    // Compute exact pool tokens for 1.005 SOL active stake (>= 1.000 SOL minimum delegation!)
    const targetStakeLam = 1_005_000_000n
    const tokensForStake = (targetStakeLam * sp.poolTokenSupply * 100n) / (sp.totalLamports * 99n) + 1_000n
    const useStakeSplit = w7Bal > tokensForStake + 10_000_000n
    const tokensForSol = useStakeSplit ? w7Bal - tokensForStake : w7Bal

    const destStake = Keypair.generate()
    const ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
      ...(cfg.cuPriceMicroLamports > 0
        ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.cuPriceMicroLamports })]
        : []),
      ixCreateAtaIdempotent(feePayer.publicKey, fp9srmAta, feePayer.publicKey, m9srm, TOKEN_PROGRAM),
    ]
    if (!sp.managerFeeAccount.equals(fp9srmAta)) {
      ixs.push(ixStakePoolSetManager(SPL_STAKE_POOL_PROGRAM, spPk, wWz.publicKey, fp9srmAta))
    }
    ixs.push(
      ixStakePoolUpdateValList(
        SPL_STAKE_POOL_PROGRAM,
        spPk,
        wdAuth,
        sp.validatorList,
        sp.reserveStake,
        valStake,
        transStake,
      ),
      ixStakePoolUpdateBalance(
        SPL_STAKE_POOL_PROGRAM,
        spPk,
        wdAuth,
        sp.validatorList,
        sp.reserveStake,
        fp9srmAta,
        m9srm,
        TOKEN_PROGRAM,
      ),
      ixStakePoolCleanup(SPL_STAKE_POOL_PROGRAM, spPk, sp.validatorList),
    )
    if (useStakeSplit) {
      ixs.push(
        SystemProgram.createAccount({
          fromPubkey: feePayer.publicKey,
          newAccountPubkey: destStake.publicKey,
          lamports: rent200,
          space: 200,
          programId: StakeProgram.programId,
        }),
        ixStakePoolWithdrawStake(
          SPL_STAKE_POOL_PROGRAM,
          spPk,
          sp.validatorList,
          wdAuth,
          valStake,
          destStake.publicKey,
          feePayer.publicKey,
          w7.publicKey,
          w79srmAta,
          fp9srmAta,
          m9srm,
          TOKEN_PROGRAM,
          tokensForStake,
        ),
        StakeProgram.deactivate({ stakePubkey: destStake.publicKey, authorizedPubkey: feePayer.publicKey })
          .instructions[0],
      )
    }
    ixs.push(
      ixStakePoolWithdrawSol(
        SPL_STAKE_POOL_PROGRAM,
        spPk,
        wdAuth,
        w7.publicKey,
        w79srmAta,
        sp.reserveStake,
        feePayer.publicKey,
        fp9srmAta,
        m9srm,
        TOKEN_PROGRAM,
        tokensForSol,
      ),
      ixCloseTokenAccount(w79srmAta, feePayer.publicKey, w7.publicKey, TOKEN_PROGRAM),
    )

    const signers = [feePayer, w7]
    const watchNonPayers = [w7.publicKey]
    if (!sp.managerFeeAccount.equals(fp9srmAta)) {
      signers.push(wWz)
      watchNonPayers.push(wWz.publicKey)
    }
    if (useStakeSplit) signers.push(destStake)

    const rec1B = await simulateAndMaybeSend(
      conn,
      '9srm-lst-cpmm',
      '1B:7Sjza2QV:6eaFCH2y-withdrawStake+withdrawSol',
      (recentBlockhash) => {
        const msg = new TransactionMessage({
          payerKey: feePayer.publicKey,
          recentBlockhash,
          instructions: ixs,
        }).compileToV0Message()
        const vtx = new VersionedTransaction(msg)
        vtx.sign(signers)
        return { vtx, wireBytes: vtx.serialize().length }
      },
      feePayer,
      watchNonPayers,
      cfg,
      useStakeSplit ? { destStakePk: destStake.publicKey } : undefined,
    )
    records.push(rec1B)

    // Tx 1C (LIVE after 1B confirms): redeem 331n's recaptured 1% fee (~+0.0126 SOL) from reserveStake!
    if (cfg.isLive && rec1B.status === 'CONFIRMED') {
      await sleep(600)
      const fpAcc = await conn.getParsedAccountInfo(fp9srmAta, 'confirmed')
      const feeBal = BigInt((fpAcc.value?.data as any)?.parsed?.info?.tokenAmount?.amount ?? '0')
      if (feeBal > 500_000n) {
        const feeIxs: TransactionInstruction[] = [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }),
          ...(cfg.cuPriceMicroLamports > 0
            ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.cuPriceMicroLamports })]
            : []),
          ixStakePoolWithdrawSol(
            SPL_STAKE_POOL_PROGRAM,
            spPk,
            wdAuth,
            feePayer.publicKey,
            fp9srmAta,
            sp.reserveStake,
            feePayer.publicKey,
            fp9srmAta,
            m9srm,
            TOKEN_PROGRAM,
            feeBal,
          ),
        ]
        records.push(
          await simulateAndMaybeSend(
            conn,
            '9srm-lst-cpmm',
            '1C:331n:6eaFCH2y-redeem-recaptured-fee',
            (recentBlockhash) => {
              const msg = new TransactionMessage({
                payerKey: feePayer.publicKey,
                recentBlockhash,
                instructions: feeIxs,
              }).compileToV0Message()
              const vtx = new VersionedTransaction(msg)
              vtx.sign([feePayer])
              return { vtx, wireBytes: vtx.serialize().length }
            },
            feePayer,
            [],
            cfg,
          ),
        )
      }
    }
  }

  return records
}

// ---------------------------------------------------------------- Lane 2: 4trHzxXe SP12tWFx StakePool
async function runLane2_4trHSp12t(
  conn: Connection,
  feePayer: Keypair,
  vault: InMemoryVaultResolver,
  cfg: CliConfig,
): Promise<TxRecord[]> {
  const records: TxRecord[] = []
  const W6_STR = '6SK5rs1LrRYaYJDdfJJqCUfVhJq6rTGTdYFcjeCNQ9yj'
  const w6 = vault.resolve(W6_STR)
  if (!w6) {
    log('[Lane 2] Missing vault keypair for 6SK5rs1L — skipping')
    return records
  }
  if (!(await assertCleanEoa(conn, w6.publicKey))) {
    throw new Error('OPSEC HARD BLOCK: 6SK5rs1L is not a clean EOA')
  }

  const spPk = new PublicKey('FB9g8Qs6H6PEQuNzHzU3N5kym3bpTYcjJRqwa2ya4HWM')
  const spInf = await conn.getAccountInfo(spPk, 'confirmed')
  if (!spInf) return records
  const sp = parseStakePoolData(spInf.data)
  const m4 = sp.poolMint
  const [wdAuth] = PublicKey.findProgramAddressSync([spPk.toBuffer(), Buffer.from('withdraw')], SANCTUM_SP12T_PROGRAM)
  const w64Ata = getAta(w6.publicKey, m4, TOKEN_2022_PROGRAM)
  const fp4Ata = getAta(feePayer.publicKey, m4, TOKEN_2022_PROGRAM)

  const w6Acc = await conn.getParsedAccountInfo(w64Ata, 'confirmed')
  const w6Bal = BigInt((w6Acc.value?.data as any)?.parsed?.info?.tokenAmount?.amount ?? '0')
  if (w6Bal <= 0n) return records

  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
    ...(cfg.cuPriceMicroLamports > 0
      ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.cuPriceMicroLamports })]
      : []),
    ixCreateAtaIdempotent(feePayer.publicKey, fp4Ata, feePayer.publicKey, m4, TOKEN_2022_PROGRAM),
    ...(!sp.managerFeeAccount.equals(fp4Ata)
      ? [ixStakePoolSetManager(SANCTUM_SP12T_PROGRAM, spPk, w6.publicKey, fp4Ata)]
      : []),
    ixStakePoolUpdateBalance(
      SANCTUM_SP12T_PROGRAM,
      spPk,
      wdAuth,
      sp.validatorList,
      sp.reserveStake,
      fp4Ata,
      m4,
      TOKEN_2022_PROGRAM,
    ),
    ixStakePoolCleanup(SANCTUM_SP12T_PROGRAM, spPk, sp.validatorList),
    ixStakePoolWithdrawSol(
      SANCTUM_SP12T_PROGRAM,
      spPk,
      wdAuth,
      w6.publicKey,
      w64Ata,
      sp.reserveStake,
      feePayer.publicKey,
      fp4Ata,
      m4,
      TOKEN_2022_PROGRAM,
      w6Bal,
    ),
    ixCloseTokenAccount(w64Ata, feePayer.publicKey, w6.publicKey, TOKEN_2022_PROGRAM),
  ]

  const rec2A = await simulateAndMaybeSend(
    conn,
    '4trH-sp12t',
    '2A:6SK5rs1L:FB9g8Qs6-withdrawSol',
    (recentBlockhash) => {
      const msg = new TransactionMessage({
        payerKey: feePayer.publicKey,
        recentBlockhash,
        instructions: ixs,
      }).compileToV0Message()
      const vtx = new VersionedTransaction(msg)
      vtx.sign([feePayer, w6])
      return { vtx, wireBytes: vtx.serialize().length }
    },
    feePayer,
    [w6.publicKey],
    cfg,
  )
  records.push(rec2A)

  if (cfg.isLive && rec2A.status === 'CONFIRMED') {
    await sleep(600)
    const fpAcc = await conn.getParsedAccountInfo(fp4Ata, 'confirmed')
    const feeBal = BigInt((fpAcc.value?.data as any)?.parsed?.info?.tokenAmount?.amount ?? '0')
    if (feeBal > 200_000n) {
      const feeIxs: TransactionInstruction[] = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }),
        ...(cfg.cuPriceMicroLamports > 0
          ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.cuPriceMicroLamports })]
          : []),
        ixStakePoolWithdrawSol(
          SANCTUM_SP12T_PROGRAM,
          spPk,
          wdAuth,
          feePayer.publicKey,
          fp4Ata,
          sp.reserveStake,
          feePayer.publicKey,
          fp4Ata,
          m4,
          TOKEN_2022_PROGRAM,
          feeBal,
        ),
      ]
      records.push(
        await simulateAndMaybeSend(
          conn,
          '4trH-sp12t',
          '2B:331n:FB9g8Qs6-redeem-recaptured-fee',
          (recentBlockhash) => {
            const msg = new TransactionMessage({
              payerKey: feePayer.publicKey,
              recentBlockhash,
              instructions: feeIxs,
            }).compileToV0Message()
            const vtx = new VersionedTransaction(msg)
            vtx.sign([feePayer])
            return { vtx, wireBytes: vtx.serialize().length }
          },
          feePayer,
          [],
          cfg,
        ),
      )
    }
  }
  return records
}

// ---------------------------------------------------------------- Lane 3: 2r5TXx47 EoYpwnrD Raydium CPMM Atomic Withdraw + Swap
async function runLane3_Cpmm3asw(
  conn: Connection,
  feePayer: Keypair,
  vault: InMemoryVaultResolver,
  cfg: CliConfig,
): Promise<TxRecord[]> {
  const records: TxRecord[] = []
  const W2_STR = '2r5TXx47hG57HjzFznWnBjaGsTjq97you95Vbk7sheCJ'
  const w2 = vault.resolve(W2_STR)
  if (!w2) {
    log('[Lane 3] Missing vault keypair for 2r5TXx47 — skipping')
    return records
  }
  if (!(await assertCleanEoa(conn, w2.publicKey))) {
    throw new Error('OPSEC HARD BLOCK: 2r5TXx47 is not a clean EOA')
  }

  const lpMint = new PublicKey('3asWL64kdMZsRew2KmFL6gMiPVbYWMVggtphEATNbsvj')
  const m0 = new PublicKey('v62Jv9pwMTREWV9f6TetZfMafV254vo99p7HSF25BPr') // SPL
  const m1 = new PublicKey('7CFCkhARDRaSERkBDCVHeQKVk7JYCGah7X6DTZD7YZLq') // T22
  const poolState = new PublicKey('EoYpwnrDWTxBtZDnPjw6c5XPR2Epa5qFMLys5pvRck26')
  const v0 = new PublicKey('6wZBuRH9gJpa4cxmTHK2NgxBGxpdXaWjTKRoC5AuDSVT')
  const v1 = new PublicKey('HQ1xfx8h9nVqAPQDE6CHuZdCYxTtYX9DRLunSoAR4MP1')

  const lpAta = getAta(w2.publicKey, lpMint, TOKEN_PROGRAM)
  const lpAcc = await conn.getParsedAccountInfo(lpAta, 'confirmed')
  const lpAmt = BigInt((lpAcc.value?.data as any)?.parsed?.info?.tokenAmount?.amount ?? '0')
  if (lpAmt <= 0n) return records

  const wM0 = getAta(w2.publicKey, m0, TOKEN_PROGRAM)
  const wM1 = getAta(w2.publicKey, m1, TOKEN_2022_PROGRAM)
  const wWsol = getAta(w2.publicKey, WSOL_MINT, TOKEN_PROGRAM)
  const rent165 = await conn.getMinimumBalanceForRentExemption(165, 'confirmed')

  // Probe exact atomic withdraw output via read-only simulation
  const probeIxs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
    ixCreateAtaIdempotent(feePayer.publicKey, wM0, w2.publicKey, m0, TOKEN_PROGRAM),
    ixCreateAtaIdempotent(feePayer.publicKey, wM1, w2.publicKey, m1, TOKEN_2022_PROGRAM),
    ixCpmmWithdraw({
      owner: w2.publicKey,
      poolState,
      ownerLpToken: lpAta,
      token0Account: wM0,
      token1Account: wM1,
      token0Vault: v0,
      token1Vault: v1,
      vault0Mint: m0,
      vault1Mint: m1,
      lpMint,
      lpAmount: lpAmt,
    }),
  ]
  const bhProbe = await conn.getLatestBlockhash('confirmed')
  const probeVtx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: feePayer.publicKey,
      recentBlockhash: bhProbe.blockhash,
      instructions: probeIxs,
    }).compileToV0Message(),
  )
  probeVtx.sign([feePayer, w2])
  const probeSim = await conn.simulateTransaction(probeVtx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    accounts: { encoding: 'base64', addresses: [wM0.toBase58(), wM1.toBase58()] },
  })
  if (probeSim.value.err || !probeSim.value.accounts?.[0]?.data?.[0]) {
    log(`[Lane 3] Probe CPMM withdraw failed: ${JSON.stringify(probeSim.value.err)}`)
    return records
  }
  const exactM0Out = Buffer.from(probeSim.value.accounts[0].data[0], 'base64').readBigUInt64LE(64)
  const exactM1Out = probeSim.value.accounts[1]?.data?.[0]
    ? Buffer.from(probeSim.value.accounts[1].data[0], 'base64').readBigUInt64LE(64)
    : 0n
  if (exactM0Out <= 0n) return records

  // Quote Jupiter swap for exactM0Out (v62Jv9pw -> WSOL) using direct 1-hop route so combined CPMM+Swap fits <= 1232 B!
  const quoteUrl =
    `https://api.jup.ag/swap/v1/quote?inputMint=${m0.toBase58()}&outputMint=${WSOL_MINT.toBase58()}` +
    `&amount=${exactM0Out.toString()}&slippageBps=${cfg.slippageBps}&onlyDirectRoutes=true`
  const quote = await fetchJupJson(quoteUrl)
  if (!quote?.outAmount || BigInt(quote.outAmount) < 5_000_000n) {
    log(`[Lane 3] No profitable Jupiter quote for v62Jv9pw (${exactM0Out})`)
    return records
  }

  const swapResp = await fetchJupJson('https://api.jup.ag/swap/v1/swap-instructions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      quoteResponse: quote,
      userPublicKey: w2.publicKey.toBase58(),
      wrapAndUnwrapSol: false,
      useSharedAccounts: false,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: 0,
    }),
  })
  if (!swapResp?.swapInstruction) {
    log(`[Lane 3] Jupiter swap-instructions failed`)
    return records
  }

  const ephemWsol = Keypair.generate()
  const rawSwapIx = decodeJupIx(swapResp.swapInstruction)
  const jupSwapIx = new TransactionInstruction({
    programId: rawSwapIx.programId,
    keys: rawSwapIx.keys.map((k) => ({
      pubkey: k.pubkey.equals(wWsol) ? ephemWsol.publicKey : k.pubkey,
      isSigner: k.isSigner,
      isWritable: k.isWritable,
    })),
    data: rawSwapIx.data,
  })

  const extraSetup: TransactionInstruction[] = []
  const extraClose: TransactionInstruction[] = []
  for (const raw of swapResp.setupInstructions ?? []) {
    const ix = decodeJupIx(raw)
    if (ix.programId.equals(ComputeBudgetProgram.programId)) continue
    if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) && ix.keys.length >= 6) {
      const ataPk = ix.keys[1].pubkey
      const setupMint = ix.keys[3].pubkey
      const tokProg = ix.keys[5].pubkey
      if (setupMint.equals(WSOL_MINT) || ataPk.equals(wM0) || ataPk.equals(wM1)) continue
      const exists = await conn.getAccountInfo(ataPk, 'confirmed')
      if (!exists) {
        const rewrittenKeys = ix.keys.map((k, idx) =>
          idx === 0 ? { pubkey: feePayer.publicKey, isSigner: true, isWritable: true } : k,
        )
        extraSetup.push(new TransactionInstruction({ programId: ix.programId, keys: rewrittenKeys, data: ix.data }))
        extraClose.push(ixCloseTokenAccount(ataPk, feePayer.publicKey, w2.publicKey, tokProg))
      }
    }
  }

  // Build Solana v1 (`0x81`, <= 3,950 B, zero ALT limit!) atomic withdraw + Jupiter swap + burn + unwrap tx!
  const buildAtomicV1Ixs = (closeM1: boolean): TransactionInstruction[] => [
    ixCreateAtaIdempotent(feePayer.publicKey, wM0, w2.publicKey, m0, TOKEN_PROGRAM),
    ixCreateAtaIdempotent(feePayer.publicKey, wM1, w2.publicKey, m1, TOKEN_2022_PROGRAM),
    SystemProgram.createAccount({
      fromPubkey: feePayer.publicKey,
      newAccountPubkey: ephemWsol.publicKey,
      lamports: rent165,
      space: 165,
      programId: TOKEN_PROGRAM,
    }),
    ixInitializeAccount3(ephemWsol.publicKey, WSOL_MINT, w2.publicKey),
    ixCpmmWithdraw({
      owner: w2.publicKey,
      poolState,
      ownerLpToken: lpAta,
      token0Account: wM0,
      token1Account: wM1,
      token0Vault: v0,
      token1Vault: v1,
      vault0Mint: m0,
      vault1Mint: m1,
      lpMint,
      lpAmount: lpAmt,
    }),
    ixCloseTokenAccount(lpAta, feePayer.publicKey, w2.publicKey, TOKEN_PROGRAM),
    ...extraSetup,
    jupSwapIx,
    ixCloseTokenAccount(wM0, feePayer.publicKey, w2.publicKey, TOKEN_PROGRAM),
    ...(exactM1Out > 0n ? [ixBurnChecked(wM1, m1, w2.publicKey, exactM1Out, 9, TOKEN_2022_PROGRAM)] : []),
    ...(closeM1
      ? [
          ixHarvestWithheldToMint(m1, wM1),
          ixCloseTokenAccount(wM1, feePayer.publicKey, w2.publicKey, TOKEN_2022_PROGRAM),
        ]
      : []),
    ...extraClose,
    ixCloseTokenAccount(ephemWsol.publicKey, feePayer.publicKey, w2.publicKey, TOKEN_PROGRAM),
  ]

  const simV1 = async (label: string, closeM1: boolean): Promise<TxRecord> => {
    const watchKeys = [feePayer.publicKey, w2.publicKey]
    const watchAddrs = watchKeys.map((k) => k.toBase58())
    const ixs = buildAtomicV1Ixs(closeM1)
    let rawBytes!: Buffer
    let wireBytes = 0
    let lastValidBlockHeight = 0
    let simDelta331 = 0
    let simDeltaW2 = 0
    let simUnits = 0

    for (let simTry = 0; simTry < 4; simTry++) {
      const bh = await conn.getLatestBlockhash('confirmed')
      lastValidBlockHeight = bh.lastValidBlockHeight
      const compiled = buildV1Transaction({
        feePayer: feePayer.publicKey,
        recentBlockhash: bh.blockhash,
        instructions: ixs,
        config: {
          computeUnitLimit: 450_000,
          priorityFeeLamports: Math.max(5_000, Math.floor((cfg.cuPriceMicroLamports * 450_000) / 1_000_000)),
        },
        signers: [feePayer, w2, ephemWsol],
      })
      for (let sIdx = 0; sIdx < compiled.signerPubkeys.length; sIdx++) {
        if (!verifyV1Signature(compiled.messageBytes, compiled.signatures[sIdx], new PublicKey(compiled.signerPubkeys[sIdx]))) {
          throw new Error(`LOCAL_V1_SIG_VERIFY_FAILED on ${label}`)
        }
      }
      rawBytes = Buffer.from(compiled.serializedTx)
      wireBytes = compiled.txBytesLength
      if (wireBytes > 3950) {
        return {
          lane: 'cpmm-3asw',
          label,
          signers: [w2.publicKey.toBase58()],
          wireBytes,
          unitsConsumed: 0,
          simDelta331Lamports: 0,
          maxNonPayerDeltaLamports: 0,
          sig: null,
          status: 'FAILED',
          error: `V1_TX_TOO_LARGE:${wireBytes}>3950`,
          timestampUtc: new Date().toISOString(),
        }
      }

      const preBefore = await conn.getMultipleAccountsInfo(watchKeys, 'confirmed')
      const preLams = preBefore.map((a) => a?.lamports ?? 0)
      const simRes = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'simulateTransaction',
          params: [
            rawBytes.toString('base64'),
            {
              encoding: 'base64',
              sigVerify: true,
              replaceRecentBlockhash: false,
              commitment: 'confirmed',
              accounts: { encoding: 'base64', addresses: watchAddrs },
            },
          ],
        }),
      })
      const simJson = (await simRes.json()) as any
      const val = simJson?.result?.value
      const preAfter = await conn.getMultipleAccountsInfo(watchKeys, 'confirmed')
      const concurrentMoved = preAfter.some((a, idx) => (a?.lamports ?? 0) !== preLams[idx])

      if (!val || val.err) {
        const errStr = JSON.stringify(val?.err ?? simJson?.error ?? 'SIM_NULL')
        log(`SIM FAILED [${label}] v1 bytes=${wireBytes}: ${errStr}`)
        for (const l of (val?.logs ?? []).slice(-10)) log(`  | ${l}`)
        return {
          lane: 'cpmm-3asw',
          label,
          signers: [w2.publicKey.toBase58()],
          wireBytes,
          unitsConsumed: val?.unitsConsumed ?? 0,
          simDelta331Lamports: 0,
          maxNonPayerDeltaLamports: 0,
          sig: null,
          status: 'FAILED',
          error: errStr,
          timestampUtc: new Date().toISOString(),
        }
      }

      if (concurrentMoved) {
        if (simTry < 3) {
          log(`  [${label}] Concurrent balance move during v1 sim — retrying (${simTry + 1}/3)...`)
          await sleep(400)
          continue
        }
        return {
          lane: 'cpmm-3asw',
          label,
          signers: [w2.publicKey.toBase58()],
          wireBytes,
          unitsConsumed: val.unitsConsumed ?? 0,
          simDelta331Lamports: 0,
          maxNonPayerDeltaLamports: 0,
          sig: null,
          status: 'FAILED',
          error: 'CONCURRENT_BALANCE_MOVED',
          timestampUtc: new Date().toISOString(),
        }
      }

      if (!Array.isArray(val.accounts) || val.accounts.length !== 2 || !val.accounts[0]) {
        throw new Error(`SIM_V1_POST_ACCOUNTS_MISSING on ${label}`)
      }
      const postFpLam = Number(val.accounts[0].lamports)
      const postW2Lam = val.accounts[1] ? Number(val.accounts[1].lamports) : 0
      simDelta331 = postFpLam - preLams[0]
      simDeltaW2 = postW2Lam - preLams[1]
      simUnits = Number(val.unitsConsumed ?? 0)

      if (simDeltaW2 !== 0) throw new Error(`OPSEC_ASSERT_FAILED [${label}]: deltaW2=${simDeltaW2}`)
      if (simDelta331 <= 0) {
        return {
          lane: 'cpmm-3asw',
          label,
          signers: [w2.publicKey.toBase58()],
          wireBytes,
          unitsConsumed: simUnits,
          simDelta331Lamports: simDelta331,
          maxNonPayerDeltaLamports: simDeltaW2,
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
        `[DRY-RUN SIM OK] ${label} v1 bytes=${wireBytes}/3950 cu=${simUnits} simDelta331=+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL deltaSigners=${simDeltaW2}`,
      )
      return {
        lane: 'cpmm-3asw',
        label,
        signers: [w2.publicKey.toBase58()],
        wireBytes,
        unitsConsumed: simUnits,
        simDelta331Lamports: simDelta331,
        maxNonPayerDeltaLamports: simDeltaW2,
        sig: null,
        status: 'SIM_OK',
        timestampUtc: new Date().toISOString(),
      }
    }

    const sig = await conn.sendRawTransaction(rawBytes, { skipPreflight: true, maxRetries: 3 })
    const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawBytes)
    if (conf.err) {
      const errStr = typeof conf.err === 'string' ? conf.err : JSON.stringify(conf.err)
      log(`LIVE V1 TX FAILED [${label}]: ${sig} err=${errStr}`)
      return {
        lane: 'cpmm-3asw',
        label,
        signers: [w2.publicKey.toBase58()],
        wireBytes,
        unitsConsumed: simUnits,
        simDelta331Lamports: simDelta331,
        maxNonPayerDeltaLamports: simDeltaW2,
        sig,
        status: 'FAILED',
        error: errStr,
        timestampUtc: new Date().toISOString(),
      }
    }
    accruePendingProceedsSplit({
      source: PROCEEDS_SOURCE,
      grossLamports: BigInt(simDelta331),
      label: `cpmm-3asw:${label}`,
      dryRun: false,
      quiet: true,
    })
    log(
      `[LIVE CONFIRMED] ${label} v1 bytes=${wireBytes} cu=${simUnits} net331=+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL deltaSigners=0 sig=${sig}`,
    )
    return {
      lane: 'cpmm-3asw',
      label,
      signers: [w2.publicKey.toBase58()],
      wireBytes,
      unitsConsumed: simUnits,
      simDelta331Lamports: simDelta331,
      maxNonPayerDeltaLamports: simDeltaW2,
      sig,
      status: 'CONFIRMED',
      timestampUtc: new Date().toISOString(),
    }
  }

  let rec = await simV1('3A:2r5TXx47:EoYpwnrD-v1-withdraw+swap', true)
  if (rec.status === 'FAILED') {
    log(`  [Lane 3] Retrying v1 without closing T22 7CFCkhAR ATA (transferFee withheld)...`)
    rec = await simV1('3A:2r5TXx47:EoYpwnrD-v1-withdraw+swap:no-close-m1', false)
  }
  records.push(rec)
  return records
}

// ---------------------------------------------------------------- Lane 4: Non-Overlapping Clean Dust Swap + Burn-Close
async function runLane4_DustSwapAndBurn(
  conn: Connection,
  feePayer: Keypair,
  vault: InMemoryVaultResolver,
  cfg: CliConfig,
  cleanDustWallets: readonly string[],
): Promise<TxRecord[]> {
  const records: TxRecord[] = []
  const rent165 = await conn.getMinimumBalanceForRentExemption(165, 'confirmed')

  interface DustAcc {
    wallet: string
    ata: string
    mint: string
    tokenProgram: PublicKey
    amount: string
    decimals: number
    lamports: number
  }
  const tinySwapTargets: DustAcc[] = []
  const burnCloseTargets: DustAcc[] = []

  // Dynamically scan all clean target wallets live on-chain
  for (let i = 0; i < cleanDustWallets.length; i += 10) {
    const slice = cleanDustWallets.slice(i, i + 10)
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
          if (SRC45_T22_EXCESS_ATAS.has(a.pubkey)) continue
          const info = a.account?.data?.parsed?.info
          if (!info) continue
          const mint: string = info.mint
          if (NEVER_BURN_MINTS.has(mint)) continue
          const amt: string = info.tokenAmount?.amount ?? '0'
          const dec = Number(info.tokenAmount?.decimals ?? 0)
          if (amt === '0') continue
          // NEVER touch NFTs (decimals === 0 && amount === "1")!
          if (dec === 0 && amt === '1') continue
          if ((info.state ?? 'initialized') === 'frozen') continue
          const closeAuth: string | null = info.closeAuthority ?? null
          if (closeAuth && closeAuth !== w) continue
          let withheld = '0'
          let hasConf = false
          for (const ex of info.extensions ?? []) {
            if (ex.extension === 'transferFeeAmount' && ex.state?.withheldAmount) withheld = String(ex.state.withheldAmount)
            if (ex.extension === 'confidentialTransferAccount') hasConf = true
          }
          if (withheld !== '0' || hasConf) continue

          const item: DustAcc = {
            wallet: w,
            ata: a.pubkey,
            mint,
            tokenProgram: tokProg,
            amount: amt,
            decimals: dec,
            lamports: Number(a.account?.lamports ?? 0),
          }
          if (TINY_SWAP_DUST_MINTS.has(mint)) tinySwapTargets.push(item)
          else burnCloseTargets.push(item)
        }
      }
    }
    await sleep(80)
  }

  // Extra fail-closed safety: inspect mints of all burnCloseTargets on-chain and EXCLUDE any mint whose
  // mintAuthority is owned by a StakePool/CPMM/Strata/Whirlpool/DLMM program or has transferFeeConfig!
  const distinctBurnMints = [...new Set(burnCloseTargets.map((b) => b.mint))]
  const unsafeBurnMints = new Set<string>()
  for (let i = 0; i < distinctBurnMints.length; i += 100) {
    const slice = distinctBurnMints.slice(i, i + 100)
    const mInfos = await conn.getMultipleParsedAccounts(
      slice.map((m) => new PublicKey(m)),
      { commitment: 'confirmed' },
    )
    const auths: { mint: string; auth: string }[] = []
    slice.forEach((m, idx) => {
      const mi: any = (mInfos.value[idx]?.data as any)?.parsed?.info
      if (!mi) {
        unsafeBurnMints.add(m)
        return
      }
      const exts: any[] = mi.extensions ?? []
      if (exts.some((e: any) => e?.extension === 'transferFeeConfig' || e?.extension === 'permanentDelegate')) {
        unsafeBurnMints.add(m)
        return
      }
      if (mi.mintAuthority) auths.push({ mint: m, auth: mi.mintAuthority })
    })
    if (auths.length) {
      const aInfos = await conn.getMultipleAccountsInfo(
        auths.map((x) => new PublicKey(x.auth)),
        'confirmed',
      )
      auths.forEach((x, idx) => {
        const owner = aInfos[idx]?.owner.toBase58() ?? ''
        // Block any DeFi protocol PDA authority (CPMM, StakePool, Strata, Orca, Meteora)
        if (
          owner &&
          owner !== SystemProgram.programId.toBase58() &&
          (owner.startsWith('SPoo1') ||
            owner.startsWith('SP12t') ||
            owner.startsWith('CPMM') ||
            owner.startsWith('TBond') ||
            owner.startsWith('whirL') ||
            owner.startsWith('LBUZk'))
        ) {
          unsafeBurnMints.add(x.mint)
        }
      })
    }
  }

  const safeBurnTargets = burnCloseTargets.filter((b) => !unsafeBurnMints.has(b.mint))
  log(
    `[Lane 4 LIVE SCAN] tinySwap=${tinySwapTargets.length} | safeBurnClose=${safeBurnTargets.length} (excludedUnsafe=${burnCloseTargets.length - safeBurnTargets.length})`,
  )

  // Sub-lane 4A: Attempt Jupiter swap + close for tinySwapTargets; fallback to burn+close if unquoted!
  let swapIdx = 0
  for (const t of tinySwapTargets) {
    swapIdx++
    const wkp = vault.resolve(t.wallet)
    if (!wkp) continue
    const label = `4A-swap#${swapIdx}:${t.wallet.slice(0, 8)}:${t.mint.slice(0, 8)}`
    const q = await fetchJupJson(
      `https://api.jup.ag/swap/v1/quote?inputMint=${t.mint}&outputMint=${WSOL_MINT.toBase58()}&amount=${t.amount}&slippageBps=${cfg.slippageBps}&maxAccounts=28`,
    )
    if (q?.outAmount && BigInt(q.outAmount) >= 100_000n) {
      const swapResp = await fetchJupJson('https://api.jup.ag/swap/v1/swap-instructions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          quoteResponse: q,
          userPublicKey: wkp.publicKey.toBase58(),
          wrapAndUnwrapSol: false,
          useSharedAccounts: false,
          dynamicComputeUnitLimit: true,
          prioritizationFeeLamports: 0,
        }),
      })
      if (swapResp?.swapInstruction) {
        const alts = await fetchAlts(conn, swapResp.addressLookupTableAddresses ?? [])
        const ephemWsol = Keypair.generate()
        const canonicalWsol = getAta(wkp.publicKey, WSOL_MINT, TOKEN_PROGRAM)
        const rawSwapIx = decodeJupIx(swapResp.swapInstruction)
        const jupSwapIx = new TransactionInstruction({
          programId: rawSwapIx.programId,
          keys: rawSwapIx.keys.map((k) => ({
            pubkey: k.pubkey.equals(canonicalWsol) ? ephemWsol.publicKey : k.pubkey,
            isSigner: k.isSigner,
            isWritable: k.isWritable,
          })),
          data: rawSwapIx.data,
        })
        const extraSetup: TransactionInstruction[] = []
        const extraClose: TransactionInstruction[] = []
        for (const raw of swapResp.setupInstructions ?? []) {
          const ix = decodeJupIx(raw)
          if (ix.programId.equals(ComputeBudgetProgram.programId)) continue
          if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) && ix.keys.length >= 6) {
            const ataPk = ix.keys[1].pubkey
            const sMint = ix.keys[3].pubkey
            const tokP = ix.keys[5].pubkey
            if (sMint.equals(WSOL_MINT) || ataPk.toBase58() === t.ata) continue
            const exists = await conn.getAccountInfo(ataPk, 'confirmed')
            if (!exists) {
              const rKeys = ix.keys.map((k, idx) =>
                idx === 0 ? { pubkey: feePayer.publicKey, isSigner: true, isWritable: true } : k,
              )
              extraSetup.push(new TransactionInstruction({ programId: ix.programId, keys: rKeys, data: ix.data }))
              extraClose.push(ixCloseTokenAccount(ataPk, feePayer.publicKey, wkp.publicKey, tokP))
            }
          }
        }
        const ixs: TransactionInstruction[] = [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
          ...(cfg.cuPriceMicroLamports > 0
            ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.cuPriceMicroLamports })]
            : []),
          SystemProgram.createAccount({
            fromPubkey: feePayer.publicKey,
            newAccountPubkey: ephemWsol.publicKey,
            lamports: rent165,
            space: 165,
            programId: TOKEN_PROGRAM,
          }),
          ixInitializeAccount3(ephemWsol.publicKey, WSOL_MINT, wkp.publicKey),
          ...extraSetup,
          jupSwapIx,
          ixCloseTokenAccount(new PublicKey(t.ata), feePayer.publicKey, wkp.publicKey, t.tokenProgram),
          ...extraClose,
          ixCloseTokenAccount(ephemWsol.publicKey, feePayer.publicKey, wkp.publicKey, TOKEN_PROGRAM),
        ]
        const rec = await simulateAndMaybeSend(
          conn,
          'dust-swap-and-burn',
          label,
          (recentBlockhash) => {
            const msg = new TransactionMessage({
              payerKey: feePayer.publicKey,
              recentBlockhash,
              instructions: ixs,
            }).compileToV0Message(alts)
            const vtx = new VersionedTransaction(msg)
            vtx.sign([feePayer, wkp, ephemWsol])
            return { vtx, wireBytes: vtx.serialize().length }
          },
          feePayer,
          [wkp.publicKey],
          cfg,
        )
        if (rec.status === 'SIM_OK' || rec.status === 'CONFIRMED') {
          records.push(rec)
          await sleep(cfg.isLive ? 500 : 350)
          continue
        }
      }
    }
    // Fallback to burn+close if token is no longer swappable/profitable
    if (!unsafeBurnMints.has(t.mint)) safeBurnTargets.push(t)
  }

  // Sub-lane 4B: Batch BurnChecked + CloseAccount (up to 6 pairs per tx <= 1,232 bytes!)
  const byWallet = new Map<string, DustAcc[]>()
  for (const b of safeBurnTargets) {
    const arr = byWallet.get(b.wallet) ?? []
    arr.push(b)
    byWallet.set(b.wallet, arr)
  }

  let batchIdx = 0
  for (const [wallet, list] of [...byWallet.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const wkp = vault.resolve(wallet)
    if (!wkp) continue
    for (let i = 0; i < list.length; i += 6) {
      const batch = list.slice(i, i + 6)
      batchIdx++
      const label = `4B-burn#${batchIdx}:${wallet.slice(0, 8)}(n=${batch.length})`
      const cuLimit = Math.min(200_000, Math.max(30_000, batch.length * 14_000 + 15_000))
      const ixs: TransactionInstruction[] = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
        ...(cfg.cuPriceMicroLamports > 0
          ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.cuPriceMicroLamports })]
          : []),
      ]
      for (const b of batch) {
        const ataPk = new PublicKey(b.ata)
        const mintPk = new PublicKey(b.mint)
        ixs.push(ixBurnChecked(ataPk, mintPk, wkp.publicKey, BigInt(b.amount), b.decimals, b.tokenProgram))
        ixs.push(ixCloseTokenAccount(ataPk, feePayer.publicKey, wkp.publicKey, b.tokenProgram))
      }
      records.push(
        await simulateAndMaybeSend(
          conn,
          'dust-swap-and-burn',
          label,
          (recentBlockhash) => {
            const msg = new TransactionMessage({
              payerKey: feePayer.publicKey,
              recentBlockhash,
              instructions: ixs,
            }).compileToV0Message()
            const vtx = new VersionedTransaction(msg)
            vtx.sign([feePayer, wkp])
            return { vtx, wireBytes: vtx.serialize().length }
          },
          feePayer,
          [wkp.publicKey],
          cfg,
        ),
      )
      await sleep(cfg.isLive ? 250 : 120)
    }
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
    `=== 47_zero_lamport_lst_cpmm_dust_rescue | lanes=${[...cfg.lanes].join(',')} | mode=${cfg.isLive ? 'LIVE_EXECUTE' : 'DRY_RUN'} (${cfg.dryRunReason}) ===`,
  )
  log(`feePayer/recipient=${fpStr} | cuPrice=${cfg.cuPriceMicroLamports} uLam/CU | slippage=${cfg.slippageBps}bp`)

  const pre331Lam = await conn.getBalance(feePayer.publicKey, 'confirmed')
  log(`pre331=${round(pre331Lam / LAMPORTS_PER_SOL, 6)} SOL`)

  const allRecords: TxRecord[] = []
  if (cfg.lanes.has('9srm-lst-cpmm')) {
    allRecords.push(...(await runLane1_9srmLstCpmm(conn, feePayer, vault, cfg)))
  }
  if (cfg.lanes.has('4trH-sp12t')) {
    allRecords.push(...(await runLane2_4trHSp12t(conn, feePayer, vault, cfg)))
  }
  if (cfg.lanes.has('cpmm-3asw')) {
    allRecords.push(...(await runLane3_Cpmm3asw(conn, feePayer, vault, cfg)))
  }
  if (cfg.lanes.has('dust-swap-and-burn')) {
    const cleanWallets: string[] = []
    for (const w of ACTUAL_DUST_WALLETS) {
      if (await assertCleanEoa(conn, new PublicKey(w))) cleanWallets.push(w)
    }
    allRecords.push(...(await runLane4_DustSwapAndBurn(conn, feePayer, vault, cfg, cleanWallets)))
  }

  const passed = allRecords.filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED')
  const failed = allRecords.filter((r) => r.status === 'FAILED')
  const skipped = allRecords.filter((r) => r.status === 'SKIPPED')
  const totalLiquidLam = passed.reduce((s, r) => s + r.simDelta331Lamports, 0)
  const totalStakeLam = passed.reduce((s, r) => s + (r.destStakeLamports ?? 0), 0)

  let flushSummary: any = null
  if (cfg.isLive && totalLiquidLam > 0) {
    flushSummary = await flushCombinedProceedsSplits({
      conn,
      manager: feePayer,
      floorSol: MIN_POST_331_SOL,
      dryRun: false,
      label: 'zero-lamport-wave1c',
    })
  }

  const post331Lam = await conn.getBalance(feePayer.publicKey, 'confirmed')
  const report = {
    schemaVersion: '1.0.0',
    generatedAtUtc: new Date().toISOString(),
    lanes: [...cfg.lanes],
    isLive: cfg.isLive,
    recipient: fpStr,
    pre331Sol: round(pre331Lam / LAMPORTS_PER_SOL, 6),
    post331Sol: round(post331Lam / LAMPORTS_PER_SOL, 6),
    summary: {
      totalTxsAttempted: allRecords.length,
      passedOrConfirmed: passed.length,
      failed: failed.length,
      skipped: skipped.length,
      liquidNetSol: round(totalLiquidLam / LAMPORTS_PER_SOL, 6),
      deactivatingStakeSol: round(totalStakeLam / LAMPORTS_PER_SOL, 6),
      combinedTotalSol: round((totalLiquidLam + totalStakeLam) / LAMPORTS_PER_SOL, 6),
      allSignerDeltasZero: passed.every((r) => r.maxNonPayerDeltaLamports === 0),
    },
    proceedsSplitFlush: flushSummary
      ? {
          action: flushSummary.action ?? null,
          sendLamports: flushSummary.sendLamports?.toString?.() ?? '0',
          sig: flushSummary.sig ?? null,
          reason: flushSummary.reason ?? null,
        }
      : null,
    records: allRecords,
  }

  // Strictly ZERO state mutation in DRY_RUN!
  if (cfg.isLive) {
    writeJsonAtomic(STATE_FILE, report)
  }

  log(
    `=== DONE (${cfg.isLive ? 'LIVE' : 'DRY-RUN'}) | pass=${passed.length} fail=${failed.length} skip=${skipped.length} | ` +
      `liquid=+${report.summary.liquidNetSol} SOL | stake331n=+${report.summary.deactivatingStakeSol} SOL | ` +
      `COMBINED=+${report.summary.combinedTotalSol} SOL | allSignerDeltasZero=${report.summary.allSignerDeltasZero} ===`,
  )
  if (failed.length > 0) process.exit(1)
}

main().catch((e) => {
  console.error('FATAL:', e instanceof Error ? e.message : e)
  process.exit(1)
})
