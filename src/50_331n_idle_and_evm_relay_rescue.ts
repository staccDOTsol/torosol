#!/usr/bin/env bun
/**
 * 50_331n_idle_and_evm_relay_rescue.ts — 331n Idle Token & EVM Relay.link Rescue Sweeper (#661)
 *
 * Recovers ~+0.314 SOL (~$22.60) straight into `331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth` across
 * 4 strictly non-overlapping, OPSEC-verified lanes:
 *
 *   EXTERNAL RESCUE LANES (1% proceeds split via `lib_proceeds_split.ts` v2 >= $1.10 Swig floor):
 *     1. `evm-relay`            — Bridges `0x26E8134eCC3af5cCE32f34B03E7BD2f318B25158` native ETH on
 *                                 Unichain (`chain 130`, `~0.00396 ETH -> ~+0.0885 SOL`) and Optimism
 *                                 (`chain 10`, `~0.00059 ETH -> ~+0.0125 SOL`) straight to Solana `331n`
 *                                 via sanctioned Relay.link (`api.relay.link/quote`), using pure-TS
 *                                 EIP-1559 signing (`@noble/curves/secp256k1` + `@noble/hashes/sha3`),
 *                                 pre-simulated via `eth_call` + `eth_estimateGas`, and verified on-chain
 *                                 on Solana `331n` before crediting the 1% split!
 *     2. `nonrig-swaps`         — Swaps `331n`'s rescued non-rig SPL tokens (`COPE`, `USDH`, `6cvrZWgE…pump`)
 *                                 via Jupiter into fresh ephemeral WSOL (`Keypair.generate()`, NEVER
 *                                 touching `331n`'s canonical WSOL ATA!) and closes BOTH source ATA AND
 *                                 ephemeral WSOL atomically -> `331n` (`~+0.0401 SOL`).
 *     3. `nonrig-burns-empties` — Batched Solana `v1` (`0x81`) `Burn + CloseAccount` on `13` live-verified
 *                                 `$0` dead non-rig T22 ATAs (`withheld=0, conf=false, frozen=false`; incl. `6`
 *                                 `H8RWrMoK` wrapped T22s cleared in #670 after proving `H8RWrMoK` ProgramData
 *                                 is permanently closed on-chain) + `CloseAccount` on `3` unused empty non-rig
 *                                 ATAs (`JuprjznT`, `pumpCmXq`, `CASHx9KJ`) -> `~+0.0247 SOL`.
 *                                 STRICTLY PRESERVES: `toroSOL`, `6K4xdfEk` (`E6oqvrLK` managerFeeAccount),
 *                                 `9srmF1LG` & `4trHzxXe` (`src/47` StakePool managerFeeAccounts), `GB2Y`
 *                                 (`0.021910` Wrapped Stacc Stake = ~0.065 SOL NAV preserved until `E6oqvrLK`'s
 *                                 273.3 SOL transient stake unlocks), and `7` `conf=true` T22 ATAs!
 *
 *   INTERNAL WORKING-CAPITAL REBALANCE LANE (0% split, STRICTLY KEEPS ALL 6 ATAs OPEN!):
 *     4. `rig-change-rebalance` — Swaps idle leftover change on `331n`'s top 6 active-rig mints
 *                                 (`USDT`, `JitoSOL`, `INF`, `GRIFFAIN`, `mSOL`, `HYPE`) into fresh
 *                                 ephemeral WSOL -> `331n` (`~+0.1478 SOL`), strictly preserving all 6
 *                                 source ATAs OPEN for live Fleet/Keeper and excluding internal rebalance
 *                                 from the 1% external-rescue proceeds split!
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   - Default mode is STRICT `DRY_RUN=1` (`DRY_RUN=1`, `--dry-run`, or `--plan` ALWAYS overrides `--execute`;
 *     live broadcast requires BOTH `DRY_RUN=0` AND `--execute` AND NO `--dry-run`/`--plan`).
 *   - ZERO state-file, split-file, or lockfile writes under `DRY_RUN=1`.
 *   - NEVER prints, logs, or persists private keys, mnemonics, secrets, or local home paths.
 *   - Every Solana tx simulated with `sigVerify: true, replaceRecentBlockhash: false`, tight
 *     `preBefore === preAfter` bracket (`CONCURRENT_BALANCE_MOVED` retry/abort), strict `val.accounts`
 *     non-null checks, `post331 >= 0.25 SOL`, and `confirmByPolling(..., Buffer.from(rawBytes))` + `conf.err`.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/50_331n_idle_and_evm_relay_rescue.ts
 *   DRY_RUN=1 bun run src/50_331n_idle_and_evm_relay_rescue.ts --lanes=evm-relay,nonrig-swaps,nonrig-burns-empties,rig-change-rebalance
 *   DRY_RUN=0 bun run src/50_331n_idle_and_evm_relay_rescue.ts --execute
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { secp256k1 } from '@noble/curves/secp256k1'
import { keccak_256 } from '@noble/hashes/sha3'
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
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createBurnInstruction,
  createCloseAccountInstruction,
  createInitializeAccount3Instruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'
import { JUPITER_API_KEY, RPC_URL, STATE_DIR, WSOL_MINT, loadManagerKeypair } from './config'
import { confirmByPolling, createConnection, log, sleep } from './tx'
import {
  SAFE_RECIPIENT_331,
  V1_MAX_TX_BYTES,
  buildV1Transaction,
  inspectV1TransactionWire,
  verifyV1Signature,
} from './lib_v1_atomic_claim'
import {
  PROCEEDS_SPLIT_BPS,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  recordAndFlushProceedsSplit,
} from './lib_proceeds_split'

// ------------------------------------------------------------------- constants
export const RESCUE50_VERSION = '1.0.0'
export const RESCUE50_PROCEEDS_SOURCE = 'idle_331n_and_evm_relay_rescue'
export const RESCUE50_STATE_FILE = path.join(STATE_DIR, 'idle_331n_evm_relay_state.json')
export const RESCUE50_MAX_V1_BYTES = 3_950
export const HARD_MIN_POST_SOL_LAMPORTS = 250_000_000n // Keep 331n >= 0.25 SOL strictly
export const DEFAULT_PRIORITY_FEE_LAMPORTS = 5_000

export const RELAY_QUOTE_URL = 'https://api.relay.link/quote'
export const RELAY_STATUS_URL = 'https://api.relay.link/intents/status/v2'
export const RELAY_SOLANA_CHAIN_ID = 792703809
export const RELAY_SOL_NATIVE = '11111111111111111111111111111111'
export const EVM_SOURCE_ADDR = '0x26E8134eCC3af5cCE32f34B03E7BD2f318B25158'

// Hard-protected mints: NEVER swap, burn, or close ATAs for these!
const HARD_PROTECTED_MINTS = new Set<string>([
  'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt', // toroSOL
  '6K4xdfEk5rvySM496rxm4x8AgC9wVt7N4C7mFFpNAj5f', // E6oqvrLK StakePool LST & managerFeeAccount
  'pSYRpDqr847kB2nD5ZhjcPsHLV2ZpUxweXm1MwiSTcc', // StakePool LST 2
  'GB2Y9s7N9HcpCmrqyByygMfRsJDLH1Gt7wasTtczohYL', // Wrapped Stacc Stake (~0.065 SOL NAV, hold for E6oqvrLK settle)
  WSOL_MINT.toBase58(), // NEVER touch 331n canonical WSOL ATA!
])
const HARD_PROTECTED_PREFIXES = ['9srmF1LG', '4trHzxXe'] // Active StakePool managerFeeAccounts from src/47!

// EVM Relay.link targets
const EVM_RELAY_TARGETS = [
  {
    id: 'evm-relay-unichain-eth',
    chainName: 'unichain',
    chainId: 130,
    rpcUrl: 'https://mainnet.unichain.org',
    minBridgeWei: 500_000_000_000_000n, // >= 0.0005 ETH
    minReserveWei: 40_000_000_000_000n, // leave >= 0.00004 ETH safety gas buffer on L2
    minOutLamports: 10_000_000n, // >= 0.01 SOL
  },
  {
    id: 'evm-relay-optimism-eth',
    chainName: 'optimism',
    chainId: 10,
    rpcUrl: 'https://mainnet.optimism.io',
    minBridgeWei: 250_000_000_000_000n, // >= 0.00025 ETH
    minReserveWei: 25_000_000_000_000n, // leave >= 0.000025 ETH safety gas buffer on OP
    minOutLamports: 5_000_000n, // >= 0.005 SOL
  },
] as const

// Lane 2: Rescued non-rig SPL tokens on 331n (swap -> ephemWsol + close BOTH source ATA & ephemWsol!)
const NONRIG_SWAP_TARGETS = [
  { id: 'nonrig-swap-COPE', mint: '8HGyAAB1yoM1ttS7pXjHMa3dukTFGQggnFFH3hJZgzQh', minOutLamports: 1_000_000n },
  { id: 'nonrig-swap-USDH', mint: 'USDH1SM1ojwWUga67PGrgFWUHibbjqMvuMaDkRJTgkX', minOutLamports: 500_000n },
  { id: 'nonrig-swap-6cvrZWgE', mint: '6cvrZWgEUkr82yKAmxp5cQu7wgYYBPULf16EUBp4pump', minOutLamports: 500_000n },
] as const

// Lane 3A: 13 live-verified $0 dead non-rig T22 ATAs on 331n (withheld=0, conf=false, frozen=false)
const DEAD_NONRIG_T22_MINTS = [
  'DLYp3Fd5SQSyY4o33NgPBicnTtBfZr5NBk6vAFv5E9En',
  'DhF9GCD9kbeEjUu3GYVH23g71YdAB46tMNBAPnJmizsM',
  '2AXPDvWUusTsQfngYY8k68pxHeveqzVQ1LwwAK26vQJy',
  '7BCmtUNFLdCozFfKJ2BAC4GwGJaAxBPwJQiiNLugN2tG',
  '8fvCqCDjVj8kB5spB5RVHk8SQtxc4b3yzzHDVAc6Fb53',
  '3bvv1c7iP5WBB8nASnFxENg8a4RYn61JXQ9o3Hk3znK9',
  'HQeXjVd8NCo6mDLvfbE6B9xiD1FnXUMJkA2eNNTrQ7g6',
  'DCLnXVT8Axqzisz9ubFVe8ni5CPvazsMoiqy3eHuzNTx',
  'CNZvQEq4rP1NzWg3iHvbRN3PfRmvSspVR9bkn9JGeokr',
  'DLXQLwiTfeGEAd5vNmQU8Z51Y48r22W3zaJqzSVHhfQ',
  '433fK6yuEiUJadNL2pujvQB3DQENmbxrAod46R5zpump',
  '6rF2nPipc5ouhsB9WAEkUEQKwShBkuknPGuyyW6cWNWe',
  'Djnbnekt4LzHWpp5PedcTnWBbxm6FYtD6ohMwcJDGH9r',
] as const

// Lane 3B: 3 genuinely unused empty non-rig ATAs on 331n (9srmF1LG & 4trHzxXe StakePool fee ATAs strictly KEPT!)
const EMPTY_NONRIG_ATA_TARGETS = [
  { ata: '8LLthKhJbcQ5CLHP9QEUPJkP8cPmk87CmWu2gifN37NV', prog: TOKEN_PROGRAM_ID, label: 'JuprjznT' },
  { ata: '2Kts2TAWocvv4Uyu4XrZhUroFAS1ax2mcnTB1yRBxZqC', prog: TOKEN_2022_PROGRAM_ID, label: 'pumpCmXq' },
  { ata: 'DLv5Rt5auyt4a2o2q8C5XnoJAiXCA63BGw2nW24fqipb', prog: TOKEN_2022_PROGRAM_ID, label: 'CASHx9KJ' },
] as const

// Lane 4: Top-6 active-rig leftover change on 331n (STRICTLY KEEP ALL 6 ATAs OPEN, ZERO 1% SPLIT!)
const RIG_CHANGE_REBALANCE_TARGETS = [
  { id: 'rig-rebal-USDT', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', minOutLamports: 1_000_000n },
  { id: 'rig-rebal-JitoSOL', mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', minOutLamports: 1_000_000n },
  { id: 'rig-rebal-INF', mint: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm', minOutLamports: 1_000_000n },
  { id: 'rig-rebal-GRIFFAIN', mint: 'KENJSUYLASHUMfHyy5o4Hp2FdNqZg1AsUPhfH2kYvEP', minOutLamports: 1_000_000n },
  { id: 'rig-rebal-mSOL', mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', minOutLamports: 1_000_000n },
  { id: 'rig-rebal-HYPE', mint: '98sMhvDwXj1RQi5c5Mndm3vPe9cBqPrbLaufMXFNMh5g', minOutLamports: 1_000_000n },
] as const

export type Rescue50LaneName =
  | 'evm-relay'
  | 'nonrig-swaps'
  | 'nonrig-burns-empties'
  | 'rig-change-rebalance'

const ALL_LANES: Rescue50LaneName[] = [
  'evm-relay',
  'nonrig-swaps',
  'nonrig-burns-empties',
  'rig-change-rebalance',
]

// ------------------------------------------------------------------- CLI fail-closed parser
export interface CliArgs {
  dryRun: boolean
  executeFlag: boolean
  dryRunFlag: boolean
  lanes: Set<Rescue50LaneName>
  priorityFeeLamports: number
}

export function parseCliArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CliArgs {
  const executeFlag = argv.includes('--execute')
  const dryRunFlag = argv.includes('--dry-run') || argv.includes('--plan')
  const dryRun = dryRunFlag || env.DRY_RUN !== '0' || !executeFlag

  let lanes = new Set<Rescue50LaneName>(ALL_LANES)
  for (const a of argv) {
    if (a.startsWith('--lanes=')) {
      const req = a
        .slice('--lanes='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) as Rescue50LaneName[]
      if (req.length > 0) lanes = new Set(req)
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

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  const json = JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2)
  fs.writeFileSync(tmp, json, 'utf8')
  fs.renameSync(tmp, filePath)
}

function isMintProtected(mint: string): boolean {
  if (HARD_PROTECTED_MINTS.has(mint)) return true
  for (const p of HARD_PROTECTED_PREFIXES) {
    if (mint.startsWith(p)) return true
  }
  return false
}

// ------------------------------------------------------------------- Pure-TS EIP-1559 RLP & secp256k1 signer
type RlpInput = Uint8Array | RlpInput[]

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex
  const padded = clean.length % 2 === 1 ? `0${clean}` : clean
  return padded.length === 0 ? new Uint8Array(0) : Uint8Array.from(Buffer.from(padded, 'hex'))
}

function bytesToHex(b: Uint8Array): string {
  return `0x${Buffer.from(b).toString('hex')}`
}

function bigintToMinimalBytes(n: bigint): Uint8Array {
  if (n < 0n) throw new Error('Negative RLP integer')
  if (n === 0n) return new Uint8Array(0)
  let h = n.toString(16)
  if (h.length % 2 === 1) h = `0${h}`
  return Uint8Array.from(Buffer.from(h, 'hex'))
}

function encodeRlpLength(len: number, offset: number): Uint8Array {
  if (len < 56) return new Uint8Array([offset + len])
  const lenBytes = bigintToMinimalBytes(BigInt(len))
  return Uint8Array.from([offset + 55 + lenBytes.length, ...lenBytes])
}

export function rlpEncode(input: RlpInput): Uint8Array {
  if (input instanceof Uint8Array) {
    if (input.length === 1 && input[0]! < 0x80) return input
    const prefix = encodeRlpLength(input.length, 0x80)
    const out = new Uint8Array(prefix.length + input.length)
    out.set(prefix, 0)
    out.set(input, prefix.length)
    return out
  }
  const encodedItems = input.map((it) => rlpEncode(it))
  const totalLen = encodedItems.reduce((s, a) => s + a.length, 0)
  const prefix = encodeRlpLength(totalLen, 0xc0)
  const out = new Uint8Array(prefix.length + totalLen)
  out.set(prefix, 0)
  let off = prefix.length
  for (const a of encodedItems) {
    out.set(a, off)
    off += a.length
  }
  return out
}

export function evmAddressFromPrivBytes(privBytes: Uint8Array): string {
  const pubUncompressed = secp256k1.getPublicKey(privBytes, false) // 65 bytes: 0x04 || X || Y
  const hash = keccak_256(pubUncompressed.subarray(1))
  return `0x${Buffer.from(hash.subarray(12)).toString('hex')}`
}

export interface Eip1559TxFields {
  chainId: bigint
  nonce: bigint
  maxPriorityFeePerGas: bigint
  maxFeePerGas: bigint
  gasLimit: bigint
  to: string
  value: bigint
  data: string
}

export function signEip1559Tx(tx: Eip1559TxFields, privBytes: Uint8Array): { rawHex: string; txHash: string } {
  const unsignedFields: RlpInput = [
    bigintToMinimalBytes(tx.chainId),
    bigintToMinimalBytes(tx.nonce),
    bigintToMinimalBytes(tx.maxPriorityFeePerGas),
    bigintToMinimalBytes(tx.maxFeePerGas),
    bigintToMinimalBytes(tx.gasLimit),
    hexToBytes(tx.to),
    bigintToMinimalBytes(tx.value),
    hexToBytes(tx.data),
    [], // empty accessList
  ]
  const unsignedRlp = rlpEncode(unsignedFields)
  const unsignedPayload = new Uint8Array(1 + unsignedRlp.length)
  unsignedPayload[0] = 0x02
  unsignedPayload.set(unsignedRlp, 1)

  const msgHash = keccak_256(unsignedPayload)
  const sig = secp256k1.sign(msgHash, privBytes, { lowS: true })
  const yParity = BigInt(sig.recovery)

  const signedFields: RlpInput = [
    ...unsignedFields,
    bigintToMinimalBytes(yParity),
    bigintToMinimalBytes(sig.r),
    bigintToMinimalBytes(sig.s),
  ]
  const signedRlp = rlpEncode(signedFields)
  const raw = new Uint8Array(1 + signedRlp.length)
  raw[0] = 0x02
  raw.set(signedRlp, 1)
  return {
    rawHex: bytesToHex(raw),
    txHash: bytesToHex(keccak_256(raw)),
  }
}

function loadEvmPrivKeyInMemory(expectedAddr: string): Uint8Array | null {
  const vaultDir = process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')
  if (!fs.existsSync(vaultDir)) return null
  const vaultFiles = ['gmail_vault.json', 'local_vault.json', 'local_p2_vault.json', 'blindspot_vault.json']
  const want = expectedAddr.toLowerCase()
  for (const vf of vaultFiles) {
    const full = path.join(vaultDir, vf)
    if (!fs.existsSync(full)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as {
        evm?: Record<string, { privhex?: string; priv?: string }>
      }
      const evmMap = parsed.evm ?? {}
      for (const [k, entry] of Object.entries(evmMap)) {
        if (k.toLowerCase() !== want) continue
        const hex = entry.privhex || entry.priv
        if (typeof hex === 'string') {
          const bytes = hexToBytes(hex)
          if (bytes.length === 32 && evmAddressFromPrivBytes(bytes).toLowerCase() === want) {
            return bytes
          }
        }
      }
    } catch {
      continue
    }
  }
  return null
}

async function evmRpc<T = any>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  let lastErr: Error | null = null
  for (let a = 1; a <= 5; a++) {
    try {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) throw new Error(`EVM RPC HTTP ${res.status} on ${method}`)
      const j = (await res.json()) as { result?: T; error?: { code?: number; message?: string } }
      if (j.error) throw new Error(`EVM RPC ${method} (${j.error.code}): ${j.error.message}`)
      return j.result as T
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
      if (a < 5) await sleep(400 * a)
    }
  }
  throw lastErr ?? new Error(`EVM RPC ${method} failed`)
}

// ------------------------------------------------------------------- Solana RPC helpers (429-resilient)
let lastRpcMs = 0
async function solRpc<T = any>(method: string, params: unknown[], skipPace = false): Promise<T> {
  const urls = [RPC_URL, process.env.BACKUP_RPC_URL].filter((u): u is string => Boolean(u))
  let lastErr: Error | null = null
  for (let attempt = 1; attempt <= 10; attempt++) {
    if (!skipPace) {
      const gap = lastRpcMs + 250 - Date.now()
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
          await sleep(Math.min(6_000, 800 * attempt) + Math.floor(Math.random() * 350))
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
            await sleep(Math.min(6_000, 800 * attempt) + Math.floor(Math.random() * 350))
            continue
          }
        }
        throw new Error(msg)
      }
      return j.result as T
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
      if (attempt < 10) {
        await sleep(Math.min(5_000, 700 * attempt) + Math.floor(Math.random() * 300))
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

async function getMultipleAccountsRaw(pubkeys: string[], skipPace = false): Promise<Array<RawAccInfo | null>> {
  const out: Array<RawAccInfo | null> = []
  for (let i = 0; i < pubkeys.length; i += 100) {
    const chunk = pubkeys.slice(i, i + 100)
    const res = await solRpc<{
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
  const lam = await solRpc<number>('getMinimumBalanceForRentExemption', [space])
  rentCache.set(space, lam)
  return lam
}

// ------------------------------------------------------------------- unified Solana v1/v0 verified executor
interface RescueStepResult {
  lane: Rescue50LaneName
  label: string
  splitEligible: boolean
  ok: boolean
  mode: 'DRY_RUN' | 'LIVE'
  format: 'v1' | 'v0' | 'eip1559-relay'
  wireBytes: number
  cuOrGas: number
  simNetSolLamports: bigint
  liveConfirmedSolLamports: bigint
  signature?: string
  relayRequestId?: string
  solanaFillSig?: string
  error?: string
}

async function executeVerifiedSolanaTx(
  conn: ReturnType<typeof createConnection>,
  opts: {
    lane: Rescue50LaneName
    label: string
    splitEligible: boolean
    feePayer: Keypair
    extraSigners?: Keypair[]
    instructions: TransactionInstruction[]
    mustCloseChecks?: PublicKey[]
    mustStayOpenChecks?: PublicKey[]
    cuLimit: number
    priorityFeeLamports: number
    dryRun: boolean
    useV0?: boolean
    luts?: AddressLookupTableAccount[]
  },
): Promise<RescueStepResult> {
  const payerPk = opts.feePayer.publicKey
  const extra = opts.extraSigners ?? []
  const mustClose = opts.mustCloseChecks ?? []
  const mustStayOpen = opts.mustStayOpenChecks ?? []

  const inspectKeys: string[] = [payerPk.toBase58()]
  const addInspect = (pk: PublicKey): number => {
    const s = pk.toBase58()
    let i = inspectKeys.indexOf(s)
    if (i === -1) {
      i = inspectKeys.length
      inspectKeys.push(s)
    }
    return i
  }
  const closeIndices = mustClose.map(addInspect)
  const stayOpenIndices = mustStayOpen.map(addInspect)

  const format: 'v1' | 'v0' = opts.useV0 ? 'v0' : 'v1'
  let lastReason = 'unknown'

  for (let retry = 0; retry < 5; retry++) {
    const bh = await solRpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
      'getLatestBlockhash',
      [{ commitment: 'confirmed' }],
    )
    const blockhash = bh.value.blockhash
    const lastValidBlockHeight = bh.value.lastValidBlockHeight

    let rawBytes: Uint8Array
    let wireBytes: number

    if (opts.useV0) {
      const ixs = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: opts.cuLimit }),
        ComputeBudgetProgram.setComputeUnitPrice({
          microLamports: Math.max(10_000, Math.floor((opts.priorityFeeLamports * 1_000_000) / opts.cuLimit)),
        }),
        ...opts.instructions,
      ]
      const msg = new TransactionMessage({
        payerKey: payerPk,
        recentBlockhash: blockhash,
        instructions: ixs,
      }).compileToV0Message(opts.luts ?? [])
      const vtx = new VersionedTransaction(msg)
      vtx.sign([opts.feePayer, ...extra])
      rawBytes = vtx.serialize()
      wireBytes = rawBytes.length
      if (wireBytes > 1_232) {
        return {
          lane: opts.lane,
          label: opts.label,
          splitEligible: opts.splitEligible,
          ok: false,
          mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
          format,
          wireBytes,
          cuOrGas: 0,
          simNetSolLamports: 0n,
          liveConfirmedSolLamports: 0n,
          error: `V0_WIRE_EXCEEDS_1232 (${wireBytes} B)`,
        }
      }
    } else {
      const compiled = buildV1Transaction({
        feePayer: payerPk,
        signers: [opts.feePayer, ...extra],
        instructions: opts.instructions,
        recentBlockhash: blockhash,
        config: {
          computeUnitLimit: opts.cuLimit,
          priorityFeeLamports: opts.priorityFeeLamports,
          loadedAccountsDataSizeLimit: 67_108_864,
        },
      })
      rawBytes = compiled.serializedTx
      wireBytes = compiled.txBytesLength
      if (wireBytes > RESCUE50_MAX_V1_BYTES || wireBytes > V1_MAX_TX_BYTES) {
        return {
          lane: opts.lane,
          label: opts.label,
          splitEligible: opts.splitEligible,
          ok: false,
          mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
          format,
          wireBytes,
          cuOrGas: 0,
          simNetSolLamports: 0n,
          liveConfirmedSolLamports: 0n,
          error: `V1_WIRE_EXCEEDS_CAP (${wireBytes} B)`,
        }
      }
      const wire = inspectV1TransactionWire(rawBytes)
      if (wire.version !== 1 || wire.feePayer !== payerPk.toBase58()) {
        throw new Error(`Invalid v1 wire header or feePayer`)
      }
      for (let si = 0; si < compiled.signerPubkeys.length; si++) {
        const ok = verifyV1Signature(
          compiled.messageBytes,
          compiled.signatures[si]!,
          new PublicKey(compiled.signerPubkeys[si]!),
        )
        if (!ok) throw new Error(`Local v1 Ed25519 verification failed signer[${si}]`)
      }
    }

    // Tight preBefore -> simulateTransaction(sigVerify: true) -> preAfter bracket
    const preBefore = await getMultipleAccountsRaw(inspectKeys, true)
    const pre331Before = BigInt(preBefore[0]?.lamports ?? 0)

    const simRes = await solRpc<{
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
        splitEligible: opts.splitEligible,
        ok: false,
        mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
        format,
        wireBytes,
        cuOrGas: simVal.unitsConsumed ?? 0,
        simNetSolLamports: 0n,
        liveConfirmedSolLamports: 0n,
        error: `SIM_ERR ${JSON.stringify(simVal.err)} :: ${tail}`,
      }
    }

    if (!Array.isArray(simVal.accounts) || simVal.accounts.length !== inspectKeys.length || !simVal.accounts[0]) {
      return {
        lane: opts.lane,
        label: opts.label,
        splitEligible: opts.splitEligible,
        ok: false,
        mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
        format,
        wireBytes,
        cuOrGas: simVal.unitsConsumed ?? 0,
        simNetSolLamports: 0n,
        liveConfirmedSolLamports: 0n,
        error: `SIM_MISSING_ACCOUNTS`,
      }
    }

    const post331 = BigInt(simVal.accounts[0].lamports)
    const simDelta331 = post331 - pre331Before
    if (post331 < HARD_MIN_POST_SOL_LAMPORTS) {
      return {
        lane: opts.lane,
        label: opts.label,
        splitEligible: opts.splitEligible,
        ok: false,
        mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
        format,
        wireBytes,
        cuOrGas: simVal.unitsConsumed ?? 0,
        simNetSolLamports: simDelta331,
        liveConfirmedSolLamports: 0n,
        error: `POST_331_BELOW_FLOOR (${Number(post331) / 1e9} < 0.25 SOL)`,
      }
    }

    for (const idx of closeIndices) {
      const postLam = simVal.accounts[idx]?.lamports ?? 0
      if (postLam !== 0) {
        return {
          lane: opts.lane,
          label: opts.label,
          splitEligible: opts.splitEligible,
          ok: false,
          mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
          format,
          wireBytes,
          cuOrGas: simVal.unitsConsumed ?? 0,
          simNetSolLamports: simDelta331,
          liveConfirmedSolLamports: 0n,
          error: `ACCOUNT_NOT_CLOSED (${inspectKeys[idx]!.slice(0, 8)} postLam=${postLam})`,
        }
      }
    }

    for (const idx of stayOpenIndices) {
      const postLam = simVal.accounts[idx]?.lamports ?? 0
      if (postLam <= 0) {
        return {
          lane: opts.lane,
          label: opts.label,
          splitEligible: opts.splitEligible,
          ok: false,
          mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
          format,
          wireBytes,
          cuOrGas: simVal.unitsConsumed ?? 0,
          simNetSolLamports: simDelta331,
          liveConfirmedSolLamports: 0n,
          error: `ACTIVE_RIG_ATA_CLOSED_VIOLATION (${inspectKeys[idx]!.slice(0, 8)})`,
        }
      }
    }

    if (simDelta331 <= 0n) {
      return {
        lane: opts.lane,
        label: opts.label,
        splitEligible: opts.splitEligible,
        ok: false,
        mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
        format,
        wireBytes,
        cuOrGas: simVal.unitsConsumed ?? 0,
        simNetSolLamports: simDelta331,
        liveConfirmedSolLamports: 0n,
        error: `NON_POSITIVE_SIM_DELTA (${simDelta331} lam)`,
      }
    }

    if (opts.dryRun) {
      return {
        lane: opts.lane,
        label: opts.label,
        splitEligible: opts.splitEligible,
        ok: true,
        mode: 'DRY_RUN',
        format,
        wireBytes,
        cuOrGas: simVal.unitsConsumed ?? 0,
        simNetSolLamports: simDelta331,
        liveConfirmedSolLamports: 0n,
      }
    }

    // LIVE BROADCAST
    const sig = await solRpc<string>(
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
        splitEligible: opts.splitEligible,
        ok: false,
        mode: 'LIVE',
        format,
        wireBytes,
        cuOrGas: simVal.unitsConsumed ?? 0,
        simNetSolLamports: simDelta331,
        liveConfirmedSolLamports: 0n,
        signature: sig,
        error: `ONCHAIN_ERR ${JSON.stringify(conf.err)}`,
      }
    }
    return {
      lane: opts.lane,
      label: opts.label,
      splitEligible: opts.splitEligible,
      ok: true,
      mode: 'LIVE',
      format,
      wireBytes,
      cuOrGas: simVal.unitsConsumed ?? 0,
      simNetSolLamports: simDelta331,
      liveConfirmedSolLamports: simDelta331,
      signature: sig,
    }
  }

  return {
    lane: opts.lane,
    label: opts.label,
    splitEligible: opts.splitEligible,
    ok: false,
    mode: opts.dryRun ? 'DRY_RUN' : 'LIVE',
    format,
    wireBytes: 0,
    cuOrGas: 0,
    simNetSolLamports: 0n,
    liveConfirmedSolLamports: 0n,
    error: lastReason,
  }
}

// ------------------------------------------------------------------- Jupiter swap builder (NEVER touches 331n WSOL ATA!)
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

let lastJupMs = 0
async function paceJupiter(): Promise<void> {
  const gap = lastJupMs + 1_350 - Date.now()
  if (gap > 0) await sleep(gap)
  lastJupMs = Date.now()
}

async function fetchJupSwapToEphemWsol(args: {
  inputMint: string
  amount: bigint
  userPublicKey: string
  ephemWsol: PublicKey
  maxAccounts?: number
  slippageBps?: number
}): Promise<{ outAmount: bigint; instructions: TransactionInstruction[]; luts: AddressLookupTableAccount[] } | null> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY
  const maxAccParam = args.maxAccounts ? `&maxAccounts=${args.maxAccounts}` : ''
  const slip = args.slippageBps ?? 350
  const canonicalWsol = getAssociatedTokenAddressSync(
    WSOL_MINT,
    new PublicKey(args.userPublicKey),
    false,
    TOKEN_PROGRAM_ID,
  ).toBase58()

  for (let a = 0; a < 6; a++) {
    try {
      await paceJupiter()
      const qUrl = `https://api.jup.ag/swap/v1/quote?inputMint=${args.inputMint}&outputMint=${WSOL_MINT.toBase58()}&amount=${args.amount.toString()}&slippageBps=${slip}${maxAccParam}`
      const qRes = await fetch(qUrl, { headers, signal: AbortSignal.timeout(15_000) })
      if (qRes.status === 429 || qRes.status >= 500) {
        await sleep(1_500 * (a + 1))
        continue
      }
      if (!qRes.ok) return null
      const quote = (await qRes.json()) as { outAmount?: string }
      const outAmount = BigInt(quote.outAmount ?? '0')
      if (outAmount <= 0n) return null

      await paceJupiter()
      const sRes = await fetch('https://api.jup.ag/swap/v1/swap-instructions', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          quoteResponse: quote,
          userPublicKey: args.userPublicKey,
          wrapAndUnwrapSol: false,
          useSharedAccounts: true, // SharedAccountsRoute -> routes via Jup program accounts, ZERO touch on 331n canonical WSOL ATA!
          destinationTokenAccount: args.ephemWsol.toBase58(),
          dynamicComputeUnitLimit: false,
        }),
        signal: AbortSignal.timeout(15_000),
      })
      if (sRes.status === 429 || sRes.status >= 500) {
        await sleep(1_500 * (a + 1))
        continue
      }
      if (!sRes.ok) return null
      const sj = (await sRes.json()) as {
        setupInstructions?: JupSwapIxRaw[]
        swapInstruction?: JupSwapIxRaw
        addressLookupTableAddresses?: string[]
      }
      if (!sj.swapInstruction) return null

      const ixs: TransactionInstruction[] = []
      for (const s of sj.setupInstructions ?? []) {
        // Hard guard: never create/touch 331n's canonical WSOL ATA!
        if (s.accounts.some((ac) => ac.pubkey === canonicalWsol)) continue
        ixs.push(toTxIx(s))
      }
      const swapIx = toTxIx(sj.swapInstruction)
      if (swapIx.keys.some((k) => k.pubkey.toBase58() === canonicalWsol)) {
        throw new Error(`CANONICAL_WSOL_GUARD_TRIGGERED on ${args.inputMint}`)
      }
      ixs.push(swapIx)

      const luts: AddressLookupTableAccount[] = []
      if ((sj.addressLookupTableAddresses ?? []).length > 0) {
        const infos = await getMultipleAccountsRaw(sj.addressLookupTableAddresses!)
        for (let i = 0; i < sj.addressLookupTableAddresses!.length; i++) {
          const info = infos[i]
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
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('CANONICAL_WSOL_GUARD')) throw e
      await sleep(1_200 * (a + 1))
    }
  }
  return null
}

// ------------------------------------------------------------------- Lane 1: EVM Relay.link Bridge (Unichain + Optimism -> 331n)
async function runLaneEvmRelay(args: CliArgs): Promise<RescueStepResult[]> {
  const results: RescueStepResult[] = []
  const privBytes = loadEvmPrivKeyInMemory(EVM_SOURCE_ADDR)
  if (!privBytes) {
    log(`[evm-relay] SKIP: EVM signer key unavailable in vault`)
    return results
  }

  for (const t of EVM_RELAY_TARGETS) {
    const balHex = await evmRpc<string>(t.rpcUrl, 'eth_getBalance', [EVM_SOURCE_ADDR, 'latest'])
    const balWei = BigInt(balHex)
    if (balWei < t.minBridgeWei + t.minReserveWei) {
      log(`[evm-relay] SKIP ${t.id}: balance ${(Number(balWei) / 1e18).toFixed(6)} ETH below bridge threshold`)
      continue
    }

    const [nonceHex, gasPriceHex, priorityHex] = await Promise.all([
      evmRpc<string>(t.rpcUrl, 'eth_getTransactionCount', [EVM_SOURCE_ADDR, 'pending']),
      evmRpc<string>(t.rpcUrl, 'eth_gasPrice', []),
      evmRpc<string>(t.rpcUrl, 'eth_maxPriorityFeePerGas', []).catch(() => '0x3b9aca00'), // fallback 1 gwei
    ])
    const nonce = BigInt(nonceHex)
    const baseGasPrice = BigInt(gasPriceHex)
    const maxPriorityFee = BigInt(priorityHex) > 0n ? BigInt(priorityHex) : 1_000_000n
    const maxFeePerGas = baseGasPrice * 2n + maxPriorityFee

    // Conservative reserve for L2 gas + L1 data fee so eth_call & live broadcast ALWAYS succeed
    const gasReserve = t.minReserveWei > maxFeePerGas * 120_000n ? t.minReserveWei : maxFeePerGas * 120_000n
    const bridgeAmountWei = balWei - gasReserve
    if (bridgeAmountWei < t.minBridgeWei) {
      log(`[evm-relay] SKIP ${t.id}: bridgeAmountWei ${bridgeAmountWei} below min`)
      continue
    }

    // Request sanctioned Relay.link quote strictly locked to recipient = 331n native SOL
    const qRes = await fetch(RELAY_QUOTE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        user: EVM_SOURCE_ADDR,
        originChainId: t.chainId,
        destinationChainId: RELAY_SOLANA_CHAIN_ID,
        originCurrency: '0x0000000000000000000000000000000000000000',
        destinationCurrency: RELAY_SOL_NATIVE,
        amount: bridgeAmountWei.toString(),
        tradeType: 'EXACT_INPUT',
        recipient: SAFE_RECIPIENT_331.toBase58(),
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!qRes.ok) {
      results.push({
        lane: 'evm-relay',
        label: t.id,
        splitEligible: true,
        ok: false,
        mode: args.dryRun ? 'DRY_RUN' : 'LIVE',
        format: 'eip1559-relay',
        wireBytes: 0,
        cuOrGas: 0,
        simNetSolLamports: 0n,
        liveConfirmedSolLamports: 0n,
        error: `RELAY_QUOTE_HTTP_${qRes.status}`,
      })
      continue
    }
    const q = (await qRes.json()) as {
      steps?: Array<{
        requestId?: string
        items?: Array<{
          data?: {
            from?: string
            to?: string
            data?: string
            value?: string
            chainId?: number
            gas?: string
            maxFeePerGas?: string
            maxPriorityFeePerGas?: string
          }
        }>
      }>
      details?: {
        recipient?: string
        currencyOut?: {
          amount?: string
          currency?: { chainId?: number; address?: string }
        }
      }
    }

    // Hard destination & currency assertion!
    const destRecipient = q.details?.recipient
    const outChain = q.details?.currencyOut?.currency?.chainId
    const outAddr = q.details?.currencyOut?.currency?.address
    const outLamports = BigInt(q.details?.currencyOut?.amount ?? '0')
    if (
      destRecipient !== SAFE_RECIPIENT_331.toBase58() ||
      outChain !== RELAY_SOLANA_CHAIN_ID ||
      outAddr !== RELAY_SOL_NATIVE ||
      outLamports < t.minOutLamports
    ) {
      results.push({
        lane: 'evm-relay',
        label: t.id,
        splitEligible: true,
        ok: false,
        mode: args.dryRun ? 'DRY_RUN' : 'LIVE',
        format: 'eip1559-relay',
        wireBytes: 0,
        cuOrGas: 0,
        simNetSolLamports: outLamports,
        liveConfirmedSolLamports: 0n,
        error: `RELAY_DEST_OR_OUT_MISMATCH (recip=${destRecipient} out=${outLamports})`,
      })
      continue
    }

    const step0 = q.steps?.[0]
    const requestId = step0?.requestId
    const txData = step0?.items?.[0]?.data
    if (!txData?.to || !txData?.value || txData.chainId !== t.chainId) {
      results.push({
        lane: 'evm-relay',
        label: t.id,
        splitEligible: true,
        ok: false,
        mode: args.dryRun ? 'DRY_RUN' : 'LIVE',
        format: 'eip1559-relay',
        wireBytes: 0,
        cuOrGas: 0,
        simNetSolLamports: outLamports,
        liveConfirmedSolLamports: 0n,
        error: `RELAY_MISSING_TX_STEP`,
      })
      continue
    }

    const txValue = BigInt(txData.value)
    const callData = txData.data || '0x'

    // Pre-simulate EVM call on live chain RPC via eth_call + eth_estimateGas!
    let estGas = 21_000n
    try {
      await evmRpc<string>(t.rpcUrl, 'eth_call', [
        { from: EVM_SOURCE_ADDR, to: txData.to, value: `0x${txValue.toString(16)}`, data: callData },
        'latest',
      ])
      const estHex = await evmRpc<string>(t.rpcUrl, 'eth_estimateGas', [
        { from: EVM_SOURCE_ADDR, to: txData.to, value: `0x${txValue.toString(16)}`, data: callData },
      ])
      estGas = (BigInt(estHex) * 130n) / 100n
      if (estGas < 21_000n) estGas = 21_000n
    } catch (e) {
      results.push({
        lane: 'evm-relay',
        label: t.id,
        splitEligible: true,
        ok: false,
        mode: args.dryRun ? 'DRY_RUN' : 'LIVE',
        format: 'eip1559-relay',
        wireBytes: 0,
        cuOrGas: 0,
        simNetSolLamports: outLamports,
        liveConfirmedSolLamports: 0n,
        error: `EVM_SIM_ERR: ${e instanceof Error ? e.message : String(e)}`,
      })
      continue
    }

    const finalMaxPriority = txData.maxPriorityFeePerGas
      ? BigInt(txData.maxPriorityFeePerGas) > maxPriorityFee
        ? BigInt(txData.maxPriorityFeePerGas)
        : maxPriorityFee
      : maxPriorityFee
    const finalMaxFee = txData.maxFeePerGas
      ? BigInt(txData.maxFeePerGas) > maxFeePerGas
        ? BigInt(txData.maxFeePerGas)
        : maxFeePerGas
      : maxFeePerGas

    if (txValue + estGas * finalMaxFee > balWei) {
      results.push({
        lane: 'evm-relay',
        label: t.id,
        splitEligible: true,
        ok: false,
        mode: args.dryRun ? 'DRY_RUN' : 'LIVE',
        format: 'eip1559-relay',
        wireBytes: 0,
        cuOrGas: Number(estGas),
        simNetSolLamports: outLamports,
        liveConfirmedSolLamports: 0n,
        error: `EVM_INSUFFICIENT_FUNDS_FOR_GAS (${txValue} + ${estGas * finalMaxFee} > ${balWei})`,
      })
      continue
    }

    // Build & locally sign EIP-1559 raw tx (verifying signing pipeline even under DRY_RUN=1!)
    const signed = signEip1559Tx(
      {
        chainId: BigInt(t.chainId),
        nonce,
        maxPriorityFeePerGas: finalMaxPriority,
        maxFeePerGas: finalMaxFee,
        gasLimit: estGas,
        to: txData.to,
        value: txValue,
        data: callData,
      },
      privBytes,
    )
    const wireBytes = (signed.rawHex.length - 2) / 2

    if (args.dryRun) {
      results.push({
        lane: 'evm-relay',
        label: t.id,
        splitEligible: true,
        ok: true,
        mode: 'DRY_RUN',
        format: 'eip1559-relay',
        wireBytes,
        cuOrGas: Number(estGas),
        simNetSolLamports: outLamports,
        liveConfirmedSolLamports: 0n,
        relayRequestId: requestId,
      })
      continue
    }

    // LIVE BROADCAST on EVM L2
    const evmTxHash = await evmRpc<string>(t.rpcUrl, 'eth_sendRawTransaction', [signed.rawHex])
    log(`[evm-relay] Broadcast ${t.id}: evmTx=${evmTxHash} requestId=${requestId ?? '?'}`)

    // Poll EVM receipt (up to 60s)
    let evmConfirmed = false
    for (let i = 0; i < 30; i++) {
      const rec = await evmRpc<{ status?: string } | null>(t.rpcUrl, 'eth_getTransactionReceipt', [evmTxHash])
      if (rec && rec.status) {
        if (rec.status !== '0x1') {
          results.push({
            lane: 'evm-relay',
            label: t.id,
            splitEligible: true,
            ok: false,
            mode: 'LIVE',
            format: 'eip1559-relay',
            wireBytes,
            cuOrGas: Number(estGas),
            simNetSolLamports: outLamports,
            liveConfirmedSolLamports: 0n,
            signature: evmTxHash,
            relayRequestId: requestId,
            error: `EVM_TX_REVERTED (status=${rec.status})`,
          })
          break
        }
        evmConfirmed = true
        break
      }
      await sleep(2_000)
    }
    if (!evmConfirmed) {
      if (!results.some((r) => r.label === t.id && r.signature === evmTxHash)) {
        results.push({
          lane: 'evm-relay',
          label: t.id,
          splitEligible: true,
          ok: false,
          mode: 'LIVE',
          format: 'eip1559-relay',
          wireBytes,
          cuOrGas: Number(estGas),
          simNetSolLamports: outLamports,
          liveConfirmedSolLamports: 0n,
          signature: evmTxHash,
          relayRequestId: requestId,
          error: `EVM_RECEIPT_TIMEOUT`,
        })
      }
      continue
    }

    // Poll Relay.link fill status & verify Solana receipt on 331n (up to 90s!)
    let solFillSig: string | undefined
    let verifiedSolReceived = 0n
    if (requestId) {
      for (let i = 0; i < 45; i++) {
        try {
          const stRes = await fetch(`${RELAY_STATUS_URL}?requestId=${encodeURIComponent(requestId)}`, {
            signal: AbortSignal.timeout(10_000),
          })
          if (stRes.ok) {
            const st = (await stRes.json()) as {
              status?: string
              txHashes?: string[]
              outTxs?: Array<{ hash?: string }>
            }
            if (st.status === 'success') {
              const cand = [
                ...(st.txHashes ?? []),
                ...((st.outTxs ?? []).map((x) => x.hash).filter((h): h is string => Boolean(h))),
              ]
              const solHash = cand.find((h) => !h.startsWith('0x') && h.length >= 64)
              if (solHash) {
                solFillSig = solHash
                break
              }
            }
            if (st.status === 'failure' || st.status === 'refund') {
              results.push({
                lane: 'evm-relay',
                label: t.id,
                splitEligible: true,
                ok: false,
                mode: 'LIVE',
                format: 'eip1559-relay',
                wireBytes,
                cuOrGas: Number(estGas),
                simNetSolLamports: outLamports,
                liveConfirmedSolLamports: 0n,
                signature: evmTxHash,
                relayRequestId: requestId,
                error: `RELAY_STATUS_${st.status}`,
              })
              solFillSig = 'FAILED'
              break
            }
          }
        } catch {}
        await sleep(2_000)
      }
    }
    if (solFillSig === 'FAILED') continue

    // Verify exact lamports received by 331n directly from the confirmed Solana fill tx (legacy + v0 ALT safe!)
    if (solFillSig) {
      for (let i = 0; i < 15; i++) {
        const tx = await solRpc<{
          transaction?: { message?: { accountKeys?: string[] } }
          meta?: {
            err?: unknown
            preBalances?: number[]
            postBalances?: number[]
            loadedAddresses?: { writable?: string[]; readonly?: string[] }
          }
        } | null>('getTransaction', [solFillSig, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }])
        if (tx?.meta && tx.meta.err === null) {
          const allKeys = [
            ...(tx.transaction?.message?.accountKeys ?? []),
            ...(tx.meta.loadedAddresses?.writable ?? []),
            ...(tx.meta.loadedAddresses?.readonly ?? []),
          ]
          const idx331 = allKeys.indexOf(SAFE_RECIPIENT_331.toBase58())
          if (idx331 >= 0 && tx.meta.preBalances && tx.meta.postBalances) {
            const delta = BigInt(tx.meta.postBalances[idx331]! - tx.meta.preBalances[idx331]!)
            if (delta > 0n) verifiedSolReceived = delta
          }
          break
        }
        await sleep(2_000)
      }
    }

    results.push({
      lane: 'evm-relay',
      label: t.id,
      splitEligible: true,
      ok: verifiedSolReceived > 0n,
      mode: 'LIVE',
      format: 'eip1559-relay',
      wireBytes,
      cuOrGas: Number(estGas),
      simNetSolLamports: outLamports,
      liveConfirmedSolLamports: verifiedSolReceived,
      signature: evmTxHash,
      relayRequestId: requestId,
      solanaFillSig: solFillSig,
      error: verifiedSolReceived > 0n ? undefined : `SOLANA_FILL_UNVERIFIED (fillSig=${solFillSig ?? 'none'})`,
    })
  }

  return results
}

// ------------------------------------------------------------------- Lane 2 & 4: Jupiter swaps on 331n
async function run331nSwapLane(
  conn: ReturnType<typeof createConnection>,
  manager: Keypair,
  args: CliArgs,
  opts: {
    lane: 'nonrig-swaps' | 'rig-change-rebalance'
    targets: ReadonlyArray<{ id: string; mint: string; minOutLamports: bigint }>
    closeSourceAta: boolean
    splitEligible: boolean
  },
): Promise<RescueStepResult[]> {
  const results: RescueStepResult[] = []
  const tokRent = await getRentExempt(165)

  for (const t of opts.targets) {
    if (isMintProtected(t.mint)) {
      log(`[${opts.lane}] BLOCKED ${t.id}: protected mint`)
      continue
    }
    const mintPk = new PublicKey(t.mint)
    const ataPk = getAssociatedTokenAddressSync(mintPk, manager.publicKey, false, TOKEN_PROGRAM_ID)
    const [ataInfo] = await getMultipleAccountsRaw([ataPk.toBase58()])
    if (!ataInfo || ataInfo.owner !== TOKEN_PROGRAM_ID.toBase58() || ataInfo.data.length < 72) {
      log(`[${opts.lane}] SKIP ${t.id}: ATA absent`)
      continue
    }
    const bal = ataInfo.data.readBigUInt64LE(64)
    if (bal === 0n) {
      log(`[${opts.lane}] SKIP ${t.id}: zero balance`)
      continue
    }

    // Try standard quote, compacting maxAccounts=28 if v0 exceeds 1,232 B
    let stepRes: RescueStepResult | null = null
    for (const maxAccounts of [undefined, 28, 22]) {
      const ephemWsol = Keypair.generate()
      const jup = await fetchJupSwapToEphemWsol({
        inputMint: t.mint,
        amount: bal,
        userPublicKey: manager.publicKey.toBase58(),
        ephemWsol: ephemWsol.publicKey,
        maxAccounts,
      })
      if (!jup || jup.outAmount < t.minOutLamports) {
        log(`[${opts.lane}] SKIP ${t.id}: Jupiter out ${jup?.outAmount ?? 0n} < min ${t.minOutLamports}`)
        stepRes = null
        break
      }

      const ixs: TransactionInstruction[] = [
        SystemProgram.createAccount({
          fromPubkey: manager.publicKey,
          newAccountPubkey: ephemWsol.publicKey,
          lamports: tokRent,
          space: 165,
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeAccount3Instruction(ephemWsol.publicKey, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM_ID),
        ...jup.instructions,
      ]
      const mustClose: PublicKey[] = [ephemWsol.publicKey]
      const mustStayOpen: PublicKey[] = []
      if (opts.closeSourceAta) {
        ixs.push(createCloseAccountInstruction(ataPk, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM_ID))
        mustClose.push(ataPk)
      } else {
        mustStayOpen.push(ataPk)
      }
      ixs.push(createCloseAccountInstruction(ephemWsol.publicKey, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM_ID))

      stepRes = await executeVerifiedSolanaTx(conn, {
        lane: opts.lane,
        label: t.id,
        splitEligible: opts.splitEligible,
        feePayer: manager,
        extraSigners: [ephemWsol],
        instructions: ixs,
        mustCloseChecks: mustClose,
        mustStayOpenChecks: mustStayOpen,
        cuLimit: 350_000,
        priorityFeeLamports: args.priorityFeeLamports,
        dryRun: args.dryRun,
        useV0: true,
        luts: jup.luts,
      })
      if (stepRes.ok || !stepRes.error?.startsWith('V0_WIRE_EXCEEDS_1232')) break
    }

    if (stepRes) results.push(stepRes)
  }

  return results
}

// ------------------------------------------------------------------- Lane 3: Dead $0 Non-Rig T22 Burns + 3 Empty Non-Rig ATAs
async function runLaneNonRigBurnsAndEmpties(
  conn: ReturnType<typeof createConnection>,
  manager: Keypair,
  args: CliArgs,
): Promise<RescueStepResult[]> {
  const results: RescueStepResult[] = []

  // 3A. Verify every single one of the 13 $0 dead non-rig T22 ATAs live on-chain before burning!
  const burnItems: Array<{ ata: PublicKey; mint: PublicKey; amount: bigint }> = []
  const t22Atas = DEAD_NONRIG_T22_MINTS.map((m) => ({
    mint: new PublicKey(m),
    ata: getAssociatedTokenAddressSync(new PublicKey(m), manager.publicKey, false, TOKEN_2022_PROGRAM_ID),
  }))

  for (const item of t22Atas) {
    if (isMintProtected(item.mint.toBase58())) continue
    const parsed = await solRpc<{
      value: {
        lamports: number
        owner: string
        data: { parsed?: { info?: { mint: string; owner: string; state: string; tokenAmount: { amount: string }; extensions?: Array<{ extension: string; state?: { withheldAmount?: string } }> } } }
      } | null
    }>('getAccountInfo', [item.ata.toBase58(), { encoding: 'jsonParsed', commitment: 'confirmed' }])
    const val = parsed?.value
    if (!val || val.owner !== TOKEN_2022_PROGRAM_ID.toBase58()) continue
    const info = val.data?.parsed?.info
    if (!info || info.owner !== manager.publicKey.toBase58() || info.mint !== item.mint.toBase58()) continue
    const exts = info.extensions ?? []
    const isConf = exts.some((e) => e.extension === 'confidentialTransferAccount')
    const tf = exts.find((e) => e.extension === 'transferFeeAmount')
    const withheld = BigInt(tf?.state?.withheldAmount ?? '0')
    if (info.state === 'frozen' || isConf || withheld > 0n) {
      log(`[nonrig-burns-empties] SKIP ${item.mint.toBase58().slice(0, 8)}: frozen/conf/withheld`)
      continue
    }
    const amt = BigInt(info.tokenAmount.amount)
    burnItems.push({ ata: item.ata, mint: item.mint, amount: amt })
  }

  // Batch up to 8 burn+close pairs per Solana v1 tx!
  for (let i = 0; i < burnItems.length; i += 8) {
    const chunk = burnItems.slice(i, i + 8)
    const ixs: TransactionInstruction[] = []
    const closes: PublicKey[] = []
    for (const c of chunk) {
      if (c.amount > 0n) {
        ixs.push(createBurnInstruction(c.ata, c.mint, manager.publicKey, c.amount, [], TOKEN_2022_PROGRAM_ID))
      }
      ixs.push(createCloseAccountInstruction(c.ata, manager.publicKey, manager.publicKey, [], TOKEN_2022_PROGRAM_ID))
      closes.push(c.ata)
    }
    const res = await executeVerifiedSolanaTx(conn, {
      lane: 'nonrig-burns-empties',
      label: `dead-t22-batch-${Math.floor(i / 8) + 1}(${chunk.length}x)`,
      splitEligible: true,
      feePayer: manager,
      instructions: ixs,
      mustCloseChecks: closes,
      cuLimit: 30_000 + chunk.length * 20_000,
      priorityFeeLamports: args.priorityFeeLamports,
      dryRun: args.dryRun,
      useV0: false,
    })
    results.push(res)
  }

  // 3B. Close the 3 genuinely unused empty non-rig ATAs (9srmF1LG & 4trHzxXe strictly excluded!)
  const emptyCloses: Array<{ ata: PublicKey; prog: PublicKey; label: string }> = []
  const empInfos = await getMultipleAccountsRaw(EMPTY_NONRIG_ATA_TARGETS.map((e) => e.ata))
  for (let i = 0; i < EMPTY_NONRIG_ATA_TARGETS.length; i++) {
    const t = EMPTY_NONRIG_ATA_TARGETS[i]!
    const info = empInfos[i]
    if (!info || info.data.length < 72) continue
    const mintStr = new PublicKey(info.data.subarray(0, 32)).toBase58()
    const ownerStr = new PublicKey(info.data.subarray(32, 64)).toBase58()
    const amt = info.data.readBigUInt64LE(64)
    if (ownerStr !== manager.publicKey.toBase58() || amt !== 0n || isMintProtected(mintStr)) continue
    emptyCloses.push({ ata: new PublicKey(t.ata), prog: t.prog, label: t.label })
  }

  if (emptyCloses.length > 0) {
    const ixs = emptyCloses.map((e) =>
      createCloseAccountInstruction(e.ata, manager.publicKey, manager.publicKey, [], e.prog),
    )
    const res = await executeVerifiedSolanaTx(conn, {
      lane: 'nonrig-burns-empties',
      label: `empty-nonrig-atas(${emptyCloses.length}x)`,
      splitEligible: true,
      feePayer: manager,
      instructions: ixs,
      mustCloseChecks: emptyCloses.map((e) => e.ata),
      cuLimit: 30_000 + emptyCloses.length * 10_000,
      priorityFeeLamports: args.priorityFeeLamports,
      dryRun: args.dryRun,
      useV0: false,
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

  const [pre331] = await getMultipleAccountsRaw([manager.publicKey.toBase58()])
  const startSol = (pre331?.lamports ?? 0) / LAMPORTS_PER_SOL
  log(
    `[rescue50 v${RESCUE50_VERSION}] mode=${args.dryRun ? 'DRY-RUN (ZERO MUTATION)' : 'LIVE BROADCAST'} lanes=${[...args.lanes].join(',')} start331=${startSol.toFixed(6)} SOL`,
  )

  const allResults: RescueStepResult[] = []
  if (args.lanes.has('evm-relay')) {
    allResults.push(...(await runLaneEvmRelay(args)))
  }
  if (args.lanes.has('nonrig-swaps')) {
    allResults.push(
      ...(await run331nSwapLane(conn, manager, args, {
        lane: 'nonrig-swaps',
        targets: NONRIG_SWAP_TARGETS,
        closeSourceAta: true,
        splitEligible: true,
      })),
    )
  }
  if (args.lanes.has('nonrig-burns-empties')) {
    allResults.push(...(await runLaneNonRigBurnsAndEmpties(conn, manager, args)))
  }
  if (args.lanes.has('rig-change-rebalance')) {
    allResults.push(
      ...(await run331nSwapLane(conn, manager, args, {
        lane: 'rig-change-rebalance',
        targets: RIG_CHANGE_REBALANCE_TARGETS,
        closeSourceAta: false, // STRICT: KEEP ALL 6 ACTIVE-RIG ATAs OPEN!
        splitEligible: false, // STRICT: ZERO 1% SPLIT ON INTERNAL ACTIVE-RIG REBALANCE!
      })),
    )
  }

  let okCount = 0
  let failCount = 0
  let simSplitEligibleLam = 0n
  let simRebalLam = 0n
  let liveSplitEligibleLam = 0n
  let liveRebalLam = 0n

  for (const r of allResults) {
    if (r.ok) {
      okCount++
      if (r.splitEligible) {
        simSplitEligibleLam += r.simNetSolLamports
        liveSplitEligibleLam += r.liveConfirmedSolLamports
      } else {
        simRebalLam += r.simNetSolLamports
        liveRebalLam += r.liveConfirmedSolLamports
      }
    } else {
      failCount++
    }
    const solVal = (Number(r.mode === 'LIVE' ? r.liveConfirmedSolLamports : r.simNetSolLamports) / 1e9).toFixed(6)
    log(
      `  [${r.ok ? 'OK' : 'FAIL'}] [${r.lane}${r.splitEligible ? ':1%-split' : ':0%-rebal'}] ${r.label} (${r.format}, ${r.wireBytes}B, cu/gas=${r.cuOrGas}) net331=${solVal} SOL${r.signature ? ` sig=${r.signature}` : ''}${r.solanaFillSig ? ` solFill=${r.solanaFillSig}` : ''}${r.error ? ` err=${r.error}` : ''}`,
    )
  }

  // Accrue 1% proceeds split STRICTLY on live-confirmed external rescue lanes (NEVER on rig-change-rebalance!)
  let splitReceipt: unknown = null
  if (!args.dryRun && liveSplitEligibleLam > 0n) {
    const idempKey = `rescue50-${allResults
      .filter((r) => r.ok && r.splitEligible && (r.solanaFillSig || r.signature))
      .map((r) => (r.solanaFillSig || r.signature)!.slice(0, 8))
      .join('-')}`
    splitReceipt = await recordAndFlushProceedsSplit({
      conn,
      manager,
      source: RESCUE50_PROCEEDS_SOURCE,
      grossLamports: liveSplitEligibleLam,
      bps: PROCEEDS_SPLIT_BPS,
      label: 'idle-331n-evm-relay-rescue',
      idempotencyKey: idempKey,
      dryRun: false,
    })
  }

  const [post331] = await getMultipleAccountsRaw([manager.publicKey.toBase58()])
  const endSol = (post331?.lamports ?? 0) / LAMPORTS_PER_SOL

  const summary = {
    version: RESCUE50_VERSION,
    timestampUtc: new Date().toISOString(),
    mode: args.dryRun ? 'DRY_RUN' : 'LIVE',
    txCount: allResults.length,
    okCount,
    failCount,
    simSplitEligibleSol: Number(simSplitEligibleLam) / 1e9,
    simRebalanceSol: Number(simRebalLam) / 1e9,
    simTotalSol: Number(simSplitEligibleLam + simRebalLam) / 1e9,
    liveSplitEligibleSol: Number(liveSplitEligibleLam) / 1e9,
    liveRebalanceSol: Number(liveRebalLam) / 1e9,
    liveTotalSol: Number(liveSplitEligibleLam + liveRebalLam) / 1e9,
    start331Sol: startSol,
    end331Sol: endSol,
    splitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
    splitBps: PROCEEDS_SPLIT_BPS,
    splitReceipt,
    results: allResults,
  }

  // STRICT: ZERO state-file writes under DRY_RUN=1!
  if (!args.dryRun) {
    writeJsonAtomic(RESCUE50_STATE_FILE, summary)
  }

  log(
    `[rescue50 SUMMARY] mode=${summary.mode} ok=${okCount}/${allResults.length} fail=${failCount} splitEligibleSOL=${(args.dryRun ? summary.simSplitEligibleSol : summary.liveSplitEligibleSol).toFixed(6)} rebalanceSOL=${(args.dryRun ? summary.simRebalanceSol : summary.liveRebalanceSol).toFixed(6)} totalSOL=${(args.dryRun ? summary.simTotalSol : summary.liveTotalSol).toFixed(6)} end331=${endSol.toFixed(6)} SOL`,
  )
  if (failCount > 0) process.exit(1)
}

if (import.meta.main) {
  main().catch((e) => {
    console.error('[rescue50 FATAL]', e instanceof Error ? e.message : String(e))
    process.exit(1)
  })
}
