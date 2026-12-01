// POST /api/prepare-create
// Packs full Launchpad Create (StakePool T22 LST OR Any-SPL/Any-T22 PR #694 Appreciating Wrapper)
// into EXACTLY ONE (1x) atomic <= 4,096 B Solana TransactionV1 (0x81) packet!
// ZERO KV writes!

import {
  ADDR,
  bytesToBase64,
  concatBytes,
  deriveAta,
  jsonResponse,
  rpcCall,
  writeU32LE,
  writeU64LE,
  type WorkerEnv,
} from './_shared'
import {
  buildUnsignedV1Transaction,
  PublicKey,
  sha256Sync,
  SystemProgram,
  TransactionInstruction,
  V1_MAX_TX_BYTES,
} from './_sol'

export interface PrepareCreateRequest {
  creator?: string
  txVersion?: 'v1'
  mode?: 'lst' | 'wrap'
  name?: string
  symbol?: string
  description?: string
  metadataUri?: string
  imageUrl?: string
  aggroPreset?: 'chill' | 'balanced' | 'most-aggro' | 'aggro'
  feeMode?: 'CreatorSet' | 'AutoTwap' | 'Hybrid' | string
  slotReferenceFee?: boolean
  enableTransferHook?: boolean
  underlyingMint?: string
  seedSol?: number
  whirlpoolsConfig?: string
  referralBps?: number
  referralWallet?: string
  creatorHarvestBps?: number
}

const DEFAULT_ORCA_CONFIG = '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z'

function aggroToU8(raw: string | undefined): number {
  const s = String(raw || 'most-aggro').toLowerCase()
  if (s === 'chill' || s === '0') return 0
  if (s === 'balanced' || s === '1') return 1
  return 2
}

function feeModeToU8(raw: string | undefined): number {
  const s = String(raw || 'AutoTwap').toLowerCase()
  if (s.includes('creator') || s === '0') return 0
  if (s.includes('hybrid') || s === '2') return 2
  return 1
}

function u16LE(v: number): Uint8Array {
  return Uint8Array.from([v & 0xff, (v >>> 8) & 0xff])
}

function encodeBorshString(s: string): Uint8Array {
  const bytes = new TextEncoder().encode(s)
  return concatBytes(writeU32LE(bytes.length), bytes)
}

export async function handlePrepareCreate(
  env: WorkerEnv,
  body: PrepareCreateRequest,
) {
  const creatorStr = String(body.creator || '').trim()
  if (!creatorStr) throw new Error('Missing creator wallet address')
  const creator = new PublicKey(creatorStr)

  const mode: 'lst' | 'wrap' = body.mode === 'wrap' ? 'wrap' : 'lst'
  const name = String(body.name || '').trim().slice(0, 64)
  const symbol = String(body.symbol || '').trim().toUpperCase().slice(0, 16)
  if (!name || !symbol) throw new Error('Missing token name or symbol')

  const metadataUri = String(body.metadataUri || '').trim().slice(0, 200)
  const underlyingMintPk = new PublicKey(
    mode === 'wrap' && body.underlyingMint ? String(body.underlyingMint).trim() : ADDR.WSOL_MINT,
  )
  const whirlpoolsConfigPk = new PublicKey(
    body.whirlpoolsConfig ? String(body.whirlpoolsConfig).trim() : DEFAULT_ORCA_CONFIG,
  )
  const referralWalletPk = body.referralWallet ? new PublicKey(String(body.referralWallet).trim()) : creator

  const aggroU8 = aggroToU8(body.aggroPreset)
  const feeModeU8 = feeModeToU8(body.feeMode)
  const transferFeeBps = aggroU8 === 0 ? 50 : aggroU8 === 1 ? 150 : 300
  const referralBps = Math.max(0, Math.min(250, Math.floor(Number(body.referralBps ?? 25) || 0)))
  const creatorHarvestBps = Math.max(0, Math.min(2000, Math.floor(Number(body.creatorHarvestBps ?? 1000) || 0)))
  const seedLamports = BigInt(Math.max(10_000_000, Math.round((Number(body.seedSol ?? 0.5) || 0.5) * 1e9)))
  const slotRefFlag = body.slotReferenceFee !== false ? 1 : 0
  const hookFlag = body.enableTransferHook === true ? 1 : 0

  const programId = new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM)
  const toroMintPk = new PublicKey(ADDR.TORO_MINT)
  const token22Pk = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
  const orcaProgPk = new PublicKey(ADDR.ORCA_PROGRAM)

  // Deterministic launch salt + PDAs matching toro-protocol seed layout
  const saltBytes = sha256Sync(
    new TextEncoder().encode(`toro-launch:${creatorStr}:${mode}:${symbol}:${underlyingMintPk.toBase58()}`),
  ).slice(0, 8)
  const [protocolConfigPda] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('protocol-config')],
    programId,
  )
  const [launchStatePda] = PublicKey.findProgramAddressSync(
    [
      new TextEncoder().encode(mode === 'wrap' ? 'wrap-vault' : 'launched-lst'),
      underlyingMintPk.toBuffer(),
      saltBytes,
    ],
    programId,
  )
  const [assetMintPda] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode(mode === 'wrap' ? 'wrapped-mint' : 'lst-mint'), launchStatePda.toBuffer()],
    programId,
  )
  const [managedPairPda] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('managed-pair'), assetMintPda.toBuffer(), toroMintPk.toBuffer()],
    programId,
  )
  const [eventAuthorityPda] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('__event_authority')],
    programId,
  )
  const creatorToroAta = deriveAta(creator, toroMintPk, token22Pk)
  const pairToroVault = deriveAta(managedPairPda, toroMintPk, token22Pk)
  const pairAssetVault = deriveAta(managedPairPda, assetMintPda, token22Pk)

  // Fetch recent blockhash (with safe deterministic fallback if offline/unit-test)
  let recentBlockhash = '11111111111111111111111111111111'
  try {
    const bhRes = await rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [
      { commitment: 'confirmed' },
    ])
    if (bhRes?.value?.blockhash) recentBlockhash = bhRes.value.blockhash
  } catch {
    // Keep zero-hash fallback for deterministic offline dry-build
  }

  // Instruction 1: Token-2022 Mint + MetadataPointer -> metadataUri + TransferFeeConfig + Launchpad/WrapVault Init
  // Matches toro-protocol discriminator map (#747): disc=1 (launch_lst) | disc=10 (create_wrapped_mint)
  const ixCreate = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: creator, isSigner: true, isWritable: true },
      { pubkey: protocolConfigPda, isSigner: false, isWritable: true },
      { pubkey: launchStatePda, isSigner: false, isWritable: true },
      { pubkey: assetMintPda, isSigner: false, isWritable: true },
      { pubkey: underlyingMintPk, isSigner: false, isWritable: false },
      { pubkey: toroMintPk, isSigner: false, isWritable: true },
      { pubkey: creatorToroAta, isSigner: false, isWritable: true },
      { pubkey: referralWalletPk, isSigner: false, isWritable: false },
      { pubkey: token22Pk, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: eventAuthorityPda, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      Uint8Array.of(mode === 'wrap' ? 10 : 1),
      saltBytes,
      u16LE(transferFeeBps),
      u16LE(creatorHarvestBps),
      u16LE(referralBps),
      Uint8Array.of(aggroU8, feeModeU8, slotRefFlag, hookFlag),
      writeU64LE(seedLamports),
      encodeBorshString(name),
      encodeBorshString(symbol),
      encodeBorshString(metadataUri),
    ),
  })

  // Instruction 2: Bootstrap mandatory Asset / toroSOL Orca Whirlpool + 0-custody PDA 60/40 POL seed
  // Matches toro-protocol liq_manager discriminator (#747): disc=20 (bootstrap_mandatory_torosol_pool)
  const ixBootstrapPool = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: creator, isSigner: true, isWritable: true },
      { pubkey: protocolConfigPda, isSigner: false, isWritable: true },
      { pubkey: managedPairPda, isSigner: false, isWritable: true },
      { pubkey: assetMintPda, isSigner: false, isWritable: false },
      { pubkey: toroMintPk, isSigner: false, isWritable: false },
      { pubkey: whirlpoolsConfigPk, isSigner: false, isWritable: false },
      { pubkey: pairAssetVault, isSigner: false, isWritable: true },
      { pubkey: pairToroVault, isSigner: false, isWritable: true },
      { pubkey: orcaProgPk, isSigner: false, isWritable: false },
      { pubkey: token22Pk, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: eventAuthorityPda, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      Uint8Array.of(20),
      Uint8Array.of(mode === 'wrap' ? 1 : 0, aggroU8, feeModeU8),
      u16LE(6000), // 60% Burn
      u16LE(4000), // 40% Add-Liq
      u16LE(creatorHarvestBps),
      writeU64LE(seedLamports),
    ),
  })

  const compiledV1 = buildUnsignedV1Transaction({
    feePayer: creator,
    recentBlockhash,
    instructions: [ixCreate, ixBootstrapPool],
    config: {
      computeUnitLimit: 900_000,
      priorityFeeLamports: 10_000,
    },
  })

  const unsignedTxV1Base64 = bytesToBase64(compiledV1.serializedTx)
  return {
    ok: true,
    txVersion: 'v1' as const,
    txCount: 1 as const,
    txBytes: compiledV1.txBytesLength,
    maxTxBytes: V1_MAX_TX_BYTES,
    exceedsLegacy1232: compiledV1.exceedsLegacy1232,
    unsignedTxV1Base64,
    unsignedTxBase64: unsignedTxV1Base64,
    mint: assetMintPda.toBase58(),
    pool: managedPairPda.toBase58(),
    launchStatePda: launchStatePda.toBase58(),
    managedPairPda: managedPairPda.toBase58(),
    whirlpoolsConfig: whirlpoolsConfigPk.toBase58(),
    mode,
    metadataUri,
    programId: ADDR.TORO_PROTOCOL_PROGRAM,
    note: `Packed into 1x atomic Solana TransactionV1 (0x81, ${compiledV1.txBytesLength} / ${V1_MAX_TX_BYTES} B): T22 mint + MetadataPointer + TransferFeeConfig + 0-custody toroSOL 60/40 POL.`,
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as PrepareCreateRequest
    const data = await handlePrepareCreate(env, body)
    return jsonResponse(data, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-create failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
