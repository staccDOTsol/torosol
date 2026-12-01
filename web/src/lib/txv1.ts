import { PublicKey, type TransactionInstruction } from '@solana/web3.js'

// Solana Transaction v1 (SIMD-0385, 0x81, <= 4,096 B) constants
export const V1_VERSION_PREFIX = 0x81
export const V1_MAX_TX_BYTES = 4_096
export const V1_CFG_PRIORITY_FEE = 0x03
export const V1_CFG_CU_LIMIT = 0x04
export const V1_CFG_LOADED_ACCOUNTS_DATA_SIZE = 0x08
export const V1_CFG_HEAP_SIZE = 0x10

export interface V1TxConfig {
  priorityFeeLamports?: number | bigint
  computeUnitLimit?: number
  loadedAccountsDataSizeLimit?: number
  heapSize?: number
}

export interface V1CompiledMessage {
  messageBytes: Uint8Array
  unsignedTxBytes: Uint8Array
  unsignedTxBase64: string
  totalBytes: number
  numSigners: number
  numAddresses: number
  numInstructions: number
  fitsV1Limit: boolean
  configMask: number
}

function writeU16LE(out: number[], v: number) {
  out.push(v & 0xff, (v >>> 8) & 0xff)
}

function writeU32LE(out: number[], v: number) {
  out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff)
}

function writeU64LE(out: number[], v: bigint) {
  let x = v < 0n ? 0n : v
  for (let i = 0; i < 8; i++) {
    out.push(Number(x & 0xffn))
    x >>= 8n
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
  return typeof btoa === 'function' ? btoa(bin) : Buffer.from(bytes).toString('base64')
}

export function compileUnsignedTransactionV1(args: {
  feePayer: PublicKey
  recentBlockhash: string
  instructions: TransactionInstruction[]
  config?: V1TxConfig
}): V1CompiledMessage {
  const { feePayer, recentBlockhash, instructions, config } = args
  const feePayerKey = feePayer.toBase58()

  const metaMap = new Map<string, { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }>()
  metaMap.set(feePayerKey, { pubkey: feePayer, isSigner: true, isWritable: true })

  for (const ix of instructions) {
    for (const k of ix.keys) {
      const b58 = k.pubkey.toBase58()
      const existing = metaMap.get(b58)
      if (existing) {
        existing.isSigner = existing.isSigner || k.isSigner
        existing.isWritable = existing.isWritable || k.isWritable
      } else {
        metaMap.set(b58, { pubkey: k.pubkey, isSigner: k.isSigner, isWritable: k.isWritable })
      }
    }
    const progKey = ix.programId.toBase58()
    if (!metaMap.has(progKey)) {
      metaMap.set(progKey, { pubkey: ix.programId, isSigner: false, isWritable: false })
    }
  }

  const writableSigners: PublicKey[] = []
  const readonlySigners: PublicKey[] = []
  const writableNonSigners: PublicKey[] = []
  const readonlyNonSigners: PublicKey[] = []

  for (const [b58, entry] of metaMap.entries()) {
    if (b58 === feePayerKey) continue
    if (entry.isSigner && entry.isWritable) writableSigners.push(entry.pubkey)
    else if (entry.isSigner) readonlySigners.push(entry.pubkey)
    else if (entry.isWritable) writableNonSigners.push(entry.pubkey)
    else readonlyNonSigners.push(entry.pubkey)
  }

  const orderedAddresses: PublicKey[] = [
    feePayer,
    ...writableSigners,
    ...readonlySigners,
    ...writableNonSigners,
    ...readonlyNonSigners,
  ]
  const indexOf = new Map<string, number>()
  orderedAddresses.forEach((pk, idx) => indexOf.set(pk.toBase58(), idx))

  const numSigners = 1 + writableSigners.length + readonlySigners.length
  const numReadonlySigners = readonlySigners.length
  const numReadonlyUnsigned = readonlyNonSigners.length

  let configMask = 0
  const configBytes: number[] = []
  if (config?.priorityFeeLamports !== undefined) {
    configMask |= V1_CFG_PRIORITY_FEE
    writeU64LE(configBytes, BigInt(config.priorityFeeLamports))
  }
  if (config?.computeUnitLimit !== undefined) {
    configMask |= V1_CFG_CU_LIMIT
    writeU32LE(configBytes, config.computeUnitLimit >>> 0)
  }
  if (config?.loadedAccountsDataSizeLimit !== undefined) {
    configMask |= V1_CFG_LOADED_ACCOUNTS_DATA_SIZE
    writeU32LE(configBytes, config.loadedAccountsDataSizeLimit >>> 0)
  }
  if (config?.heapSize !== undefined) {
    configMask |= V1_CFG_HEAP_SIZE
    writeU32LE(configBytes, config.heapSize >>> 0)
  }

  const bhBytes = new PublicKey(recentBlockhash).toBytes()
  const msg: number[] = []
  msg.push(V1_VERSION_PREFIX)
  msg.push(numSigners & 0xff)
  msg.push(numReadonlySigners & 0xff)
  msg.push(numReadonlyUnsigned & 0xff)
  writeU32LE(msg, configMask)
  for (let i = 0; i < 32; i++) msg.push(bhBytes[i] ?? 0)
  msg.push(instructions.length & 0xff)
  msg.push(orderedAddresses.length & 0xff)

  for (const pk of orderedAddresses) {
    const b = pk.toBytes()
    for (let i = 0; i < 32; i++) msg.push(b[i]!)
  }

  for (const b of configBytes) msg.push(b)

  for (const ix of instructions) {
    const progIdx = indexOf.get(ix.programId.toBase58()) ?? 0
    msg.push(progIdx & 0xff)
    msg.push(ix.keys.length & 0xff)
    writeU16LE(msg, ix.data.length)
  }

  for (const ix of instructions) {
    for (const k of ix.keys) {
      msg.push((indexOf.get(k.pubkey.toBase58()) ?? 0) & 0xff)
    }
    for (let i = 0; i < ix.data.length; i++) {
      msg.push(ix.data[i]!)
    }
  }

  const messageBytes = new Uint8Array(msg)
  const unsignedTxBytes = new Uint8Array(messageBytes.length + numSigners * 64)
  unsignedTxBytes.set(messageBytes, 0)

  return {
    messageBytes,
    unsignedTxBytes,
    unsignedTxBase64: bytesToBase64(unsignedTxBytes),
    totalBytes: unsignedTxBytes.length,
    numSigners,
    numAddresses: orderedAddresses.length,
    numInstructions: instructions.length,
    fitsV1Limit: unsignedTxBytes.length <= V1_MAX_TX_BYTES,
    configMask,
  }
}

export function estimateV1AtomicPacket(args: {
  instructions: number
  uniqueAccounts: number
  avgDataBytes: number
  signers?: number
}): { estBytes: number; pctOfV1Cap: number; fitsSingleTx: boolean } {
  const signers = Math.max(1, args.signers ?? 1)
  const headerBytes = 42 + 16
  const addrBytes = args.uniqueAccounts * 32
  const ixBytes = args.instructions * (4 + 8 + args.avgDataBytes)
  const sigBytes = signers * 64
  const estBytes = headerBytes + addrBytes + ixBytes + sigBytes
  return {
    estBytes,
    pctOfV1Cap: Number(((estBytes / V1_MAX_TX_BYTES) * 100).toFixed(1)),
    fitsSingleTx: estBytes <= V1_MAX_TX_BYTES,
  }
}
