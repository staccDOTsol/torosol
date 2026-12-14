// Live Mainnet `wrap_nav_pinocchio` (`Fwd8W2RJ3ptGutucK1aTUYfe8iXj37WtjQBzUx7awF9K`)
// Instruction Builders & Backpointer Registry Decoder (0%..99% Token-2022 TransferFee, zero 10% cap!).
// Byte-identical to `token-wrap-/pinocchio-program/src/{lib,processor,backpointer}.rs`.

import {
  ADDR,
  concatBytes,
  deriveAta,
  ixCreateAtaIdempotent,
  writeU64LE,
} from './_shared'
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  generateEphemeralKeypair,
  serializePartiallySignedLegacy,
  type EphemeralEd25519Keypair,
} from './_sol'

export const WRAP_NAV_PINOCCHIO_PK = new PublicKey(ADDR.WRAP_NAV_PINOCCHIO_PROGRAM)
const TOKEN_2022_PK = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
const utf8 = (s: string) => new TextEncoder().encode(s)

export const PINOCCHIO_BACKPOINTER_LEN = 136
// Token-2022 Mint with TransferFeeConfig (166 + 112 = 278) + MetadataPointer (+68 = 346)
const T22_MINT_BASE_LEN = 346
// Token-2022 InitializeTokenMetadata Anchor-style SHA256("spl_token_metadata_interface:initialize_account")[..8]
const T22_META_INIT_DISC = Uint8Array.from([210, 225, 30, 162, 88, 184, 77, 141])

function u16LE(v: number): Uint8Array {
  return Uint8Array.from([v & 0xff, (v >>> 8) & 0xff])
}

function u32LE(v: number): Uint8Array {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, v, true)
  return b
}

export function derivePinocchioAuthorityPda(wrappedMint: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [utf8('mint_authority'), wrappedMint.toBytes()],
    WRAP_NAV_PINOCCHIO_PK,
  )
}

export function derivePinocchioBackpointerPda(wrappedMint: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [utf8('backpointer'), wrappedMint.toBytes()],
    WRAP_NAV_PINOCCHIO_PK,
  )
}

export interface ParsedPinocchioBackpointer {
  pda: string
  wrappedMint: string
  unwrappedMint: string
  escrow: string
  unwrappedTokenProgram: string
  wrappedTokenProgram: string
  authorityBump: number
  decimals: number
}

export function parsePinocchioBackpointer(
  pda: string,
  wrappedMint: string,
  buf: Uint8Array,
): ParsedPinocchioBackpointer | null {
  if (buf.length < PINOCCHIO_BACKPOINTER_LEN) return null
  // All-zero unwrapped_mint means uninitialized
  let nonZero = false
  for (let i = 0; i < 32; i++) {
    if (buf[i] !== 0) {
      nonZero = true
      break
    }
  }
  if (!nonZero) return null
  return {
    pda,
    wrappedMint,
    unwrappedMint: new PublicKey(buf.subarray(0, 32)).toBase58(),
    escrow: new PublicKey(buf.subarray(32, 64)).toBase58(),
    unwrappedTokenProgram: new PublicKey(buf.subarray(64, 96)).toBase58(),
    wrappedTokenProgram: new PublicKey(buf.subarray(96, 128)).toBase58(),
    authorityBump: buf[128] ?? 0,
    decimals: buf[129] ?? 9,
  }
}

function ixT22InitTransferFeeConfig(
  mint: PublicKey,
  configAuth: PublicKey,
  withdrawAuth: PublicKey,
  feeBps: number,
  maxFee: bigint,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PK,
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
    data: concatBytes(
      Uint8Array.of(26, 0),
      Uint8Array.of(1),
      configAuth.toBytes(),
      Uint8Array.of(1),
      withdrawAuth.toBytes(),
      u16LE(Math.max(0, Math.min(9900, Math.round(feeBps)))),
      writeU64LE(maxFee),
    ),
  })
}

function ixT22InitMetadataPointer(
  mint: PublicKey,
  authority: PublicKey,
  metadataAddress: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PK,
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
    data: concatBytes(Uint8Array.of(39, 0), authority.toBytes(), metadataAddress.toBytes()),
  })
}

function ixT22InitMint2(
  mint: PublicKey,
  decimals: number,
  mintAuthority: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PK,
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
    data: concatBytes(
      Uint8Array.of(20),
      Uint8Array.of(decimals & 0xff),
      mintAuthority.toBytes(),
      Uint8Array.of(0), // COption::None freeze_authority (unfreezable forever!)
    ),
  })
}

function ixT22InitTokenMetadata(
  mint: PublicKey,
  updateAuthority: PublicKey,
  mintAuthoritySigner: PublicKey,
  name: string,
  symbol: string,
  uri: string,
): TransactionInstruction {
  const nB = utf8(name.slice(0, 32))
  const sB = utf8(symbol.slice(0, 10))
  const uB = utf8(uri.slice(0, 128))
  return new TransactionInstruction({
    programId: TOKEN_2022_PK,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: updateAuthority, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: mintAuthoritySigner, isSigner: true, isWritable: false },
    ],
    data: concatBytes(
      T22_META_INIT_DISC,
      u32LE(nB.length),
      nB,
      u32LE(sB.length),
      sB,
      u32LE(uB.length),
      uB,
    ),
  })
}

function ixT22SetMintAuthority(
  mint: PublicKey,
  currentAuth: PublicKey,
  newAuth: PublicKey,
): TransactionInstruction {
  // Token-2022 SetAuthority (opcode 6), AuthorityType::MintTokens = 0, COption::Some(newAuth)
  return new TransactionInstruction({
    programId: TOKEN_2022_PK,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: currentAuth, isSigner: true, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(6, 0, 1), newAuth.toBytes()),
  })
}

export function ixPinocchioInitBackpointer(args: {
  backpointerPda: PublicKey
  backpointerBump: number
  wrappedMint: PublicKey
  escrow: PublicKey
  unwrappedMint: PublicKey
  unwrappedTokenProgram: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: WRAP_NAV_PINOCCHIO_PK,
    keys: [
      { pubkey: args.backpointerPda, isSigner: false, isWritable: true },
      { pubkey: args.wrappedMint, isSigner: false, isWritable: false },
      { pubkey: args.escrow, isSigner: false, isWritable: false },
      { pubkey: args.unwrappedMint, isSigner: false, isWritable: false },
      { pubkey: args.unwrappedTokenProgram, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PK, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(4, args.backpointerBump),
  })
}

export function ixPinocchioWrap(args: {
  escrow: PublicKey
  wrappedMint: PublicKey
  recipientWrappedAta: PublicKey
  mintAuthorityPda: PublicKey
  mintAuthorityBump: number
  depositorUnwrappedAta: PublicKey
  depositor: PublicKey
  unwrappedMint: PublicKey
  unwrappedTokenProgram: PublicKey
  amount: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: WRAP_NAV_PINOCCHIO_PK,
    keys: [
      { pubkey: args.escrow, isSigner: false, isWritable: true },
      { pubkey: args.wrappedMint, isSigner: false, isWritable: true },
      { pubkey: args.recipientWrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.mintAuthorityPda, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PK, isSigner: false, isWritable: false },
      { pubkey: args.depositorUnwrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.depositor, isSigner: true, isWritable: false },
      { pubkey: args.unwrappedMint, isSigner: false, isWritable: false },
      { pubkey: args.unwrappedTokenProgram, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(1), writeU64LE(args.amount), Uint8Array.of(args.mintAuthorityBump)),
  })
}

export function ixPinocchioUnwrap(args: {
  escrow: PublicKey
  wrappedMint: PublicKey
  holderWrappedAta: PublicKey
  holder: PublicKey
  recipientUnwrappedAta: PublicKey
  mintAuthorityPda: PublicKey
  mintAuthorityBump: number
  unwrappedMint: PublicKey
  unwrappedTokenProgram: PublicKey
  shares: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: WRAP_NAV_PINOCCHIO_PK,
    keys: [
      { pubkey: args.escrow, isSigner: false, isWritable: true },
      { pubkey: args.wrappedMint, isSigner: false, isWritable: true },
      { pubkey: args.holderWrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.holder, isSigner: true, isWritable: false },
      { pubkey: args.recipientUnwrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.mintAuthorityPda, isSigner: false, isWritable: false },
      { pubkey: args.unwrappedMint, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PK, isSigner: false, isWritable: false },
      { pubkey: args.unwrappedTokenProgram, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(2), writeU64LE(args.shares), Uint8Array.of(args.mintAuthorityBump)),
  })
}

export function ixPinocchioCrankFees(args: {
  wrappedMint: PublicKey
  scratchAta: PublicKey
  mintAuthorityPda: PublicKey
  mintAuthorityBump: number
  treasuryAta: PublicKey
  harvestSources?: PublicKey[]
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: WRAP_NAV_PINOCCHIO_PK,
    keys: [
      { pubkey: args.wrappedMint, isSigner: false, isWritable: true },
      { pubkey: args.scratchAta, isSigner: false, isWritable: true },
      { pubkey: args.mintAuthorityPda, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PK, isSigner: false, isWritable: false },
      { pubkey: args.treasuryAta, isSigner: false, isWritable: true },
      ...(args.harvestSources ?? []).slice(0, 8).map((pk) => ({ pubkey: pk, isSigner: false, isWritable: true })),
    ],
    data: Uint8Array.of(3, args.mintAuthorityBump),
  })
}

/**
 * Builds a single atomic unsigned transaction creating a high-fee (0%..99% T22)
 * `wrap_nav_pinocchio` (`Fwd8W2RJ`) wrapper with on-chain T22 TokenMetadata,
 * authority-locked mint, PDA escrow ATA, and registered Backpointer PDA.
 * Ephemeral `wrappedMintKp` partially signs the tx so the user only signs once!
 */
export async function buildPinocchioCreateWrapTx(args: {
  payer: PublicKey
  unwrappedMint: PublicKey
  unwrappedTokenProgram: PublicKey
  decimals: number
  transferFeeBps: number
  name: string
  symbol: string
  uri: string
  recentBlockhash: string
  mintRentLamports: bigint
  backpointerRentLamports: bigint
}): Promise<{
  serializedBytes: Uint8Array
  wrappedMint: PublicKey
  mintAuthorityPda: PublicKey
  escrowAta: PublicKey
  backpointerPda: PublicKey
  wrappedMintKp: EphemeralEd25519Keypair
}> {
  const wrappedMintKp = await generateEphemeralKeypair()
  const wrappedMint = wrappedMintKp.publicKey
  const [mintAuthorityPda] = derivePinocchioAuthorityPda(wrappedMint)
  const [backpointerPda, backpointerBump] = derivePinocchioBackpointerPda(wrappedMint)
  const escrowAta = deriveAta(mintAuthorityPda, args.unwrappedMint, args.unwrappedTokenProgram)

  // Space for base mint + TransferFeeConfig + MetadataPointer; rent covers extra TokenMetadata realloc bytes!
  const cleanName = args.name.slice(0, 32)
  const cleanSym = args.symbol.slice(0, 10)
  const cleanUri = args.uri.slice(0, 128)
  const extraMetaBytes = 4 + 64 + 4 + utf8(cleanName).length + 4 + utf8(cleanSym).length + 4 + utf8(cleanUri).length + 16
  // Conservative rent buffer for T22 TokenMetadata dynamic realloc (~6,960 lamports/byte)
  const totalMintRent = args.mintRentLamports + BigInt(extraMetaBytes) * 7_500n

  const tx = new Transaction({
    feePayer: args.payer,
    recentBlockhash: args.recentBlockhash,
  })
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }))
  tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2_500 }))

  // 1. Allocate Token-2022 wrappedMint account with enough lamports for TokenMetadata extension realloc
  tx.add(
    new TransactionInstruction({
      programId: SystemProgram.programId,
      keys: [
        { pubkey: args.payer, isSigner: true, isWritable: true },
        { pubkey: wrappedMint, isSigner: true, isWritable: true },
      ],
      data: concatBytes(
        u32LE(0),
        writeU64LE(totalMintRent),
        writeU64LE(BigInt(T22_MINT_BASE_LEN)),
        TOKEN_2022_PK.toBytes(),
      ),
    }),
  )
  // 2. Initialize TransferFeeConfig (0..9900 bps = 0%..99%!) with PDA as config & withdraw authority
  tx.add(
    ixT22InitTransferFeeConfig(
      wrappedMint,
      mintAuthorityPda,
      mintAuthorityPda,
      args.transferFeeBps,
      18_446_744_073_709_551_615n, // u64::MAX
    ),
  )
  // 3. Initialize MetadataPointer pointing to mint itself
  tx.add(ixT22InitMetadataPointer(wrappedMint, args.payer, wrappedMint))
  // 4. Initialize Mint2 temporarily with payer as mintAuthority so payer can sign InitializeTokenMetadata
  tx.add(ixT22InitMint2(wrappedMint, args.decimals, args.payer))
  // 5. Write on-chain Token-2022 TokenMetadata (name, symbol, uri)
  tx.add(ixT22InitTokenMetadata(wrappedMint, args.payer, args.payer, cleanName, cleanSym, cleanUri))
  // 6. Permanently transfer MintTokens authority to Fwd8W2RJ mint_authority PDA (zero admin custody!)
  tx.add(ixT22SetMintAuthority(wrappedMint, args.payer, mintAuthorityPda))
  // 7. Create escrow ATA owned by mint_authority PDA (supports SPL & Token-2022 underlyings!)
  tx.add(
    ixCreateAtaIdempotent(
      args.payer,
      escrowAta,
      mintAuthorityPda,
      args.unwrappedMint,
      args.unwrappedTokenProgram,
    ),
  )
  // 8. Pre-fund backpointer PDA with rent-exempt lamports for 136 bytes
  tx.add(
    SystemProgram.transfer({
      fromPubkey: args.payer,
      toPubkey: backpointerPda,
      lamports: Number(args.backpointerRentLamports),
    }),
  )
  // 9. Register wrappedMint -> (unwrappedMint, escrow) in Fwd8W2RJ Backpointer PDA!
  tx.add(
    ixPinocchioInitBackpointer({
      backpointerPda,
      backpointerBump,
      wrappedMint,
      escrow: escrowAta,
      unwrappedMint: args.unwrappedMint,
      unwrappedTokenProgram: args.unwrappedTokenProgram,
    }),
  )

  const serializedBytes = await serializePartiallySignedLegacy(
    args.payer,
    args.recentBlockhash,
    tx.instructions,
    [wrappedMintKp],
  )
  return {
    serializedBytes,
    wrappedMint,
    mintAuthorityPda,
    escrowAta,
    backpointerPda,
    wrappedMintKp,
  }
}
