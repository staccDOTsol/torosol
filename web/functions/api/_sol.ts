// Zero-dependency Solana primitives (bs58, SHA-256, Ed25519 isOnCurve, PDA, Legacy + v0 Tx)
// Keeps the Cloudflare Worker bundle tiny (<25 KiB gzip) and bit-exact with @solana/web3.js.

const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const B58_MAP = new Int16Array(128).fill(-1)
for (let i = 0; i < B58_ALPHABET.length; i++) B58_MAP[B58_ALPHABET.charCodeAt(i)] = i

export function bs58Encode(bytes: Uint8Array): string {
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

export function bs58Decode(str: string): Uint8Array {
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

// Pure-JS FIPS 180-4 SHA-256 (sync, ~0.01ms per hash, zero Node/WebCrypto deps)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

export function sha256Sync(msg: Uint8Array): Uint8Array {
  const len = msg.length
  const bitLen = len * 8
  const paddedLen = Math.ceil((len + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(msg)
  buf[len] = 0x80
  const dv = new DataView(buf.buffer)
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!
      const b = w[i - 2]!
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + t1) >>> 0
      d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0
  }

  const out = new Uint8Array(32)
  const outDv = new DataView(out.buffer)
  outDv.setUint32(0, h0, false); outDv.setUint32(4, h1, false)
  outDv.setUint32(8, h2, false); outDv.setUint32(12, h3, false)
  outDv.setUint32(16, h4, false); outDv.setUint32(20, h5, false)
  outDv.setUint32(24, h6, false); outDv.setUint32(28, h7, false)
  return out
}

// Ed25519 curve check matching ed25519-dalek / @solana/web3.js PublicKey.isOnCurve
const ED_P = (1n << 255n) - 19n
const ED_D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n
const ED_SQRT_M1 = 19681161376707505956807079304988542015446066515923890162744021073123829784752n
const ED_EXP = (ED_P - 5n) / 8n

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let r = 1n
  let b = ((base % mod) + mod) % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) r = (r * b) % mod
    b = (b * b) % mod
    e >>= 1n
  }
  return r
}

export function isOnCurve(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false
  const sign = (bytes[31]! >>> 7) & 1
  let y = 0n
  for (let i = 31; i >= 0; i--) {
    const b = i === 31 ? bytes[i]! & 0x7f : bytes[i]!
    y = (y << 8n) | BigInt(b)
  }
  if (y >= ED_P) return false
  const y2 = (y * y) % ED_P
  const u = (y2 - 1n + ED_P) % ED_P
  const v = (ED_D * y2 + 1n) % ED_P
  const v3 = (((v * v) % ED_P) * v) % ED_P
  const v7 = (((v3 * v3) % ED_P) * v) % ED_P
  let x = (((u * v3) % ED_P) * modPow((u * v7) % ED_P, ED_EXP, ED_P)) % ED_P
  const vx2 = (v * ((x * x) % ED_P)) % ED_P
  if (vx2 !== u) {
    if (vx2 === (ED_P - u) % ED_P) {
      x = (x * ED_SQRT_M1) % ED_P
    } else {
      return false
    }
  }
  if (x === 0n && sign === 1) return false
  return true
}

const PDA_MARKER = new TextEncoder().encode('ProgramDerivedAddress')

function concatU8(parts: Uint8Array[]): Uint8Array {
  let total = 0
  for (const p of parts) total += p.length
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

export class PublicKey {
  private readonly _bytes: Uint8Array
  private _b58?: string

  constructor(value: string | Uint8Array | PublicKey) {
    if (value instanceof PublicKey) {
      this._bytes = new Uint8Array(value._bytes)
      this._b58 = value._b58
    } else if (typeof value === 'string') {
      const dec = bs58Decode(value)
      if (dec.length !== 32) throw new Error(`Invalid public key input (${dec.length} bytes)`)
      this._bytes = dec
      this._b58 = value
    } else {
      if (value.length !== 32) throw new Error(`Invalid public key bytes (${value.length} bytes)`)
      this._bytes = new Uint8Array(value)
    }
  }

  toBytes(): Uint8Array {
    return new Uint8Array(this._bytes)
  }

  toBuffer(): Uint8Array {
    return new Uint8Array(this._bytes)
  }

  toBase58(): string {
    if (!this._b58) this._b58 = bs58Encode(this._bytes)
    return this._b58
  }

  toString(): string {
    return this.toBase58()
  }

  equals(other: PublicKey): boolean {
    for (let i = 0; i < 32; i++) {
      if (this._bytes[i] !== other._bytes[i]) return false
    }
    return true
  }

  static isOnCurve(bytes: Uint8Array | PublicKey): boolean {
    return isOnCurve(bytes instanceof PublicKey ? bytes._bytes : bytes)
  }

  static findProgramAddressSync(seeds: Uint8Array[], programId: PublicKey): [PublicKey, number] {
    for (const s of seeds) {
      if (s.length > 32) throw new Error('Max seed length exceeded')
    }
    const progBytes = programId._bytes
    for (let bump = 255; bump >= 0; bump--) {
      const hash = sha256Sync(concatU8([...seeds, Uint8Array.of(bump), progBytes, PDA_MARKER]))
      if (!isOnCurve(hash)) return [new PublicKey(hash), bump]
    }
    throw new Error('Unable to find a viable program address nonce')
  }

  static async findProgramAddress(seeds: Uint8Array[], programId: PublicKey): Promise<[PublicKey, number]> {
    for (const s of seeds) {
      if (s.length > 32) throw new Error('Max seed length exceeded')
    }
    const progBytes = programId._bytes
    for (let bump = 255; bump >= 0; bump--) {
      const pre = concatU8([...seeds, Uint8Array.of(bump), progBytes, PDA_MARKER])
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', pre))
      if (!isOnCurve(digest)) return [new PublicKey(digest), bump]
    }
    throw new Error('Unable to find a viable program address nonce')
  }

  static createWithSeedSync(fromPublicKey: PublicKey, seed: string, programId: PublicKey): PublicKey {
    const seedBytes = new TextEncoder().encode(seed)
    if (seedBytes.length > 32) throw new Error('Max seed length exceeded')
    return new PublicKey(sha256Sync(concatU8([fromPublicKey._bytes, seedBytes, programId._bytes])))
  }
}

export interface AccountMeta {
  pubkey: PublicKey
  isSigner: boolean
  isWritable: boolean
}

export class TransactionInstruction {
  readonly keys: AccountMeta[]
  readonly programId: PublicKey
  readonly data: Uint8Array

  constructor(opts: { keys: AccountMeta[]; programId: PublicKey; data?: Uint8Array }) {
    this.keys = opts.keys
    this.programId = opts.programId
    this.data = opts.data ? new Uint8Array(opts.data) : new Uint8Array(0)
  }
}

function u32LE(v: number): Uint8Array {
  const b = new Uint8Array(4)
  b[0] = v & 0xff
  b[1] = (v >>> 8) & 0xff
  b[2] = (v >>> 16) & 0xff
  b[3] = (v >>> 24) & 0xff
  return b
}

function u64LE(v: bigint): Uint8Array {
  const b = new Uint8Array(8)
  let x = v
  for (let i = 0; i < 8; i++) {
    b[i] = Number(x & 0xffn)
    x >>= 8n
  }
  return b
}

export const SYSVAR_RENT_PUBKEY = new PublicKey('SysvarRent111111111111111111111111111111111')

export const SystemProgram = {
  programId: new PublicKey('11111111111111111111111111111111'),
  transfer(params: { fromPubkey: PublicKey; toPubkey: PublicKey; lamports: number | bigint }): TransactionInstruction {
    return new TransactionInstruction({
      programId: SystemProgram.programId,
      keys: [
        { pubkey: params.fromPubkey, isSigner: true, isWritable: true },
        { pubkey: params.toPubkey, isSigner: false, isWritable: true },
      ],
      data: concatU8([u32LE(2), u64LE(BigInt(params.lamports))]),
    })
  },
  createAccountWithSeed(params: {
    fromPubkey: PublicKey
    newAccountPubkey: PublicKey
    basePubkey: PublicKey
    seed: string
    lamports: number | bigint
    space: number | bigint
    programId: PublicKey
  }): TransactionInstruction {
    const seedBytes = new TextEncoder().encode(params.seed)
    const keys: AccountMeta[] = [
      { pubkey: params.fromPubkey, isSigner: true, isWritable: true },
      { pubkey: params.newAccountPubkey, isSigner: false, isWritable: true },
    ]
    if (!params.basePubkey.equals(params.fromPubkey)) {
      keys.push({ pubkey: params.basePubkey, isSigner: true, isWritable: false })
    }
    return new TransactionInstruction({
      programId: SystemProgram.programId,
      keys,
      data: concatU8([
        u32LE(3),
        params.basePubkey.toBytes(),
        u64LE(BigInt(seedBytes.length)),
        seedBytes,
        u64LE(BigInt(params.lamports)),
        u64LE(BigInt(params.space)),
        params.programId.toBytes(),
      ]),
    })
  },
}

export const StakeProgram = {
  programId: new PublicKey('Stake11111111111111111111111111111111111111'),
  initialize(params: {
    stakePubkey: PublicKey
    staker: PublicKey
    withdrawer: PublicKey
  }): TransactionInstruction {
    return new TransactionInstruction({
      programId: StakeProgram.programId,
      keys: [
        { pubkey: params.stakePubkey, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      ],
      data: concatU8([
        u32LE(0),
        params.staker.toBytes(),
        params.withdrawer.toBytes(),
        u64LE(0n),
        u64LE(0n),
        new Uint8Array(32),
      ]),
    })
  },
}

export const SYSVAR_CLOCK_PUBKEY = new PublicKey('SysvarC1ock11111111111111111111111111111111')
export const SYSVAR_STAKE_HISTORY_PUBKEY = new PublicKey('SysvarStakeHistory1111111111111111111111111')

export const ComputeBudgetProgram = {
  programId: new PublicKey('ComputeBudget111111111111111111111111111111'),
  setComputeUnitLimit(params: { units: number }): TransactionInstruction {
    return new TransactionInstruction({
      programId: ComputeBudgetProgram.programId,
      keys: [],
      data: concatU8([Uint8Array.of(2), u32LE(params.units)]),
    })
  },
  setComputeUnitPrice(params: { microLamports: number | bigint }): TransactionInstruction {
    return new TransactionInstruction({
      programId: ComputeBudgetProgram.programId,
      keys: [],
      data: concatU8([Uint8Array.of(3), u64LE(BigInt(params.microLamports))]),
    })
  },
}

function encodeShortVec(len: number): Uint8Array {
  const out: number[] = []
  let rem = len
  while (true) {
    const elem = rem & 0x7f
    rem >>>= 7
    if (rem === 0) {
      out.push(elem)
      break
    }
    out.push(elem | 0x80)
  }
  return Uint8Array.from(out)
}

interface CompiledMessageParts {
  numRequiredSignatures: number
  signerPubkeys: string[]
  serializedMessage: Uint8Array
}

export interface EphemeralEd25519Keypair {
  publicKey: PublicKey
  privateKey: CryptoKey
}

/**
 * Generates an ephemeral Ed25519 keypair using native WebCrypto (`Ed25519`, supported in both
 * Cloudflare Workers & Bun) for brand-new zero-lamport Orca vault/position mint initialization.
 */
export async function generateEphemeralKeypair(): Promise<EphemeralEd25519Keypair> {
  const pair = (await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair
  const rawPub = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)
  return {
    publicKey: new PublicKey(rawPub),
    privateKey: pair.privateKey,
  }
}

export interface EdgeAddressLookupTable {
  key: PublicKey
  addresses: PublicKey[]
}

export function parseAddressLookupTableEdge(key: PublicKey, data: Uint8Array): EdgeAddressLookupTable {
  const addresses: PublicKey[] = []
  for (let off = 56; off + 32 <= data.length; off += 32) {
    addresses.push(new PublicKey(data.subarray(off, off + 32)))
  }
  return { key, addresses }
}

function compileSolanaMessage(
  payerKey: PublicKey,
  recentBlockhash: string,
  instructions: TransactionInstruction[],
  version: 'legacy' | 'v0',
  lookupTables: EdgeAddressLookupTable[] = [],
): CompiledMessageParts {
  const payerStr = payerKey.toBase58()
  const keyMap = new Map<string, { pubkey: PublicKey; isSigner: boolean; isWritable: boolean; isPayer: boolean }>()
  keyMap.set(payerStr, { pubkey: payerKey, isSigner: true, isWritable: true, isPayer: true })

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

  const invokedProgramIds = new Set<string>()
  for (const ix of instructions) {
    invokedProgramIds.add(ix.programId.toBase58())
    upsert(ix.programId, false, false)
    for (const meta of ix.keys) upsert(meta.pubkey, meta.isSigner, meta.isWritable)
  }

  const allEntries = Array.from(keyMap.values())
  const tableLookups: Array<{ key: PublicKey; writableIndexes: number[]; readonlyIndexes: number[] }> = []
  const altWritableKeys: string[] = []
  const altReadonlyKeys: string[] = []
  const compressedKeys = new Set<string>()

  if (version === 'v0' && lookupTables.length > 0) {
    for (const alt of lookupTables) {
      const addrIndex = new Map<string, number>()
      alt.addresses.forEach((pk, idx) => {
        const b58 = pk.toBase58()
        if (!addrIndex.has(b58)) addrIndex.set(b58, idx)
      })
      const wIdx: number[] = []
      const rIdx: number[] = []
      for (const e of allEntries) {
        const b58 = e.pubkey.toBase58()
        if (e.isSigner || e.isPayer || invokedProgramIds.has(b58) || compressedKeys.has(b58)) continue
        const found = addrIndex.get(b58)
        if (found !== undefined && found < 256) {
          compressedKeys.add(b58)
          if (e.isWritable) {
            wIdx.push(found)
            altWritableKeys.push(b58)
          } else {
            rIdx.push(found)
            altReadonlyKeys.push(b58)
          }
        }
      }
      if (wIdx.length > 0 || rIdx.length > 0) {
        tableLookups.push({ key: alt.key, writableIndexes: wIdx, readonlyIndexes: rIdx })
      }
    }
  }

  const entries = allEntries.filter((e) => !compressedKeys.has(e.pubkey.toBase58()))
  if (version === 'legacy') {
    // Matches @solana/web3.js Transaction.compileMessage() exact sort order
    entries.sort((a, b) => {
      if (a.isPayer !== b.isPayer) return a.isPayer ? -1 : 1
      if (a.isSigner !== b.isSigner) return a.isSigner ? -1 : 1
      if (a.isWritable !== b.isWritable) return a.isWritable ? -1 : 1
      return a.pubkey.toBase58().localeCompare(b.pubkey.toBase58(), 'en', {
        localeMatcher: 'best fit',
        usage: 'sort',
        sensitivity: 'variant',
        ignorePunctuation: false,
        numeric: false,
        caseFirst: 'lower',
      })
    })
  } else {
    // Matches @solana/web3.js CompiledKeys.compile() bucket order (insertion order within buckets)
    const ws = entries.filter((e) => e.isSigner && e.isWritable)
    const rs = entries.filter((e) => e.isSigner && !e.isWritable)
    const wn = entries.filter((e) => !e.isSigner && e.isWritable)
    const rn = entries.filter((e) => !e.isSigner && !e.isWritable)
    entries.length = 0
    entries.push(...ws, ...rs, ...wn, ...rn)
  }

  let numRequiredSignatures = 0
  let numReadonlySignedAccounts = 0
  let numReadonlyUnsignedAccounts = 0
  const indexMap = new Map<string, number>()

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!
    indexMap.set(e.pubkey.toBase58(), i)
    if (e.isSigner) {
      numRequiredSignatures++
      if (!e.isWritable) numReadonlySignedAccounts++
    } else if (!e.isWritable) {
      numReadonlyUnsignedAccounts++
    }
  }
  let dynIdx = entries.length
  for (const b58 of altWritableKeys) indexMap.set(b58, dynIdx++)
  for (const b58 of altReadonlyKeys) indexMap.set(b58, dynIdx++)

  const blockhashBytes = bs58Decode(recentBlockhash)
  if (blockhashBytes.length !== 32) throw new Error('Invalid recentBlockhash')

  const parts: Uint8Array[] = []
  if (version === 'v0') parts.push(Uint8Array.of(0x80))
  parts.push(Uint8Array.of(numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts))
  parts.push(encodeShortVec(entries.length))
  for (const e of entries) parts.push(e.pubkey.toBytes())
  parts.push(blockhashBytes)
  parts.push(encodeShortVec(instructions.length))
  for (const ix of instructions) {
    parts.push(Uint8Array.of(indexMap.get(ix.programId.toBase58())!))
    parts.push(encodeShortVec(ix.keys.length))
    parts.push(Uint8Array.from(ix.keys.map((k) => indexMap.get(k.pubkey.toBase58())!)))
    parts.push(encodeShortVec(ix.data.length))
    parts.push(ix.data)
  }
  if (version === 'v0') {
    parts.push(encodeShortVec(tableLookups.length))
    for (const l of tableLookups) {
      parts.push(l.key.toBytes())
      parts.push(encodeShortVec(l.writableIndexes.length))
      parts.push(Uint8Array.from(l.writableIndexes))
      parts.push(encodeShortVec(l.readonlyIndexes.length))
      parts.push(Uint8Array.from(l.readonlyIndexes))
    }
  }

  return {
    numRequiredSignatures,
    signerPubkeys: entries.slice(0, numRequiredSignatures).map((e) => e.pubkey.toBase58()),
    serializedMessage: concatU8(parts),
  }
}

function serializeUnsigned(compiled: CompiledMessageParts): Uint8Array {
  return concatU8([
    encodeShortVec(compiled.numRequiredSignatures),
    new Uint8Array(compiled.numRequiredSignatures * 64),
    compiled.serializedMessage,
  ])
}

/**
 * Serializes a Legacy transaction with all ephemeral extraSigners pre-signed via WebCrypto Ed25519
 * while leaving slot 0 (user's wallet `feePayer`) unsigned for 1-click Phantom/Solflare signing!
 */
export async function serializePartiallySignedLegacy(
  feePayer: PublicKey,
  recentBlockhash: string,
  instructions: TransactionInstruction[],
  extraSigners: EphemeralEd25519Keypair[],
): Promise<Uint8Array> {
  const compiled = compileSolanaMessage(feePayer, recentBlockhash, instructions, 'legacy')
  const sigs = new Uint8Array(compiled.numRequiredSignatures * 64)
  if (extraSigners.length > 0) {
    const msgCopy = new Uint8Array(compiled.serializedMessage.length)
    msgCopy.set(compiled.serializedMessage)
    for (const kp of extraSigners) {
      const idx = compiled.signerPubkeys.indexOf(kp.publicKey.toBase58())
      if (idx < 0) continue
      const rawSig = new Uint8Array(await crypto.subtle.sign('Ed25519', kp.privateKey, msgCopy))
      sigs.set(rawSig.subarray(0, 64), idx * 64)
    }
  }
  return concatU8([encodeShortVec(compiled.numRequiredSignatures), sigs, compiled.serializedMessage])
}

export class Transaction {
  feePayer?: PublicKey
  recentBlockhash?: string
  readonly instructions: TransactionInstruction[] = []

  constructor(opts?: { feePayer?: PublicKey; recentBlockhash?: string }) {
    this.feePayer = opts?.feePayer
    this.recentBlockhash = opts?.recentBlockhash
  }

  add(...items: TransactionInstruction[]): this {
    this.instructions.push(...items)
    return this
  }

  serialize(_config?: { requireAllSignatures?: boolean; verifySignatures?: boolean }): Uint8Array {
    if (!this.feePayer) throw new Error('Transaction fee payer required')
    if (!this.recentBlockhash) throw new Error('Transaction recentBlockhash required')
    return serializeUnsigned(
      compileSolanaMessage(this.feePayer, this.recentBlockhash, this.instructions, 'legacy'),
    )
  }
}

export interface CompiledV0Message {
  readonly _compiled: CompiledMessageParts
}

export class TransactionMessage {
  readonly payerKey: PublicKey
  readonly recentBlockhash: string
  readonly instructions: TransactionInstruction[]

  constructor(opts: {
    payerKey: PublicKey
    recentBlockhash: string
    instructions: TransactionInstruction[]
  }) {
    this.payerKey = opts.payerKey
    this.recentBlockhash = opts.recentBlockhash
    this.instructions = opts.instructions
  }

  compileToV0Message(lookupTables: EdgeAddressLookupTable[] = []): CompiledV0Message {
    return {
      _compiled: compileSolanaMessage(this.payerKey, this.recentBlockhash, this.instructions, 'v0', lookupTables),
    }
  }
}

export class VersionedTransaction {
  readonly message: CompiledV0Message

  constructor(message: CompiledV0Message) {
    this.message = message
  }

  serialize(): Uint8Array {
    return serializeUnsigned(this.message._compiled)
  }
}

// ---------------------------------------------------------------------------
// Bit-Exact Solana Transaction v1 (SIMD-0385, 0x81 prefix, <= 4,096 B)
// ---------------------------------------------------------------------------
// Wire format (empirically verified against mainnet v1 txs):
//   [0]        u8      0x81
//   [1]        u8      numRequiredSignatures
//   [2]        u8      numReadonlySignedAccounts
//   [3]        u8      numReadonlyUnsignedAccounts
//   [4..8]     u32le   configMask
//   [8..40]    [u8;32] recentBlockhash
//   [40]       u8      numInstructions
//   [41]       u8      numAddresses
//   [42..+32N] [32B]*N staticAddresses (bucket order: writableSigners[payer first], readonlySigners, writableNonSigners, readonlyNonSigners)
//   [..+4P]    configValues (priorityFee u64le, cuLimit u32le, loadedAccountsDataSize u32le, heapSize u32le)
//   [..+4M]    ALL instruction headers packed together: [programIdIdx: u8, numAccounts: u8, dataLen: u16le] * M
//   [..+sum]   ALL instruction payloads packed together: [accountIndices: u8[numAccounts], data: u8[dataLen]] * M
//   [end-64S..end] [64B]*S zeroed unsigned signature trailer

export const V1_VERSION_PREFIX = 0x81
export const V1_MAX_TX_BYTES = 4_096
export const V1_CFG_PRIORITY_FEE = 0x03
export const V1_CFG_CU_LIMIT = 0x04
export const V1_CFG_LOADED_ACCOUNTS_DATA_SIZE = 0x08
export const V1_CFG_HEAP_SIZE = 0x10

export interface V1TransactionConfig {
  priorityFeeLamports?: number | bigint
  computeUnitLimit?: number
  loadedAccountsDataSizeLimit?: number
  heapSize?: number
}

export interface CompiledUnsignedV1Transaction {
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
  txBytesLength: number
  exceedsLegacy1232: boolean
}

function u16LE(v: number): Uint8Array {
  const b = new Uint8Array(2)
  b[0] = v & 0xff
  b[1] = (v >>> 8) & 0xff
  return b
}

export function buildUnsignedV1Transaction(args: {
  feePayer: PublicKey
  recentBlockhash: string
  instructions: TransactionInstruction[]
  config?: V1TransactionConfig
}): CompiledUnsignedV1Transaction {
  const { feePayer, recentBlockhash, instructions } = args
  if (instructions.length === 0 || instructions.length > 255) {
    throw new Error(`Invalid v1 instruction count: ${instructions.length}`)
  }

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
  const ordered = [...writableSigners, ...readonlySigners, ...writableNonSigners, ...readonlyNonSigners]

  if (ordered.length > 255) {
    throw new Error(`v1 static address table overflow (${ordered.length} > 255)`)
  }

  const numRequiredSignatures = writableSigners.length + readonlySigners.length
  const numReadonlySignedAccounts = readonlySigners.length
  const numReadonlyUnsignedAccounts = readonlyNonSigners.length

  const indexMap = new Map<string, number>()
  ordered.forEach((e, i) => indexMap.set(e.pubkey.toBase58(), i))

  const cfg: V1TransactionConfig = {
    loadedAccountsDataSizeLimit: 67_108_864,
    ...(args.config ?? {}),
  }
  let configMask = 0
  const configChunks: Uint8Array[] = []
  if (cfg.priorityFeeLamports !== undefined) {
    configMask |= V1_CFG_PRIORITY_FEE
    configChunks.push(u64LE(BigInt(cfg.priorityFeeLamports)))
  }
  if (cfg.computeUnitLimit !== undefined) {
    configMask |= V1_CFG_CU_LIMIT
    configChunks.push(u32LE(cfg.computeUnitLimit))
  }
  if (cfg.loadedAccountsDataSizeLimit !== undefined) {
    configMask |= V1_CFG_LOADED_ACCOUNTS_DATA_SIZE
    configChunks.push(u32LE(cfg.loadedAccountsDataSizeLimit))
  }
  if (cfg.heapSize !== undefined) {
    configMask |= V1_CFG_HEAP_SIZE
    configChunks.push(u32LE(cfg.heapSize))
  }

  const bhBytes = bs58Decode(recentBlockhash)
  if (bhBytes.length !== 32) {
    throw new Error(`Invalid recentBlockhash length (${bhBytes.length})`)
  }

  const ixHeaders: Uint8Array[] = []
  const ixPayloads: Uint8Array[] = []
  for (const ix of instructions) {
    const progIdx = indexMap.get(ix.programId.toBase58())
    if (progIdx === undefined) throw new Error('Missing programId index')
    if (ix.keys.length > 255) throw new Error(`Instruction account count overflow (${ix.keys.length})`)
    if (ix.data.length > 0xffff) throw new Error(`Instruction data overflow (${ix.data.length})`)

    ixHeaders.push(concatU8([Uint8Array.of(progIdx, ix.keys.length), u16LE(ix.data.length)]))
    const acctIndices = Uint8Array.from(ix.keys.map((k) => indexMap.get(k.pubkey.toBase58())!))
    ixPayloads.push(acctIndices, new Uint8Array(ix.data))
  }

  const messageBytes = concatU8([
    Uint8Array.of(
      V1_VERSION_PREFIX,
      numRequiredSignatures,
      numReadonlySignedAccounts,
      numReadonlyUnsignedAccounts,
    ),
    u32LE(configMask),
    bhBytes,
    Uint8Array.of(instructions.length, ordered.length),
    ...ordered.map((e) => e.pubkey.toBytes()),
    ...configChunks,
    ...ixHeaders,
    ...ixPayloads,
  ])

  const unsignedTrailer = new Uint8Array(numRequiredSignatures * 64)
  const serializedTx = concatU8([messageBytes, unsignedTrailer])
  if (serializedTx.length > V1_MAX_TX_BYTES) {
    throw new Error(`v1 transaction exceeds 4,096 B hard limit (${serializedTx.length} B)`)
  }

  return {
    version: 1,
    feePayer: feePayer.toBase58(),
    signerPubkeys: ordered.slice(0, numRequiredSignatures).map((e) => e.pubkey.toBase58()),
    staticAddresses: ordered.map((e) => e.pubkey.toBase58()),
    numRequiredSignatures,
    numReadonlySignedAccounts,
    numReadonlyUnsignedAccounts,
    configMask,
    messageBytes,
    serializedTx,
    txBytesLength: serializedTx.length,
    exceedsLegacy1232: serializedTx.length > 1_232,
  }
}
