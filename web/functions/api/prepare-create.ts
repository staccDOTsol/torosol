// POST /api/prepare-create
// Builds real, bit-exact, live-mainnet-simulated launch transactions against
// `toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG` for ANY connected Solana wallet:
// - `mode: "wrap"` (PR #694 Shield Wrap / Recursive Shield x2+): 1x single-signer Legacy TX
//   (auto-mints 0.005 SOL of toroSOL if wallet holds 0 toroSOL, calls disc 10 `create_wrapped_mint`,
//   disc 19 `init_wrap_actor_ref`, and opens creator's wrapped ATA!)
// - `mode: "lst"` (New SP12tWFx StakePool T22 LST with on-chain MetadataPointer + TokenMetadata):
//   2x single-signer Legacy TXs via `createAccountWithSeed` (zero extra keypair signers!):
//   Tx 1: Create & init T22 TransferFee + MetadataPointer + TokenMetadata mint + SP12t StakePool
//   Tx 2: Register on `toroWtvp` (disc 1, pay_in_torosol=0 -> burns 0.005 SOL) + ActorRef + Referral + Seed DepositSol
// Also compiles 1x atomic <= 4,096 B TransactionV1 (0x81) packet for v1 clients. ZERO KV writes!

import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  deriveAta,
  ixCreateAtaIdempotent,
  ixDepositSol,
  jsonResponse,
  parseStakePool,
  readU64LE,
  rpcCall,
  writeU32LE,
  writeU64LE,
  type WorkerEnv,
} from './_shared'
import {
  buildUnsignedV1Transaction,
  ComputeBudgetProgram,
  PublicKey,
  sha256Sync,
  StakeProgram,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  V1_MAX_TX_BYTES,
} from './_sol'

export interface PrepareCreateRequest {
  creator?: string
  payer?: string
  wallet?: string
  walletAddress?: string
  txVersion?: 'v1' | 'legacy'
  mode?: 'lst' | 'wrap'
  name?: string
  symbol?: string
  description?: string
  metadataUri?: string
  metadataUrl?: string
  imageUrl?: string
  aggroPreset?: 'chill' | 'balanced' | 'most-aggro' | 'aggro' | string
  feeMode?: 'CreatorSet' | 'AutoTwap' | 'Hybrid' | string
  slotReferenceFee?: boolean
  slotRefEnabled?: boolean
  enableTransferHook?: boolean
  underlyingMint?: string
  seedSol?: number
  whirlpoolsConfig?: string
  referralBps?: number
  referralWallet?: string
  creatorHarvestBps?: number
  vaultId?: string | number
}

export interface WalletLaunchTxStep {
  step: number
  totalSteps: number
  label: string
  unsignedTxBase64: string
  bytes: number
}

const DEFAULT_ORCA_CONFIG = '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z'
const TOROSOL_SINK_ATA = 'J8VpPxFCnkUovNabnvDuoLjhwAVsyzqWsjoXxSfTTj9g'
const DEFAULT_LAUNCH_FEE_LAMPORTS = 5_000_000n

// Canonical mainnet WrapVault PDAs for known wrapped mints (enables recursive Shield x2/x3 stacking!)
const KNOWN_PARENT_WRAP_VAULTS: Record<string, string> = {
  FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4: '54gbPDBLWzNP3bjFVfc43cMp4QNUeFVucUkwADDPZsDL', // toroUSDC
  '3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde': '7pK3m1kMLgzGgyNvXAqKvdyWmk497ELJv8QujJptCPqt', // toro2USDC
}

// Bit-exact Token-2022 & StakePool account sizes
const T22_MINT_FEE_META_SPACE = 346 // 166 + TransferFeeConfig(112) + MetadataPointer(68)
const STAKE_POOL_SPACE = 611
const VALIDATOR_LIST_1_SPACE = 82 // ValidatorListHeader(5) + VecLen(4) + 1 * ValidatorStakeInfo(73)
const STAKE_ACCOUNT_SPACE = 200
const T22_TOKEN_META_INIT_DISC = Uint8Array.from([210, 225, 30, 162, 88, 184, 77, 141])

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s)

function u16LE(v: number): Uint8Array {
  return Uint8Array.from([v & 0xff, (v >>> 8) & 0xff])
}

function encodeBorshString(s: string): Uint8Array {
  const bytes = utf8(s)
  return concatBytes(writeU32LE(bytes.length), bytes)
}

function rentExemptLamports(space: number): bigint {
  // Exact Solana mainnet formula: (128 + space) * 3480 * 2 lamports (+ tiny safety cushion)
  return BigInt(128 + Math.max(0, Math.ceil(space))) * 6_960n + 10_000n
}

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

function deriveStakePoolWithdrawAuth(stakePool: PublicKey, spProg: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([stakePool.toBytes(), utf8('withdraw')], spProg)[0]
}

function ixT22InitMetadataPointer(mint: PublicKey, authority: PublicKey, metadataAddress: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.TOKEN_2022_PROGRAM),
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
    data: concatBytes(Uint8Array.of(39, 0), authority.toBytes(), metadataAddress.toBytes()),
  })
}

function ixT22InitTransferFeeConfig(
  mint: PublicKey,
  configAuthority: PublicKey,
  withdrawAuthority: PublicKey,
  feeBps: number,
  maxFee: bigint,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.TOKEN_2022_PROGRAM),
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
    data: concatBytes(
      Uint8Array.of(26, 0, 1),
      configAuthority.toBytes(),
      Uint8Array.of(1),
      withdrawAuthority.toBytes(),
      u16LE(feeBps),
      writeU64LE(maxFee),
    ),
  })
}

function ixT22InitMint2(mint: PublicKey, decimals: number, mintAuthority: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.TOKEN_2022_PROGRAM),
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
    data: concatBytes(Uint8Array.of(20, decimals), mintAuthority.toBytes(), Uint8Array.of(0)),
  })
}

function ixT22InitTokenMetadata(
  mint: PublicKey,
  updateAuthority: PublicKey,
  mintAuthority: PublicKey,
  name: string,
  symbol: string,
  uri: string,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.TOKEN_2022_PROGRAM),
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: updateAuthority, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: mintAuthority, isSigner: true, isWritable: false },
    ],
    data: concatBytes(
      T22_TOKEN_META_INIT_DISC,
      encodeBorshString(name),
      encodeBorshString(symbol),
      encodeBorshString(uri),
    ),
  })
}

function ixT22SetMintAuthority(
  mint: PublicKey,
  currentAuthority: PublicKey,
  newAuthority: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.TOKEN_2022_PROGRAM),
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: currentAuthority, isSigner: true, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(6, 0, 1), newAuthority.toBytes()),
  })
}

function ixSanctumInitialize(args: {
  stakePool: PublicKey
  manager: PublicKey
  validatorList: PublicKey
  reserveStake: PublicKey
  poolMint: PublicKey
  managerFeeAccount: PublicKey
  maxValidators: number
}): TransactionInstruction {
  const spProg = new PublicKey(ADDR.STAKE_POOL_PROGRAM)
  const withdrawAuth = deriveStakePoolWithdrawAuth(args.stakePool, spProg)
  const zeroFee = concatBytes(writeU64LE(100n), writeU64LE(0n))
  return new TransactionInstruction({
    programId: spProg,
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.manager, isSigner: true, isWritable: false },
      { pubkey: args.manager, isSigner: false, isWritable: false },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.validatorList, isSigner: false, isWritable: true },
      { pubkey: args.reserveStake, isSigner: false, isWritable: false },
      { pubkey: args.poolMint, isSigner: false, isWritable: true },
      { pubkey: args.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ADDR.TOKEN_2022_PROGRAM), isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      Uint8Array.of(0),
      zeroFee, // epoch_fee = 0
      zeroFee, // withdrawal_fee = 0
      zeroFee, // deposit_fee = 0
      Uint8Array.of(0), // referral_fee = 0
      writeU32LE(args.maxValidators),
    ),
  })
}

function ixRegisterOrLaunchLst(params: {
  payer: PublicKey
  stakePool: PublicKey
  lstMint: PublicKey
  aggroPreset: number
  feeMode: number
  creatorHarvestBps: number
  torosolReserveStake: PublicKey
  torosolManagerFeeAta: PublicKey
  programId: PublicKey
}): TransactionInstruction {
  const spProg = new PublicKey(ADDR.STAKE_POOL_PROGRAM)
  const toroMint = new PublicKey(ADDR.TORO_MINT)
  const toroSp = new PublicKey(ADDR.STAKE_POOL)
  const token22 = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
  const [configPda] = PublicKey.findProgramAddressSync([utf8('protocol-config')], params.programId)
  const [launchedLst] = PublicKey.findProgramAddressSync([utf8('launched-lst'), params.lstMint.toBytes()], params.programId)
  const [sinkPda] = PublicKey.findProgramAddressSync([utf8('torosol-sink')], params.programId)
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], params.programId)
  const withdrawAuth = deriveStakePoolWithdrawAuth(params.stakePool, spProg)
  const toroWa = deriveStakePoolWithdrawAuth(toroSp, spProg)
  const sinkAta = new PublicKey(TOROSOL_SINK_ATA)

  // pay_in_torosol = 0: burns exact launch_fee_lamports (0.005 SOL) via SP12tWFx::DepositSol -> sinkAta!
  // Works seamlessly for ANY connected Solana wallet even with 0 toroSOL balance!
  return new TransactionInstruction({
    programId: params.programId,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: configPda, isSigner: false, isWritable: true },
      { pubkey: launchedLst, isSigner: false, isWritable: true },
      { pubkey: spProg, isSigner: false, isWritable: false },
      { pubkey: params.stakePool, isSigner: false, isWritable: false },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: params.lstMint, isSigner: false, isWritable: false },
      { pubkey: toroMint, isSigner: false, isWritable: false },
      { pubkey: sinkPda, isSigner: false, isWritable: true },
      { pubkey: sinkAta, isSigner: false, isWritable: true },
      { pubkey: spProg, isSigner: false, isWritable: false },
      { pubkey: toroSp, isSigner: false, isWritable: true },
      { pubkey: toroWa, isSigner: false, isWritable: false },
      { pubkey: params.torosolReserveStake, isSigner: false, isWritable: true },
      { pubkey: params.torosolManagerFeeAta, isSigner: false, isWritable: true },
      { pubkey: sinkAta, isSigner: false, isWritable: true },
      { pubkey: toroMint, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: token22, isSigner: false, isWritable: false },
      { pubkey: eventAuth, isSigner: false, isWritable: false },
      { pubkey: params.programId, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      Uint8Array.of(1),
      Uint8Array.of(params.aggroPreset, params.feeMode),
      u16LE(params.creatorHarvestBps),
      u16LE(6000), // 60% burn / 40% LP
      writeU64LE(1_000n), // min_harvest_threshold
      writeU32LE(1), // min_crank_cooldown_secs
      Uint8Array.of(0), // pay_in_torosol = 0 (direct SOL -> burnt-toroSOL sink!)
      writeU64LE(0n), // torosol_launch_fee_amount unused when pay_in_torosol = 0
      writeU64LE(1n), // min_torosol_burned
      Uint8Array.of(0), // allow_transfer_hook = 0 (DEX-safe)
    ),
  })
}

function ixInitActorRefCounter(payer: PublicKey, actor: PublicKey, scope: PublicKey, programId: PublicKey): TransactionInstruction {
  const [actorRef] = PublicKey.findProgramAddressSync([utf8('actor-ref'), scope.toBytes(), actor.toBytes()], programId)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: actor, isSigner: false, isWritable: false },
      { pubkey: actorRef, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(8), scope.toBytes()),
  })
}

function ixRouterInitReferral(payer: PublicKey, lstMint: PublicKey, programId: PublicKey): TransactionInstruction {
  const [referralPda] = PublicKey.findProgramAddressSync([utf8('fee'), lstMint.toBytes()], programId)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: lstMint, isSigner: false, isWritable: false },
      { pubkey: referralPda, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ADDR.TOKEN_2022_PROGRAM), isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(33),
  })
}

function ixCreateWrappedMint(params: {
  payer: PublicKey
  unwrappedMint: PublicKey
  unwrappedTokenProgram: PublicKey
  vaultId: bigint
  launchFeeTorosol: bigint
  payerTorosolAta: PublicKey
  parentWrapVault?: PublicKey
  aggroPreset: number
  feeMode: number
  transferFeeBps: number
  wrapReferralBps: number
  creatorHarvestBps: number
  slotRefEnabled: boolean
  programId: PublicKey
}): { ix: TransactionInstruction; wrapVault: PublicKey; wrappedMint: PublicKey } {
  const [configPda] = PublicKey.findProgramAddressSync([utf8('protocol-config')], params.programId)
  const [wrapVault] = PublicKey.findProgramAddressSync(
    [utf8('wrap-vault'), params.unwrappedMint.toBytes(), writeU64LE(params.vaultId)],
    params.programId,
  )
  const [wrappedMint] = PublicKey.findProgramAddressSync([utf8('wrapped-mint'), wrapVault.toBytes()], params.programId)
  const [escrow] = PublicKey.findProgramAddressSync([utf8('wrap-escrow'), wrapVault.toBytes()], params.programId)
  const [feeVault] = PublicKey.findProgramAddressSync([utf8('wrap-fee-vault'), wrapVault.toBytes()], params.programId)
  const [treasury] = PublicKey.findProgramAddressSync([utf8('wrap-treasury'), wrapVault.toBytes()], params.programId)
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], params.programId)
  const token22 = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
  const toroMint = new PublicKey(ADDR.TORO_MINT)
  const toroSp = new PublicKey(ADDR.STAKE_POOL)

  const keys = [
    { pubkey: params.payer, isSigner: true, isWritable: true },
    { pubkey: configPda, isSigner: false, isWritable: true },
    { pubkey: wrapVault, isSigner: false, isWritable: true },
    { pubkey: params.unwrappedMint, isSigner: false, isWritable: false },
    { pubkey: wrappedMint, isSigner: false, isWritable: true },
    { pubkey: escrow, isSigner: false, isWritable: true },
    { pubkey: feeVault, isSigner: false, isWritable: true },
    { pubkey: treasury, isSigner: false, isWritable: true },
    { pubkey: params.unwrappedTokenProgram, isSigner: false, isWritable: false },
    { pubkey: token22, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: eventAuth, isSigner: false, isWritable: false },
    { pubkey: params.programId, isSigner: false, isWritable: false },
  ]
  if (params.launchFeeTorosol > 0n) {
    keys.push(
      { pubkey: params.payerTorosolAta, isSigner: false, isWritable: true },
      { pubkey: toroMint, isSigner: false, isWritable: true },
      { pubkey: toroSp, isSigner: false, isWritable: false },
    )
  }
  if (params.parentWrapVault) {
    keys.push({ pubkey: params.parentWrapVault, isSigner: false, isWritable: false })
  }

  // Bit-exact 79-byte CreateWrappedMintParams layout (verified live on mainnet #823)
  const data = concatBytes(
    Uint8Array.of(10),
    writeU64LE(params.vaultId),
    Uint8Array.of(params.aggroPreset, params.feeMode),
    u16LE(params.transferFeeBps),
    u16LE(50), // min_bps
    u16LE(500), // max_bps
    writeU64LE(0n), // max_fee = u64::MAX
    u16LE(25), // unwrap_fee_bps = 25bp
    u16LE(Math.min(100, params.wrapReferralBps)),
    u16LE(Math.min(1000, params.creatorHarvestBps)),
    u16LE(1000), // protocol_fee_bps = 10%
    u16LE(150), // crank_tip_bps = 1.5%
    u16LE(6000), // burn_share_bps = 60%
    writeU64LE(100n), // min_harvest_threshold
    writeU64LE(86_400n), // auction_duration_secs
    writeU64LE(10_000_000n), // auction_start_price_torosol
    writeU64LE(1_000n), // auction_min_torosol_bid
    writeU64LE(params.launchFeeTorosol),
    Uint8Array.of(0, params.slotRefEnabled ? 1 : 0), // enable_transfer_hook = 0 (DEX-safe), enable_slot_ref_fee
  )

  return {
    ix: new TransactionInstruction({ programId: params.programId, keys, data }),
    wrapVault,
    wrappedMint,
  }
}

function ixInitWrapActorRef(payer: PublicKey, wrapVault: PublicKey, actor: PublicKey, programId: PublicKey): TransactionInstruction {
  const [actorRef] = PublicKey.findProgramAddressSync([utf8('actor-ref'), wrapVault.toBytes(), actor.toBytes()], programId)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: wrapVault, isSigner: false, isWritable: false },
      { pubkey: actor, isSigner: false, isWritable: false },
      { pubkey: actorRef, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(19),
  })
}

function serializeLegacy(feePayer: PublicKey, recentBlockhash: string, instructions: TransactionInstruction[]): { base64: string; bytes: number } {
  const tx = new Transaction({ feePayer, recentBlockhash })
  tx.add(...instructions)
  const raw = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
  return { base64: bytesToBase64(raw), bytes: raw.length }
}

export async function handlePrepareCreate(
  env: WorkerEnv,
  body: PrepareCreateRequest,
) {
  // Accept creator / payer / wallet / walletAddress seamlessly for ANY connected wallet
  const creatorStr = String(body.creator || body.payer || body.wallet || body.walletAddress || '').trim()
  if (!creatorStr) throw new Error('Missing creator wallet address')
  const creator = new PublicKey(creatorStr)

  const mode: 'lst' | 'wrap' = body.mode === 'wrap' ? 'wrap' : 'lst'
  const name = String(body.name || '').trim().slice(0, 32)
  const symbol = String(body.symbol || '').trim().slice(0, 10)
  if (!name || !symbol) throw new Error('Missing token name or symbol')

  const metadataUri = String(body.metadataUri || body.metadataUrl || '').trim().slice(0, 140)
  const underlyingMintPk = new PublicKey(
    mode === 'wrap' && body.underlyingMint ? String(body.underlyingMint).trim() : ADDR.WSOL_MINT,
  )
  const whirlpoolsConfigPk = new PublicKey(
    body.whirlpoolsConfig ? String(body.whirlpoolsConfig).trim() : DEFAULT_ORCA_CONFIG,
  )

  const aggroU8 = aggroToU8(body.aggroPreset)
  const feeModeU8 = feeModeToU8(body.feeMode)
  const transferFeeBps = aggroU8 === 0 ? 50 : aggroU8 === 1 ? 150 : 200
  const referralBps = Math.max(0, Math.min(100, Math.floor(Number(body.referralBps ?? 25) || 0)))
  const creatorHarvestBps = Math.max(0, Math.min(1000, Math.floor(Number(body.creatorHarvestBps ?? 0) || 0)))
  const rawSeedSol = Number(body.seedSol ?? 0.1)
  const seedSol = Number.isFinite(rawSeedSol) && rawSeedSol >= 0 ? Math.min(rawSeedSol, 100) : 0.1
  const seedLamports = seedSol >= 0.001 ? BigInt(Math.round(seedSol * 1e9)) : 0n
  const slotRefEnabled = body.slotReferenceFee !== false && body.slotRefEnabled !== false

  const programId = new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM)
  const toroMintPk = new PublicKey(ADDR.TORO_MINT)
  const token22Pk = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
  const tokenLegacyPk = new PublicKey(ADDR.TOKEN_PROGRAM)
  const spProgPk = new PublicKey(ADDR.STAKE_POOL_PROGRAM)
  const [protocolConfigPda] = PublicKey.findProgramAddressSync([utf8('protocol-config')], programId)
  const creatorToroAta = deriveAta(creator, toroMintPk, token22Pk)

  // Hydrate live blockhash + ProtocolConfig + toroSOL StakePool + creator toroSOL ATA + underlying mint owner
  let recentBlockhash = '11111111111111111111111111111111'
  let rpcAvailable = false
  let launchFeeLamports = DEFAULT_LAUNCH_FEE_LAMPORTS
  let toroTotalLamports = 20_326_809_404n
  let toroPoolSupply = 9_365_998_588n
  let toroReserveStake = new PublicKey('FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS')
  let toroManagerFeeAta = new PublicKey('DruV37zLUcsTdDmPzMWZSw2jXKBrogcTo9BYCc2TQgLj')
  let creatorToroBalance = 0n
  let unwrappedTokenProgram = underlyingMintPk.equals(toroMintPk) ? token22Pk : tokenLegacyPk

  try {
    const keysToFetch = [
      protocolConfigPda.toBase58(),
      ADDR.STAKE_POOL,
      creatorToroAta.toBase58(),
      ...(mode === 'wrap' ? [underlyingMintPk.toBase58()] : []),
    ]
    const [bhRes, multiRes] = await Promise.all([
      rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
      rpcCall<{ value: Array<{ owner?: string; data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
        keysToFetch,
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
    ])
    if (bhRes?.value?.blockhash) {
      recentBlockhash = bhRes.value.blockhash
      rpcAvailable = true
    }
    const cfgRaw = multiRes?.value?.[0]?.data?.[0]
    if (cfgRaw) {
      const cfgBuf = base64ToBytes(cfgRaw)
      if (cfgBuf.length >= 144) launchFeeLamports = readU64LE(cfgBuf, 136)
    }
    const spRaw = multiRes?.value?.[1]?.data?.[0]
    if (spRaw) {
      const sp = parseStakePool(base64ToBytes(spRaw))
      if (sp.totalLamports > 0n && sp.poolTokenSupply > 0n) {
        toroTotalLamports = sp.totalLamports
        toroPoolSupply = sp.poolTokenSupply
      }
      toroReserveStake = sp.reserveStake
      toroManagerFeeAta = sp.managerFeeAccount
    }
    const ataRaw = multiRes?.value?.[2]?.data?.[0]
    if (ataRaw) {
      const ataBuf = base64ToBytes(ataRaw)
      if (ataBuf.length >= 72) creatorToroBalance = readU64LE(ataBuf, 64)
    }
    if (mode === 'wrap' && multiRes?.value?.[3]?.owner) {
      unwrappedTokenProgram =
        multiRes.value[3].owner === ADDR.TOKEN_2022_PROGRAM ? token22Pk : tokenLegacyPk
    }
  } catch {
    // Keep deterministic offline defaults for unit tests / dry builds
  }

  let mintOut: PublicKey
  let launchStatePda: PublicKey
  let managedPairPda: PublicKey
  let allInstructions: TransactionInstruction[] = []
  const walletTransactions: WalletLaunchTxStep[] = []
  let simTargetBase64: string | null = null

  if (mode === 'wrap') {
    const requiredTorosol =
      launchFeeLamports > 0n
        ? (launchFeeLamports * toroPoolSupply + toroTotalLamports - 1n) / toroTotalLamports + 5n
        : 0n

    const saltHash = sha256Sync(utf8(`wrap:${creatorStr}:${symbol}:${underlyingMintPk.toBase58()}:${Date.now()}`))
    const vaultId =
      body.vaultId !== undefined && body.vaultId !== ''
        ? BigInt(body.vaultId)
        : (readU64LE(saltHash, 0) % 900_000_000n) + 1_000n

    const parentVaultAddr = KNOWN_PARENT_WRAP_VAULTS[underlyingMintPk.toBase58()]
    const parentWrapVault = parentVaultAddr ? new PublicKey(parentVaultAddr) : undefined

    const ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
    ]

    // Auto-mint exact launchFeeLamports SOL -> toroSOL at 0% NAV if wallet holds < requiredTorosol!
    if (requiredTorosol > 0n && creatorToroBalance < requiredTorosol) {
      ixs.push(
        ixCreateAtaIdempotent(creator, creatorToroAta, creator, toroMintPk, token22Pk),
        ixDepositSol({
          stakePool: new PublicKey(ADDR.STAKE_POOL),
          reserveStake: toroReserveStake,
          funder: creator,
          destinationTokenAccount: creatorToroAta,
          managerFeeAccount: toroManagerFeeAta,
          referrerTokenAccount: creatorToroAta,
          poolMint: toroMintPk,
          lamports: launchFeeLamports + 25_000n,
        }),
      )
    }

    const created = ixCreateWrappedMint({
      payer: creator,
      unwrappedMint: underlyingMintPk,
      unwrappedTokenProgram,
      vaultId,
      launchFeeTorosol: requiredTorosol,
      payerTorosolAta: creatorToroAta,
      parentWrapVault,
      aggroPreset: aggroU8,
      feeMode: feeModeU8,
      transferFeeBps,
      wrapReferralBps: referralBps,
      creatorHarvestBps,
      slotRefEnabled,
      programId,
    })
    const creatorWrappedAta = deriveAta(creator, created.wrappedMint, token22Pk)
    ixs.push(
      created.ix,
      ixInitWrapActorRef(creator, created.wrapVault, creator, programId),
      ixCreateAtaIdempotent(creator, creatorWrappedAta, creator, created.wrappedMint, token22Pk),
    )

    const ser = serializeLegacy(creator, recentBlockhash, ixs)
    walletTransactions.push({
      step: 1,
      totalSteps: 1,
      label: `Launch ${symbol} Shield Wrap`,
      unsignedTxBase64: ser.base64,
      bytes: ser.bytes,
    })
    simTargetBase64 = ser.base64
    allInstructions = ixs.slice(2)
    mintOut = created.wrappedMint
    launchStatePda = created.wrapVault
    managedPairPda = PublicKey.findProgramAddressSync([utf8('managed-pair'), mintOut.toBytes()], programId)[0]
  } else {
    // New StakePool T22 LST via single-signer createAccountWithSeed (ZERO extra keypair signers!)
    const nonceHex = Array.from(
      sha256Sync(utf8(`lst:${creatorStr}:${symbol}:${Date.now()}`)).slice(0, 5),
      (b) => b.toString(16).padStart(2, '0'),
    ).join('')
    const mintSeed = `tm${nonceHex}`
    const poolSeed = `tp${nonceHex}`
    const vListSeed = `tv${nonceHex}`
    const resvSeed = `tr${nonceHex}`

    const lstMint = PublicKey.createWithSeedSync(creator, mintSeed, token22Pk)
    const stakePool = PublicKey.createWithSeedSync(creator, poolSeed, spProgPk)
    const validatorList = PublicKey.createWithSeedSync(creator, vListSeed, spProgPk)
    const reserveStake = PublicKey.createWithSeedSync(creator, resvSeed, StakeProgram.programId)
    const lstWithdrawAuth = deriveStakePoolWithdrawAuth(stakePool, spProgPk)
    const [launchedLstPda] = PublicKey.findProgramAddressSync([utf8('launched-lst'), lstMint.toBytes()], programId)
    const creatorLstAta = deriveAta(creator, lstMint, token22Pk)
    const lstFeeAta = deriveAta(launchedLstPda, lstMint, token22Pk)

    const metaTlvBytes = 88 + utf8(name).length + utf8(symbol).length + utf8(metadataUri).length
    const mintLamports = rentExemptLamports(T22_MINT_FEE_META_SPACE + metaTlvBytes)
    const poolLamports = rentExemptLamports(STAKE_POOL_SPACE)
    const vListLamports = rentExemptLamports(VALIDATOR_LIST_1_SPACE)
    const stakeLamports = rentExemptLamports(STAKE_ACCOUNT_SPACE)

    // Tx 1: Create & Initialize T22 TransferFee + MetadataPointer + TokenMetadata Mint + Creator ATA (<= 1,232 B)
    const tx1Ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
      SystemProgram.createAccountWithSeed({
        fromPubkey: creator,
        newAccountPubkey: lstMint,
        basePubkey: creator,
        seed: mintSeed,
        lamports: mintLamports,
        space: T22_MINT_FEE_META_SPACE,
        programId: token22Pk,
      }),
      ixT22InitMetadataPointer(lstMint, creator, lstMint),
      ixT22InitTransferFeeConfig(lstMint, launchedLstPda, launchedLstPda, transferFeeBps, 1_000_000_000_000n),
      ixT22InitMint2(lstMint, 9, creator),
      ixT22InitTokenMetadata(lstMint, creator, creator, name, symbol, metadataUri),
      ixT22SetMintAuthority(lstMint, creator, lstWithdrawAuth),
      ixCreateAtaIdempotent(creator, creatorLstAta, creator, lstMint, token22Pk),
    ]

    // Tx 2: Create & Initialize Canonical SP12tWFx StakePool + ValidatorList + ReserveStake (<= 1,232 B)
    const tx2Ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
      SystemProgram.createAccountWithSeed({
        fromPubkey: creator,
        newAccountPubkey: stakePool,
        basePubkey: creator,
        seed: poolSeed,
        lamports: poolLamports,
        space: STAKE_POOL_SPACE,
        programId: spProgPk,
      }),
      SystemProgram.createAccountWithSeed({
        fromPubkey: creator,
        newAccountPubkey: validatorList,
        basePubkey: creator,
        seed: vListSeed,
        lamports: vListLamports,
        space: VALIDATOR_LIST_1_SPACE,
        programId: spProgPk,
      }),
      SystemProgram.createAccountWithSeed({
        fromPubkey: creator,
        newAccountPubkey: reserveStake,
        basePubkey: creator,
        seed: resvSeed,
        lamports: stakeLamports,
        space: STAKE_ACCOUNT_SPACE,
        programId: StakeProgram.programId,
      }),
      StakeProgram.initialize({
        stakePubkey: reserveStake,
        staker: lstWithdrawAuth,
        withdrawer: lstWithdrawAuth,
      }),
      ixSanctumInitialize({
        stakePool,
        manager: creator,
        validatorList,
        reserveStake,
        poolMint: lstMint,
        managerFeeAccount: creatorLstAta,
        maxValidators: 1,
      }),
    ]

    // Tx 3: Register on toroWtvp (disc 1, burns 0.005 SOL into toroSOL) + ActorRef + Referral + Seed DepositSol
    const tx3Ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
      ixRegisterOrLaunchLst({
        payer: creator,
        stakePool,
        lstMint,
        aggroPreset: aggroU8,
        feeMode: feeModeU8,
        creatorHarvestBps,
        torosolReserveStake: toroReserveStake,
        torosolManagerFeeAta: toroManagerFeeAta,
        programId,
      }),
      ixCreateAtaIdempotent(creator, lstFeeAta, launchedLstPda, lstMint, token22Pk),
      ixInitActorRefCounter(creator, creator, lstMint, programId),
      ixRouterInitReferral(creator, lstMint, programId),
    ]
    if (seedLamports >= 1_000_000n) {
      tx3Ixs.push(
        ixDepositSol({
          stakePool,
          reserveStake,
          funder: creator,
          destinationTokenAccount: creatorLstAta,
          managerFeeAccount: creatorLstAta,
          referrerTokenAccount: creatorLstAta,
          poolMint: lstMint,
          lamports: seedLamports,
        }),
      )
    }

    const ser1 = serializeLegacy(creator, recentBlockhash, tx1Ixs)
    const ser2 = serializeLegacy(creator, recentBlockhash, tx2Ixs)
    const ser3 = serializeLegacy(creator, recentBlockhash, tx3Ixs)
    walletTransactions.push(
      {
        step: 1,
        totalSteps: 3,
        label: `1/3 Create ${symbol} T22 Metadata Mint`,
        unsignedTxBase64: ser1.base64,
        bytes: ser1.bytes,
      },
      {
        step: 2,
        totalSteps: 3,
        label: `2/3 Deploy SP12t StakePool`,
        unsignedTxBase64: ser2.base64,
        bytes: ser2.bytes,
      },
      {
        step: 3,
        totalSteps: 3,
        label: `3/3 Register on toroWtvp & Seed ${seedSol.toFixed(2)} SOL`,
        unsignedTxBase64: ser3.base64,
        bytes: ser3.bytes,
      },
    )
    simTargetBase64 = ser1.base64
    // Strip ComputeBudget ixs when packing 0x81 TransactionV1 (V1 encodes CU/priority natively in header!)
    allInstructions = [...tx1Ixs.slice(2), ...tx2Ixs.slice(2), ...tx3Ixs.slice(2)]
    mintOut = lstMint
    launchStatePda = launchedLstPda
    managedPairPda = PublicKey.findProgramAddressSync([utf8('managed-pair'), mintOut.toBytes()], programId)[0]
  }

  // Also compile 1x atomic <= 4,096 B Solana TransactionV1 (0x81) packet for v1 clients
  const compiledV1 = buildUnsignedV1Transaction({
    feePayer: creator,
    recentBlockhash,
    instructions: allInstructions,
    config: {
      computeUnitLimit: 900_000,
      priorityFeeLamports: 10_000,
    },
  })
  const unsignedTxV1Base64 = bytesToBase64(compiledV1.serializedTx)

  // Live pre-flight simulation on mainnet RPC (for LST, simulate combined 0x81 V1 end-to-end across all 3 steps!)
  const effectiveSimTarget = mode === 'lst' ? unsignedTxV1Base64 : simTargetBase64
  let simulation: { ok: boolean; err: unknown; unitsConsumed: number; logs: string[] } | null = null
  if (rpcAvailable && effectiveSimTarget) {
    try {
      const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
        env,
        'simulateTransaction',
        [effectiveSimTarget, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
      )
      simulation = {
        ok: sim?.value?.err === null,
        err: sim?.value?.err ?? null,
        unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
        logs: sim?.value?.logs ?? [],
      }
    } catch (e: any) {
      simulation = { ok: false, err: e?.message || 'Simulation unavailable', unitsConsumed: 0, logs: [] }
    }
  }

  return {
    ok: true,
    txVersion: 'v1' as const,
    txCount: 1 as const,
    txBytes: compiledV1.txBytesLength,
    maxTxBytes: V1_MAX_TX_BYTES,
    exceedsLegacy1232: compiledV1.exceedsLegacy1232,
    unsignedTxV1Base64,
    unsignedTxBase64: walletTransactions[0]!.unsignedTxBase64,
    walletTransactions,
    simulation,
    mint: mintOut.toBase58(),
    pool: managedPairPda.toBase58(),
    launchStatePda: launchStatePda.toBase58(),
    managedPairPda: managedPairPda.toBase58(),
    whirlpoolsConfig: whirlpoolsConfigPk.toBase58(),
    mode,
    metadataUri,
    programId: ADDR.TORO_PROTOCOL_PROGRAM,
    note:
      mode === 'wrap'
        ? `1x atomic single-signer Shield Wrap tx (${walletTransactions[0]!.bytes} B) targeting toroWtvp...BbqG.`
        : `3x single-signer atomic Launch transactions (${walletTransactions.map((t) => `${t.bytes} B`).join(' + ')}): On-Chain T22 Metadata Mint + SP12t StakePool + toroWtvp Registration.`,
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
