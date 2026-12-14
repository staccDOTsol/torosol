// Edge-compatible client for live mainnet `lp-zap` v4 Output-As-Input Composer
// (`ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ`).
// Zero Node-only deps (pure Uint8Array + _sol.ts). Byte-for-byte identical to `lp-zap/src/layout.rs`.
// Chains arbitrary CPI steps inside 1 single atomic transaction, dynamically patching step N's
// u64 amount offset from step M's real on-chain token balance delta, taking 1 bp in-kind fee to
// `331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth`, and enforcing final balance checks.

import { ADDR, base64ToBytes, deriveAta, rpcCall, type WorkerEnv } from './_shared'
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  parseAddressLookupTableEdge,
  type AccountMeta,
  type EdgeAddressLookupTable,
} from './_sol'

export const LP_ZAP_COMPOSER_PROGRAM_ID = 'ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ'
export const LP_ZAP_COMPOSER_PK = new PublicKey(LP_ZAP_COMPOSER_PROGRAM_ID)
export const LP_ZAP_FEE_RECIPIENT_ID = '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth'
export const LP_ZAP_FEE_RECIPIENT_PK = new PublicKey(LP_ZAP_FEE_RECIPIENT_ID)
export const LP_ZAP_FEE_BPS = 1n
export const LP_ZAP_BPS_DENOMINATOR = 10_000n

export const TAG_COMPOSE = 0
export const COMPOSE_LIMITS = {
  watch: 8,
  steps: 8,
  stepAccounts: 48,
  patches: 8,
  stepData: 1024,
  checks: 16,
} as const
export const COMPOSE_PATCH_LEN = 21
export const COMPOSE_CHECK_LEN = 10
export const COMPOSE_FEE_LEN = 6

const TOKEN_PROGRAM_PK = new PublicKey(ADDR.TOKEN_PROGRAM)
const TOKEN_2022_PROGRAM_PK = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
const ATA_PROGRAM_PK = new PublicKey(ADDR.ATA_PROGRAM)

/** 0 delta, 1 delta*num/den, 2 delta*num/den - sub (saturating), 3 min(delta, num). */
export type PatchMode = 0 | 1 | 2 | 3
/** 0 = final delta >= bound, 1 = final delta <= bound. */
export type CheckKind = 0 | 1

const U64_MAX = (1n << 64n) - 1n
const I64_MIN = -(1n << 63n)
const I64_MAX = (1n << 63n) - 1n
const U32_MAX = 0xffff_ffff

export interface ComposePatch {
  dataOffset: number
  watchSlot: number
  fromStep: number
  mode: PatchMode
  num: number
  den: number
  sub: bigint
}

export interface ComposeFee {
  watchSlot: number
  feeAtaIndex: number
  mintIndex: number
  tokenProgramIndex: number
  ataProgramIndex: number
  systemProgramIndex: number
}

export interface ComposeStep {
  programIndex: number
  accounts: number[]
  data: Uint8Array
  patches: ComposePatch[]
  fee: ComposeFee | null
}

export interface ComposeCheck {
  watchSlot: number
  kind: CheckKind
  bound: bigint
}

export interface ComposeDescription {
  watch: number[]
  steps: ComposeStep[]
  checks: ComposeCheck[]
}

export class ComposeError extends Error {}

function bad(message: string): never {
  throw new ComposeError(message)
}

function checkU8(v: number, what: string): number {
  if (!Number.isInteger(v) || v < 0 || v > 255) bad(`${what} must be a u8`)
  return v
}

function validateCompose(desc: ComposeDescription): void {
  if (desc.watch.length > COMPOSE_LIMITS.watch) bad('Too many watched accounts')
  if (desc.steps.length > COMPOSE_LIMITS.steps) bad('Too many composed steps')
  if (desc.checks.length > COMPOSE_LIMITS.checks) bad('Too many final checks')
  desc.watch.forEach((w) => checkU8(w, 'Watched account index'))
  desc.steps.forEach((step, index) => {
    checkU8(step.programIndex, 'Step program index')
    if (step.accounts.length > COMPOSE_LIMITS.stepAccounts) bad('Composed step has too many accounts')
    step.accounts.forEach((a) => checkU8(a, 'Step account index'))
    if (step.data.length > COMPOSE_LIMITS.stepData) bad('Composed step data is too long')
    if (step.patches.length > COMPOSE_LIMITS.patches) bad('Composed step has too many patches')
    for (const p of step.patches) {
      if (!Number.isInteger(p.dataOffset) || p.dataOffset < 0 || p.dataOffset + 8 > step.data.length) {
        bad('Patch offset lies outside the step data')
      }
      if (p.watchSlot >= desc.watch.length || !Number.isInteger(p.fromStep) || p.fromStep < 0 || p.fromStep >= index) {
        bad('Patch watch slot or source step is out of range')
      }
      if (p.mode !== 0 && p.mode !== 1 && p.mode !== 2 && p.mode !== 3) bad('Unknown patch mode')
      if (!Number.isInteger(p.num) || p.num < 0 || p.num > U32_MAX || !Number.isInteger(p.den) || p.den < 0 || p.den > U32_MAX) {
        bad('Patch num/den must be u32')
      }
      if ((p.mode === 1 || p.mode === 2) && p.den === 0) bad('Scaled patch needs a non-zero denominator')
      if (p.sub < 0n || p.sub > U64_MAX) bad('Patch sub must be a u64')
    }
    if (step.fee) {
      if (step.fee.watchSlot >= desc.watch.length) bad('Fee watch slot is out of range')
      checkU8(step.fee.feeAtaIndex, 'Fee ATA index')
      checkU8(step.fee.mintIndex, 'Fee mint index')
      checkU8(step.fee.tokenProgramIndex, 'Fee token program index')
      checkU8(step.fee.ataProgramIndex, 'Fee ATA program index')
      checkU8(step.fee.systemProgramIndex, 'Fee system program index')
    }
  })
  for (const c of desc.checks) {
    if (c.watchSlot >= desc.watch.length) bad('Check watch slot is out of range')
    if (c.kind !== 0 && c.kind !== 1) bad('Unknown check kind')
    if (c.bound < I64_MIN || c.bound > I64_MAX) bad('Check bound must be an i64')
  }
}

export function encodeCompose(desc: ComposeDescription): Uint8Array {
  validateCompose(desc)
  const out: number[] = []
  const tmp4 = new Uint8Array(4)
  const dv4 = new DataView(tmp4.buffer)
  const tmp8 = new Uint8Array(8)
  const dv8 = new DataView(tmp8.buffer)

  const push16 = (v: number) => out.push(v & 0xff, (v >>> 8) & 0xff)
  const push32 = (v: number) => {
    dv4.setUint32(0, v >>> 0, true)
    out.push(tmp4[0]!, tmp4[1]!, tmp4[2]!, tmp4[3]!)
  }
  const push64 = (v: bigint, signed = false) => {
    if (signed) dv8.setBigInt64(0, v, true)
    else dv8.setBigUint64(0, v, true)
    for (let i = 0; i < 8; i++) out.push(tmp8[i]!)
  }

  out.push(TAG_COMPOSE, desc.watch.length, ...desc.watch, desc.steps.length)
  for (const step of desc.steps) {
    out.push(step.programIndex, step.accounts.length, ...step.accounts)
    push16(step.data.length)
    for (let i = 0; i < step.data.length; i++) out.push(step.data[i]!)
    out.push(step.patches.length)
    for (const p of step.patches) {
      push16(p.dataOffset)
      out.push(p.watchSlot, p.fromStep, p.mode)
      push32(p.num)
      push32(p.den)
      push64(p.sub, false)
    }
    if (step.fee) {
      out.push(
        1,
        step.fee.watchSlot,
        step.fee.feeAtaIndex,
        step.fee.mintIndex,
        step.fee.tokenProgramIndex,
        step.fee.ataProgramIndex,
        step.fee.systemProgramIndex,
      )
    } else {
      out.push(0)
    }
  }
  out.push(desc.checks.length)
  for (const c of desc.checks) {
    out.push(c.watchSlot, c.kind)
    push64(c.bound, true)
  }
  return Uint8Array.from(out)
}

export function decodeCompose(bytes: Uint8Array): ComposeDescription {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 0
  const take = (n: number): Uint8Array => {
    if (at + n > bytes.length) bad('Truncated compose data')
    const s = bytes.subarray(at, at + n)
    at += n
    return s
  }
  const byte = () => take(1)[0]!
  if (byte() !== TAG_COMPOSE) bad('Not a compose instruction')
  const watch = Array.from(take(byte()))
  const steps: ComposeStep[] = []
  const stepCount = byte()
  for (let i = 0; i < stepCount; i++) {
    const programIndex = byte()
    const accounts = Array.from(take(byte()))
    const dataLenOff = at
    take(2)
    const dataLen = dv.getUint16(dataLenOff, true)
    const data = new Uint8Array(take(dataLen))
    const patches: ComposePatch[] = []
    const patchCount = byte()
    for (let j = 0; j < patchCount; j++) {
      const pOff = at
      take(COMPOSE_PATCH_LEN)
      patches.push({
        dataOffset: dv.getUint16(pOff, true),
        watchSlot: bytes[pOff + 2]!,
        fromStep: bytes[pOff + 3]!,
        mode: bytes[pOff + 4]! as PatchMode,
        num: dv.getUint32(pOff + 5, true),
        den: dv.getUint32(pOff + 9, true),
        sub: dv.getBigUint64(pOff + 13, true),
      })
    }
    const present = byte()
    if (present > 1) bad('Invalid fee flag')
    let fee: ComposeFee | null = null
    if (present === 1) {
      const f = take(COMPOSE_FEE_LEN)
      fee = {
        watchSlot: f[0]!,
        feeAtaIndex: f[1]!,
        mintIndex: f[2]!,
        tokenProgramIndex: f[3]!,
        ataProgramIndex: f[4]!,
        systemProgramIndex: f[5]!,
      }
    }
    steps.push({ programIndex, accounts, data, patches, fee })
  }
  const checks: ComposeCheck[] = []
  const checkCount = byte()
  for (let i = 0; i < checkCount; i++) {
    const cOff = at
    take(COMPOSE_CHECK_LEN)
    checks.push({
      watchSlot: bytes[cOff]!,
      kind: bytes[cOff + 1]! as CheckKind,
      bound: dv.getBigInt64(cOff + 2, true),
    })
  }
  if (at !== bytes.length) bad('Trailing compose data')
  const desc: ComposeDescription = { watch, steps, checks }
  validateCompose(desc)
  return desc
}

export const composerFee = (delta: bigint): bigint =>
  delta > 0n ? (delta * LP_ZAP_FEE_BPS) / LP_ZAP_BPS_DENOMINATOR : 0n

export const afterComposerFee = (delta: bigint): bigint => delta - composerFee(delta)

export function composerFeeAta(mint: PublicKey, tokenProgram: PublicKey = TOKEN_PROGRAM_PK): PublicKey {
  if (!tokenProgram.equals(TOKEN_PROGRAM_PK) && !tokenProgram.equals(TOKEN_2022_PROGRAM_PK)) {
    bad('Composer fees support only Token and Token-2022 mints')
  }
  return deriveAta(LP_ZAP_FEE_RECIPIENT_PK, mint, tokenProgram)
}

export interface ComposeStepInput {
  instruction: TransactionInstruction
  patches?: Array<{
    dataOffset: number
    watch: PublicKey
    fromStep: number
    mode?: PatchMode
    num?: number
    den?: number
    sub?: bigint
  }>
  fee?: { watch: PublicKey; mint: PublicKey; tokenProgram?: PublicKey } | null
}

export interface ComposeCheckInput {
  watch: PublicKey
  kind: 'min' | 'max'
  bound: bigint
}

/**
 * Builds one `ETZVHjJs` `compose` instruction from account-level CPI steps.
 * Payer is always outer account 0 (writable signer). Watched accounts get slots in first-use order.
 */
export function composeInstructions(args: {
  programId?: PublicKey
  payer: PublicKey
  steps: ComposeStepInput[]
  checks?: ComposeCheckInput[]
}): TransactionInstruction {
  const programId = args.programId ?? LP_ZAP_COMPOSER_PK
  const { payer, steps, checks = [] } = args
  if (!steps.length) bad('Nothing to compose')

  const keys: AccountMeta[] = [{ pubkey: payer, isSigner: true, isWritable: true }]
  const index = new Map<string, number>([[payer.toBase58(), 0]])

  const add = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean): number => {
    if (pubkey.equals(programId)) bad('The composer cannot compose itself')
    if (isSigner && !pubkey.equals(payer)) bad('Composed step unexpectedly requires another signer')
    const id = pubkey.toBase58()
    const at = index.get(id)
    if (at !== undefined) {
      if (isWritable) keys[at]!.isWritable = true
      return at
    }
    if (keys.length >= 256) bad('Composed instruction needs more than 256 accounts')
    keys.push({ pubkey, isSigner, isWritable })
    index.set(id, keys.length - 1)
    return keys.length - 1
  }

  const watch: number[] = []
  const slot = (pubkey: PublicKey, writable: boolean): number => {
    const outer = add(pubkey, false, writable)
    const existing = watch.indexOf(outer)
    if (existing !== -1) return existing
    watch.push(outer)
    return watch.length - 1
  }

  const described: ComposeStep[] = steps.map((step, i) => {
    const ix = step.instruction
    if (ix.programId.equals(programId)) bad('The composer cannot compose itself')
    const programIndex = add(ix.programId, false, false)
    const accounts = ix.keys.map((k) => add(k.pubkey, k.isSigner, k.isWritable))
    const patches: ComposePatch[] = (step.patches ?? []).map((p) => {
      if (p.fromStep >= i) bad('A patch can only read deltas from earlier steps')
      return {
        dataOffset: p.dataOffset,
        watchSlot: slot(p.watch, false),
        fromStep: p.fromStep,
        mode: p.mode ?? 0,
        num: p.num ?? 0,
        den: p.den ?? 0,
        sub: p.sub ?? 0n,
      }
    })
    let fee: ComposeFee | null = null
    if (step.fee) {
      const tokenProgram = step.fee.tokenProgram ?? TOKEN_PROGRAM_PK
      const ata = composerFeeAta(step.fee.mint, tokenProgram)
      const watchSlot = slot(step.fee.watch, true)
      fee = {
        watchSlot,
        feeAtaIndex: add(ata, false, true),
        mintIndex: add(step.fee.mint, false, false),
        tokenProgramIndex: add(tokenProgram, false, false),
        ataProgramIndex: add(ATA_PROGRAM_PK, false, false),
        systemProgramIndex: add(SystemProgram.programId, false, false),
      }
      add(LP_ZAP_FEE_RECIPIENT_PK, false, false)
    }
    return { programIndex, accounts, data: new Uint8Array(ix.data), patches, fee }
  })

  const describedChecks: ComposeCheck[] = checks.map((c) => ({
    watchSlot: slot(c.watch, false),
    kind: c.kind === 'min' ? 0 : 1,
    bound: c.bound,
  }))

  const data = encodeCompose({ watch, steps: described, checks: describedChecks })
  return new TransactionInstruction({ programId, keys, data })
}

// Proven Jupiter v6 Anchor discriminators with trailing:
//   [in_amount: u64][quoted_out_amount: u64][slippage_bps: u16][platform_fee_bps: u8] (19 bytes)
const JUP_DISC_SHARED_ACCOUNTS_ROUTE = Uint8Array.from([193, 32, 155, 51, 65, 214, 156, 129])
const JUP_DISC_ROUTE = Uint8Array.from([229, 23, 203, 151, 122, 227, 173, 42])
const JUP_V6_PROGRAM_ID = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'

function bytesEqualPrefix(buf: Uint8Array, prefix: Uint8Array): boolean {
  if (buf.length < prefix.length) return false
  for (let i = 0; i < prefix.length; i++) {
    if (buf[i] !== prefix[i]) return false
  }
  return true
}

/**
 * Verifies a Jupiter v6 swap instruction discriminator and asserts the exact u64 `in_amount`
 * at `data.length - 19` matches `expectedInAmount` bit-for-bit before allowing ETZVHjJs patching.
 * Never guesses offsets: returns null unless both discriminator and value match exactly.
 */
export function findVerifiedJupiterInAmountOffset(
  programId: string,
  swapData: Uint8Array,
  expectedInAmount: bigint,
): { inAmountOffset: number; quotedOutOffset: number } | null {
  if (programId !== JUP_V6_PROGRAM_ID) return null
  if (swapData.length < 8 + 19) return null
  if (
    !bytesEqualPrefix(swapData, JUP_DISC_SHARED_ACCOUNTS_ROUTE) &&
    !bytesEqualPrefix(swapData, JUP_DISC_ROUTE)
  ) {
    return null
  }
  const inAmountOffset = swapData.length - 19
  const quotedOutOffset = swapData.length - 11
  const dv = new DataView(swapData.buffer, swapData.byteOffset, swapData.byteLength)
  const observed = dv.getBigUint64(inAmountOffset, true)
  if (observed !== expectedInAmount) return null
  return { inAmountOffset, quotedOutOffset }
}

/**
 * Clones a Jupiter swap instruction and sets `quoted_out_amount` to 1 atom so ETZVHjJs can patch
 * `in_amount` dynamically from an upstream unwrap delta while enforcing the user's exact minimum
 * output in `ComposeCheck`.
 */
export function relaxJupiterQuotedOutForCompose(
  ix: TransactionInstruction,
  quotedOutOffset: number,
  minOutAtoms = 1n,
): TransactionInstruction {
  const cloned = new Uint8Array(ix.data)
  const dv = new DataView(cloned.buffer, cloned.byteOffset, cloned.byteLength)
  dv.setBigUint64(quotedOutOffset, minOutAtoms > 0n ? minOutAtoms : 1n, true)
  return new TransactionInstruction({
    programId: ix.programId,
    keys: ix.keys,
    data: cloned,
  })
}

export async function loadAddressLookupTables(
  env: WorkerEnv,
  altAddresses: string[],
): Promise<EdgeAddressLookupTable[]> {
  const unique = Array.from(new Set(altAddresses.filter((a) => typeof a === 'string' && a.length >= 32)))
  if (unique.length === 0) return []
  const res = await rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
    unique,
    { encoding: 'base64', commitment: 'confirmed' },
  ])
  const tables: EdgeAddressLookupTable[] = []
  for (let i = 0; i < unique.length; i++) {
    const b64 = res?.value?.[i]?.data?.[0]
    if (!b64) continue
    try {
      tables.push(parseAddressLookupTableEdge(new PublicKey(unique[i]!), base64ToBytes(b64)))
    } catch {}
  }
  return tables
}

export function dedupeInstructions(ixs: TransactionInstruction[]): TransactionInstruction[] {
  const out: TransactionInstruction[] = []
  for (const ix of ixs) {
    if (ix.programId.equals(ComputeBudgetProgram.programId)) continue
    const dup = out.some(
      (prev) =>
        prev.programId.equals(ix.programId) &&
        prev.data.length === ix.data.length &&
        prev.keys.length === ix.keys.length &&
        prev.data.every((b, idx) => b === ix.data[idx]) &&
        prev.keys.every(
          (k, idx) =>
            k.pubkey.equals(ix.keys[idx]!.pubkey) &&
            k.isSigner === ix.keys[idx]!.isSigner &&
            k.isWritable === ix.keys[idx]!.isWritable,
        ),
    )
    if (!dup) out.push(ix)
  }
  return out
}

export function compileComposedAtomicTx(args: {
  payer: PublicKey
  recentBlockhash: string
  before?: TransactionInstruction[]
  compose: TransactionInstruction
  after?: TransactionInstruction[]
  lookupTables?: EdgeAddressLookupTable[]
  computeUnitLimit?: number
  microLamports?: number
}): { serialized: Uint8Array; version: 'v0' | 'legacy'; bytes: number } | null {
  const instructions: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: args.computeUnitLimit ?? 600_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: args.microLamports ?? 2_500 }),
    ...dedupeInstructions(args.before ?? []),
    args.compose,
    ...dedupeInstructions(args.after ?? []),
  ]
  const tables = args.lookupTables ?? []
  if (tables.length > 0) {
    const msg = new TransactionMessage({
      payerKey: args.payer,
      recentBlockhash: args.recentBlockhash,
      instructions,
    }).compileToV0Message(tables)
    const serialized = new VersionedTransaction(msg).serialize()
    if (serialized.length <= 1_232) {
      return { serialized, version: 'v0', bytes: serialized.length }
    }
    return null
  }
  const legacyTx = new Transaction({ feePayer: args.payer, recentBlockhash: args.recentBlockhash })
  legacyTx.add(...instructions)
  const legacyBytes = legacyTx.serialize({ requireAllSignatures: false, verifySignatures: false })
  if (legacyBytes.length <= 1_232) {
    return { serialized: legacyBytes, version: 'legacy', bytes: legacyBytes.length }
  }
  return null
}
