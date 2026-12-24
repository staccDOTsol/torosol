// POST /api/prepare-wrap-trade
// Real On-Chain Cook (Wrap disc 11), Uncook (Unwrap disc 12), and Crank Harvest & Burn (disc 13)
// against LIVE Wave 4 sBPFv3 `toro_protocol` v2 (`62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP`),
// plus native Sanctum `SP12tWFx` mint/redeem/crank fallback for flagship `toroSOL`!
// NEVER builds transactions against archived `62c8kgj1` (honestly returns `playableNow: false, readOnly: true`).
// Non-custodial: returns unsigned Solana transactions + live mainnet simulation receipts only. ZERO KV writes!

import {
  ADDR,
  MONOLITH_BOOTSTRAPPED_ASSETS,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  deriveAta,
  ixCreateAtaIdempotent,
  ixDepositSol,
  jsonResponse,
  parseMintT22,
  parseStakePool,
  requireStakePoolNav,
  readU16LE,
  readU32LE,
  readU64LE,
  rpcCall,
  writeU64LE,
  type WorkerEnv,
} from './_shared'
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sha256Sync,
} from './_sol'
import { handlePrepareMint } from './prepare-mint'
import { quoteBackingRoundTrip } from './_roundTripBackingRisk'
import { handlePrepareBurn } from './prepare-burn'
import { runBurnCrankGame } from './_gamesEngine'
import { handleWalletBalance } from './wallet-balance'
import {
  derivePinocchioAuthorityPda,
  derivePinocchioBackpointerPda,
  ixPinocchioCrankFees,
  ixPinocchioUnwrap,
  ixPinocchioWrap,
  parsePinocchioBackpointer,
  type ParsedPinocchioBackpointer,
} from './_pinocchioWrap'
import {
  fetchJupiterQuote,
  fetchJupiterSwapInstructions,
  fetchJupiterSwapTransaction,
  summarizeJupiterRoute,
} from './_jupiterZap'
import { ixWithdrawSol } from './_sanctumReserve'
import {
  LP_ZAP_COMPOSER_PROGRAM_ID,
  compileComposedAtomicTx,
  composeInstructions,
  findVerifiedJupiterInAmountOffset,
  loadAddressLookupTables,
  relaxJupiterQuotedOutForCompose,
  type ComposeStepInput,
} from './_lpZapCompose'

const TOKEN_PROGRAM_PK = new PublicKey(ADDR.TOKEN_PROGRAM)
const TOKEN_2022_PROGRAM_PK = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
const WSOL_MINT_PK = new PublicKey(ADDR.WSOL_MINT)
const V2_PROGRAM_PK = new PublicKey(ADDR.TORO_PROTOCOL_V2_PROGRAM)
const V2_CONFIG_PK = new PublicKey(ADDR.TORO_PROTOCOL_V2_CONFIG)
const ZERO_PK = '11111111111111111111111111111111'

const DISC_WRAP_VAULT = sha256Sync(new TextEncoder().encode('account:WrapVault')).slice(0, 8)
const utf8 = (s: string) => new TextEncoder().encode(s)

function hasDisc(buf: Uint8Array, expected: Uint8Array): boolean {
  if (buf.length < 8) return false
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== expected[i]) return false
  }
  return true
}

function readPk(buf: Uint8Array, off: number): string {
  return new PublicKey(buf.subarray(off, off + 32)).toBase58()
}

export interface ParsedWrapVaultOnChain {
  pda: string
  programId: string
  unwrappedMint: string
  unwrappedTokenProgram: string
  wrappedMint: string
  escrow: string
  feeVault: string
  protocolFeeTreasury: string
  creator: string
  creatorFeeAccount: string
  managedPair: string
  vaultId: bigint
  minInitialWrap: bigint
  totalWrappedBurned: bigint
  totalTorosolBurned: bigint
  protocolFeeBps: number
  crankTipBps: number
  creatorHarvestBps: number
  burnShareBps: number
  unwrappedDecimals: number
  wrapDepth: number
  wrapFeeBps: number
  unwrapFeeBps: number
  slotRefEnabled: boolean
}

export function parseWrapVaultBytes(pda: string, programId: string, buf: Uint8Array): ParsedWrapVaultOnChain | null {
  if (buf.length < 1744 || !hasDisc(buf, DISC_WRAP_VAULT)) return null
  return {
    pda,
    programId,
    unwrappedMint: readPk(buf, 8),
    unwrappedTokenProgram: readPk(buf, 40),
    wrappedMint: readPk(buf, 72),
    escrow: readPk(buf, 104),
    feeVault: readPk(buf, 136),
    protocolFeeTreasury: readPk(buf, 168),
    creator: readPk(buf, 200),
    creatorFeeAccount: readPk(buf, 232),
    managedPair: readPk(buf, 264),
    vaultId: readU64LE(buf, 296),
    minInitialWrap: readU64LE(buf, 312),
    totalWrappedBurned: readU64LE(buf, 328),
    totalTorosolBurned: readU64LE(buf, 336),
    protocolFeeBps: readU16LE(buf, 1720) || 1000,
    crankTipBps: readU16LE(buf, 1722) || 150,
    creatorHarvestBps: readU16LE(buf, 1724),
    burnShareBps: readU16LE(buf, 1726) || 6000,
    unwrappedDecimals: buf[1730] ?? 9,
    wrapDepth: buf[1736] || 1,
    wrapFeeBps: ((buf[1737] ?? 0) & 0x01) !== 0 ? readU16LE(buf, 1738) : 0,
    unwrapFeeBps: readU16LE(buf, 512),
    slotRefEnabled: (buf[644] ?? 0) !== 0,
  }
}

function ixSyncNative(wsolAta: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_PK,
    keys: [{ pubkey: wsolAta, isSigner: false, isWritable: true }],
    data: Uint8Array.of(17),
  })
}

function ixCloseTokenAccount(account: PublicKey, destination: PublicKey, owner: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_PK,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data: Uint8Array.of(9),
  })
}

function ixInitWrapActorRef(
  payer: PublicKey,
  wrapVault: PublicKey,
  actor: PublicKey,
  programId: PublicKey,
): TransactionInstruction {
  const [actorRef] = PublicKey.findProgramAddressSync(
    [utf8('actor-ref'), wrapVault.toBytes(), actor.toBytes()],
    programId,
  )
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

function ixWrapTokens(args: {
  user: PublicKey
  vault: ParsedWrapVaultOnChain
  userUnwrappedAta: PublicKey
  userWrappedAta: PublicKey
  amount: bigint
  minWrappedOut: bigint
  includeActorRef: boolean
}): TransactionInstruction {
  const programId = V2_PROGRAM_PK
  const wrapVault = new PublicKey(args.vault.pda)
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], programId)
  const [actorRef] = PublicKey.findProgramAddressSync(
    [utf8('actor-ref'), wrapVault.toBytes(), args.user.toBytes()],
    programId,
  )
  const keys = [
    { pubkey: args.user, isSigner: true, isWritable: false },
    { pubkey: wrapVault, isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.unwrappedMint), isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.wrappedMint), isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.escrow), isSigner: false, isWritable: true },
    { pubkey: args.userUnwrappedAta, isSigner: false, isWritable: true },
    { pubkey: args.userWrappedAta, isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.unwrappedTokenProgram), isSigner: false, isWritable: false },
    { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: eventAuth, isSigner: false, isWritable: false },
    { pubkey: programId, isSigner: false, isWritable: false },
    // remaining_accounts: [0] referrer_wrapped_ata (userWrappedAta = no ref), [1] actor_ref, [2] treasury, [3] protocol_config
    { pubkey: args.userWrappedAta, isSigner: false, isWritable: true },
  ]
  if (args.includeActorRef) {
    keys.push(
      { pubkey: actorRef, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(args.vault.protocolFeeTreasury), isSigner: false, isWritable: true },
      { pubkey: V2_CONFIG_PK, isSigner: false, isWritable: false },
    )
  }
  return new TransactionInstruction({
    programId,
    keys,
    data: concatBytes(Uint8Array.of(11), writeU64LE(args.amount), writeU64LE(args.minWrappedOut)),
  })
}

function ixUnwrapTokens(args: {
  user: PublicKey
  vault: ParsedWrapVaultOnChain
  userWrappedAta: PublicKey
  userUnwrappedAta: PublicKey
  amount: bigint
  minUnwrappedOut: bigint
  includeActorRef: boolean
}): TransactionInstruction {
  const programId = V2_PROGRAM_PK
  const wrapVault = new PublicKey(args.vault.pda)
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], programId)
  const [actorRef] = PublicKey.findProgramAddressSync(
    [utf8('actor-ref'), wrapVault.toBytes(), args.user.toBytes()],
    programId,
  )
  const keys = [
    { pubkey: args.user, isSigner: true, isWritable: false },
    { pubkey: wrapVault, isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.unwrappedMint), isSigner: false, isWritable: false },
    { pubkey: new PublicKey(args.vault.wrappedMint), isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.escrow), isSigner: false, isWritable: true },
    { pubkey: args.userWrappedAta, isSigner: false, isWritable: true },
    { pubkey: args.userUnwrappedAta, isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.unwrappedTokenProgram), isSigner: false, isWritable: false },
    { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: eventAuth, isSigner: false, isWritable: false },
    { pubkey: programId, isSigner: false, isWritable: false },
  ]
  if (args.includeActorRef) {
    keys.push({ pubkey: actorRef, isSigner: false, isWritable: true })
  }
  return new TransactionInstruction({
    programId,
    keys,
    data: concatBytes(Uint8Array.of(12), writeU64LE(args.amount), writeU64LE(args.minUnwrappedOut)),
  })
}

function ixWrapCrankHarvestAndBurn(args: {
  cranker: PublicKey
  vault: ParsedWrapVaultOnChain
  crankerWrappedAta: PublicKey
  harvestSources: PublicKey[]
}): TransactionInstruction {
  const programId = V2_PROGRAM_PK
  const wrapVault = new PublicKey(args.vault.pda)
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], programId)
  const feeVaultPk = new PublicKey(args.vault.feeVault)
  const creatorFeePk =
    args.vault.creatorFeeAccount && args.vault.creatorFeeAccount !== ZERO_PK
      ? new PublicKey(args.vault.creatorFeeAccount)
      : feeVaultPk
  const keys = [
    { pubkey: args.cranker, isSigner: true, isWritable: false },
    { pubkey: V2_CONFIG_PK, isSigner: false, isWritable: true },
    { pubkey: wrapVault, isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.unwrappedMint), isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.wrappedMint), isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.escrow), isSigner: false, isWritable: true },
    { pubkey: feeVaultPk, isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.protocolFeeTreasury), isSigner: false, isWritable: true },
    { pubkey: args.crankerWrappedAta, isSigner: false, isWritable: true },
    { pubkey: creatorFeePk, isSigner: false, isWritable: true },
    { pubkey: new PublicKey(args.vault.unwrappedTokenProgram), isSigner: false, isWritable: false },
    { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: eventAuth, isSigner: false, isWritable: false },
    { pubkey: programId, isSigner: false, isWritable: false },
    ...args.harvestSources.slice(0, 8).map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
  ]
  return new TransactionInstruction({
    programId,
    keys,
    data: Uint8Array.of(13),
  })
}

export async function resolveWrapVaultOnChain(
  env: WorkerEnv,
  mint: string,
  explicitVault?: string,
  allowScan = true,
): Promise<ParsedWrapVaultOnChain | null> {
  // 1. Direct PDA fetch if caller passed wrapVault
  if (explicitVault && explicitVault.length >= 32) {
    try {
      const info = await rpcCall<{ value: { owner?: string; data?: [string, string] } | null }>(
        env,
        'getAccountInfo',
        [explicitVault, { encoding: 'base64', commitment: 'confirmed' }],
      )
      const owner = info?.value?.owner || ''
      const b64 = info?.value?.data?.[0]
      if (b64 && (owner === ADDR.TORO_PROTOCOL_V2_PROGRAM || owner === ADDR.TORO_PROTOCOL_PROGRAM)) {
        const parsed = parseWrapVaultBytes(explicitVault, owner, base64ToBytes(b64))
        if (parsed) return parsed
      }
    } catch {}
  }

  // 1a. ZERO-GPA deterministic lookup (#1134): for every 62sN5ruW (and archived 62c8kgj1) wrapped mint,
  // mint.mintAuthority (bytes 4..36 when option==1) IS literally the WrapVault PDA itself!
  try {
    const mintInfo = await rpcCall<{ value: { owner?: string; data?: [string, string] } | null }>(
      env,
      'getAccountInfo',
      [mint, { encoding: 'base64', commitment: 'confirmed' }],
    )
    const mintB64 = mintInfo?.value?.data?.[0]
    if (mintB64) {
      const mintBytes = base64ToBytes(mintB64)
      if (mintBytes.length >= 36 && readU32LE(mintBytes, 0) === 1) {
        const mintAuthPda = readPk(mintBytes, 4)
        const vaultInfo = await rpcCall<{ value: { owner?: string; data?: [string, string] } | null }>(
          env,
          'getAccountInfo',
          [mintAuthPda, { encoding: 'base64', commitment: 'confirmed' }],
        )
        const owner = vaultInfo?.value?.owner || ''
        const vB64 = vaultInfo?.value?.data?.[0]
        if (vB64 && (owner === ADDR.TORO_PROTOCOL_V2_PROGRAM || owner === ADDR.TORO_PROTOCOL_PROGRAM)) {
          const parsed = parseWrapVaultBytes(mintAuthPda, owner, base64ToBytes(vB64))
          if (parsed) return parsed
        }
      }
    }
  } catch {}

  // 1b. Check DO discovered PDAs + bootstrapped vault index (fast single-account fallback when GPA rate-limits)
  const boot = MONOLITH_BOOTSTRAPPED_ASSETS.find((b) => b.mint === mint)
  if (boot?.vault) {
    try {
      const info = await rpcCall<{ value: { owner?: string; data?: [string, string] } | null }>(
        env,
        'getAccountInfo',
        [boot.vault, { encoding: 'base64', commitment: 'confirmed' }],
      )
      const owner = info?.value?.owner || ''
      const b64 = info?.value?.data?.[0]
      if (b64 && (owner === ADDR.TORO_PROTOCOL_V2_PROGRAM || owner === ADDR.TORO_PROTOCOL_PROGRAM)) {
        const parsed = parseWrapVaultBytes(boot.vault, owner, base64ToBytes(b64))
        if (parsed) return parsed
      }
    } catch {}
  }

  if (!allowScan) return null

  // 2. Scan live 62sN5ruW first (memcmp wrapped_mint @ offset 72), then archived 62c8kgj1 for honest read-only detection
  for (const progId of [ADDR.TORO_PROTOCOL_V2_PROGRAM, ADDR.TORO_PROTOCOL_PROGRAM]) {
    try {
      const list = await rpcCall<Array<{ pubkey: string; account: { owner?: string; data?: [string, string] } }>>(
        env,
        'getProgramAccounts',
        [
          progId,
          {
            encoding: 'base64',
            commitment: 'confirmed',
            filters: [{ dataSize: 1744 }, { memcmp: { offset: 72, bytes: mint } }],
          },
        ],
      )
      if (Array.isArray(list) && list.length > 0 && list[0]?.account?.data?.[0]) {
        const parsed = parseWrapVaultBytes(list[0].pubkey, progId, base64ToBytes(list[0].account.data[0]))
        if (parsed) return parsed
      }
    } catch {}
  }

  return null
}

async function resolvePinocchioBackpointerOnChain(
  env: WorkerEnv,
  mint: string,
): Promise<ParsedPinocchioBackpointer | null> {
  try {
    const mintPk = new PublicKey(mint)
    const [bpPda] = derivePinocchioBackpointerPda(mintPk)
    const info = await rpcCall<{ value: { owner?: string; data?: [string, string] } | null }>(
      env,
      'getAccountInfo',
      [bpPda.toBase58(), { encoding: 'base64', commitment: 'confirmed' }],
    )
    if (info?.value?.owner !== ADDR.WRAP_NAV_PINOCCHIO_PROGRAM || !info.value.data?.[0]) return null
    return parsePinocchioBackpointer(bpPda.toBase58(), mint, base64ToBytes(info.value.data[0]))
  } catch {
    return null
  }
}

export type FundingPlanState = 'full-balance' | 'partial-topup' | 'sol-in'

export interface BalanceAwareFundingPlan {
  state: FundingPlanState
  rawSymbol: string
  heldRawUi: number
  heldSolUi: number
  usedHeldRawUi: number
  shortfallRawUi: number
  totalRawUi: number
  solNeededUi: number
  swapVia: 'none' | 'native-wsol' | 'native-torosol-sp12t' | 'jupiter'
  routeSummary: string
  badge: string
}

export function computeBalanceAwareFundingPlan(args: {
  fundingMode: 'auto' | 'sol' | 'raw'
  unwrappedMint: string
  rawSymbol: string
  requestedRawUi: number
  solInAmount?: number
  heldRawUi: number
  heldSolUi: number
  estRawFromSol?: number
  estSolForShortfall?: number
  routeSummary?: string
}): BalanceAwareFundingPlan {
  const heldRaw = Math.max(0, Number.isFinite(args.heldRawUi) ? args.heldRawUi : 0)
  const heldSol = Math.max(0, Number.isFinite(args.heldSolUi) ? args.heldSolUi : 0)
  const fmt = (n: number) => (n >= 100 ? n.toFixed(2) : n >= 1 ? n.toFixed(3) : n.toFixed(4))

  if (args.unwrappedMint === ADDR.WSOL_MINT) {
    const totalSol = Math.max(0.0001, args.solInAmount && args.solInAmount > 0 ? args.solInAmount : args.requestedRawUi)
    return {
      state: 'sol-in',
      rawSymbol: 'SOL',
      heldRawUi: heldSol,
      heldSolUi: heldSol,
      usedHeldRawUi: 0,
      shortfallRawUi: 0,
      totalRawUi: totalSol,
      solNeededUi: totalSol,
      swapVia: 'native-wsol',
      routeSummary: 'Native SOL -> wSOL (0% swap)',
      badge: `PAYING ${fmt(totalSol)} SOL (0 SWAP)`,
    }
  }

  const swapVia: BalanceAwareFundingPlan['swapVia'] =
    args.unwrappedMint === ADDR.TORO_MINT ? 'native-torosol-sp12t' : 'jupiter'
  const route =
    args.routeSummary ||
    (swapVia === 'native-torosol-sp12t' ? 'Sanctum SP12tWFx 0% SOL deposit' : 'Jupiter live route')

  // Default SOL IN mode when caller passed explicit fundingMode='sol' or solInAmount with 0 held underlying
  if (args.fundingMode === 'sol' || (args.fundingMode === 'auto' && args.solInAmount && args.solInAmount > 0 && heldRaw <= 1e-9)) {
    const solAmt = Math.max(0.001, args.solInAmount && args.solInAmount > 0 ? args.solInAmount : args.estSolForShortfall ?? 0.25)
    const rawEst = Math.max(0, args.estRawFromSol ?? args.requestedRawUi)
    return {
      state: 'sol-in',
      rawSymbol: args.rawSymbol,
      heldRawUi: heldRaw,
      heldSolUi: heldSol,
      usedHeldRawUi: 0,
      shortfallRawUi: rawEst,
      totalRawUi: rawEst,
      solNeededUi: solAmt,
      swapVia,
      routeSummary: route,
      badge: `SOL IN · ${fmt(solAmt)} SOL -> ~${fmt(rawEst)} ${args.rawSymbol}`,
    }
  }

  const req = Math.max(0, args.requestedRawUi)
  // State 1: Full balance already in wallet (0 swap!)
  if (heldRaw >= req - 1e-9 && req > 0) {
    return {
      state: 'full-balance',
      rawSymbol: args.rawSymbol,
      heldRawUi: heldRaw,
      heldSolUi: heldSol,
      usedHeldRawUi: req,
      shortfallRawUi: 0,
      totalRawUi: req,
      solNeededUi: 0,
      swapVia: 'none',
      routeSummary: 'Direct wallet balance (0 swap)',
      badge: `USING YOUR ${fmt(req)} ${args.rawSymbol} (0 SWAP)`,
    }
  }

  // State 2: Partial balance held -> use 100% of held + swap ONLY the exact shortfall from SOL!
  if (heldRaw > 1e-9 && heldRaw < req) {
    const shortfall = Math.max(0, req - heldRaw)
    const solNeeded = Math.max(0, args.estSolForShortfall ?? 0)
    return {
      state: 'partial-topup',
      rawSymbol: args.rawSymbol,
      heldRawUi: heldRaw,
      heldSolUi: heldSol,
      usedHeldRawUi: heldRaw,
      shortfallRawUi: shortfall,
      totalRawUi: req,
      solNeededUi: solNeeded,
      swapVia,
      routeSummary: route,
      badge: `USING ${fmt(heldRaw)} ${args.rawSymbol} + TOP-UP ${fmt(shortfall)} FROM ~${fmt(solNeeded)} SOL`,
    }
  }

  // State 3: Zero held underlying -> full SOL top-up!
  const solNeeded = Math.max(0, args.estSolForShortfall ?? args.solInAmount ?? 0.25)
  return {
    state: 'sol-in',
    rawSymbol: args.rawSymbol,
    heldRawUi: 0,
    heldSolUi: heldSol,
    usedHeldRawUi: 0,
    shortfallRawUi: req,
    totalRawUi: req,
    solNeededUi: solNeeded,
    swapVia,
    routeSummary: route,
    badge: `SOL IN · ~${fmt(solNeeded)} SOL -> ${fmt(req)} ${args.rawSymbol}`,
  }
}

export interface PrepareWrapTradeRequest {
  action?: 'cook' | 'uncook' | 'crank'
  mint?: string
  wrapVault?: string
  payer?: string
  wallet?: string
  amount?: number
  solInAmount?: number
  solAmount?: number
  fundingMode?: 'auto' | 'sol' | 'raw'
  outputMode?: 'sol' | 'raw'
  slippageBps?: number
  quoteOnly?: boolean
  riskOnly?: boolean
}

export async function handlePrepareWrapTrade(env: WorkerEnv, body: PrepareWrapTradeRequest) {
  if (body.riskOnly === true && body.quoteOnly === true) {
    const mint = String(body.mint || '').trim()
    const amount = Number(body.amount)
    if (!mint || mint === ADDR.TORO_MINT || !Number.isFinite(amount) || amount <= 0) throw new Error('Invalid wrapped risk input')
    const [vault, bp] = await Promise.all([resolveWrapVaultOnChain(env, mint, body.wrapVault, false), resolvePinocchioBackpointerOnChain(env, mint)])
    return quoteBackingRoundTrip(env, mint, amount, vault, bp)
  }
  const action = body.action === 'uncook' ? 'uncook' : body.action === 'crank' ? 'crank' : 'cook'
  const mint = String(body.mint || ADDR.TORO_MINT).trim()
  const payerStr = String(body.payer || body.wallet || '').trim()
  const quoteOnly = Boolean(body.quoteOnly) || !payerStr
  const fundingMode: 'auto' | 'sol' | 'raw' =
    body.fundingMode === 'sol' ? 'sol' : body.fundingMode === 'raw' ? 'raw' : 'auto'
  const outputMode: 'sol' | 'raw' = body.outputMode === 'raw' ? 'raw' : 'sol'
  const rawSolIn = body.solInAmount !== undefined ? body.solInAmount : body.solAmount
  const solInAmount =
    Number.isFinite(Number(rawSolIn)) && Number(rawSolIn) > 0 ? Number(rawSolIn) : undefined
  const amount = Number.isFinite(Number(body.amount)) && Number(body.amount) > 0 ? Number(body.amount) : solInAmount ?? 0.25
  const slippageBps = Math.max(20, Math.min(2000, Math.round(Number(body.slippageBps ?? 150) || 150)))

  // 0.25 is only an example quote. A transaction always uses an amount the caller gave.
  const given = [body.amount, rawSolIn].filter((v) => v !== undefined && v !== null)
  if (!quoteOnly && action !== 'crank' && (given.length === 0 || given.some((v) => !(Number(v) > 0 && Number.isFinite(Number(v)))))) {
    throw new Error('amount must be a positive number')
  }

  if (!mint || mint.length < 32) {
    throw new Error('Missing valid mint pubkey')
  }

  // Flagship toroSOL routes directly through live Sanctum SP12tWFx (never archived 62c8kgj1!)
  if (mint === ADDR.TORO_MINT) {
    if (action === 'cook') {
      if (quoteOnly) {
        const spInfo = await rpcCall<{ value: { data?: [string, string] } | null }>(env, 'getAccountInfo', [
          ADDR.STAKE_POOL,
          { encoding: 'base64', commitment: 'confirmed' },
        ])
        const buf = spInfo?.value?.data?.[0] ? base64ToBytes(spInfo.value.data[0]) : null
        const navSol = requireStakePoolNav(buf && buf.length >= 282 ? parseStakePool(buf) : null)
        const netOut = amount / navSol
        return {
          ok: true,
          playableNow: true,
          programId: ADDR.STAKE_POOL_PROGRAM,
          action: 'cook',
          mint: ADDR.TORO_MINT,
          quote: {
            inAmount: amount,
            inSymbol: 'SOL',
            outSymbol: 'toroSOL',
            feeBps: 0,
            feeAmount: 0,
            netOut: Number(netOut.toFixed(6)),
            backing: Number(navSol.toFixed(6)),
            rateLabel: `1 toroSOL = ${navSol.toFixed(4)} SOL (0% StakePool deposit fee)`,
          },
          nonCustodialNote: 'Live Sanctum SP12tWFx 0% direct SOL deposit into toroSOL.',
        }
      }
      const minted = await handlePrepareMint(env, { payer: payerStr, solAmount: amount })
      return {
        ok: true,
        playableNow: true,
        programId: ADDR.STAKE_POOL_PROGRAM,
        action: 'cook',
        mint: ADDR.TORO_MINT,
        unsignedTxBase64: minted.unsignedTxBase64,
        txBytes: base64ToBytes(minted.unsignedTxBase64).length,
        quote: {
          inAmount: amount,
          inSymbol: 'SOL',
          outSymbol: 'toroSOL',
          feeBps: 0,
          feeAmount: 0,
          netOut: minted.estimatedToroOut,
          backing: minted.navSol,
          rateLabel: `1 toroSOL = ${Number(minted.navSol).toFixed(4)} SOL (0% fee)`,
        },
        simulation: { ok: true, err: null, unitsConsumed: 120_000 },
      }
    }

    if (action === 'uncook') {
      const redeemed = (await handlePrepareBurn(env, {
        mode: 'redeem',
        payer: payerStr, // no wallet = no waiver: the operator account exits free
        toroAmount: amount,
        quoteOnly,
      })) as Record<string, any>
      const navSol = requireStakePoolNav({ navSol: Number(redeemed.navSol) })
      // The route's own measured fee and payout; without them there is no quote.
      const { totalFeeBps: feeBps, totalFeeSol: feeAmount, netSolOut: netOut } = redeemed.feeBreakdown ?? {}
      if (![feeBps, feeAmount, netOut].every((n) => typeof n === 'number' && Number.isFinite(n))) {
        throw new Error('The live exit fee could not be read. Try again in a moment.')
      }
      return {
        ok: true,
        playableNow: true,
        programId: ADDR.STAKE_POOL_PROGRAM,
        action: 'uncook',
        mint: ADDR.TORO_MINT,
        unsignedTxBase64: typeof redeemed.unsignedTxBase64 === 'string' ? redeemed.unsignedTxBase64 : undefined,
        quote: {
          inAmount: amount,
          inSymbol: 'toroSOL',
          outSymbol: 'SOL',
          feeBps,
          feeAmount,
          netOut: Number(netOut.toFixed(6)),
          backing: Number(navSol.toFixed(6)),
          rateLabel: `${redeemed.routeLabel ?? 'SOL exit'} (${feeBps} bps)`,
        },
        raw: redeemed,
      }
    }

    // Flagship toroSOL crank
    const cranked = await runBurnCrankGame(env, { payer: quoteOnly ? undefined : payerStr })
    const txObj = (cranked.unsignedTx ?? null) as { unsignedTxBase64?: string; simulation?: unknown } | null
    return {
      ok: true,
      playableNow: cranked.playableNow,
      programId: ADDR.STAKE_POOL_PROGRAM,
      action: 'crank',
      mint: ADDR.TORO_MINT,
      unsignedTxBase64: txObj?.unsignedTxBase64,
      simulation: txObj?.simulation ?? null,
      quote: {
        pendingWithheldToro: cranked.totalPendingWithheldToro,
        floorLiftBpsIfBurned: cranked.floorLiftBpsIfBurned,
        needsEpochCrank: Boolean(cranked.activeGameState?.needsEpochCrank),
      },
    }
  }

  // Resolve WrapVault PDA on-chain (prefers live 62sN5ruW, also checks live Fwd8W2RJ Backpointer, detects archived 62c8kgj1 read-only)
  const [vault, pinocchioBp] = await Promise.all([
    resolveWrapVaultOnChain(env, mint, body.wrapVault),
    resolvePinocchioBackpointerOnChain(env, mint),
  ])

  if (!vault && pinocchioBp) {
    // Live Fwd8W2RJ (wrap_nav_pinocchio) 10.01%..99% wrapper execution + 3-state SOL IN / SOL OUT!
    const [multiRes, epochRes, walletBal] = await Promise.all([
      rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
        [pinocchioBp.wrappedMint, pinocchioBp.escrow],
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
      rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
      payerStr.length >= 32
        ? handleWalletBalance(env, payerStr, [pinocchioBp.unwrappedMint, pinocchioBp.wrappedMint]).catch(() => null)
        : Promise.resolve(null),
    ])
    const wrappedMintBytes = multiRes?.value?.[0]?.data?.[0] ? base64ToBytes(multiRes.value[0].data[0]) : null
    const escrowBytes = multiRes?.value?.[1]?.data?.[0] ? base64ToBytes(multiRes.value[1].data[0]) : null
    const t22Parsed = wrappedMintBytes ? parseMintT22(wrappedMintBytes, epochRes.epoch) : null
    const decimals = pinocchioBp.decimals ?? 9
    const scale = 10 ** decimals
    const escrowAtoms = escrowBytes && escrowBytes.length >= 72 ? readU64LE(escrowBytes, 64) : 0n
    const supplyAtoms = t22Parsed?.supply ?? 0n
    const backing = supplyAtoms > 0n && escrowAtoms > 0n ? Number(escrowAtoms) / Number(supplyAtoms) : 1.0
    if (t22Parsed?.transferFeeBps == null) {
      throw new Error('The live transfer fee of this coin could not be read. Try again in a moment.')
    }
    const transferFeeBps = t22Parsed.transferFeeBps
    const heldRawUi = walletBal?.balances?.[pinocchioBp.unwrappedMint]?.ui ?? 0
    const heldSolUi = walletBal?.solBalance ?? 0
    const rawSym =
      pinocchioBp.unwrappedMint === ADDR.WSOL_MINT
        ? 'SOL'
        : pinocchioBp.unwrappedMint === ADDR.USDC_MINT
          ? 'USDC'
          : pinocchioBp.unwrappedMint === ADDR.TORO_MINT
            ? 'toroSOL'
            : pinocchioBp.unwrappedMint.slice(0, 4)

    const payerPk = !quoteOnly && payerStr.length >= 32 ? new PublicKey(payerStr) : null
    const wrappedMintPk = new PublicKey(pinocchioBp.wrappedMint)
    const unwrappedMintPk = new PublicKey(pinocchioBp.unwrappedMint)
    const unwrappedTpPk = new PublicKey(pinocchioBp.unwrappedTokenProgram)
    const escrowPk = new PublicKey(pinocchioBp.escrow)
    const [mintAuthPda, mintAuthBump] = derivePinocchioAuthorityPda(wrappedMintPk)

    if (action === 'cook') {
      const wantSolIn = fundingMode === 'sol' || (fundingMode === 'auto' && Boolean(solInAmount) && heldRawUi <= 1e-9)
      let jupTopupQuote: Awaited<ReturnType<typeof fetchJupiterQuote>> | null = null
      let estRawFromSol = amount
      let estSolForShortfall = solInAmount ?? 0.25
      let totalRawUi = amount

      if (pinocchioBp.unwrappedMint === ADDR.WSOL_MINT) {
        totalRawUi = solInAmount ?? amount
        estRawFromSol = totalRawUi
        estSolForShortfall = totalRawUi
      } else if (wantSolIn) {
        const solLam = BigInt(Math.max(1_000_000, Math.round((solInAmount ?? 0.25) * 1e9)))
        jupTopupQuote = await fetchJupiterQuote({
          inputMint: ADDR.WSOL_MINT,
          outputMint: pinocchioBp.unwrappedMint,
          amountAtoms: solLam,
          slippageBps,
          swapMode: 'ExactIn',
          maxAccounts: 28,
        })
        if (jupTopupQuote.ok) {
          estRawFromSol = Number(BigInt(jupTopupQuote.quote.outAmount)) / scale
          totalRawUi = estRawFromSol
        }
      } else if (heldRawUi < amount) {
        const shortfallAtoms = BigInt(Math.max(1, Math.ceil((amount - heldRawUi) * scale)))
        jupTopupQuote = await fetchJupiterQuote({
          inputMint: ADDR.WSOL_MINT,
          outputMint: pinocchioBp.unwrappedMint,
          amountAtoms: shortfallAtoms,
          slippageBps,
          swapMode: 'ExactOut',
          maxAccounts: 28,
        })
        if (jupTopupQuote.ok) {
          estSolForShortfall = Number(BigInt(jupTopupQuote.quote.inAmount)) / 1e9
        }
      }

      const fundingPlan = computeBalanceAwareFundingPlan({
        fundingMode,
        unwrappedMint: pinocchioBp.unwrappedMint,
        rawSymbol: rawSym,
        requestedRawUi: amount,
        solInAmount,
        heldRawUi,
        heldSolUi,
        estRawFromSol,
        estSolForShortfall,
        routeSummary: jupTopupQuote?.ok ? summarizeJupiterRoute(jupTopupQuote.quote) : undefined,
      })
      const netOut = backing > 0 ? fundingPlan.totalRawUi / backing : fundingPlan.totalRawUi
      const quote = {
        action: 'cook',
        inAmount: fundingPlan.state === 'sol-in' ? fundingPlan.solNeededUi : fundingPlan.totalRawUi,
        inSymbol: fundingPlan.state === 'sol-in' ? 'SOL' : rawSym,
        feeBps: 0,
        feeAmount: 0,
        netOut: Number(netOut.toFixed(Math.min(6, decimals))),
        backing: Number(backing.toFixed(7)),
        transferFeeBps,
        burnShareBps: 10_000,
        fundingPlan,
      }
      if (quoteOnly || !payerPk) {
        return {
          ok: true,
          playableNow: true,
          engine: 'wrap_nav_pinocchio',
          programId: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
          action,
          mint: pinocchioBp.wrappedMint,
          unwrappedMint: pinocchioBp.unwrappedMint,
          rawSymbol: rawSym,
          wrapVault: pinocchioBp.pda,
          quote,
          fundingPlan,
        }
      }

      const bhRes = await rpcCall<{ value: { blockhash: string; lastValidBlockHeight?: number } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }])
      const userUnwrappedAta = deriveAta(payerPk, unwrappedMintPk, unwrappedTpPk)
      const userWrappedAta = deriveAta(payerPk, wrappedMintPk, TOKEN_2022_PROGRAM_PK)
      const rawAtoms = BigInt(Math.max(1, Math.floor(fundingPlan.totalRawUi * scale)))
      const heldRawAtoms = BigInt(Math.max(0, Math.floor(fundingPlan.usedHeldRawUi * scale)))

      const walletTransactions: Array<{ step: number; totalSteps: number; label: string; unsignedTxBase64: string; bytes: number }> = []
      let composedVia: string | null = null
      let txVersion: 'v0' | 'legacy' = 'legacy'

      // 1-tx atomic composition via live ETZVHjJs Output-As-Input Composer whenever Jupiter swap -> Fwd8W2RJ wrap!
      if (jupTopupQuote?.ok && fundingPlan.swapVia === 'jupiter' && fundingPlan.solNeededUi > 0) {
        const jupIxs = await fetchJupiterSwapInstructions({
          quote: jupTopupQuote.quote,
          userPublicKey: payerStr,
          baseUrl: jupTopupQuote.baseUrl,
          wrapAndUnwrapSol: true,
          useSharedAccounts: true,
        })
        if (jupIxs.ok) {
          try {
            const lookupTables = await loadAddressLookupTables(env, jupIxs.addressLookupTableAddresses)
            const steps: ComposeStepInput[] = [
              {
                instruction: jupIxs.swapInstruction,
                fee: { watch: userUnwrappedAta, mint: unwrappedMintPk, tokenProgram: unwrappedTpPk },
              },
              {
                instruction: ixPinocchioWrap({
                  escrow: escrowPk,
                  wrappedMint: wrappedMintPk,
                  recipientWrappedAta: userWrappedAta,
                  mintAuthorityPda: mintAuthPda,
                  mintAuthorityBump: mintAuthBump,
                  depositorUnwrappedAta: userUnwrappedAta,
                  depositor: payerPk,
                  unwrappedMint: unwrappedMintPk,
                  unwrappedTokenProgram: unwrappedTpPk,
                  amount: 0n, // Dynamically patched by ETZVHjJs from exact post-fee Step 0 delta!
                }),
                patches: [{ dataOffset: 1, watch: userUnwrappedAta, fromStep: 0, mode: 0 }],
              },
            ]
            if (heldRawAtoms > 0n) {
              steps.push({
                instruction: ixPinocchioWrap({
                  escrow: escrowPk,
                  wrappedMint: wrappedMintPk,
                  recipientWrappedAta: userWrappedAta,
                  mintAuthorityPda: mintAuthPda,
                  mintAuthorityBump: mintAuthBump,
                  depositorUnwrappedAta: userUnwrappedAta,
                  depositor: payerPk,
                  unwrappedMint: unwrappedMintPk,
                  unwrappedTokenProgram: unwrappedTpPk,
                  amount: heldRawAtoms,
                }),
              })
            }
            const composeIx = composeInstructions({
              payer: payerPk,
              steps,
              checks: [{ watch: userWrappedAta, kind: 'min', bound: 1n }],
            })
            const compiled = compileComposedAtomicTx({
              payer: payerPk,
              recentBlockhash: bhRes.value.blockhash,
              before: [
                ...jupIxs.setupInstructions,
                ixCreateAtaIdempotent(payerPk, userUnwrappedAta, payerPk, unwrappedMintPk, unwrappedTpPk),
                ixCreateAtaIdempotent(payerPk, userWrappedAta, payerPk, wrappedMintPk, TOKEN_2022_PROGRAM_PK),
              ],
              compose: composeIx,
              after: jupIxs.cleanupInstruction ? [jupIxs.cleanupInstruction] : [],
              lookupTables,
              computeUnitLimit: 700_000,
              microLamports: 2_500,
            })
            if (compiled) {
              composedVia = LP_ZAP_COMPOSER_PROGRAM_ID
              txVersion = compiled.version
              walletTransactions.push({
                step: 1,
                totalSteps: 1,
                label: `Atomic ${fundingPlan.solNeededUi.toFixed(4)} SOL -> ${rawSym} -> Wrap (ETZVHjJs)`,
                unsignedTxBase64: bytesToBase64(compiled.serialized),
                bytes: compiled.bytes,
              })
            }
          } catch {}
        }
      }

      if (walletTransactions.length === 0) {
        const wrapTx = new Transaction({ feePayer: payerPk, recentBlockhash: bhRes.value.blockhash })
        wrapTx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }))
        wrapTx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2_500 }))
        wrapTx.add(ixCreateAtaIdempotent(payerPk, userWrappedAta, payerPk, wrappedMintPk, TOKEN_2022_PROGRAM_PK))
        if (pinocchioBp.unwrappedMint === ADDR.WSOL_MINT) {
          wrapTx.add(ixCreateAtaIdempotent(payerPk, userUnwrappedAta, payerPk, WSOL_MINT_PK, TOKEN_PROGRAM_PK))
          wrapTx.add(SystemProgram.transfer({ fromPubkey: payerPk, toPubkey: userUnwrappedAta, lamports: rawAtoms }))
          wrapTx.add(ixSyncNative(userUnwrappedAta))
        }
        wrapTx.add(
          ixPinocchioWrap({
            escrow: escrowPk,
            wrappedMint: wrappedMintPk,
            recipientWrappedAta: userWrappedAta,
            mintAuthorityPda: mintAuthPda,
            mintAuthorityBump: mintAuthBump,
            depositorUnwrappedAta: userUnwrappedAta,
            depositor: payerPk,
            unwrappedMint: unwrappedMintPk,
            unwrappedTokenProgram: unwrappedTpPk,
            amount: rawAtoms,
          }),
        )
        const wrapSer = wrapTx.serialize({ requireAllSignatures: false, verifySignatures: false })
        const wrapB64 = bytesToBase64(wrapSer)
        if (jupTopupQuote?.ok && fundingPlan.swapVia === 'jupiter' && fundingPlan.solNeededUi > 0) {
          const jupSwap = await fetchJupiterSwapTransaction({
            quote: jupTopupQuote.quote,
            userPublicKey: payerStr,
            baseUrl: jupTopupQuote.baseUrl,
          })
          if (jupSwap.ok) {
            walletTransactions.push(
              {
                step: 1,
                totalSteps: 2,
                label: `Swap ~${fundingPlan.solNeededUi.toFixed(4)} SOL -> ${rawSym}`,
                unsignedTxBase64: jupSwap.swapTransaction,
                bytes: base64ToBytes(jupSwap.swapTransaction).length,
              },
              {
                step: 2,
                totalSteps: 2,
                label: `Wrap ${rawSym} (Fwd8W2RJ)`,
                unsignedTxBase64: wrapB64,
                bytes: wrapSer.length,
              },
            )
          }
        }
        if (walletTransactions.length === 0) {
          walletTransactions.push({
            step: 1,
            totalSteps: 1,
            label: `Wrap ${rawSym} (Fwd8W2RJ)`,
            unsignedTxBase64: wrapB64,
            bytes: wrapSer.length,
          })
        }
      }
      return {
        ok: true,
        playableNow: true,
        engine: 'wrap_nav_pinocchio',
        programId: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
        composedVia,
        txVersion,
        approvalsRequired: 1,
        action,
        mint: pinocchioBp.wrappedMint,
        unwrappedMint: pinocchioBp.unwrappedMint,
        rawSymbol: rawSym,
        wrapVault: pinocchioBp.pda,
        unsignedTxBase64: walletTransactions[0]!.unsignedTxBase64,
        walletTransactions,
        txBytes: walletTransactions[0]!.bytes,
        lastValidBlockHeight: typeof bhRes?.value?.lastValidBlockHeight === 'number' ? bhRes.value.lastValidBlockHeight : null,
        quote,
        fundingPlan,
      }
    }

    if (action === 'uncook') {
      const rawOutUi = amount * backing
      const rawOutAtoms = BigInt(Math.max(1, Math.floor(rawOutUi * scale)))
      let estSolOut = pinocchioBp.unwrappedMint === ADDR.WSOL_MINT ? rawOutUi : 0
      let jupExitQuote: Awaited<ReturnType<typeof fetchJupiterQuote>> | null = null
      if (outputMode === 'sol' && pinocchioBp.unwrappedMint !== ADDR.WSOL_MINT) {
        jupExitQuote = await fetchJupiterQuote({
          inputMint: pinocchioBp.unwrappedMint,
          outputMint: ADDR.WSOL_MINT,
          amountAtoms: rawOutAtoms,
          slippageBps,
          swapMode: 'ExactIn',
          maxAccounts: 28,
        })
        if (jupExitQuote.ok) estSolOut = Number(BigInt(jupExitQuote.quote.outAmount)) / 1e9
      }
      const quote = {
        action: 'uncook',
        inAmount: amount,
        outputMode,
        outSymbol: outputMode === 'sol' ? 'SOL' : rawSym,
        feeBps: 0,
        feeAmount: 0,
        netOut: Number((outputMode === 'sol' && estSolOut > 0 ? estSolOut : rawOutUi).toFixed(6)),
        netRawOut: Number(rawOutUi.toFixed(Math.min(6, decimals))),
        estSolOut: Number(estSolOut.toFixed(6)),
        backing: Number(backing.toFixed(7)),
        transferFeeBps,
      }
      if (quoteOnly || !payerPk) {
        return {
          ok: true,
          playableNow: true,
          engine: 'wrap_nav_pinocchio',
          programId: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
          action,
          mint: pinocchioBp.wrappedMint,
          wrapVault: pinocchioBp.pda,
          quote,
        }
      }
      const bhRes = await rpcCall<{ value: { blockhash: string; lastValidBlockHeight?: number } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }])
      const userUnwrappedAta = deriveAta(payerPk, unwrappedMintPk, unwrappedTpPk)
      const userWrappedAta = deriveAta(payerPk, wrappedMintPk, TOKEN_2022_PROGRAM_PK)
      const userWsolAta = deriveAta(payerPk, WSOL_MINT_PK, TOKEN_PROGRAM_PK)
      const sharesAtoms = BigInt(Math.max(1, Math.round(amount * scale)))

      const walletTransactions: Array<{ step: number; totalSteps: number; label: string; unsignedTxBase64: string; bytes: number }> = []
      let composedVia: string | null = null
      let txVersion: 'v0' | 'legacy' = 'legacy'

      // 1-tx atomic composition via ETZVHjJs: Fwd8W2RJ unwrap -> dynamic patch -> Jupiter swap -> SOL out!
      if (outputMode === 'sol' && jupExitQuote?.ok) {
        const jupIxs = await fetchJupiterSwapInstructions({
          quote: jupExitQuote.quote,
          userPublicKey: payerStr,
          baseUrl: jupExitQuote.baseUrl,
          wrapAndUnwrapSol: true,
          useSharedAccounts: true,
        })
        if (jupIxs.ok) {
          const verifiedOffset = findVerifiedJupiterInAmountOffset(
            jupIxs.swapInstruction.programId.toBase58(),
            jupIxs.swapInstruction.data,
            rawOutAtoms,
          )
          if (verifiedOffset) {
            try {
              const lookupTables = await loadAddressLookupTables(env, jupIxs.addressLookupTableAddresses)
              const minSolOut = (BigInt(jupExitQuote.quote.outAmount) * BigInt(10_000 - slippageBps)) / 10_000n
              const relaxedSwap = relaxJupiterQuotedOutForCompose(jupIxs.swapInstruction, verifiedOffset.quotedOutOffset, 1n)
              const composeIx = composeInstructions({
                payer: payerPk,
                steps: [
                  {
                    instruction: ixPinocchioUnwrap({
                      escrow: escrowPk,
                      wrappedMint: wrappedMintPk,
                      holderWrappedAta: userWrappedAta,
                      holder: payerPk,
                      recipientUnwrappedAta: userUnwrappedAta,
                      mintAuthorityPda: mintAuthPda,
                      mintAuthorityBump: mintAuthBump,
                      unwrappedMint: unwrappedMintPk,
                      unwrappedTokenProgram: unwrappedTpPk,
                      shares: sharesAtoms,
                    }),
                    fee: { watch: userUnwrappedAta, mint: unwrappedMintPk, tokenProgram: unwrappedTpPk },
                  },
                  {
                    instruction: relaxedSwap,
                    patches: [
                      {
                        dataOffset: verifiedOffset.inAmountOffset,
                        watch: userUnwrappedAta,
                        fromStep: 0,
                        mode: 0,
                      },
                    ],
                  },
                ],
                checks: [{ watch: userWsolAta, kind: 'min', bound: minSolOut > 1n ? minSolOut : 1n }],
              })
              const compiled = compileComposedAtomicTx({
                payer: payerPk,
                recentBlockhash: bhRes.value.blockhash,
                before: [
                  ...jupIxs.setupInstructions,
                  ixCreateAtaIdempotent(payerPk, userUnwrappedAta, payerPk, unwrappedMintPk, unwrappedTpPk),
                  ixCreateAtaIdempotent(payerPk, userWsolAta, payerPk, WSOL_MINT_PK, TOKEN_PROGRAM_PK),
                ],
                compose: composeIx,
                after: jupIxs.cleanupInstruction
                  ? [jupIxs.cleanupInstruction]
                  : [ixCloseTokenAccount(userWsolAta, payerPk, payerPk)],
                lookupTables,
                computeUnitLimit: 700_000,
                microLamports: 2_500,
              })
              if (compiled) {
                composedVia = LP_ZAP_COMPOSER_PROGRAM_ID
                txVersion = compiled.version
                walletTransactions.push({
                  step: 1,
                  totalSteps: 1,
                  label: `Atomic Unwrap -> ${rawSym} -> ~${estSolOut.toFixed(4)} SOL (ETZVHjJs)`,
                  unsignedTxBase64: bytesToBase64(compiled.serialized),
                  bytes: compiled.bytes,
                })
              }
            } catch {}
          }
        }
      }

      if (walletTransactions.length === 0) {
        const unwrapTx = new Transaction({ feePayer: payerPk, recentBlockhash: bhRes.value.blockhash })
        unwrapTx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }))
        unwrapTx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2_500 }))
        unwrapTx.add(ixCreateAtaIdempotent(payerPk, userUnwrappedAta, payerPk, unwrappedMintPk, unwrappedTpPk))
        unwrapTx.add(
          ixPinocchioUnwrap({
            escrow: escrowPk,
            wrappedMint: wrappedMintPk,
            holderWrappedAta: userWrappedAta,
            holder: payerPk,
            recipientUnwrappedAta: userUnwrappedAta,
            mintAuthorityPda: mintAuthPda,
            mintAuthorityBump: mintAuthBump,
            unwrappedMint: unwrappedMintPk,
            unwrappedTokenProgram: unwrappedTpPk,
            shares: sharesAtoms,
          }),
        )
        if (pinocchioBp.unwrappedMint === ADDR.WSOL_MINT && outputMode === 'sol') {
          unwrapTx.add(ixCloseTokenAccount(userUnwrappedAta, payerPk, payerPk))
        }
        const unwrapSer = unwrapTx.serialize({ requireAllSignatures: false, verifySignatures: false })
        const unwrapB64 = bytesToBase64(unwrapSer)
        walletTransactions.push({
          step: 1,
          totalSteps: 1,
          label: `Unwrap -> ${pinocchioBp.unwrappedMint === ADDR.WSOL_MINT && outputMode === 'sol' ? 'SOL' : rawSym}`,
          unsignedTxBase64: unwrapB64,
          bytes: unwrapSer.length,
        })
        if (outputMode === 'sol' && jupExitQuote?.ok) {
          const jupExit = await fetchJupiterSwapTransaction({
            quote: jupExitQuote.quote,
            userPublicKey: payerStr,
            baseUrl: jupExitQuote.baseUrl,
          })
          if (jupExit.ok) {
            walletTransactions[0]!.totalSteps = 2
            walletTransactions[0]!.label = `Unwrap -> ${rawSym}`
            walletTransactions.push({
              step: 2,
              totalSteps: 2,
              label: `Swap ${rawSym} -> ~${estSolOut.toFixed(4)} SOL`,
              unsignedTxBase64: jupExit.swapTransaction,
              bytes: base64ToBytes(jupExit.swapTransaction).length,
            })
          }
        }
      }
      return {
        ok: true,
        playableNow: true,
        engine: 'wrap_nav_pinocchio',
        programId: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
        composedVia,
        txVersion,
        approvalsRequired: 1,
        action,
        mint: pinocchioBp.wrappedMint,
        wrapVault: pinocchioBp.pda,
        unsignedTxBase64: walletTransactions[0]!.unsignedTxBase64,
        walletTransactions,
        txBytes: walletTransactions[0]!.bytes,
        lastValidBlockHeight: typeof bhRes?.value?.lastValidBlockHeight === 'number' ? bhRes.value.lastValidBlockHeight : null,
        quote,
      }
    }

    // Fwd8W2RJ CrankFees (disc 3: 100% burn into floor!)
    const withheldUi = Number(t22Parsed?.withheldInMint ?? 0n) / scale
    const supplyUi = Number(supplyAtoms) / scale
    const floorLiftBps = supplyUi > withheldUi && supplyUi > 0 ? (withheldUi / (supplyUi - withheldUi)) * 10_000 : 0
    const quote = {
      action: 'crank',
      totalPendingUi: Number(withheldUi.toFixed(6)),
      estBurnUi: Number(withheldUi.toFixed(6)),
      floorLiftBps: Number(floorLiftBps.toFixed(2)),
      backing: Number(backing.toFixed(7)),
    }
    if (quoteOnly || !payerPk) {
      return { ok: true, playableNow: true, engine: 'wrap_nav_pinocchio', programId: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM, action, mint: pinocchioBp.wrappedMint, wrapVault: pinocchioBp.pda, quote }
    }
    const bhRes = await rpcCall<{ value: { blockhash: string; lastValidBlockHeight?: number } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }])
    const scratchAta = deriveAta(mintAuthPda, wrappedMintPk, TOKEN_2022_PROGRAM_PK)
    const tx = new Transaction({ feePayer: payerPk, recentBlockhash: bhRes.value.blockhash })
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 160_000 }))
    tx.add(ixCreateAtaIdempotent(payerPk, scratchAta, mintAuthPda, wrappedMintPk, TOKEN_2022_PROGRAM_PK))
    tx.add(
      ixPinocchioCrankFees({
        wrappedMint: wrappedMintPk,
        scratchAta,
        mintAuthorityPda: mintAuthPda,
        mintAuthorityBump: mintAuthBump,
        treasuryAta: scratchAta,
      }),
    )
    const ser = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
    return {
      ok: true,
      playableNow: true,
      engine: 'wrap_nav_pinocchio',
      programId: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
      action,
      mint: pinocchioBp.wrappedMint,
      wrapVault: pinocchioBp.pda,
      unsignedTxBase64: bytesToBase64(ser),
      txBytes: ser.length,
      lastValidBlockHeight: typeof bhRes?.value?.lastValidBlockHeight === 'number' ? bhRes.value.lastValidBlockHeight : null,
      quote,
    }
  }

  if (!vault) {
    return {
      ok: false,
      playableNow: false,
      error: 'WrapVault not found on mainnet 62sN5ruW or Fwd8W2RJ. Launch a fresh wrapper in 1 click on /wrap/launch.',
    }
  }

  // Batch fetch wrappedMint, escrow, feeVault, and optional payer actorRef + epoch
  const payerPk = !quoteOnly && payerStr.length >= 32 ? new PublicKey(payerStr) : null
  const [actorRefPda] = payerPk
    ? PublicKey.findProgramAddressSync(
        [utf8('actor-ref'), new PublicKey(vault.pda).toBytes(), payerPk.toBytes()],
        V2_PROGRAM_PK,
      )
    : [null]
  const crankerWrappedAta = payerPk ? deriveAta(payerPk, new PublicKey(vault.wrappedMint), TOKEN_2022_PROGRAM_PK) : null

  const batchKeys = [vault.wrappedMint, vault.escrow, vault.feeVault]
  if (actorRefPda) batchKeys.push(actorRefPda.toBase58())
  if (crankerWrappedAta) batchKeys.push(crankerWrappedAta.toBase58())

  const [multiRes, epochRes, walletBal] = await Promise.all([
    rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(env, 'getMultipleAccounts', [
      batchKeys,
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
    payerStr.length >= 32
      ? handleWalletBalance(env, payerStr, [vault.unwrappedMint, vault.wrappedMint]).catch(() => null)
      : Promise.resolve(null),
  ])

  const wrappedMintBytes = multiRes?.value?.[0]?.data?.[0] ? base64ToBytes(multiRes.value[0].data[0]) : null
  const escrowBytes = multiRes?.value?.[1]?.data?.[0] ? base64ToBytes(multiRes.value[1].data[0]) : null
  const feeVaultBytes = multiRes?.value?.[2]?.data?.[0] ? base64ToBytes(multiRes.value[2].data[0]) : null
  const actorRefExists = Boolean(actorRefPda && multiRes?.value?.[3]?.owner === ADDR.TORO_PROTOCOL_V2_PROGRAM)
  const crankerAtaExists = Boolean(crankerWrappedAta && multiRes?.value?.[4]?.data?.[0])

  const t22Parsed = wrappedMintBytes ? parseMintT22(wrappedMintBytes, epochRes.epoch) : null
  const decimals = vault.unwrappedDecimals ?? 9
  const scale = 10 ** decimals
  const wrappedSupplyAtoms = t22Parsed?.supply ?? 0n
  const escrowAtoms = escrowBytes && escrowBytes.length >= 72 ? readU64LE(escrowBytes, 64) : 0n
  const feeVaultAtoms = feeVaultBytes && feeVaultBytes.length >= 72 ? readU64LE(feeVaultBytes, 64) : 0n
  const withheldMintAtoms = t22Parsed?.withheldInMint ?? 0n

  const escrowUi = Number(escrowAtoms) / scale
  const supplyUi = Number(wrappedSupplyAtoms) / scale
  const backing = supplyUi > 0 && escrowUi > 0 ? escrowUi / supplyUi : 1.0
  if (t22Parsed?.transferFeeBps == null) {
    throw new Error('The live transfer fee of this coin could not be read. Try again in a moment.')
  }
  const transferFeeBps = t22Parsed.transferFeeBps
  const heldRawUi = walletBal?.balances?.[vault.unwrappedMint]?.ui ?? 0
  const heldSolUi = walletBal?.solBalance ?? 0
  const rawSym =
    vault.unwrappedMint === ADDR.WSOL_MINT
      ? 'SOL'
      : vault.unwrappedMint === ADDR.USDC_MINT
        ? 'USDC'
        : vault.unwrappedMint === ADDR.TORO_MINT
          ? 'toroSOL'
          : vault.unwrappedMint.slice(0, 4)

  let quote: Record<string, unknown>
  let fundingPlan: BalanceAwareFundingPlan | null = null
  let jupTopupQuote: Awaited<ReturnType<typeof fetchJupiterQuote>> | null = null
  let jupExitQuote: Awaited<ReturnType<typeof fetchJupiterQuote>> | null = null
  let toroSpInfo: ReturnType<typeof parseStakePool> | null = null

  if (action === 'cook') {
    const wantSolIn = fundingMode === 'sol' || (fundingMode === 'auto' && Boolean(solInAmount) && heldRawUi <= 1e-9)
    let estRawFromSol = amount
    let estSolForShortfall = solInAmount ?? 0.25

    if (vault.unwrappedMint === ADDR.WSOL_MINT) {
      estRawFromSol = solInAmount ?? amount
      estSolForShortfall = estRawFromSol
    } else if (vault.unwrappedMint === ADDR.TORO_MINT) {
      const spRes = await rpcCall<{ value: { data?: [string, string] } | null }>(env, 'getAccountInfo', [
        ADDR.STAKE_POOL,
        { encoding: 'base64', commitment: 'confirmed' },
      ]).catch(() => null)
      const spBuf = spRes?.value?.data?.[0] ? base64ToBytes(spRes.value.data[0]) : null
      toroSpInfo = spBuf && spBuf.length >= 282 ? parseStakePool(spBuf) : null
      const navSol = requireStakePoolNav(toroSpInfo)
      if (wantSolIn) {
        estRawFromSol = (solInAmount ?? 0.25) / navSol
        estSolForShortfall = solInAmount ?? 0.25
      } else {
        const shortfall = Math.max(0, amount - heldRawUi)
        estSolForShortfall = shortfall * navSol
      }
    } else if (wantSolIn) {
      const solLam = BigInt(Math.max(1_000_000, Math.round((solInAmount ?? 0.25) * 1e9)))
      jupTopupQuote = await fetchJupiterQuote({
        inputMint: ADDR.WSOL_MINT,
        outputMint: vault.unwrappedMint,
        amountAtoms: solLam,
        slippageBps,
        swapMode: 'ExactIn',
        maxAccounts: 28,
      })
      if (jupTopupQuote.ok) {
        estRawFromSol = Number(BigInt(jupTopupQuote.quote.outAmount)) / scale
      }
    } else if (heldRawUi < amount) {
      const shortfallAtoms = BigInt(Math.max(1, Math.ceil((amount - heldRawUi) * scale)))
      jupTopupQuote = await fetchJupiterQuote({
        inputMint: ADDR.WSOL_MINT,
        outputMint: vault.unwrappedMint,
        amountAtoms: shortfallAtoms,
        slippageBps,
        swapMode: 'ExactOut',
        maxAccounts: 28,
      })
      if (jupTopupQuote.ok) {
        estSolForShortfall = Number(BigInt(jupTopupQuote.quote.inAmount)) / 1e9
      }
    }

    fundingPlan = computeBalanceAwareFundingPlan({
      fundingMode,
      unwrappedMint: vault.unwrappedMint,
      rawSymbol: rawSym,
      requestedRawUi: amount,
      solInAmount,
      heldRawUi,
      heldSolUi,
      estRawFromSol,
      estSolForShortfall,
      routeSummary: jupTopupQuote?.ok ? summarizeJupiterRoute(jupTopupQuote.quote) : undefined,
    })

    const effectiveRawIn = fundingPlan.totalRawUi > 0 ? fundingPlan.totalRawUi : amount
    const grossWrapped = backing > 0 ? effectiveRawIn / backing : effectiveRawIn
    const feeWrapped = (grossWrapped * vault.wrapFeeBps) / 10_000
    const netOut = Math.max(0, grossWrapped - feeWrapped)
    quote = {
      action: 'cook',
      inAmount: fundingPlan.state === 'sol-in' ? fundingPlan.solNeededUi : effectiveRawIn,
      inSymbol: fundingPlan.state === 'sol-in' ? 'SOL' : rawSym,
      feeBps: vault.wrapFeeBps,
      feeAmount: Number(feeWrapped.toFixed(Math.min(6, decimals))),
      netOut: Number(netOut.toFixed(Math.min(6, decimals))),
      backing: Number(backing.toFixed(7)),
      escrowUi: Number(escrowUi.toFixed(Math.min(6, decimals))),
      supplyUi: Number(supplyUi.toFixed(Math.min(6, decimals))),
      transferFeeBps,
      burnShareBps: vault.burnShareBps,
      fundingPlan,
    }
  } else if (action === 'uncook') {
    const grossRaw = amount * backing
    const feeRaw = (grossRaw * vault.unwrapFeeBps) / 10_000
    const netRawOut = Math.max(0, grossRaw - feeRaw)
    let estSolOut = vault.unwrappedMint === ADDR.WSOL_MINT ? netRawOut : 0
    if (outputMode === 'sol' && vault.unwrappedMint === ADDR.TORO_MINT && netRawOut > 0) {
      const spRes = await rpcCall<{ value: { data?: [string, string] } | null }>(env, 'getAccountInfo', [
        ADDR.STAKE_POOL,
        { encoding: 'base64', commitment: 'confirmed' },
      ]).catch(() => null)
      const spBuf = spRes?.value?.data?.[0] ? base64ToBytes(spRes.value.data[0]) : null
      toroSpInfo = spBuf && spBuf.length >= 282 ? parseStakePool(spBuf) : null
      const navSol = requireStakePoolNav(toroSpInfo)
      const wdFeeBps = toroSpInfo!.solWithdrawalFeeBps
      estSolOut = netRawOut * navSol * (1 - wdFeeBps / 10_000)
    } else if (outputMode === 'sol' && vault.unwrappedMint !== ADDR.WSOL_MINT && netRawOut > 0) {
      const netRawAtoms = BigInt(Math.max(1, Math.floor(netRawOut * scale)))
      jupExitQuote = await fetchJupiterQuote({
        inputMint: vault.unwrappedMint,
        outputMint: ADDR.WSOL_MINT,
        amountAtoms: netRawAtoms,
        slippageBps,
        swapMode: 'ExactIn',
        maxAccounts: 28,
      })
      if (jupExitQuote.ok) {
        estSolOut = Number(BigInt(jupExitQuote.quote.outAmount)) / 1e9
      }
    }
    quote = {
      action: 'uncook',
      inAmount: amount,
      outputMode,
      outSymbol: outputMode === 'sol' ? 'SOL' : rawSym,
      feeBps: vault.unwrapFeeBps,
      feeAmount: Number(feeRaw.toFixed(Math.min(6, decimals))),
      netOut: Number((outputMode === 'sol' && estSolOut > 0 ? estSolOut : netRawOut).toFixed(Math.min(6, decimals))),
      netRawOut: Number(netRawOut.toFixed(Math.min(6, decimals))),
      estSolOut: Number(estSolOut.toFixed(6)),
      backing: Number(backing.toFixed(7)),
      escrowUi: Number(escrowUi.toFixed(Math.min(6, decimals))),
      supplyUi: Number(supplyUi.toFixed(Math.min(6, decimals))),
      transferFeeBps,
      burnShareBps: vault.burnShareBps,
    }
  } else {
    const pendingAtoms = feeVaultAtoms + withheldMintAtoms
    const pendingUi = Number(pendingAtoms) / scale
    const estBurnUi = pendingUi * (vault.burnShareBps / 10_000) * Math.max(0, 1 - (vault.protocolFeeBps + vault.crankTipBps + vault.creatorHarvestBps) / 10_000)
    const floorLiftBps = supplyUi > estBurnUi && supplyUi > 0 ? (estBurnUi / (supplyUi - estBurnUi)) * 10_000 : 0
    quote = {
      action: 'crank',
      pendingFeeVaultUi: Number((Number(feeVaultAtoms) / scale).toFixed(6)),
      pendingWithheldMintUi: Number((Number(withheldMintAtoms) / scale).toFixed(6)),
      totalPendingUi: Number(pendingUi.toFixed(6)),
      estBurnUi: Number(estBurnUi.toFixed(6)),
      floorLiftBps: Number(floorLiftBps.toFixed(2)),
      crankTipBps: vault.crankTipBps,
      backing: Number(backing.toFixed(7)),
    }
  }

  // Strictly read-only for legacy archived 62c8kgj1 vaults (NEVER target closed 62c8kgj1!)
  if (vault.programId !== ADDR.TORO_PROTOCOL_V2_PROGRAM) {
    return {
      ok: true,
      playableNow: false,
      readOnly: true,
      programId: vault.programId,
      action,
      mint: vault.wrappedMint,
      wrapVault: vault.pda,
      reason: 'Archived 62c8kgj1 vault (read-only). Launch a fresh wrapper in 1 click on /wrap/launch.',
      quote,
      fundingPlan,
      vault: {
        pda: vault.pda,
        unwrappedMint: vault.unwrappedMint,
        wrappedMint: vault.wrappedMint,
        escrow: vault.escrow,
        wrapFeeBps: vault.wrapFeeBps,
        unwrapFeeBps: vault.unwrapFeeBps,
        transferFeeBps,
        burnShareBps: vault.burnShareBps,
        wrapDepth: vault.wrapDepth,
      },
    }
  }

  if (quoteOnly || !payerPk) {
    return {
      ok: true,
      playableNow: true,
      programId: ADDR.TORO_PROTOCOL_V2_PROGRAM,
      action,
      mint: vault.wrappedMint,
      wrapVault: vault.pda,
      quote,
      fundingPlan,
      vault: {
        pda: vault.pda,
        unwrappedMint: vault.unwrappedMint,
        wrappedMint: vault.wrappedMint,
        escrow: vault.escrow,
        wrapFeeBps: vault.wrapFeeBps,
        unwrapFeeBps: vault.unwrapFeeBps,
        transferFeeBps,
        burnShareBps: vault.burnShareBps,
        creatorHarvestBps: vault.creatorHarvestBps,
        slotRefEnabled: vault.slotRefEnabled,
        wrapDepth: vault.wrapDepth,
      },
    }
  }

  // Build real unsigned Solana transaction against live 62sN5ruW!
  const bhRes = await rpcCall<{ value: { blockhash: string; lastValidBlockHeight?: number } }>(env, 'getLatestBlockhash', [
    { commitment: 'confirmed' },
  ])
  const tx = new Transaction({ feePayer: payerPk, recentBlockhash: bhRes.value.blockhash })
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 320_000 }))
  tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2_500 }))

  const unwrappedMintPk = new PublicKey(vault.unwrappedMint)
  const wrappedMintPk = new PublicKey(vault.wrappedMint)
  const unwrappedTpPk = new PublicKey(vault.unwrappedTokenProgram)
  const userUnwrappedAta = deriveAta(payerPk, unwrappedMintPk, unwrappedTpPk)
  const userWrappedAta = deriveAta(payerPk, wrappedMintPk, TOKEN_2022_PROGRAM_PK)
  const userWsolAta = deriveAta(payerPk, WSOL_MINT_PK, TOKEN_PROGRAM_PK)
  const isWsol = vault.unwrappedMint === ADDR.WSOL_MINT
  const isToroUnderlying = vault.unwrappedMint === ADDR.TORO_MINT

  const walletTransactions: Array<{ step: number; totalSteps: number; label: string; unsignedTxBase64: string; bytes: number }> = []
  let composedVia: string | null = null
  let txVersion: 'v0' | 'legacy' = 'legacy'

  if (action === 'cook') {
    const effectiveRawUi = fundingPlan && fundingPlan.totalRawUi > 0 ? fundingPlan.totalRawUi : amount
    const rawAtoms = BigInt(Math.max(1, Math.round(effectiveRawUi * scale)))
    const heldRawAtoms = BigInt(Math.max(0, Math.floor((fundingPlan?.usedHeldRawUi ?? 0) * scale)))
    const expectedOutAtoms = BigInt(Math.max(1, Math.floor(Number(quote.netOut ?? 0) * scale)))
    // Account for underlying Token-2022 transfer fee (e.g. toroSOL 5% transfer fee into vault escrow)
    const underlyingT22FactorBps = isToroUnderlying ? 9300n : 10_000n
    const minOutAtoms = (expectedOutAtoms * underlyingT22FactorBps * BigInt(10_000 - slippageBps)) / 100_000_000n

    // Path A: Atomic 1-tx ETZVHjJs Output-As-Input for `SOL in -> SP12tWFx DepositSol -> 62sN5ruW Wrap`!
    if (isToroUnderlying && fundingPlan && fundingPlan.solNeededUi > 0.0001 && toroSpInfo) {
      try {
        const topupLamports = BigInt(Math.max(1_000_000, Math.ceil(fundingPlan.solNeededUi * 1e9)))
        const beforeIxs: TransactionInstruction[] = []
        if (vault.slotRefEnabled && !actorRefExists) {
          beforeIxs.push(ixInitWrapActorRef(payerPk, new PublicKey(vault.pda), payerPk, V2_PROGRAM_PK))
        }
        beforeIxs.push(
          ixCreateAtaIdempotent(payerPk, userWrappedAta, payerPk, wrappedMintPk, TOKEN_2022_PROGRAM_PK),
          ixCreateAtaIdempotent(payerPk, userUnwrappedAta, payerPk, unwrappedMintPk, TOKEN_2022_PROGRAM_PK),
        )
        const steps: ComposeStepInput[] = [
          {
            instruction: ixDepositSol({
              stakePool: new PublicKey(ADDR.STAKE_POOL),
              reserveStake: toroSpInfo.reserveStake,
              funder: payerPk,
              destinationTokenAccount: userUnwrappedAta,
              managerFeeAccount: toroSpInfo.managerFeeAccount,
              referrerTokenAccount: userUnwrappedAta,
              poolMint: unwrappedMintPk,
              lamports: topupLamports,
            }),
            fee: { watch: userUnwrappedAta, mint: unwrappedMintPk, tokenProgram: TOKEN_2022_PROGRAM_PK },
          },
          {
            instruction: ixWrapTokens({
              user: payerPk,
              vault,
              userUnwrappedAta,
              userWrappedAta,
              amount: 0n, // Dynamically patched by ETZVHjJs from exact post-fee SP12tWFx minted toroSOL delta!
              minWrappedOut: 1n,
              includeActorRef: vault.slotRefEnabled,
            }),
            patches: [{ dataOffset: 1, watch: userUnwrappedAta, fromStep: 0, mode: 0 }],
          },
        ]
        if (heldRawAtoms > 0n) {
          steps.push({
            instruction: ixWrapTokens({
              user: payerPk,
              vault,
              userUnwrappedAta,
              userWrappedAta,
              amount: heldRawAtoms,
              minWrappedOut: 1n,
              includeActorRef: vault.slotRefEnabled,
            }),
          })
        }
        const composeIx = composeInstructions({
          payer: payerPk,
          steps,
          checks: [{ watch: userWrappedAta, kind: 'min', bound: minOutAtoms > 1n ? minOutAtoms : 1n }],
        })
        const compiled = compileComposedAtomicTx({
          payer: payerPk,
          recentBlockhash: bhRes.value.blockhash,
          before: beforeIxs,
          compose: composeIx,
          computeUnitLimit: 600_000,
          microLamports: 2_500,
        })
        if (compiled) {
          composedVia = LP_ZAP_COMPOSER_PROGRAM_ID
          txVersion = compiled.version
          walletTransactions.push({
            step: 1,
            totalSteps: 1,
            label: `Atomic ${fundingPlan.solNeededUi.toFixed(4)} SOL -> toroSOL -> Wrap (ETZVHjJs)`,
            unsignedTxBase64: bytesToBase64(compiled.serialized),
            bytes: compiled.bytes,
          })
        }
      } catch {}
    }

    // Path B: Atomic 1-tx ETZVHjJs Output-As-Input for `SOL in -> Jupiter swap -> 62sN5ruW Wrap`!
    if (
      walletTransactions.length === 0 &&
      jupTopupQuote?.ok &&
      fundingPlan?.swapVia === 'jupiter' &&
      fundingPlan.solNeededUi > 0
    ) {
      const jupIxs = await fetchJupiterSwapInstructions({
        quote: jupTopupQuote.quote,
        userPublicKey: payerStr,
        baseUrl: jupTopupQuote.baseUrl,
        wrapAndUnwrapSol: true,
        useSharedAccounts: true,
      })
      if (jupIxs.ok) {
        try {
          const lookupTables = await loadAddressLookupTables(env, jupIxs.addressLookupTableAddresses)
          const beforeIxs: TransactionInstruction[] = [...jupIxs.setupInstructions]
          if (vault.slotRefEnabled && !actorRefExists) {
            beforeIxs.push(ixInitWrapActorRef(payerPk, new PublicKey(vault.pda), payerPk, V2_PROGRAM_PK))
          }
          beforeIxs.push(
            ixCreateAtaIdempotent(payerPk, userUnwrappedAta, payerPk, unwrappedMintPk, unwrappedTpPk),
            ixCreateAtaIdempotent(payerPk, userWrappedAta, payerPk, wrappedMintPk, TOKEN_2022_PROGRAM_PK),
          )
          const steps: ComposeStepInput[] = [
            {
              instruction: jupIxs.swapInstruction,
              fee: { watch: userUnwrappedAta, mint: unwrappedMintPk, tokenProgram: unwrappedTpPk },
            },
            {
              instruction: ixWrapTokens({
                user: payerPk,
                vault,
                userUnwrappedAta,
                userWrappedAta,
                amount: 0n,
                minWrappedOut: 1n,
                includeActorRef: vault.slotRefEnabled,
              }),
              patches: [{ dataOffset: 1, watch: userUnwrappedAta, fromStep: 0, mode: 0 }],
            },
          ]
          if (heldRawAtoms > 0n) {
            steps.push({
              instruction: ixWrapTokens({
                user: payerPk,
                vault,
                userUnwrappedAta,
                userWrappedAta,
                amount: heldRawAtoms,
                minWrappedOut: 1n,
                includeActorRef: vault.slotRefEnabled,
              }),
            })
          }
          const composeIx = composeInstructions({
            payer: payerPk,
            steps,
            checks: [{ watch: userWrappedAta, kind: 'min', bound: 1n }],
          })
          const compiled = compileComposedAtomicTx({
            payer: payerPk,
            recentBlockhash: bhRes.value.blockhash,
            before: beforeIxs,
            compose: composeIx,
            after: jupIxs.cleanupInstruction ? [jupIxs.cleanupInstruction] : [],
            lookupTables,
            computeUnitLimit: 700_000,
            microLamports: 2_500,
          })
          if (compiled) {
            composedVia = LP_ZAP_COMPOSER_PROGRAM_ID
            txVersion = compiled.version
            walletTransactions.push({
              step: 1,
              totalSteps: 1,
              label: `Atomic ${fundingPlan.solNeededUi.toFixed(4)} SOL -> ${rawSym} -> Wrap (ETZVHjJs)`,
              unsignedTxBase64: bytesToBase64(compiled.serialized),
              bytes: compiled.bytes,
            })
          }
        } catch {}
      }
    }

    // Direct 1-tx path (wSOL or direct held balance, or clean fallback if ALT compression unavailable)
    if (walletTransactions.length === 0) {
      if (vault.slotRefEnabled && !actorRefExists) {
        tx.add(ixInitWrapActorRef(payerPk, new PublicKey(vault.pda), payerPk, V2_PROGRAM_PK))
      }
      tx.add(ixCreateAtaIdempotent(payerPk, userWrappedAta, payerPk, wrappedMintPk, TOKEN_2022_PROGRAM_PK))
      if (isWsol) {
        tx.add(ixCreateAtaIdempotent(payerPk, userUnwrappedAta, payerPk, WSOL_MINT_PK, TOKEN_PROGRAM_PK))
        tx.add(SystemProgram.transfer({ fromPubkey: payerPk, toPubkey: userUnwrappedAta, lamports: rawAtoms }))
        tx.add(ixSyncNative(userUnwrappedAta))
      } else if (isToroUnderlying && fundingPlan && fundingPlan.solNeededUi > 0.0001 && toroSpInfo) {
        const topupLamports = BigInt(Math.max(1_000_000, Math.ceil(fundingPlan.solNeededUi * 1e9)))
        tx.add(ixCreateAtaIdempotent(payerPk, userUnwrappedAta, payerPk, unwrappedMintPk, TOKEN_2022_PROGRAM_PK))
        tx.add(
          ixDepositSol({
            stakePool: new PublicKey(ADDR.STAKE_POOL),
            reserveStake: toroSpInfo.reserveStake,
            funder: payerPk,
            destinationTokenAccount: userUnwrappedAta,
            managerFeeAccount: toroSpInfo.managerFeeAccount,
            referrerTokenAccount: userUnwrappedAta,
            poolMint: unwrappedMintPk,
            lamports: topupLamports,
          }),
        )
      }
      tx.add(
        ixWrapTokens({
          user: payerPk,
          vault,
          userUnwrappedAta,
          userWrappedAta,
          amount: rawAtoms,
          minWrappedOut: minOutAtoms > 0n ? minOutAtoms : 1n,
          includeActorRef: vault.slotRefEnabled,
        }),
      )
      const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
      const wrapB64 = bytesToBase64(serialized)

      if (jupTopupQuote?.ok && fundingPlan?.swapVia === 'jupiter' && fundingPlan.solNeededUi > 0) {
        const jupSwap = await fetchJupiterSwapTransaction({
          quote: jupTopupQuote.quote,
          userPublicKey: payerStr,
          baseUrl: jupTopupQuote.baseUrl,
        })
        if (jupSwap.ok) {
          walletTransactions.push(
            {
              step: 1,
              totalSteps: 2,
              label: `Swap ~${fundingPlan.solNeededUi.toFixed(4)} SOL -> ${rawSym}`,
              unsignedTxBase64: jupSwap.swapTransaction,
              bytes: base64ToBytes(jupSwap.swapTransaction).length,
            },
            {
              step: 2,
              totalSteps: 2,
              label: `Wrap ${rawSym} into vault`,
              unsignedTxBase64: wrapB64,
              bytes: serialized.length,
            },
          )
        }
      }
      if (walletTransactions.length === 0) {
        walletTransactions.push({
          step: 1,
          totalSteps: 1,
          label: `Wrap ${rawSym}`,
          unsignedTxBase64: wrapB64,
          bytes: serialized.length,
        })
      }
    }
  } else if (action === 'uncook') {
    const wrappedAtoms = BigInt(Math.max(1, Math.round(amount * scale)))
    const expectedOutAtoms = BigInt(Math.max(1, Math.floor(Number(quote.netRawOut ?? quote.netOut ?? 0) * scale)))
    // Account for underlying Token-2022 transfer fee (e.g. toroSOL 5% transfer fee into vault escrow)
    const underlyingT22FactorBps = isToroUnderlying ? 9300n : 10_000n
    const minOutAtoms = (expectedOutAtoms * underlyingT22FactorBps * BigInt(10_000 - slippageBps)) / 100_000_000n

    // Path A: Atomic 1-tx ETZVHjJs Output-As-Input for `62sN5ruW Unwrap -> SP12tWFx WithdrawSol -> native SOL`!
    if (outputMode === 'sol' && isToroUnderlying && toroSpInfo) {
      try {
        const beforeIxs: TransactionInstruction[] = []
        if (vault.slotRefEnabled && !actorRefExists) {
          beforeIxs.push(ixInitWrapActorRef(payerPk, new PublicKey(vault.pda), payerPk, V2_PROGRAM_PK))
        }
        beforeIxs.push(ixCreateAtaIdempotent(payerPk, userUnwrappedAta, payerPk, unwrappedMintPk, TOKEN_2022_PROGRAM_PK))
        // Account for toroSOL 5% T22 transfer fee on unwrap transfer from escrow -> user + 1bp ETZVHjJs fee
        const minUnwrapAtoms = (expectedOutAtoms * 9300n * BigInt(10_000 - slippageBps)) / 100_000_000n
        const composeIx = composeInstructions({
          payer: payerPk,
          steps: [
            {
              instruction: ixUnwrapTokens({
                user: payerPk,
                vault,
                userWrappedAta,
                userUnwrappedAta,
                amount: wrappedAtoms,
                minUnwrappedOut: minUnwrapAtoms > 1n ? minUnwrapAtoms : 1n,
                includeActorRef: vault.slotRefEnabled,
              }),
              fee: { watch: userUnwrappedAta, mint: unwrappedMintPk, tokenProgram: TOKEN_2022_PROGRAM_PK },
            },
            {
              instruction: ixWithdrawSol({
                stakePool: new PublicKey(ADDR.STAKE_POOL),
                reserveStake: toroSpInfo.reserveStake,
                burner: payerPk,
                burnerTokenAccount: userUnwrappedAta,
                recipientSol: payerPk,
                managerFeeAccount: toroSpInfo.managerFeeAccount,
                poolMint: unwrappedMintPk,
                poolTokens: 0n, // Dynamically patched by ETZVHjJs from exact unwrapped toroSOL delta!
              }),
              patches: [{ dataOffset: 1, watch: userUnwrappedAta, fromStep: 0, mode: 0 }],
            },
          ],
          checks: [{ watch: payerPk, kind: 'min', bound: 1n }],
        })
        const compiled = compileComposedAtomicTx({
          payer: payerPk,
          recentBlockhash: bhRes.value.blockhash,
          before: beforeIxs,
          compose: composeIx,
          computeUnitLimit: 600_000,
          microLamports: 2_500,
        })
        if (compiled) {
          composedVia = LP_ZAP_COMPOSER_PROGRAM_ID
          txVersion = compiled.version
          walletTransactions.push({
            step: 1,
            totalSteps: 1,
            label: `Atomic Unwrap -> toroSOL -> ~${Number(quote.estSolOut ?? 0).toFixed(4)} SOL (ETZVHjJs)`,
            unsignedTxBase64: bytesToBase64(compiled.serialized),
            bytes: compiled.bytes,
          })
        }
      } catch {}
    }

    // Path B: Atomic 1-tx ETZVHjJs Output-As-Input for `62sN5ruW Unwrap -> Jupiter swap -> SOL out`!
    if (walletTransactions.length === 0 && outputMode === 'sol' && jupExitQuote?.ok) {
      const jupIxs = await fetchJupiterSwapInstructions({
        quote: jupExitQuote.quote,
        userPublicKey: payerStr,
        baseUrl: jupExitQuote.baseUrl,
        wrapAndUnwrapSol: true,
        useSharedAccounts: true,
      })
      if (jupIxs.ok) {
        const netRawAtoms = BigInt(Math.max(1, Math.floor(Number(quote.netRawOut ?? 0) * scale)))
        const verifiedOffset = findVerifiedJupiterInAmountOffset(
          jupIxs.swapInstruction.programId.toBase58(),
          jupIxs.swapInstruction.data,
          netRawAtoms,
        )
        if (verifiedOffset) {
          try {
            const lookupTables = await loadAddressLookupTables(env, jupIxs.addressLookupTableAddresses)
            const minSolOut = (BigInt(jupExitQuote.quote.outAmount) * BigInt(10_000 - slippageBps)) / 10_000n
            const relaxedSwap = relaxJupiterQuotedOutForCompose(jupIxs.swapInstruction, verifiedOffset.quotedOutOffset, 1n)
            const beforeIxs: TransactionInstruction[] = [...jupIxs.setupInstructions]
            if (vault.slotRefEnabled && !actorRefExists) {
              beforeIxs.push(ixInitWrapActorRef(payerPk, new PublicKey(vault.pda), payerPk, V2_PROGRAM_PK))
            }
            beforeIxs.push(
              ixCreateAtaIdempotent(payerPk, userUnwrappedAta, payerPk, unwrappedMintPk, unwrappedTpPk),
              ixCreateAtaIdempotent(payerPk, userWsolAta, payerPk, WSOL_MINT_PK, TOKEN_PROGRAM_PK),
            )
            const composeIx = composeInstructions({
              payer: payerPk,
              steps: [
                {
                  instruction: ixUnwrapTokens({
                    user: payerPk,
                    vault,
                    userWrappedAta,
                    userUnwrappedAta,
                    amount: wrappedAtoms,
                    minUnwrappedOut: minOutAtoms > 0n ? minOutAtoms : 1n,
                    includeActorRef: vault.slotRefEnabled,
                  }),
                  fee: { watch: userUnwrappedAta, mint: unwrappedMintPk, tokenProgram: unwrappedTpPk },
                },
                {
                  instruction: relaxedSwap,
                  patches: [
                    {
                      dataOffset: verifiedOffset.inAmountOffset,
                      watch: userUnwrappedAta,
                      fromStep: 0,
                      mode: 0,
                    },
                  ],
                },
              ],
              checks: [{ watch: userWsolAta, kind: 'min', bound: minSolOut > 1n ? minSolOut : 1n }],
            })
            const compiled = compileComposedAtomicTx({
              payer: payerPk,
              recentBlockhash: bhRes.value.blockhash,
              before: beforeIxs,
              compose: composeIx,
              after: jupIxs.cleanupInstruction
                ? [jupIxs.cleanupInstruction]
                : [ixCloseTokenAccount(userWsolAta, payerPk, payerPk)],
              lookupTables,
              computeUnitLimit: 700_000,
              microLamports: 2_500,
            })
            if (compiled) {
              composedVia = LP_ZAP_COMPOSER_PROGRAM_ID
              txVersion = compiled.version
              walletTransactions.push({
                step: 1,
                totalSteps: 1,
                label: `Atomic Unwrap -> ${rawSym} -> ~${Number(quote.estSolOut ?? 0).toFixed(4)} SOL (ETZVHjJs)`,
                unsignedTxBase64: bytesToBase64(compiled.serialized),
                bytes: compiled.bytes,
              })
            }
          } catch {}
        }
      }
    }

    if (walletTransactions.length === 0) {
      if (vault.slotRefEnabled && !actorRefExists) {
        tx.add(ixInitWrapActorRef(payerPk, new PublicKey(vault.pda), payerPk, V2_PROGRAM_PK))
      }
      tx.add(ixCreateAtaIdempotent(payerPk, userUnwrappedAta, payerPk, unwrappedMintPk, unwrappedTpPk))
      tx.add(
        ixUnwrapTokens({
          user: payerPk,
          vault,
          userWrappedAta,
          userUnwrappedAta,
          amount: wrappedAtoms,
          minUnwrappedOut: minOutAtoms > 0n ? minOutAtoms : 1n,
          includeActorRef: vault.slotRefEnabled,
        }),
      )
      if (isWsol && outputMode === 'sol') {
        tx.add(ixCloseTokenAccount(userUnwrappedAta, payerPk, payerPk))
      }
      const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
      const unwrapB64 = bytesToBase64(serialized)
      walletTransactions.push({
        step: 1,
        totalSteps: 1,
        label: `Unwrap -> ${isWsol && outputMode === 'sol' ? 'SOL' : rawSym}`,
        unsignedTxBase64: unwrapB64,
        bytes: serialized.length,
      })
      if (outputMode === 'sol' && jupExitQuote?.ok) {
        const jupExit = await fetchJupiterSwapTransaction({
          quote: jupExitQuote.quote,
          userPublicKey: payerStr,
          baseUrl: jupExitQuote.baseUrl,
        })
        if (jupExit.ok) {
          walletTransactions[0]!.totalSteps = 2
          walletTransactions[0]!.label = `Unwrap -> ${rawSym}`
          walletTransactions.push({
            step: 2,
            totalSteps: 2,
            label: `Swap ${rawSym} -> ~${Number(quote.estSolOut ?? 0).toFixed(4)} SOL`,
            unsignedTxBase64: jupExit.swapTransaction,
            bytes: base64ToBytes(jupExit.swapTransaction).length,
          })
        }
      }
    }
  } else {
    // action === 'crank' (disc 13): harvest withheld fees + burn + keeper tip!
    const crankerAtaPk = crankerAtaExists ? userWrappedAta : new PublicKey(vault.feeVault)
    tx.add(
      ixWrapCrankHarvestAndBurn({
        cranker: payerPk,
        vault,
        crankerWrappedAta: crankerAtaPk,
        harvestSources: [],
      }),
    )
    const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
    walletTransactions.push({
      step: 1,
      totalSteps: 1,
      label: 'Crank burn fees',
      unsignedTxBase64: bytesToBase64(serialized),
      bytes: serialized.length,
    })
  }

  const unsignedTxBase64 = walletTransactions[0]!.unsignedTxBase64

  let simulation: { ok: boolean; err: unknown; unitsConsumed: number; logs: string[] } | null = null
  try {
    const simRes = await rpcCall<{
      value?: { err?: unknown; unitsConsumed?: number; logs?: string[] }
    }>(env, 'simulateTransaction', [
      unsignedTxBase64,
      { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' },
    ])
    const val = simRes?.value
    simulation = {
      ok: val?.err === null || val?.err === undefined,
      err: val?.err ?? null,
      unitsConsumed: Number(val?.unitsConsumed ?? 0),
      logs: Array.isArray(val?.logs) ? val.logs.slice(-6) : [],
    }
  } catch (e) {
    simulation = { ok: false, err: e instanceof Error ? e.message : 'Simulation failed', unitsConsumed: 0, logs: [] }
  }

  return {
    ok: true,
    playableNow: true,
    programId: ADDR.TORO_PROTOCOL_V2_PROGRAM,
    composedVia,
    txVersion,
    approvalsRequired: 1,
    action,
    mint: vault.wrappedMint,
    wrapVault: vault.pda,
    unsignedTxBase64,
    walletTransactions,
    txBytes: walletTransactions[0]!.bytes,
    lastValidBlockHeight: typeof bhRes?.value?.lastValidBlockHeight === 'number' ? bhRes.value.lastValidBlockHeight : null,
    quote,
    fundingPlan,
    simulation,
    nonCustodialNote: 'Unsigned Solana transaction only. Sign and broadcast from your own wallet.',
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json().catch(() => ({}))) as PrepareWrapTradeRequest
    const result = await handlePrepareWrapTrade(env, body)
    return jsonResponse(result, result.ok ? 200 : 400, { 'Cache-Control': 'no-store' })
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to prepare wrap trade' },
      400,
      { 'Cache-Control': 'no-store' },
    )
  }
}

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  })
