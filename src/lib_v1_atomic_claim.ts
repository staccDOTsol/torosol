import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  ATA_PROGRAM,
  STATE_DIR,
  TOKEN_PROGRAM,
  WSOL_MINT,
} from './config'
import { deriveAta } from './whirlpool'

const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const B58_MAP = new Int16Array(128).fill(-1)
for (let i = 0; i < B58_ALPHABET.length; i++) B58_MAP[B58_ALPHABET.charCodeAt(i)] = i

function bs58Encode(bytes: Uint8Array): string {
  let zeros = 0
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++
  let n = 0n
  for (let i = zeros; i < bytes.length; i++) n = (n << 8n) | BigInt(bytes[i]!)
  let chars = ''
  while (n > 0n) {
    chars = B58_ALPHABET[Number(n % 58n)]! + chars
    n /= 58n
  }
  return '1'.repeat(zeros) + chars
}

function bs58Decode(str: string): Uint8Array {
  if (!str) return new Uint8Array(0)
  let zeros = 0
  while (zeros < str.length && str[zeros] === '1') zeros++
  let n = 0n
  for (let i = zeros; i < str.length; i++) {
    const code = str.charCodeAt(i)
    const digit = code < 128 ? B58_MAP[code]! : -1
    if (digit < 0) throw new Error(`Invalid base58 character at index ${i}`)
    n = n * 58n + BigInt(digit)
  }
  const bytes: number[] = []
  while (n > 0n) {
    bytes.push(Number(n & 0xffn))
    n >>= 8n
  }
  const out = new Uint8Array(zeros + bytes.length)
  for (let i = 0; i < bytes.length; i++) out[zeros + i] = bytes[bytes.length - 1 - i]!
  return out
}

// ---------------------------------------------------------------------------
// Constants — Meteora DAMM v1 & Adversarial-Safe 89VB5Umv Config
// ---------------------------------------------------------------------------

export const METEORA_DAMM_V1_PROGRAM = new PublicKey('Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB')
export const METEORA_DYNAMIC_VAULT_PROGRAM = new PublicKey('24Uqj9JCLxUeoC3hGfh5W3s9FM9uCHDS2SG3LYwBpyTi')

export const USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
export const USDT_MINT = new PublicKey('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB')

/** Safe operator feePayer + recipient wallet (~/hooked.json -> 331nEBz4...) */
export const SAFE_RECIPIENT_331 = new PublicKey('331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth')

/** Compromised LockEscrow owner (NEVER fund with SOL; NEVER leave tokens in its ATAs!) */
export const LEAKED_OWNER_89VB = new PublicKey('89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY')

/** Flagship 89VB5Umv Meteora DAMM v1 LockEscrow pools ($6.2k USDC/SOL + $5.5k USDT/SOL) */
export const METEORA_89VB_POOLS = [
  {
    id: 'usdc-sol',
    label: 'Meteora DAMM v1 USDC/SOL (8Pnv6wtW)',
    pool: new PublicKey('8Pnv6wtWLc2ChUQpCvUUqHpJTJCbAdaufDfwzdA7bXNj'),
    tokenASymbol: 'USDC',
    tokenBSymbol: 'SOL',
    tokenADecimals: 6,
    tokenBDecimals: 9,
  },
  {
    id: 'usdt-sol',
    label: 'Meteora DAMM v1 USDT/SOL (GMHYkP8i)',
    pool: new PublicKey('GMHYkP8imvLHb4BmH68rpoj8stbpJ7JXPEUaBeaAUUHJ'),
    tokenASymbol: 'USDT',
    tokenBSymbol: 'SOL',
    tokenADecimals: 6,
    tokenBDecimals: 9,
  },
] as const

// Anchor discriminators verified against live mainnet Meteora DAMM v1 txs
const DISC_METEORA_CLAIM_FEE = Buffer.from('a9204f8988e84689', 'hex')
const DISC_METEORA_SWAP = Buffer.from('f8c69e91e17587c8', 'hex')

const U64_MAX = 0xffff_ffff_ffff_ffffn

// Solana Transaction v1 (SIMD-0385) limits & config bitmask constants
export const V1_VERSION_PREFIX = 0x81
export const V1_MAX_TX_BYTES = 4_096
export const V1_CFG_PRIORITY_FEE = 0x03 // bits 0..1 -> u64le total priority fee in lamports
export const V1_CFG_CU_LIMIT = 0x04 // bit 2 -> u32le compute unit limit
export const V1_CFG_LOADED_ACCOUNTS_DATA_SIZE = 0x08 // bit 3 -> u32le max loaded account bytes
export const V1_CFG_HEAP_SIZE = 0x10 // bit 4 -> u32le heap bytes

export const HARD_MIN_331_SOL = 0.185

// ---------------------------------------------------------------------------
// Bit-Exact Solana Transaction v1 (SIMD-0385, <= 4,096 B) Serializer & Signer
// ---------------------------------------------------------------------------
// Wire format empirically verified against live mainnet Ed25519-signed v1 txs:
//   [0]        u8      0x81 (version 1 prefix)
//   [1]        u8      numRequiredSignatures
//   [2]        u8      numReadonlySignedAccounts
//   [3]        u8      numReadonlyUnsignedAccounts
//   [4..8]     u32le   configMask (popcount * 4 config bytes follow staticAddresses)
//   [8..40]    [u8;32] recentBlockhash
//   [40]       u8      numInstructions
//   [41]       u8      numAddresses
//   [42..+32N] [32B]*N staticAddresses (bucket order: writableSigners[payer first], readonlySigners, writableNonSigners, readonlyNonSigners)
//   [..+4P]    configValues (ascending mask bits: priorityFee u64le, computeUnitLimit u32le, loadedAccountsDataSizeLimit u32le, heapSize u32le)
//   [..+4M]    ALL instruction headers packed together: [programIdIndex: u8, numAccounts: u8, dataLen: u16le] * M
//   [..+sum]   ALL instruction payloads packed together: [accountIndices: u8[numAccounts], data: u8[dataLen]] * M
//   --- End of signed message bytes (`messageBytes`) ---
//   [end-64S..end] [64B]*S signatures (Ed25519 over `messageBytes`, matching signer order 0..S-1)

export interface V1TransactionConfig {
  /** Total priority fee in LAMPORTS (NOT microLamports/CU — verified from live mainnet v1 meta.fee!) */
  priorityFeeLamports?: number | bigint
  /** Compute unit limit (e.g. 400_000..1_400_000) */
  computeUnitLimit?: number
  /** Loaded accounts data size limit in bytes (default 64 MiB = 67_108_864) */
  loadedAccountsDataSizeLimit?: number
  /** Optional heap frame size in bytes (must be multiple of 1024, 32 KiB..256 KiB) */
  heapSize?: number
}

export interface CompiledV1Transaction {
  version: 1
  feePayer: string
  signerPubkeys: string[]
  staticAddresses: string[]
  numRequiredSignatures: number
  numReadonlySignedAccounts: number
  numReadonlyUnsignedAccounts: number
  configMask: number
  messageBytes: Uint8Array
  serializedTx: Uint8Array
  signatures: Uint8Array[]
  txBytesLength: number
  exceedsLegacy1232: boolean
}

function u16le(v: number): Uint8Array {
  const b = new Uint8Array(2)
  b[0] = v & 0xff
  b[1] = (v >>> 8) & 0xff
  return b
}

function u32le(v: number): Uint8Array {
  const b = new Uint8Array(4)
  b[0] = v & 0xff
  b[1] = (v >>> 8) & 0xff
  b[2] = (v >>> 16) & 0xff
  b[3] = (v >>> 24) & 0xff
  return b
}

function u64le(v: bigint | number): Uint8Array {
  const b = new Uint8Array(8)
  let x = BigInt(v)
  for (let i = 0; i < 8; i++) {
    b[i] = Number(x & 0xffn)
    x >>= 8n
  }
  return b
}

/** Sign `messageBytes` with a Solana `Keypair` using Node's native Ed25519 (PKCS#8 DER seed). */
function ed25519SignWithKeypair(messageBytes: Uint8Array, kp: Keypair): Uint8Array {
  const seed32 = kp.secretKey.subarray(0, 32)
  const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex')
  const privKey = crypto.createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, seed32]),
    format: 'der',
    type: 'pkcs8',
  })
  return new Uint8Array(crypto.sign(null, messageBytes, privKey))
}

/** Verify an Ed25519 signature over `messageBytes` against a 32-byte pubkey. */
export function verifyV1Signature(
  messageBytes: Uint8Array,
  signature64: Uint8Array,
  pubkey: PublicKey,
): boolean {
  const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex')
  const pubKeyObj = crypto.createPublicKey({
    key: Buffer.concat([spkiPrefix, pubkey.toBytes()]),
    format: 'der',
    type: 'spki',
  })
  return crypto.verify(null, messageBytes, pubKeyObj, signature64)
}

/**
 * Compile and optionally sign a Solana Transaction v1 (`<= 4,096 B`, zero ALT needed).
 */
export function buildV1Transaction(args: {
  feePayer: PublicKey
  recentBlockhash: string
  instructions: TransactionInstruction[]
  config?: V1TransactionConfig
  signers?: Keypair[]
}): CompiledV1Transaction {
  const { feePayer, recentBlockhash, instructions } = args
  if (instructions.length === 0 || instructions.length > 255) {
    throw new Error(`Invalid v1 instruction count: ${instructions.length}`)
  }

  // Deduplicate & merge account permissions across all instructions
  const keyMap = new Map<string, { pubkey: PublicKey; isSigner: boolean; isWritable: boolean; isPayer: boolean }>()
  keyMap.set(feePayer.toBase58(), { pubkey: feePayer, isSigner: true, isWritable: true, isPayer: true })

  const upsert = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => {
    const k = pubkey.toBase58()
    const prev = keyMap.get(k)
    if (prev) {
      if (isSigner) prev.isSigner = true
      if (isWritable) prev.isWritable = true
    } else {
      keyMap.set(k, { pubkey, isSigner, isWritable, isPayer: false })
    }
  }

  for (const ix of instructions) {
    upsert(ix.programId, false, false)
    for (const meta of ix.keys) {
      upsert(meta.pubkey, meta.isSigner, meta.isWritable)
    }
  }

  const all = Array.from(keyMap.values())
  const writableSigners = [
    ...all.filter((e) => e.isPayer),
    ...all.filter((e) => !e.isPayer && e.isSigner && e.isWritable),
  ]
  const readonlySigners = all.filter((e) => !e.isPayer && e.isSigner && !e.isWritable)
  const writableNonSigners = all.filter((e) => !e.isSigner && e.isWritable)
  const readonlyNonSigners = all.filter((e) => !e.isSigner && !e.isWritable)

  const ordered = [
    ...writableSigners,
    ...readonlySigners,
    ...writableNonSigners,
    ...readonlyNonSigners,
  ]
  if (ordered.length > 255) {
    throw new Error(`v1 static address table overflow (${ordered.length} > 255)`)
  }

  const numRequiredSignatures = writableSigners.length + readonlySigners.length
  const numReadonlySignedAccounts = readonlySigners.length
  const numReadonlyUnsignedAccounts = readonlyNonSigners.length

  const indexMap = new Map<string, number>()
  ordered.forEach((e, i) => indexMap.set(e.pubkey.toBase58(), i))

  // Encode TransactionConfig words & bitmask
  // Note: Solana Transaction v1 requires loadedAccountsDataSizeLimit (default 64 MiB) for large account sets
  const cfg: V1TransactionConfig = {
    loadedAccountsDataSizeLimit: 67_108_864,
    ...(args.config ?? {}),
  }
  let configMask = 0
  const configChunks: Uint8Array[] = []

  if (cfg.priorityFeeLamports !== undefined) {
    configMask |= V1_CFG_PRIORITY_FEE
    configChunks.push(u64le(cfg.priorityFeeLamports))
  }
  if (cfg.computeUnitLimit !== undefined) {
    configMask |= V1_CFG_CU_LIMIT
    configChunks.push(u32le(cfg.computeUnitLimit))
  }
  if (cfg.loadedAccountsDataSizeLimit !== undefined) {
    configMask |= V1_CFG_LOADED_ACCOUNTS_DATA_SIZE
    configChunks.push(u32le(cfg.loadedAccountsDataSizeLimit))
  }
  if (cfg.heapSize !== undefined) {
    configMask |= V1_CFG_HEAP_SIZE
    configChunks.push(u32le(cfg.heapSize))
  }

  const bhBytes = bs58Decode(recentBlockhash)
  if (bhBytes.length !== 32) {
    throw new Error(`Invalid recentBlockhash length (${bhBytes.length})`)
  }

  // Pack ALL instruction headers first, then ALL instruction payloads (SIMD-0385 exact layout)
  const ixHeaders: Uint8Array[] = []
  const ixPayloads: Uint8Array[] = []
  for (const ix of instructions) {
    const progIdx = indexMap.get(ix.programId.toBase58())
    if (progIdx === undefined) throw new Error('Missing programId index')
    if (ix.keys.length > 255) throw new Error(`Instruction account count overflow (${ix.keys.length})`)
    if (ix.data.length > 0xffff) throw new Error(`Instruction data overflow (${ix.data.length})`)

    ixHeaders.push(
      Buffer.concat([
        Uint8Array.of(progIdx, ix.keys.length),
        u16le(ix.data.length),
      ]),
    )
    const acctIndices = Uint8Array.from(
      ix.keys.map((k) => {
        const idx = indexMap.get(k.pubkey.toBase58())
        if (idx === undefined) throw new Error(`Missing account index for ${k.pubkey.toBase58()}`)
        return idx
      }),
    )
    ixPayloads.push(acctIndices, new Uint8Array(ix.data))
  }

  const messageBytes = Buffer.concat([
    Uint8Array.of(
      V1_VERSION_PREFIX,
      numRequiredSignatures,
      numReadonlySignedAccounts,
      numReadonlyUnsignedAccounts,
    ),
    u32le(configMask),
    bhBytes,
    Uint8Array.of(instructions.length, ordered.length),
    ...ordered.map((e) => e.pubkey.toBytes()),
    ...configChunks,
    ...ixHeaders,
    ...ixPayloads,
  ])

  // Populate signatures trailer (64 bytes per required signer, zero-filled for unsigned dry-run)
  const signerByPubkey = new Map<string, Keypair>()
  for (const kp of args.signers ?? []) {
    signerByPubkey.set(kp.publicKey.toBase58(), kp)
  }

  const signerPubkeys = ordered.slice(0, numRequiredSignatures).map((e) => e.pubkey.toBase58())
  const signatures: Uint8Array[] = signerPubkeys.map((pk) => {
    const kp = signerByPubkey.get(pk)
    if (!kp) return new Uint8Array(64)
    return ed25519SignWithKeypair(messageBytes, kp)
  })

  const serializedTx = Buffer.concat([messageBytes, ...signatures])
  if (serializedTx.length > V1_MAX_TX_BYTES) {
    throw new Error(`v1 transaction exceeds 4,096 B hard limit (${serializedTx.length} B)`)
  }

  return {
    version: 1,
    feePayer: feePayer.toBase58(),
    signerPubkeys,
    staticAddresses: ordered.map((e) => e.pubkey.toBase58()),
    numRequiredSignatures,
    numReadonlySignedAccounts,
    numReadonlyUnsignedAccounts,
    configMask,
    messageBytes: new Uint8Array(messageBytes),
    serializedTx: new Uint8Array(serializedTx),
    signatures,
    txBytesLength: serializedTx.length,
    exceedsLegacy1232: serializedTx.length > 1232,
  }
}

/**
 * Parse a raw Solana Transaction v1 wire buffer back into structural fields (for round-trip & invariant tests).
 */
export function inspectV1TransactionWire(raw: Uint8Array) {
  if (raw.length < 42 || raw[0] !== V1_VERSION_PREFIX) {
    throw new Error(`Not a Solana Transaction v1 wire payload (byte0=0x${raw[0]?.toString(16)})`)
  }
  const buf = Buffer.from(raw)
  const numRequiredSignatures = buf[1]!
  const numReadonlySignedAccounts = buf[2]!
  const numReadonlyUnsignedAccounts = buf[3]!
  const configMask = buf.readUInt32LE(4)
  const recentBlockhash = bs58Encode(buf.subarray(8, 40))
  const numInstructions = buf[40]!
  const numAddresses = buf[41]!

  const staticAddresses: string[] = []
  let pos = 42
  for (let i = 0; i < numAddresses; i++) {
    staticAddresses.push(bs58Encode(buf.subarray(pos, pos + 32)))
    pos += 32
  }
  let pop = 0
  let m = configMask
  while (m) {
    pop += m & 1
    m >>>= 1
  }
  const configBytesLen = pop * 4
  pos += configBytesLen

  const ixHeaders: Array<{ programIdIndex: number; numAccounts: number; dataLen: number }> = []
  for (let i = 0; i < numInstructions; i++) {
    ixHeaders.push({
      programIdIndex: buf[pos]!,
      numAccounts: buf[pos + 1]!,
      dataLen: buf.readUInt16LE(pos + 2),
    })
    pos += 4
  }
  for (const h of ixHeaders) {
    pos += h.numAccounts + h.dataLen
  }
  const sigStart = buf.length - numRequiredSignatures * 64
  if (pos !== sigStart) {
    throw new Error(`v1 wire length mismatch: payload ended at ${pos} != sigStart ${sigStart}`)
  }

  return {
    version: 1 as const,
    feePayer: staticAddresses[0] ?? '',
    numRequiredSignatures,
    numReadonlySignedAccounts,
    numReadonlyUnsignedAccounts,
    configMask,
    recentBlockhash,
    numInstructions,
    numAddresses,
    staticAddresses,
    ixHeaders,
    messageBytesLen: sigStart,
    totalBytesLen: buf.length,
  }
}

// ---------------------------------------------------------------------------
// Minimal Raw JSON-RPC Client (supports v1 simulateTransaction + account state inspection)
// ---------------------------------------------------------------------------

async function rpcCall<T = any>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const resp = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(25_000),
  })
  if (!resp.ok) throw new Error(`RPC HTTP ${resp.status}`)
  const json = (await resp.json()) as { result?: T; error?: { code?: number; message?: string } }
  if (json.error) throw new Error(json.error.message || `RPC error ${json.error.code}`)
  return json.result as T
}

// ---------------------------------------------------------------------------
// Meteora DAMM v1 On-Chain Account Parsers & Instruction Builders
// ---------------------------------------------------------------------------

export interface ResolvedMeteoraLockPool {
  id: string
  label: string
  pool: PublicKey
  lpMint: PublicKey
  tokenAMint: PublicKey
  tokenBMint: PublicKey
  tokenASymbol: string
  tokenBSymbol: string
  tokenADecimals: number
  tokenBDecimals: number
  aVault: PublicKey
  bVault: PublicKey
  aTokenVault: PublicKey
  bTokenVault: PublicKey
  aVaultLp: PublicKey
  bVaultLp: PublicKey
  aVaultLpMint: PublicKey
  bVaultLpMint: PublicKey
  protocolTokenAFee: PublicKey
  protocolTokenBFee: PublicKey
  lockEscrow: PublicKey
  escrowVault: PublicKey
  owner: PublicKey
  ownerSourceLpAta: PublicKey
  totalLockedAmount: bigint
  totalFeeClaimed: bigint
}

export function deriveMeteoraLockEscrow(pool: PublicKey, owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('lock_escrow'), pool.toBuffer(), owner.toBuffer()],
    METEORA_DAMM_V1_PROGRAM,
  )[0]
}

export async function resolveMeteoraLockPools(
  rpcUrl: string,
  owner: PublicKey = LEAKED_OWNER_89VB,
): Promise<ResolvedMeteoraLockPool[]> {
  // Fetch all Pool + LockEscrow accounts in 1 batch
  const lockEscrows = METEORA_89VB_POOLS.map((p) => deriveMeteoraLockEscrow(p.pool, owner))
  const firstKeys = [
    ...METEORA_89VB_POOLS.map((p) => p.pool.toBase58()),
    ...lockEscrows.map((e) => e.toBase58()),
  ]
  const firstResp = await rpcCall<{ value: Array<{ data: [string, string] } | null> }>(
    rpcUrl,
    'getMultipleAccounts',
    [firstKeys, { encoding: 'base64', commitment: 'confirmed' }],
  )

  const parsedPools: Array<{
    spec: (typeof METEORA_89VB_POOLS)[number]
    lpMint: PublicKey
    tokenAMint: PublicKey
    tokenBMint: PublicKey
    aVault: PublicKey
    bVault: PublicKey
    aVaultLp: PublicKey
    bVaultLp: PublicKey
    protocolTokenAFee: PublicKey
    protocolTokenBFee: PublicKey
    lockEscrow: PublicKey
    escrowVault: PublicKey
    totalLockedAmount: bigint
    totalFeeClaimed: bigint
  }> = []

  const vaultKeysSet = new Set<string>()
  for (let i = 0; i < METEORA_89VB_POOLS.length; i++) {
    const spec = METEORA_89VB_POOLS[i]!
    const poolRaw = firstResp.value[i]?.data?.[0]
    const escRaw = firstResp.value[METEORA_89VB_POOLS.length + i]?.data?.[0]
    if (!poolRaw || !escRaw) {
      throw new Error(`Missing on-chain Meteora Pool or LockEscrow for ${spec.pool.toBase58()}`)
    }
    const pb = Buffer.from(poolRaw, 'base64')
    const eb = Buffer.from(escRaw, 'base64')

    const lpMint = new PublicKey(pb.subarray(8, 40))
    const tokenAMint = new PublicKey(pb.subarray(40, 72))
    const tokenBMint = new PublicKey(pb.subarray(72, 104))
    const aVault = new PublicKey(pb.subarray(104, 136))
    const bVault = new PublicKey(pb.subarray(136, 168))
    const aVaultLp = new PublicKey(pb.subarray(168, 200))
    const bVaultLp = new PublicKey(pb.subarray(200, 232))
    const protocolTokenAFee = new PublicKey(pb.subarray(234, 266))
    const protocolTokenBFee = new PublicKey(pb.subarray(266, 298))

    const escOwner = new PublicKey(eb.subarray(40, 72))
    if (!escOwner.equals(owner)) {
      throw new Error(`LockEscrow owner mismatch on ${spec.pool.toBase58()}`)
    }
    const escrowVault = new PublicKey(eb.subarray(72, 104))
    const totalLockedAmount = eb.readBigUInt64LE(105)
    const totalFeeClaimed = eb.readBigUInt64LE(137)

    vaultKeysSet.add(aVault.toBase58())
    vaultKeysSet.add(bVault.toBase58())

    parsedPools.push({
      spec,
      lpMint,
      tokenAMint,
      tokenBMint,
      aVault,
      bVault,
      aVaultLp,
      bVaultLp,
      protocolTokenAFee,
      protocolTokenBFee,
      lockEscrow: lockEscrows[i]!,
      escrowVault,
      totalLockedAmount,
      totalFeeClaimed,
    })
  }

  // Fetch Dynamic Vault accounts to resolve tokenVault (@19) & lpMint (@115)
  const vaultKeys = Array.from(vaultKeysSet)
  const vaultResp = await rpcCall<{ value: Array<{ data: [string, string] } | null> }>(
    rpcUrl,
    'getMultipleAccounts',
    [vaultKeys, { encoding: 'base64', commitment: 'confirmed' }],
  )
  const vaultInfo = new Map<string, { tokenVault: PublicKey; lpMint: PublicKey }>()
  vaultKeys.forEach((vk, idx) => {
    const raw = vaultResp.value[idx]?.data?.[0]
    if (!raw) throw new Error(`Missing Meteora Dynamic Vault ${vk}`)
    const vb = Buffer.from(raw, 'base64')
    vaultInfo.set(vk, {
      tokenVault: new PublicKey(vb.subarray(19, 51)),
      lpMint: new PublicKey(vb.subarray(115, 147)),
    })
  })

  return parsedPools.map((p) => {
    const va = vaultInfo.get(p.aVault.toBase58())!
    const vb = vaultInfo.get(p.bVault.toBase58())!
    const ownerSourceLpAta = deriveAta(owner, p.lpMint, TOKEN_PROGRAM)
    return {
      id: p.spec.id,
      label: p.spec.label,
      pool: p.spec.pool,
      lpMint: p.lpMint,
      tokenAMint: p.tokenAMint,
      tokenBMint: p.tokenBMint,
      tokenASymbol: p.spec.tokenASymbol,
      tokenBSymbol: p.spec.tokenBSymbol,
      tokenADecimals: p.spec.tokenADecimals,
      tokenBDecimals: p.spec.tokenBDecimals,
      aVault: p.aVault,
      bVault: p.bVault,
      aTokenVault: va.tokenVault,
      bTokenVault: vb.tokenVault,
      aVaultLp: p.aVaultLp,
      bVaultLp: p.bVaultLp,
      aVaultLpMint: va.lpMint,
      bVaultLpMint: vb.lpMint,
      protocolTokenAFee: p.protocolTokenAFee,
      protocolTokenBFee: p.protocolTokenBFee,
      lockEscrow: p.lockEscrow,
      escrowVault: p.escrowVault,
      owner,
      ownerSourceLpAta,
      totalLockedAmount: p.totalLockedAmount,
      totalFeeClaimed: p.totalFeeClaimed,
    }
  })
}

// SPL Token / ATA minimal instruction builders (zero extra deps)
function ixCreateAtaIdempotent(
  payer: PublicKey,
  ata: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  })
}

function ixSyncNative(wsolAta: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [{ pubkey: wsolAta, isSigner: false, isWritable: true }],
    data: Buffer.from([17]),
  })
}

function ixCloseTokenAccount(
  account: PublicKey,
  destination: PublicKey,
  authority: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([9]),
  })
}

/**
 * Meteora DAMM v1 `LockEscrow::claim_fee` — pays claimed Token A & Token B DIRECTLY
 * into `recipientAToken` and `recipientBToken` (331n / ~/hooked.json ATAs!), so ZERO
 * claimed tokens EVER land in 89VB5Umv's USDC/USDT/WSOL accounts!
 */
export function ixMeteoraClaimFeeDirect(args: {
  poolInfo: ResolvedMeteoraLockPool
  recipientAToken: PublicKey
  recipientBToken: PublicKey
  maxAmount?: bigint
}): TransactionInstruction {
  const { poolInfo, recipientAToken, recipientBToken } = args
  const maxAmount = args.maxAmount ?? U64_MAX
  return new TransactionInstruction({
    programId: METEORA_DAMM_V1_PROGRAM,
    keys: [
      { pubkey: poolInfo.pool, isSigner: false, isWritable: true },
      { pubkey: poolInfo.lpMint, isSigner: false, isWritable: true },
      { pubkey: poolInfo.lockEscrow, isSigner: false, isWritable: true },
      // LockEscrow owner signs for claim auth (Anchor IDL declares #[account(mut)], but NEVER feePayer & 0 lamport delta!)
      { pubkey: poolInfo.owner, isSigner: true, isWritable: true },
      // Existing 0-balance pass-through LP ATA burned back to 0 inside claim_fee
      { pubkey: poolInfo.ownerSourceLpAta, isSigner: false, isWritable: true },
      { pubkey: poolInfo.escrowVault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: poolInfo.aTokenVault, isSigner: false, isWritable: true },
      { pubkey: poolInfo.bTokenVault, isSigner: false, isWritable: true },
      { pubkey: poolInfo.aVault, isSigner: false, isWritable: true },
      { pubkey: poolInfo.bVault, isSigner: false, isWritable: true },
      { pubkey: poolInfo.aVaultLp, isSigner: false, isWritable: true },
      { pubkey: poolInfo.bVaultLp, isSigner: false, isWritable: true },
      { pubkey: poolInfo.aVaultLpMint, isSigner: false, isWritable: true },
      { pubkey: poolInfo.bVaultLpMint, isSigner: false, isWritable: true },
      // DIRECT SAFE RECIPIENT ATAs (331n / ~/hooked.json!)
      { pubkey: recipientAToken, isSigner: false, isWritable: true },
      { pubkey: recipientBToken, isSigner: false, isWritable: true },
      { pubkey: METEORA_DYNAMIC_VAULT_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC_METEORA_CLAIM_FEE, u64le(maxAmount)]),
  })
}

/**
 * Meteora DAMM v1 `swap` (used in Atomic Self-Arb + Immediate Claim v1 bundles).
 */
export function ixMeteoraSwap(args: {
  poolInfo: ResolvedMeteoraLockPool
  user: PublicKey
  direction: 'A_TO_B' | 'B_TO_A'
  userSourceToken: PublicKey
  userDestToken: PublicKey
  inAmount: bigint
  minOutAmount?: bigint
}): TransactionInstruction {
  const { poolInfo, user, direction, userSourceToken, userDestToken, inAmount } = args
  const minOutAmount = args.minOutAmount ?? 1n
  const protocolFeeAcc =
    direction === 'A_TO_B' ? poolInfo.protocolTokenAFee : poolInfo.protocolTokenBFee

  return new TransactionInstruction({
    programId: METEORA_DAMM_V1_PROGRAM,
    keys: [
      { pubkey: poolInfo.pool, isSigner: false, isWritable: true },
      { pubkey: userSourceToken, isSigner: false, isWritable: true },
      { pubkey: userDestToken, isSigner: false, isWritable: true },
      { pubkey: poolInfo.aVault, isSigner: false, isWritable: true },
      { pubkey: poolInfo.bVault, isSigner: false, isWritable: true },
      { pubkey: poolInfo.aTokenVault, isSigner: false, isWritable: true },
      { pubkey: poolInfo.bTokenVault, isSigner: false, isWritable: true },
      { pubkey: poolInfo.aVaultLpMint, isSigner: false, isWritable: true },
      { pubkey: poolInfo.bVaultLpMint, isSigner: false, isWritable: true },
      { pubkey: poolInfo.aVaultLp, isSigner: false, isWritable: true },
      { pubkey: poolInfo.bVaultLp, isSigner: false, isWritable: true },
      { pubkey: protocolFeeAcc, isSigner: false, isWritable: true },
      { pubkey: user, isSigner: true, isWritable: false },
      { pubkey: METEORA_DYNAMIC_VAULT_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC_METEORA_SWAP, u64le(inAmount), u64le(minOutAmount)]),
  })
}

// ---------------------------------------------------------------------------
// Hard Adversarial-Defense Assertions (Pre-Build + Post-Simulation)
// ---------------------------------------------------------------------------

export interface AdversarialAssertionReport {
  isVersion1: boolean
  within4KbLimit: boolean
  exceedsLegacy1232: boolean
  txBytesLength: number
  feePayerIs331: boolean
  leakedOwnerIsNotFeePayer: boolean
  leakedOwnerTempLpAtasClosed: boolean
  leakedOwnerSolDeltaZero: boolean
  leakedOwnerLpPostBalancesZero: boolean
  recipient331SolDeltaLamports: bigint
  recipient331UsdcDeltaUi: number
  recipient331UsdtDeltaUi: number
  allHardInvariantsPassed: boolean
  failures: string[]
}

export interface AtomicV1SimulationResult {
  mode: 'dual_claim' | 'self_arb_and_claim'
  dryRun: true
  txVersion: 1
  txBytesLength: number
  exceedsLegacy1232: boolean
  numAddresses: number
  numInstructions: number
  numRequiredSignatures: number
  feePayer: string
  signers: string[]
  simOk: boolean
  simErr: unknown
  unitsConsumed: number
  preState: {
    owner89SolLamports: number
    recipient331SolLamports: number
    recipient331UsdcUi: number
    recipient331UsdtUi: number
  }
  postState: {
    owner89SolLamports: number
    recipient331SolLamports: number
    recipient331UsdcUi: number
    recipient331UsdtUi: number
    owner89LpBalances: Record<string, string>
  }
  deltas: {
    owner89SolLamports: number
    recipient331SolLamports: number
    recipient331SolUi: number
    recipient331UsdcUi: number
    recipient331UsdtUi: number
  }
  assertions: AdversarialAssertionReport
  keyLogs: string[]
}

function readSplTokenBalanceFromBase64(b64: string | undefined): bigint {
  if (!b64) return 0n
  const buf = Buffer.from(b64, 'base64')
  if (buf.length < 72) return 0n
  return buf.readBigUInt64LE(64)
}

/**
 * Enforce hard pre-build adversarial OPSEC checks:
 *   1. feePayer MUST be 331n (~/hooked.json) — NEVER 89VB5Umv!
 *   2. ZERO SystemProgram transfers to 89VB5Umv!
 *   3. Every Meteora claim_fee recipient ATA MUST belong to 331n!
 *   4. Serialized wire tx MUST be Solana Transaction v1 (byte0 === 0x81, <= 4096 B)!
 */
function assertPreBuildOpsecInvariants(args: {
  compiled: CompiledV1Transaction
  instructions: TransactionInstruction[]
  safeRecipient: PublicKey
  leakedOwner: PublicKey
  allowedRecipientAtas: Set<string>
}) {
  const { compiled, instructions, safeRecipient, leakedOwner, allowedRecipientAtas } = args
  if (compiled.serializedTx[0] !== V1_VERSION_PREFIX) {
    throw new Error('OPSEC VIOLATION: transaction is not Solana Transaction v1 (0x81)')
  }
  if (compiled.txBytesLength > V1_MAX_TX_BYTES) {
    throw new Error(`OPSEC VIOLATION: v1 tx exceeds 4 KB (${compiled.txBytesLength} B)`)
  }
  if (compiled.feePayer !== safeRecipient.toBase58()) {
    throw new Error(`OPSEC VIOLATION: feePayer ${compiled.feePayer} !== safe recipient ${safeRecipient.toBase58()}`)
  }
  const createdTempAtas = new Set<string>()
  const closedTempAtasToSafe = new Set<string>()
  for (const ix of instructions) {
    if (ix.programId.equals(SystemProgram.programId)) {
      for (const k of ix.keys) {
        if (k.pubkey.equals(leakedOwner)) {
          throw new Error('OPSEC VIOLATION: SystemProgram instruction references leaked 89VB5Umv key!')
        }
      }
    }
    if (ix.programId.equals(ATA_PROGRAM)) {
      const ataPk = ix.keys[1]?.pubkey.toBase58() ?? ''
      const ataOwner = ix.keys[2]?.pubkey
      if (ataOwner && ataOwner.equals(leakedOwner)) {
        createdTempAtas.add(ataPk)
      }
    }
    if (ix.programId.equals(TOKEN_PROGRAM) && ix.data.length === 1 && ix.data[0] === 9) {
      const closedPk = ix.keys[0]?.pubkey.toBase58() ?? ''
      const destPk = ix.keys[1]?.pubkey
      if (destPk && destPk.equals(safeRecipient)) {
        closedTempAtasToSafe.add(closedPk)
      }
    }
    if (ix.programId.equals(METEORA_DAMM_V1_PROGRAM) && ix.data.subarray(0, 8).equals(DISC_METEORA_CLAIM_FEE)) {
      const recA = ix.keys[15]?.pubkey.toBase58() ?? ''
      const recB = ix.keys[16]?.pubkey.toBase58() ?? ''
      if (!allowedRecipientAtas.has(recA) || !allowedRecipientAtas.has(recB)) {
        throw new Error(`OPSEC VIOLATION: Meteora claim_fee recipient ATA (${recA}, ${recB}) is NOT owned by 331n!`)
      }
    }
  }
  for (const tempAta of createdTempAtas) {
    if (!closedTempAtasToSafe.has(tempAta)) {
      throw new Error(`OPSEC VIOLATION: Temp 89VB5Umv ATA ${tempAta} is NOT atomically closed back to 331n!`)
    }
  }
}

// ---------------------------------------------------------------------------
// Builders: Mode 1 (Dual-Pool Atomic v1 Claim) & Mode 2 (Atomic Self-Arb + Claim v1)
// ---------------------------------------------------------------------------

export interface BuildAtomicV1Options {
  rpcUrl?: string
  safeRecipient?: PublicKey
  leakedOwner?: PublicKey
  mode?: 'dual_claim' | 'self_arb_and_claim'
  /** Optional swap size in SOL for `self_arb_and_claim` mode (default 0.02 SOL) */
  selfArbSolAmount?: number
  priorityFeeLamports?: number
  computeUnitLimit?: number
  /** Optional in-memory signers ONLY (never printed/logged/saved!) */
  signers?: Keypair[]
  sigVerify?: boolean
}

export async function simulateAtomicV1MeteoraClaim(
  opts: BuildAtomicV1Options = {},
): Promise<AtomicV1SimulationResult> {
  const rpcUrl = opts.rpcUrl || process.env.HELIUS_RPC_URL || process.env.RPC_URL || process.env.BACKUP_RPC_URL
  if (!rpcUrl) throw new Error('No RPC URL configured in environment')

  const safeRecipient = opts.safeRecipient ?? SAFE_RECIPIENT_331
  const leakedOwner = opts.leakedOwner ?? LEAKED_OWNER_89VB
  const mode = opts.mode ?? 'dual_claim'
  const selfArbSol = opts.selfArbSolAmount ?? 0.02

  const pools = await resolveMeteoraLockPools(rpcUrl, leakedOwner)
  const usdcPool = pools.find((p) => p.id === 'usdc-sol')!
  const usdtPool = pools.find((p) => p.id === 'usdt-sol')!

  // Safe 331n recipient ATAs
  const recipientUsdcAta = deriveAta(safeRecipient, USDC_MINT, TOKEN_PROGRAM)
  const recipientUsdtAta = deriveAta(safeRecipient, USDT_MINT, TOKEN_PROGRAM)
  const recipientWsolAta = deriveAta(safeRecipient, WSOL_MINT, TOKEN_PROGRAM)
  const allowedRecipientAtas = new Set([
    recipientUsdcAta.toBase58(),
    recipientUsdtAta.toBase58(),
    recipientWsolAta.toBase58(),
  ])

  // Snapshot pre-simulation balances + fetch latest blockhash
  const inspectAddresses = [
    leakedOwner.toBase58(),
    safeRecipient.toBase58(),
    recipientUsdcAta.toBase58(),
    recipientUsdtAta.toBase58(),
    usdcPool.ownerSourceLpAta.toBase58(),
    usdtPool.ownerSourceLpAta.toBase58(),
  ]
  const [preAccsResp, bhResp] = await Promise.all([
    rpcCall<{ value: Array<{ lamports: number; data: [string, string] } | null> }>(
      rpcUrl,
      'getMultipleAccounts',
      [inspectAddresses, { encoding: 'base64', commitment: 'confirmed' }],
    ),
    rpcCall<{ value: { blockhash: string } }>(rpcUrl, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
  ])

  const preOwner89Sol = Number(preAccsResp.value[0]?.lamports ?? 0)
  const pre331Sol = Number(preAccsResp.value[1]?.lamports ?? 0)
  const pre331UsdcAtoms = readSplTokenBalanceFromBase64(preAccsResp.value[2]?.data?.[0])
  const pre331UsdtAtoms = readSplTokenBalanceFromBase64(preAccsResp.value[3]?.data?.[0])

  if (pre331Sol / 1e9 < HARD_MIN_331_SOL) {
    throw new Error(`331n SOL guard triggered (${(pre331Sol / 1e9).toFixed(4)} < ${HARD_MIN_331_SOL})`)
  }

  const instructions: TransactionInstruction[] = []

  // Ensure 331n's USDC, USDT, and WSOL ATAs exist idempotently (0 rent for already-existing USDC/USDT; WSOL closed at end!)
  if (!preAccsResp.value[2]) {
    instructions.push(ixCreateAtaIdempotent(safeRecipient, recipientUsdcAta, safeRecipient, USDC_MINT))
  }
  if (!preAccsResp.value[3]) {
    instructions.push(ixCreateAtaIdempotent(safeRecipient, recipientUsdtAta, safeRecipient, USDT_MINT))
  }
  instructions.push(ixCreateAtaIdempotent(safeRecipient, recipientWsolAta, safeRecipient, WSOL_MINT))

  // Mode 2 (Bonus): Atomic Self-Arb on 8Pnv6wtW (WSOL -> USDC) immediately BEFORE claim_fee in SAME v1 tx!
  // Generates 25bp swap fee (80% = 20bp straight into 89VB5Umv's LockEscrow) and immediately harvests it to 331n!
  // Note: 331n receives the claimed WSOL back in the SAME atomic tx; post-sim assertion enforces >= HARD_MIN_331_SOL!
  if (mode === 'self_arb_and_claim') {
    const swapLamports = BigInt(Math.round(selfArbSol * 1e9))
    if (swapLamports <= 0n || pre331Sol < Number(swapLamports) + 20_000_000) {
      throw new Error(`selfArbSolAmount ${selfArbSol} exceeds safe working SOL on 331n (${(pre331Sol / 1e9).toFixed(4)})`)
    }
    instructions.push(
      SystemProgram.transfer({
        fromPubkey: safeRecipient,
        toPubkey: recipientWsolAta,
        lamports: Number(swapLamports),
      }),
      ixSyncNative(recipientWsolAta),
      ixMeteoraSwap({
        poolInfo: usdcPool,
        user: safeRecipient,
        direction: 'B_TO_A', // WSOL (B) -> USDC (A)
        userSourceToken: recipientWsolAta,
        userDestToken: recipientUsdcAta,
        inAmount: swapLamports,
        minOutAmount: 1n,
      }),
    )
  }

  // Atomic dual-pool Meteora LockEscrow::claim_fee -> DIRECTLY to 331n's USDC, USDT, and WSOL ATAs!
  // For each pool: create temp 89VB5Umv LP pass-through ATA (paid by 331n) -> claim_fee (burns 100% LP & sends
  // USDC/USDT/WSOL directly to 331n) -> IMMEDIATELY close LP ATA returning 100% rent straight back to 331n!
  const usdcLpPreExists = Boolean(preAccsResp.value[4])
  const usdtLpPreExists = Boolean(preAccsResp.value[5])

  if (!usdcLpPreExists) {
    instructions.push(
      ixCreateAtaIdempotent(safeRecipient, usdcPool.ownerSourceLpAta, leakedOwner, usdcPool.lpMint),
    )
  }
  instructions.push(
    ixMeteoraClaimFeeDirect({
      poolInfo: usdcPool,
      recipientAToken: recipientUsdcAta,
      recipientBToken: recipientWsolAta,
      maxAmount: U64_MAX,
    }),
    ixCloseTokenAccount(usdcPool.ownerSourceLpAta, safeRecipient, leakedOwner),
  )

  if (!usdtLpPreExists) {
    instructions.push(
      ixCreateAtaIdempotent(safeRecipient, usdtPool.ownerSourceLpAta, leakedOwner, usdtPool.lpMint),
    )
  }
  instructions.push(
    ixMeteoraClaimFeeDirect({
      poolInfo: usdtPool,
      recipientAToken: recipientUsdtAta,
      recipientBToken: recipientWsolAta,
      maxAmount: U64_MAX,
    }),
    ixCloseTokenAccount(usdtPool.ownerSourceLpAta, safeRecipient, leakedOwner),
    // Atomically unwrap ALL claimed WSOL (+ recover temp WSOL ATA rent!) straight into native SOL on 331n!
    ixCloseTokenAccount(recipientWsolAta, safeRecipient, safeRecipient),
  )

  const compiled = buildV1Transaction({
    feePayer: safeRecipient,
    recentBlockhash: bhResp.value.blockhash,
    instructions,
    config: {
      priorityFeeLamports: opts.priorityFeeLamports ?? 5_000, // 0.000005 SOL total priority fee
      computeUnitLimit: opts.computeUnitLimit ?? (mode === 'self_arb_and_claim' ? 550_000 : 450_000),
      loadedAccountsDataSizeLimit: 67_108_864, // 64 MiB
    },
    signers: opts.signers,
  })

  // Enforce hard pre-build OPSEC invariants + verify wire round-trip
  assertPreBuildOpsecInvariants({
    compiled,
    instructions,
    safeRecipient,
    leakedOwner,
    allowedRecipientAtas,
  })
  const wireCheck = inspectV1TransactionWire(compiled.serializedTx)

  // Simulate on live mainnet RPC with post-tx account state inspection!
  const txBase64 = Buffer.from(compiled.serializedTx).toString('base64')
  const simResp = await rpcCall<{
    value: {
      err: unknown
      unitsConsumed?: number
      logs?: string[]
      accounts?: Array<{ lamports: number; data: [string, string] } | null>
    }
  }>(rpcUrl, 'simulateTransaction', [
    txBase64,
    {
      encoding: 'base64',
      sigVerify: Boolean(opts.sigVerify),
      replaceRecentBlockhash: !opts.sigVerify,
      commitment: 'confirmed',
      accounts: {
        encoding: 'base64',
        addresses: inspectAddresses,
      },
    },
  ])

  const simVal = simResp.value
  const postAccs = simVal.accounts ?? []
  const postOwner89Sol = Number(postAccs[0]?.lamports ?? preOwner89Sol)
  const post331Sol = Number(postAccs[1]?.lamports ?? pre331Sol)
  const post331UsdcAtoms = readSplTokenBalanceFromBase64(postAccs[2]?.data?.[0])
  const post331UsdtAtoms = readSplTokenBalanceFromBase64(postAccs[3]?.data?.[0])
  const post89UsdcLpAtoms = readSplTokenBalanceFromBase64(postAccs[4]?.data?.[0])
  const post89UsdtLpAtoms = readSplTokenBalanceFromBase64(postAccs[5]?.data?.[0])

  const owner89SolDelta = postOwner89Sol - preOwner89Sol
  const recipient331SolDelta = BigInt(post331Sol - pre331Sol)
  const recipient331UsdcDeltaUi = Number(post331UsdcAtoms - pre331UsdcAtoms) / 1e6
  const recipient331UsdtDeltaUi = Number(post331UsdtAtoms - pre331UsdtAtoms) / 1e6

  const tempLpAtasClosed =
    (postAccs[4] === null || postAccs[4] === undefined || postAccs[4].lamports === 0) &&
    (postAccs[5] === null || postAccs[5] === undefined || postAccs[5].lamports === 0)

  const failures: string[] = []
  if (wireCheck.version !== 1) failures.push('Not transaction version 1')
  if (compiled.txBytesLength > V1_MAX_TX_BYTES) failures.push(`Exceeds 4 KB (${compiled.txBytesLength} B)`)
  if (wireCheck.feePayer !== safeRecipient.toBase58()) failures.push('feePayer !== 331n')
  if (wireCheck.feePayer === leakedOwner.toBase58()) failures.push('leakedOwner is feePayer')
  if (owner89SolDelta !== 0) failures.push(`89VB5Umv SOL delta non-zero (${owner89SolDelta})`)
  if (post89UsdcLpAtoms !== 0n || post89UsdtLpAtoms !== 0n) {
    failures.push(`89VB5Umv LP ATA non-zero (${post89UsdcLpAtoms}, ${post89UsdtLpAtoms})`)
  }
  if (!tempLpAtasClosed) {
    failures.push(
      `Temp 89VB5Umv LP ATAs not closed post-tx (lamports: ${postAccs[4]?.lamports}, ${postAccs[5]?.lamports})`,
    )
  }
  if (post331Sol / 1e9 < HARD_MIN_331_SOL) {
    failures.push(`331n post-tx SOL ${(post331Sol / 1e9).toFixed(4)} < ${HARD_MIN_331_SOL} floor`)
  }
  if (simVal.err !== null) failures.push(`Simulation error: ${JSON.stringify(simVal.err)}`)

  const assertions: AdversarialAssertionReport = {
    isVersion1: wireCheck.version === 1,
    within4KbLimit: compiled.txBytesLength <= V1_MAX_TX_BYTES,
    exceedsLegacy1232: compiled.exceedsLegacy1232,
    txBytesLength: compiled.txBytesLength,
    feePayerIs331: wireCheck.feePayer === safeRecipient.toBase58(),
    leakedOwnerIsNotFeePayer: wireCheck.feePayer !== leakedOwner.toBase58(),
    leakedOwnerTempLpAtasClosed: tempLpAtasClosed,
    leakedOwnerSolDeltaZero: owner89SolDelta === 0,
    leakedOwnerLpPostBalancesZero: post89UsdcLpAtoms === 0n && post89UsdtLpAtoms === 0n,
    recipient331SolDeltaLamports: recipient331SolDelta,
    recipient331UsdcDeltaUi,
    recipient331UsdtDeltaUi,
    allHardInvariantsPassed: failures.length === 0,
    failures,
  }

  const keyLogs = (simVal.logs ?? []).filter(
    (l) =>
      l.includes('Instruction: ClaimFee') ||
      l.includes('Instruction: Swap') ||
      l.includes('Instruction: Withdraw') ||
      l.includes('Instruction: CloseAccount') ||
      l.includes('Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB success') ||
      l.includes('failed'),
  )

  return {
    mode,
    dryRun: true,
    txVersion: 1,
    txBytesLength: compiled.txBytesLength,
    exceedsLegacy1232: compiled.exceedsLegacy1232,
    numAddresses: wireCheck.numAddresses,
    numInstructions: wireCheck.numInstructions,
    numRequiredSignatures: wireCheck.numRequiredSignatures,
    feePayer: wireCheck.feePayer,
    signers: compiled.signerPubkeys,
    simOk: simVal.err === null,
    simErr: simVal.err ?? null,
    unitsConsumed: Number(simVal.unitsConsumed ?? 0),
    preState: {
      owner89SolLamports: preOwner89Sol,
      recipient331SolLamports: pre331Sol,
      recipient331UsdcUi: Number(pre331UsdcAtoms) / 1e6,
      recipient331UsdtUi: Number(pre331UsdtAtoms) / 1e6,
    },
    postState: {
      owner89SolLamports: postOwner89Sol,
      recipient331SolLamports: post331Sol,
      recipient331UsdcUi: Number(post331UsdcAtoms) / 1e6,
      recipient331UsdtUi: Number(post331UsdtAtoms) / 1e6,
      owner89LpBalances: {
        [usdcPool.ownerSourceLpAta.toBase58()]: post89UsdcLpAtoms.toString(),
        [usdtPool.ownerSourceLpAta.toBase58()]: post89UsdtLpAtoms.toString(),
      },
    },
    deltas: {
      owner89SolLamports: owner89SolDelta,
      recipient331SolLamports: Number(recipient331SolDelta),
      recipient331SolUi: Number(recipient331SolDelta) / 1e9,
      recipient331UsdcUi: recipient331UsdcDeltaUi,
      recipient331UsdtUi: recipient331UsdtDeltaUi,
    },
    assertions,
    keyLogs,
  }
}

/**
 * Prove bit-exact Solana Transaction v1 Ed25519 signing on live mainnet with `sigVerify: true`
 * using ONLY `331n` (~/hooked.json) on a benign 0-lamport self-transfer (`> 1,232 B` optional memo test).
 */
export async function simulateSignedV1SelfCheck(rpcUrl: string): Promise<{
  ok: boolean
  err: unknown
  txBytesLength: number
  exceedsLegacy1232: boolean
  sigVerifiedLocally: boolean
  unitsConsumed: number
}> {
  const managerPath = (process.env.MANAGER_KEYPAIR ?? '~/hooked.json').replace(/^~\//, `${os.homedir()}/`)
  const rawArr = JSON.parse(fs.readFileSync(managerPath, 'utf-8')) as number[]
  const kp331 = Keypair.fromSecretKey(Uint8Array.from(rawArr))
  if (!kp331.publicKey.equals(SAFE_RECIPIENT_331)) {
    throw new Error('MANAGER_KEYPAIR does not match 331nEBz4...')
  }

  const bhResp = await rpcCall<{ value: { blockhash: string } }>(rpcUrl, 'getLatestBlockhash', [
    { commitment: 'confirmed' },
  ])
  const MEMO_PROG = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
  // Build a real > 1,232 B (1,450 B) signed Solana Transaction v1 to prove >1232B sigVerify:true on mainnet!
  const memoPayload = Buffer.from(
    'toroSOL v1 (>1232B) sigVerify dry-run proof :: ' + 'A'.repeat(1200),
    'utf-8',
  )
  const compiled = buildV1Transaction({
    feePayer: kp331.publicKey,
    recentBlockhash: bhResp.value.blockhash,
    instructions: [
      SystemProgram.transfer({
        fromPubkey: kp331.publicKey,
        toPubkey: kp331.publicKey,
        lamports: 0,
      }),
      new TransactionInstruction({
        programId: MEMO_PROG,
        keys: [{ pubkey: kp331.publicKey, isSigner: true, isWritable: false }],
        data: memoPayload,
      }),
    ],
    config: {
      priorityFeeLamports: 1_000,
      computeUnitLimit: 600_000,
      loadedAccountsDataSizeLimit: 67_108_864,
    },
    signers: [kp331],
  })

  const sigVerifiedLocally = verifyV1Signature(
    compiled.messageBytes,
    compiled.signatures[0]!,
    kp331.publicKey,
  )
  const txBase64 = Buffer.from(compiled.serializedTx).toString('base64')
  const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number } }>(
    rpcUrl,
    'simulateTransaction',
    [txBase64, { encoding: 'base64', sigVerify: true, commitment: 'confirmed' }],
  )
  return {
    ok: sim.value.err === null && sigVerifiedLocally,
    err: sim.value.err ?? null,
    txBytesLength: compiled.txBytesLength,
    exceedsLegacy1232: compiled.exceedsLegacy1232,
    sigVerifiedLocally,
    unitsConsumed: Number(sim.value.unitsConsumed ?? 0),
  }
}

// ---------------------------------------------------------------------------
// CLI Entrypoint (STRICTLY FAIL-CLOSED DRY-RUN ONLY — ZERO BROADCASTS!)
// ---------------------------------------------------------------------------

if (import.meta.main) {
  const rpcUrl = process.env.HELIUS_RPC_URL || process.env.RPC_URL || process.env.BACKUP_RPC_URL
  if (!rpcUrl) throw new Error('Set HELIUS_RPC_URL or RPC_URL in torosol/.env')

  // Strictly dry-run in this module until explicitly approved for live execution!
  const dryRunFlag = process.env.DRY_RUN !== '0' || !process.argv.includes('--execute')
  if (!dryRunFlag) {
    throw new Error('Live broadcast is intentionally disabled in lib_v1_atomic_claim.ts until @verifier sign-off (use DRY_RUN=1)')
  }

  console.log('=== SOLANA TRANSACTION v1 (<= 4 KB) ADVERSARIAL-SAFE 89VB5Umv ATOMIC CLAIM ENGINE (DRY-RUN) ===\n')

  // 1. Live mainnet sigVerify: true proof of >1,232 B Solana Transaction v1!
  const v1SigProof = await simulateSignedV1SelfCheck(rpcUrl)
  console.log('1. SIGNED v1 (>1232B) sigVerify:true MAINNET PROOF:', v1SigProof)
  if (!v1SigProof.ok || !v1SigProof.exceedsLegacy1232) {
    throw new Error(`v1 sigVerify proof failed: ${JSON.stringify(v1SigProof)}`)
  }

  // 2. Mode 1: Dual-Pool Atomic v1 Claim (8Pnv6wtW USDC/SOL + GMHYkP8i USDT/SOL -> 331n directly!)
  const dualClaim = await simulateAtomicV1MeteoraClaim({
    rpcUrl,
    mode: 'dual_claim',
    sigVerify: false,
  })
  console.log('\n2. MODE 1 — DUAL-POOL ATOMIC v1 CLAIM (8Pnv6wtW + GMHYkP8i -> 331n):')
  console.log({
    txVersion: dualClaim.txVersion,
    txBytesLength: dualClaim.txBytesLength,
    exceedsLegacy1232: dualClaim.exceedsLegacy1232,
    numAddresses: dualClaim.numAddresses,
    numInstructions: dualClaim.numInstructions,
    feePayer: dualClaim.feePayer,
    simOk: dualClaim.simOk,
    simErr: dualClaim.simErr,
    unitsConsumed: dualClaim.unitsConsumed,
    deltas: dualClaim.deltas,
    allHardInvariantsPassed: dualClaim.assertions.allHardInvariantsPassed,
    failures: dualClaim.assertions.failures,
  })

  // 3. Mode 2: Atomic Self-Arb (0.005 SOL WSOL->USDC on 8Pnv6wtW) + Immediate Dual Claim -> 331n in ONE v1 tx!
  const selfArbClaim = await simulateAtomicV1MeteoraClaim({
    rpcUrl,
    mode: 'self_arb_and_claim',
    selfArbSolAmount: 0.005,
    sigVerify: false,
  })
  console.log('\n3. MODE 2 — ATOMIC SELF-ARB + IMMEDIATE DUAL CLAIM (1 SINGLE v1 TX -> 331n):')
  console.log({
    txVersion: selfArbClaim.txVersion,
    txBytesLength: selfArbClaim.txBytesLength,
    exceedsLegacy1232: selfArbClaim.exceedsLegacy1232,
    numAddresses: selfArbClaim.numAddresses,
    numInstructions: selfArbClaim.numInstructions,
    feePayer: selfArbClaim.feePayer,
    simOk: selfArbClaim.simOk,
    simErr: selfArbClaim.simErr,
    unitsConsumed: selfArbClaim.unitsConsumed,
    deltas: selfArbClaim.deltas,
    allHardInvariantsPassed: selfArbClaim.assertions.allHardInvariantsPassed,
    failures: selfArbClaim.assertions.failures,
  })

  // Persist sanitized dry-run proof artifact (gitignored under state/)
  fs.mkdirSync(STATE_DIR, { recursive: true })
  const outPath = path.join(STATE_DIR, 'v1_atomic_claim_dryrun.json')
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        v1SigVerifyProof: v1SigProof,
        dualClaim: {
          ...dualClaim,
          assertions: {
            ...dualClaim.assertions,
            recipient331SolDeltaLamports: dualClaim.assertions.recipient331SolDeltaLamports.toString(),
          },
        },
        selfArbClaim: {
          ...selfArbClaim,
          assertions: {
            ...selfArbClaim.assertions,
            recipient331SolDeltaLamports: selfArbClaim.assertions.recipient331SolDeltaLamports.toString(),
          },
        },
      },
      null,
      2,
    ),
  )

  if (
    !dualClaim.assertions.allHardInvariantsPassed ||
    !selfArbClaim.assertions.allHardInvariantsPassed
  ) {
    process.exit(1)
  }
  console.log('\nALL_V1_ADVERSARIAL_SAFE_PROOFS_PASSED')
}
