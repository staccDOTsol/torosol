// POST /api/prepare-crank
// Live Permissionless Crank Transaction Builder for `62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm`!
// Replaces ALL UI crank stubs (P0-2 & P0-3) with real, live-mainnet-simulated 1-tx cranks:
//   - `harvest_lst`            -> disc 2  (`crank_harvest_and_burn`: T22 withheld -> 10% sink + 1.5% tip + 60/40)
//   - `harvest_wrap`           -> disc 13 (`wrap_crank_harvest_and_burn`: T22 withheld -> burn + 40% ManagedPair)
//   - `crank_60_40`            -> disc 21 (`crank_60_40`: collect LP fees + 60% Burn Floor / 40% Auto-LP)
//   - `crank_adaptive_fee`     -> disc 24 (`crank_adaptive_fee`: permissionless TWAP/Hybrid FeeLever crank)
//   - `handle_graph`           -> disc 30 (`handle_graph`: 50/50 Width/Depth surplus deployer + bounty)
//   - `flush_router_fee_vault` -> disc 47 (`flush_router_fee_vault_to_sink`: router SOL dust -> burnt-toroSOL!)
//   - `auto`                   -> dynamically inspects on-chain state & picks the best live-passing crank!
// 100% Dynamic On-Chain Discovery - ZERO static launch/wrap/pair tables, ZERO KV writes!

import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  deriveAta,
  deriveTransientStakeAccount,
  deriveValidatorStakeAccount,
  ixCreateAtaIdempotent,
  ixUpdateStakePoolBalance,
  jsonResponse,
  parseStakePool,
  parseValidatorList,
  readU16LE,
  readU32LE,
  readU64LE,
  rpcCall,
  writeU32LE,
  writeU64LE,
  type WorkerEnv,
} from './_shared'
import {
  ComputeBudgetProgram,
  PublicKey,
  sha256Sync,
  StakeProgram,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from './_sol'
import {
  deriveTickArrayPda,
  getStartTickIndex,
  MEMO_PROGRAM_PK,
  ORCA_PROGRAM_PK,
  parseWhirlpoolEdge,
  TOKEN_2022_PROGRAM_PK,
  TOKEN_PROGRAM_PK,
} from './_orca'
import { ixCleanupRemovedValidatorEntries, ixUpdateValidatorListBalanceOpt } from './_sanctumReserve'

export type CrankActionKind =
  | 'auto'
  | 'harvest_lst'
  | 'harvest_wrap'
  | 'crank_60_40'
  | 'crank_adaptive_fee'
  | 'handle_graph'
  | 'flush_router_fee_vault'

export interface PrepareCrankRequest {
  payer?: string
  caller?: string
  wallet?: string
  mint?: string
  action?: CrankActionKind
}

const TORO_PROGRAM_PK = new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM)
const TORO_MINT_PK = new PublicKey(ADDR.TORO_MINT)
const TORO_STAKE_POOL_PK = new PublicKey(ADDR.STAKE_POOL)
const TORO_STAKE_POOL_PROGRAM_PK = new PublicKey(ADDR.STAKE_POOL_PROGRAM)
const ZERO_PK = new PublicKey('11111111111111111111111111111111')

const utf8 = (s: string) => new TextEncoder().encode(s)
const PROTOCOL_CONFIG_PK = PublicKey.findProgramAddressSync([utf8('protocol-config')], TORO_PROGRAM_PK)[0]

// Exact ProtocolConfig byte offsets (programs/toro-protocol/src/state.rs):
// 8B disc + torosol_mint/stake_pool/stake_pool_program/authority (4x32B) + 6x u64 = 184.
export const PROTOCOL_CONFIG_FEE_BPS_OFFSET = 184
export const PROTOCOL_CONFIG_CRANK_TIP_BPS_OFFSET = 186

/** Reads a u16 bps field from raw ProtocolConfig bytes; falls back on short/absent data or values > 10,000 bps. */
export function readProtocolConfigBps(buf: Uint8Array | null | undefined, offset: number, fallback: number): number {
  if (!buf || buf.length < offset + 2) return fallback
  const v = readU16LE(buf, offset)
  return v <= 10_000 ? v : fallback
}
const ROUTER_CONFIG_PK = PublicKey.findProgramAddressSync([utf8('router-config')], TORO_PROGRAM_PK)[0]
const ROUTER_FEE_VAULT_PK = PublicKey.findProgramAddressSync([utf8('router-fee-vault')], TORO_PROGRAM_PK)[0]
const TOROSOL_SINK_PK = PublicKey.findProgramAddressSync([utf8('torosol-sink')], TORO_PROGRAM_PK)[0]
const TOROSOL_SINK_ATA_PK = deriveAta(TOROSOL_SINK_PK, TORO_MINT_PK, TOKEN_2022_PROGRAM_PK)
const EVENT_AUTH_PK = PublicKey.findProgramAddressSync([utf8('__event_authority')], TORO_PROGRAM_PK)[0]

const DISC_LAUNCHED_LST = sha256Sync(utf8('account:LaunchedLst')).slice(0, 8)
const DISC_WRAP_VAULT = sha256Sync(utf8('account:WrapVault')).slice(0, 8)
const DISC_MANAGED_PAIR = sha256Sync(utf8('account:ManagedPair')).slice(0, 8)

function hasDisc(buf: Uint8Array | null, expected: Uint8Array): boolean {
  if (!buf || buf.length < 8) return false
  for (let i = 0; i < 8; i++) if (buf[i] !== expected[i]) return false
  return true
}

function readI32LE(buf: Uint8Array, off: number): number {
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getInt32(off, true)
}

function writeI64LE(v: bigint): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigInt64(0, v, true)
  return b
}

function parseT22WithheldAmount(buf: Uint8Array): bigint {
  // Token-2022 Token Account: 165B base + 1B AccountType(2) + TLV extensions (TransferFeeAmount = type 2, len 8 -> u64 withheld)
  if (buf.length <= 166 || buf[165] !== 2) return 0n
  let off = 166
  while (off + 4 <= buf.length) {
    const t = readU16LE(buf, off)
    const l = readU16LE(buf, off + 2)
    if (t === 0) break
    if (t === 2 && l >= 8 && off + 4 + 8 <= buf.length) {
      return readU64LE(buf, off + 4)
    }
    off += 4 + l
  }
  return 0n
}

function parseMintWithheldAmount(buf: Uint8Array): bigint {
  // Token-2022 Mint: 165B base + 1B AccountType(1) + TLV extensions
  // TransferFeeConfig (type 1, len 108): config_auth(32) + withdraw_auth(32) + withheld_amount(8) @ +64..72!
  if (buf.length <= 166 || buf[165] !== 1) return 0n
  let off = 166
  while (off + 4 <= buf.length) {
    const t = readU16LE(buf, off)
    const l = readU16LE(buf, off + 2)
    if (t === 0) break
    if (t === 1 && l >= 72 && off + 4 + 72 <= buf.length) {
      return readU64LE(buf, off + 4 + 64)
    }
    off += 4 + l
  }
  return 0n
}

async function discoverWithheldTokenAccounts(
  env: WorkerEnv,
  mintStr: string,
  maxSources = 5,
): Promise<Array<{ pubkey: PublicKey; withheld: bigint }>> {
  const accs = await rpcCall<Array<{ pubkey: string; account?: { data?: [string, string] } }>>(
    env,
    'getProgramAccounts',
    [
      ADDR.TOKEN_2022_PROGRAM,
      {
        encoding: 'base64',
        commitment: 'confirmed',
        filters: [{ memcmp: { offset: 0, bytes: mintStr } }],
      },
    ],
  ).catch(() => [])

  const found: Array<{ pubkey: PublicKey; withheld: bigint }> = []
  for (const item of accs ?? []) {
    const b64 = item?.account?.data?.[0]
    if (!b64) continue
    const buf = base64ToBytes(b64)
    const withheld = parseT22WithheldAmount(buf)
    if (withheld > 0n) {
      found.push({ pubkey: new PublicKey(item.pubkey), withheld })
    }
  }
  found.sort((a, b) => (b.withheld > a.withheld ? 1 : b.withheld < a.withheld ? -1 : 0))
  return found.slice(0, maxSources)
}

function buildGenericStakePoolEpochSyncIxs(args: {
  stakePoolProgram: PublicKey
  stakePool: PublicKey
  withdrawAuthority: PublicKey
  validatorList: PublicKey
  reserveStake: PublicKey
  managerFeeAccount: PublicKey
  poolMint: PublicKey
  tokenProgram: PublicKey
  validatorListBytes: Uint8Array | null
}): TransactionInstruction[] {
  if (!args.validatorListBytes) return []
  const validators = parseValidatorList(args.validatorListBytes)
  if (validators.length > 6) return []
  const extraKeys = validators.flatMap((v) => {
    const vsaSeeds: Uint8Array[] = [v.voteAccount.toBytes(), args.stakePool.toBytes()]
    if (v.validatorSeedSuffix > 0) vsaSeeds.push(writeU32LE(v.validatorSeedSuffix))
    const [vsa] = PublicKey.findProgramAddressSync(vsaSeeds, args.stakePoolProgram)
    const [tsa] = PublicKey.findProgramAddressSync(
      [utf8('transient'), v.voteAccount.toBytes(), args.stakePool.toBytes(), writeU64LE(v.transientSeedSuffix)],
      args.stakePoolProgram,
    )
    return [
      { pubkey: vsa, isSigner: false, isWritable: true },
      { pubkey: tsa, isSigner: false, isWritable: true },
    ]
  })
  const updData = new Uint8Array(6)
  updData[0] = 6
  updData.set(writeU32LE(0), 1)
  updData[5] = 0
  return [
    new TransactionInstruction({
      programId: args.stakePoolProgram,
      keys: [
        { pubkey: args.stakePool, isSigner: false, isWritable: false },
        { pubkey: args.withdrawAuthority, isSigner: false, isWritable: false },
        { pubkey: args.validatorList, isSigner: false, isWritable: true },
        { pubkey: args.reserveStake, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
        ...extraKeys,
      ],
      data: updData,
    }),
    new TransactionInstruction({
      programId: args.stakePoolProgram,
      keys: [
        { pubkey: args.stakePool, isSigner: false, isWritable: true },
        { pubkey: args.withdrawAuthority, isSigner: false, isWritable: false },
        { pubkey: args.validatorList, isSigner: false, isWritable: true },
        { pubkey: args.reserveStake, isSigner: false, isWritable: false },
        { pubkey: args.managerFeeAccount, isSigner: false, isWritable: true },
        { pubkey: args.poolMint, isSigner: false, isWritable: true },
        { pubkey: args.tokenProgram, isSigner: false, isWritable: false },
      ],
      data: Uint8Array.of(7),
    }),
    new TransactionInstruction({
      programId: args.stakePoolProgram,
      keys: [
        { pubkey: args.stakePool, isSigner: false, isWritable: false },
        { pubkey: args.validatorList, isSigner: false, isWritable: true },
      ],
      data: Uint8Array.of(8),
    }),
  ]
}

interface BuiltCrankCandidate {
  action: Exclude<CrankActionKind, 'auto'>
  disc: number
  label: string
  mint: string
  withheldAccountsFound: number
  totalWithheldAtoms: bigint
  estimatedBountyBps: number
  waterfall: {
    protocolSinkBps: number
    crankTipBps: number
    creatorHarvestBps: number
    burnShareBps: number
    addLiqShareBps: number
  }
  ixs: TransactionInstruction[]
}

export async function handlePrepareCrank(env: WorkerEnv, body: PrepareCrankRequest) {
  const payerStr = String(body.payer || body.caller || body.wallet || '').trim()
  if (!payerStr) throw new Error('Connect a Solana wallet to run a permissionless crank')
  const caller = new PublicKey(payerStr)
  const reqAction: CrankActionKind = body.action || 'auto'
  const rawMint = String(body.mint || '').trim()

  const [bhRes, epochRes, baseAccs] = await Promise.all([
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]).catch(() => ({ epoch: 1102 })),
    rpcCall<{ value: Array<{ data?: [string, string]; lamports?: number; owner?: string } | null> }>(
      env,
      'getMultipleAccounts',
      [
        [
          PROTOCOL_CONFIG_PK.toBase58(),
          ADDR.STAKE_POOL,
          ADDR.VALIDATOR_LIST,
          ROUTER_CONFIG_PK.toBase58(),
          ROUTER_FEE_VAULT_PK.toBase58(),
        ],
        { encoding: 'base64', commitment: 'confirmed' },
      ],
    ),
  ])

  const recentBlockhash = bhRes?.value?.blockhash || '11111111111111111111111111111111'
  const curEpoch = Number(epochRes?.epoch ?? 1102)
  const cfgBuf = baseAccs?.value?.[0]?.data?.[0] ? base64ToBytes(baseAccs.value[0].data[0]) : null
  const toroSpBuf = baseAccs?.value?.[1]?.data?.[0] ? base64ToBytes(baseAccs.value[1].data[0]) : null
  const toroVlBuf = baseAccs?.value?.[2]?.data?.[0] ? base64ToBytes(baseAccs.value[2].data[0]) : null
  const routerFeeVaultLamports = BigInt(baseAccs?.value?.[4]?.lamports ?? 0)

  if (!toroSpBuf) throw new Error('toroSOL StakePool account unreadable')
  const toroSp = parseStakePool(toroSpBuf)
  const [toroWa] = PublicKey.findProgramAddressSync(
    [TORO_STAKE_POOL_PK.toBytes(), utf8('withdraw')],
    TORO_STAKE_POOL_PROGRAM_PK,
  )
  // ProtocolConfig layout (state.rs): 8B Anchor disc + 4x32B pubkeys (136) + 6x u64 (184)
  // -> protocol_fee_bps @184, crank_tip_bps @186 (matches _protocolDiscovery.ts).
  const protocolFeeBps = readProtocolConfigBps(cfgBuf, PROTOCOL_CONFIG_FEE_BPS_OFFSET, 1000)
  const protocolCrankTipBps = readProtocolConfigBps(cfgBuf, PROTOCOL_CONFIG_CRANK_TIP_BPS_OFFSET, 150)

  const buildToroSyncIfStale = (): TransactionInstruction[] => {
    if (toroSp.lastUpdateEpoch >= curEpoch || !toroVlBuf) return []
    const validators = parseValidatorList(toroVlBuf)
    const pairs = validators.map((v) => ({
      validatorStake: deriveValidatorStakeAccount(v.voteAccount, TORO_STAKE_POOL_PK, v.validatorSeedSuffix),
      transientStake: deriveTransientStakeAccount(v.voteAccount, TORO_STAKE_POOL_PK, v.transientSeedSuffix),
    }))
    return [
      ixUpdateValidatorListBalanceOpt({
        stakePool: TORO_STAKE_POOL_PK,
        validatorList: toroSp.validatorList,
        reserveStake: toroSp.reserveStake,
        noMerge: false,
        validatorPairs: pairs,
      }),
      ixUpdateStakePoolBalance({
        stakePool: TORO_STAKE_POOL_PK,
        validatorList: toroSp.validatorList,
        reserveStake: toroSp.reserveStake,
        managerFeeAccount: toroSp.managerFeeAccount,
        poolMint: TORO_MINT_PK,
      }),
      ixCleanupRemovedValidatorEntries({
        stakePool: TORO_STAKE_POOL_PK,
        validatorList: toroSp.validatorList,
      }),
    ]
  }

  const candidates: BuiltCrankCandidate[] = []

  // Helper: build disc 47 `flush_router_fee_vault_to_sink` candidate
  const maybeAddRouterFlushCandidate = () => {
    const distributable = routerFeeVaultLamports > 650_240n ? routerFeeVaultLamports - 650_240n : 0n
    if (reqAction === 'flush_router_fee_vault' || distributable >= 10_000n) {
      const ixs: TransactionInstruction[] = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ...buildToroSyncIfStale(),
        new TransactionInstruction({
          programId: TORO_PROGRAM_PK,
          keys: [
            { pubkey: caller, isSigner: true, isWritable: true },
            { pubkey: ROUTER_CONFIG_PK, isSigner: false, isWritable: true },
            { pubkey: PROTOCOL_CONFIG_PK, isSigner: false, isWritable: true },
            { pubkey: ROUTER_FEE_VAULT_PK, isSigner: false, isWritable: true },
            { pubkey: TOROSOL_SINK_PK, isSigner: false, isWritable: false },
            { pubkey: TOROSOL_SINK_ATA_PK, isSigner: false, isWritable: true },
            { pubkey: TORO_STAKE_POOL_PROGRAM_PK, isSigner: false, isWritable: false },
            { pubkey: TORO_STAKE_POOL_PK, isSigner: false, isWritable: true },
            { pubkey: toroWa, isSigner: false, isWritable: false },
            { pubkey: toroSp.reserveStake, isSigner: false, isWritable: true },
            { pubkey: toroSp.managerFeeAccount, isSigner: false, isWritable: true },
            { pubkey: TORO_MINT_PK, isSigner: false, isWritable: true },
            { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            { pubkey: EVENT_AUTH_PK, isSigner: false, isWritable: false },
            { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
          ],
          data: concatBytes(Uint8Array.of(47), writeU64LE(1n)),
        }),
      ]
      candidates.push({
        action: 'flush_router_fee_vault',
        disc: 47,
        label: 'Flush Router Fee Vault -> burnt-toroSOL (disc 47)',
        mint: ADDR.TORO_MINT,
        withheldAccountsFound: 0,
        totalWithheldAtoms: distributable,
        estimatedBountyBps: protocolCrankTipBps,
        waterfall: {
          protocolSinkBps: 10_000 - protocolCrankTipBps,
          crankTipBps: protocolCrankTipBps,
          creatorHarvestBps: 0,
          burnShareBps: 10_000,
          addLiqShareBps: 0,
        },
        ixs,
      })
    }
  }

  // If targeting a specific mint (or toroSOL itself)
  if (rawMint && rawMint !== ADDR.TORO_MINT && reqAction !== 'flush_router_fee_vault') {
    const mintPk = new PublicKey(rawMint)
    const [launchedLstPda] = PublicKey.findProgramAddressSync([utf8('launched-lst'), mintPk.toBytes()], TORO_PROGRAM_PK)
    const [managedPairPda] = PublicKey.findProgramAddressSync([utf8('managed-pair'), mintPk.toBytes()], TORO_PROGRAM_PK)

    const [pdaBatch, wrapQuery, withheldSources] = await Promise.all([
      rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(env, 'getMultipleAccounts', [
        [mintPk.toBase58(), launchedLstPda.toBase58(), managedPairPda.toBase58()],
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
      rpcCall<Array<{ pubkey: string; account?: { data?: [string, string] } }>>(env, 'getProgramAccounts', [
        ADDR.TORO_PROTOCOL_PROGRAM,
        {
          encoding: 'base64',
          commitment: 'confirmed',
          filters: [{ memcmp: { offset: 72, bytes: rawMint } }],
        },
      ]).catch(() => []),
      discoverWithheldTokenAccounts(env, rawMint, 5),
    ])

    const mintBuf = pdaBatch?.value?.[0]?.data?.[0] ? base64ToBytes(pdaBatch.value[0].data[0]) : null
    const lstBuf = pdaBatch?.value?.[1]?.data?.[0] ? base64ToBytes(pdaBatch.value[1].data[0]) : null
    const mpBuf = pdaBatch?.value?.[2]?.data?.[0] ? base64ToBytes(pdaBatch.value[2].data[0]) : null
    let wrapPda: PublicKey | null = null
    let wrapBuf: Uint8Array | null = null
    for (const item of wrapQuery ?? []) {
      const b64 = item?.account?.data?.[0]
      if (!b64) continue
      const buf = base64ToBytes(b64)
      if (buf.length >= 1744 && hasDisc(buf, DISC_WRAP_VAULT)) {
        wrapPda = new PublicKey(item.pubkey)
        wrapBuf = buf
        break
      }
    }

    const hasLst = hasDisc(lstBuf, DISC_LAUNCHED_LST) && lstBuf!.length >= 432
    const hasWrap = Boolean(wrapPda && wrapBuf)
    const hasMp = hasDisc(mpBuf, DISC_MANAGED_PAIR) && mpBuf!.length >= 1984
    const mintWithheld = mintBuf ? parseMintWithheldAmount(mintBuf) : 0n
    const totalWithheld = withheldSources.reduce((acc, s) => acc + s.withheld, mintWithheld)

    // 1. LaunchedLst Harvest & Burn (disc 2)
    if (hasLst && (reqAction === 'auto' || reqAction === 'harvest_lst')) {
      const b = lstBuf!
      const spPk = new PublicKey(b.subarray(40, 72))
      const spProgPk = new PublicKey(b.subarray(72, 104))
      const waPk = new PublicKey(b.subarray(104, 136))
      const reservePk = new PublicKey(b.subarray(136, 168))
      const vListPk = new PublicKey(b.subarray(168, 200))
      const mgrFeePk = new PublicKey(b.subarray(200, 232))
      const mpStoredPk = new PublicKey(b.subarray(264, 296))
      const creatorPk = new PublicKey(b.subarray(296, 328))
      const creatorHarvestBps = readU16LE(b, 414)
      const burnShareBps = readU16LE(b, 416) || 6000
      const addLiqShareBps = readU16LE(b, 418) || 4000

      const lstFeeAta = deriveAta(launchedLstPda, mintPk, TOKEN_2022_PROGRAM_PK)
      const mpLstAta = deriveAta(mpStoredPk, mintPk, TOKEN_2022_PROGRAM_PK)
      const crankerLstAta = deriveAta(caller, mintPk, TOKEN_2022_PROGRAM_PK)
      const creatorLstAta =
        !creatorPk.equals(ZERO_PK) && creatorHarvestBps > 0
          ? deriveAta(creatorPk, mintPk, TOKEN_2022_PROGRAM_PK)
          : mgrFeePk

      const lstAux = await rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
        [spPk.toBase58(), vListPk.toBase58(), lstFeeAta.toBase58(), mpLstAta.toBase58(), crankerLstAta.toBase58(), creatorLstAta.toBase58()],
        { encoding: 'base64', commitment: 'confirmed' },
      ]).catch(() => ({ value: [] }))

      const lstSpData = lstAux?.value?.[0]?.data?.[0] ? base64ToBytes(lstAux.value[0].data[0]) : null
      const lstVlData = lstAux?.value?.[1]?.data?.[0] ? base64ToBytes(lstAux.value[1].data[0]) : null
      const lstFeeBal = lstAux?.value?.[2]?.data?.[0] ? readU64LE(base64ToBytes(lstAux.value[2].data[0]), 64) : 0n
      const lstSpParsed = lstSpData && lstSpData.length >= 282 ? parseStakePool(lstSpData) : null

      if (reqAction === 'harvest_lst' || totalWithheld > 0n || lstFeeBal > 0n) {
        const ixs: TransactionInstruction[] = [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ...buildToroSyncIfStale(),
        ]
        if (lstSpParsed && lstSpParsed.lastUpdateEpoch < curEpoch) {
          ixs.push(
            ...buildGenericStakePoolEpochSyncIxs({
              stakePoolProgram: spProgPk,
              stakePool: spPk,
              withdrawAuthority: waPk,
              validatorList: vListPk,
              reserveStake: reservePk,
              managerFeeAccount: mgrFeePk,
              poolMint: mintPk,
              tokenProgram: TOKEN_2022_PROGRAM_PK,
              validatorListBytes: lstVlData,
            }),
          )
        }
        if (!lstAux?.value?.[2]) ixs.push(ixCreateAtaIdempotent(caller, lstFeeAta, launchedLstPda, mintPk, TOKEN_2022_PROGRAM_PK))
        if (!lstAux?.value?.[3]) ixs.push(ixCreateAtaIdempotent(caller, mpLstAta, mpStoredPk, mintPk, TOKEN_2022_PROGRAM_PK))
        if (!lstAux?.value?.[4]) ixs.push(ixCreateAtaIdempotent(caller, crankerLstAta, caller, mintPk, TOKEN_2022_PROGRAM_PK))
        if (!lstAux?.value?.[5] && !creatorPk.equals(ZERO_PK) && creatorHarvestBps > 0) {
          ixs.push(ixCreateAtaIdempotent(caller, creatorLstAta, creatorPk, mintPk, TOKEN_2022_PROGRAM_PK))
        }

        const keys = [
          { pubkey: caller, isSigner: true, isWritable: false },
          { pubkey: PROTOCOL_CONFIG_PK, isSigner: false, isWritable: true },
          { pubkey: launchedLstPda, isSigner: false, isWritable: true },
          { pubkey: mintPk, isSigner: false, isWritable: true },
          { pubkey: lstFeeAta, isSigner: false, isWritable: true },
          { pubkey: mpLstAta, isSigner: false, isWritable: true },
          { pubkey: crankerLstAta, isSigner: false, isWritable: true },
          { pubkey: creatorLstAta, isSigner: false, isWritable: true },
          { pubkey: spProgPk, isSigner: false, isWritable: false },
          { pubkey: spPk, isSigner: false, isWritable: true },
          { pubkey: waPk, isSigner: false, isWritable: false },
          { pubkey: reservePk, isSigner: false, isWritable: true },
          { pubkey: vListPk, isSigner: false, isWritable: true },
          { pubkey: mgrFeePk, isSigner: false, isWritable: true },
          { pubkey: TOROSOL_SINK_PK, isSigner: false, isWritable: true },
          { pubkey: TOROSOL_SINK_ATA_PK, isSigner: false, isWritable: true },
          { pubkey: TORO_STAKE_POOL_PROGRAM_PK, isSigner: false, isWritable: false },
          { pubkey: TORO_STAKE_POOL_PK, isSigner: false, isWritable: true },
          { pubkey: toroWa, isSigner: false, isWritable: false },
          { pubkey: toroSp.reserveStake, isSigner: false, isWritable: true },
          { pubkey: toroSp.managerFeeAccount, isSigner: false, isWritable: true },
          { pubkey: TORO_MINT_PK, isSigner: false, isWritable: true },
          { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
          { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
          { pubkey: EVENT_AUTH_PK, isSigner: false, isWritable: false },
          { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
          ...withheldSources.map((s) => ({ pubkey: s.pubkey, isSigner: false, isWritable: true })),
        ]
        if (hasMp) {
          keys.push({ pubkey: managedPairPda, isSigner: false, isWritable: true })
        }
        ixs.push(
          new TransactionInstruction({
            programId: TORO_PROGRAM_PK,
            keys,
            data: concatBytes(Uint8Array.of(2), writeU64LE(0n)),
          }),
        )
        candidates.push({
          action: 'harvest_lst',
          disc: 2,
          label: 'Harvest & Burn T22 Fees -> 60/40 Floor + Tip (disc 2)',
          mint: rawMint,
          withheldAccountsFound: withheldSources.length,
          totalWithheldAtoms: totalWithheld + lstFeeBal,
          estimatedBountyBps: protocolCrankTipBps,
          waterfall: {
            protocolSinkBps: protocolFeeBps,
            crankTipBps: protocolCrankTipBps,
            creatorHarvestBps,
            burnShareBps,
            addLiqShareBps,
          },
          ixs,
        })
      }
    }

    // 2. WrapVault Harvest & Burn (disc 13)
    if (hasWrap && (reqAction === 'auto' || reqAction === 'harvest_wrap')) {
      const b = wrapBuf!
      const unwrappedMintPk = new PublicKey(b.subarray(8, 40))
      const unwrappedTpPk = new PublicKey(b.subarray(40, 72))
      const escrowPk = new PublicKey(b.subarray(104, 136))
      const feeVaultPk = new PublicKey(b.subarray(136, 168))
      const treasuryPk = new PublicKey(b.subarray(168, 200))
      const creatorFeeAccPk = new PublicKey(b.subarray(232, 264))
      const wProtoBps = readU16LE(b, 1720) || protocolFeeBps
      const wTipBps = readU16LE(b, 1722) || protocolCrankTipBps
      const wCreatorBps = readU16LE(b, 1724)
      const wBurnBps = readU16LE(b, 1726) || 6000
      const crankerWrappedAta = deriveAta(caller, mintPk, TOKEN_2022_PROGRAM_PK)

      const wAux = await rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
        [feeVaultPk.toBase58(), crankerWrappedAta.toBase58(), creatorFeeAccPk.toBase58()],
        { encoding: 'base64', commitment: 'confirmed' },
      ]).catch(() => ({ value: [] }))

      const feeVaultBal = wAux?.value?.[0]?.data?.[0] ? readU64LE(base64ToBytes(wAux.value[0].data[0]), 64) : 0n
      const effectiveCreatorAta = !creatorFeeAccPk.equals(ZERO_PK) && wAux?.value?.[2] ? creatorFeeAccPk : feeVaultPk

      if (reqAction === 'harvest_wrap' || totalWithheld > 0n || feeVaultBal > 0n) {
        const ixs: TransactionInstruction[] = [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ]
        if (!wAux?.value?.[1]) {
          ixs.push(ixCreateAtaIdempotent(caller, crankerWrappedAta, caller, mintPk, TOKEN_2022_PROGRAM_PK))
        }
        const keys = [
          { pubkey: caller, isSigner: true, isWritable: false },
          { pubkey: PROTOCOL_CONFIG_PK, isSigner: false, isWritable: true },
          { pubkey: wrapPda!, isSigner: false, isWritable: true },
          { pubkey: unwrappedMintPk, isSigner: false, isWritable: true },
          { pubkey: mintPk, isSigner: false, isWritable: true },
          { pubkey: escrowPk, isSigner: false, isWritable: true },
          { pubkey: feeVaultPk, isSigner: false, isWritable: true },
          { pubkey: treasuryPk, isSigner: false, isWritable: true },
          { pubkey: crankerWrappedAta, isSigner: false, isWritable: true },
          { pubkey: effectiveCreatorAta, isSigner: false, isWritable: true },
          { pubkey: unwrappedTpPk, isSigner: false, isWritable: false },
          { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
          { pubkey: EVENT_AUTH_PK, isSigner: false, isWritable: false },
          { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
          ...withheldSources.map((s) => ({ pubkey: s.pubkey, isSigner: false, isWritable: true })),
        ]
        if (hasMp) {
          const mpPairAssetAta = new PublicKey(mpBuf!.subarray(1816, 1848))
          keys.push(
            { pubkey: managedPairPda, isSigner: false, isWritable: true },
            { pubkey: mpPairAssetAta, isSigner: false, isWritable: true },
          )
        }
        ixs.push(new TransactionInstruction({ programId: TORO_PROGRAM_PK, keys, data: Uint8Array.of(13) }))
        candidates.push({
          action: 'harvest_wrap',
          disc: 13,
          label: 'Harvest & Burn Wrap Fees -> Floor + 40% POL (disc 13)',
          mint: rawMint,
          withheldAccountsFound: withheldSources.length,
          totalWithheldAtoms: totalWithheld + feeVaultBal,
          estimatedBountyBps: wTipBps,
          waterfall: {
            protocolSinkBps: wProtoBps,
            crankTipBps: wTipBps,
            creatorHarvestBps: wCreatorBps,
            burnShareBps: wBurnBps,
            addLiqShareBps: Math.max(0, 10_000 - wBurnBps),
          },
          ixs,
        })
      }
    }

    // 3. ManagedPair Cranks (`crank_60_40` disc 21, `handle_graph` disc 30, `crank_adaptive_fee` disc 24)
    if (hasMp) {
      const m = mpBuf!
      const burnSplitBps = readU16LE(m, 1104) || 6000
      const pendingAddLiqAsset = readU64LE(m, 1264)
      const pendingAddLiqTorosol = readU64LE(m, 1272)
      const tickLower = readI32LE(m, 1416)
      const tickUpper = readI32LE(m, 1420)
      const tickSpacing = readU16LE(m, 1448) || 8
      const mpCreatorHarvestBps = readU16LE(m, 1450)
      const mpCrankTipBps = readU16LE(m, 1452) || protocolCrankTipBps
      const mpProtoBps = readU16LE(m, 1454) || protocolFeeBps
      const backingPk = new PublicKey(m.subarray(1528, 1560))
      const whirlpoolPk = new PublicKey(m.subarray(1592, 1624))
      const whirlpoolsConfigPk = new PublicKey(m.subarray(1624, 1656))
      const tokenVaultA = new PublicKey(m.subarray(1656, 1688))
      const tokenVaultB = new PublicKey(m.subarray(1688, 1720))
      const positionPk = new PublicKey(m.subarray(1720, 1752))
      const posTokenAccPk = new PublicKey(m.subarray(1784, 1816))
      const pairAssetAta = new PublicKey(m.subarray(1816, 1848))
      const pairTorosolAta = new PublicKey(m.subarray(1848, 1880))
      const creatorFeeAssetAta = new PublicKey(m.subarray(1912, 1944))
      const creatorFeeTorosolAta = new PublicKey(m.subarray(1944, 1976))
      const pairKind = m[1976] ?? 0
      const torosolIsA = m[1977] === 1

      const taLower = deriveTickArrayPda(whirlpoolPk, getStartTickIndex(tickLower, tickSpacing))
      const taUpper = deriveTickArrayPda(whirlpoolPk, getStartTickIndex(tickUpper, tickSpacing))
      const callerAssetAta = deriveAta(caller, mintPk, TOKEN_2022_PROGRAM_PK)
      const callerToroAta = deriveAta(caller, TORO_MINT_PK, TOKEN_2022_PROGRAM_PK)

      const mpAux = await rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(
        env,
        'getMultipleAccounts',
        [
          [callerAssetAta.toBase58(), callerToroAta.toBase58(), whirlpoolPk.toBase58()],
          { encoding: 'base64', commitment: 'confirmed' },
        ],
      ).catch(() => ({ value: [] }))

      const callerAssetExists = Boolean(mpAux?.value?.[0])
      const callerToroExists = Boolean(mpAux?.value?.[1])
      const wpRaw = mpAux?.value?.[2]?.data?.[0] ? base64ToBytes(mpAux.value[2].data[0]) : null
      const wpParsed = wpRaw && wpRaw.length >= 245 ? parseWhirlpoolEdge(wpRaw) : null
      const tpA = TOKEN_2022_PROGRAM_PK
      const tpB = TOKEN_2022_PROGRAM_PK

      const waterfall = {
        protocolSinkBps: mpProtoBps,
        crankTipBps: mpCrankTipBps,
        creatorHarvestBps: mpCreatorHarvestBps,
        burnShareBps: burnSplitBps,
        addLiqShareBps: Math.max(0, 10_000 - burnSplitBps),
      }

      // 3a. `handle_graph` (disc 30) when surplus pending OR explicitly requested
      if (
        reqAction === 'handle_graph' ||
        (reqAction === 'auto' && (pendingAddLiqAsset > 100n || pendingAddLiqTorosol > 100n))
      ) {
        const ixs: TransactionInstruction[] = [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ]
        if (!callerToroExists) ixs.push(ixCreateAtaIdempotent(caller, callerToroAta, caller, TORO_MINT_PK, TOKEN_2022_PROGRAM_PK))
        const mintA = wpParsed ? wpParsed.tokenMintA : torosolIsA ? TORO_MINT_PK : mintPk
        const mintB = wpParsed ? wpParsed.tokenMintB : torosolIsA ? mintPk : TORO_MINT_PK
        ixs.push(
          new TransactionInstruction({
            programId: TORO_PROGRAM_PK,
            keys: [
              { pubkey: caller, isSigner: true, isWritable: false },
              { pubkey: managedPairPda, isSigner: false, isWritable: true },
              { pubkey: whirlpoolPk, isSigner: false, isWritable: true },
              { pubkey: whirlpoolsConfigPk, isSigner: false, isWritable: false },
              { pubkey: managedPairPda, isSigner: false, isWritable: false }, // counterparty_member N/A for depth
              { pubkey: managedPairPda, isSigner: false, isWritable: false }, // pyth_price_update N/A for depth
              { pubkey: positionPk, isSigner: false, isWritable: true },
              { pubkey: posTokenAccPk, isSigner: false, isWritable: false },
              { pubkey: mintA, isSigner: false, isWritable: false },
              { pubkey: mintB, isSigner: false, isWritable: false },
              { pubkey: torosolIsA ? pairTorosolAta : pairAssetAta, isSigner: false, isWritable: true },
              { pubkey: torosolIsA ? pairAssetAta : pairTorosolAta, isSigner: false, isWritable: true },
              { pubkey: tokenVaultA, isSigner: false, isWritable: true },
              { pubkey: tokenVaultB, isSigner: false, isWritable: true },
              { pubkey: taLower, isSigner: false, isWritable: true },
              { pubkey: taUpper, isSigner: false, isWritable: true },
              { pubkey: callerToroAta, isSigner: false, isWritable: true },
              { pubkey: pairTorosolAta, isSigner: false, isWritable: true },
              { pubkey: TORO_MINT_PK, isSigner: false, isWritable: false },
              { pubkey: tpA, isSigner: false, isWritable: false },
              { pubkey: tpB, isSigner: false, isWritable: false },
              { pubkey: MEMO_PROGRAM_PK, isSigner: false, isWritable: false },
              { pubkey: ORCA_PROGRAM_PK, isSigner: false, isWritable: false },
              { pubkey: EVENT_AUTH_PK, isSigner: false, isWritable: false },
              { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
            ],
            data: concatBytes(Uint8Array.of(30, 0, 0), writeI64LE(60n), Uint8Array.of(0, 0)),
          }),
        )
        candidates.push({
          action: 'handle_graph',
          disc: 30,
          label: 'Compound 40% Auto-LP Depth + Claim Bounty (disc 30)',
          mint: rawMint,
          withheldAccountsFound: withheldSources.length,
          totalWithheldAtoms: pendingAddLiqAsset + pendingAddLiqTorosol,
          estimatedBountyBps: mpCrankTipBps,
          waterfall,
          ixs,
        })
      }

      // 3b. `crank_60_40` (disc 21, collect_lp_fees=true, harvest_withheld_mint=false for v2.0+v2.1 safety!)
      if (reqAction === 'auto' || reqAction === 'crank_60_40') {
        const ixs: TransactionInstruction[] = [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ]
        if (!callerAssetExists) ixs.push(ixCreateAtaIdempotent(caller, callerAssetAta, caller, mintPk, TOKEN_2022_PROGRAM_PK))
        if (!callerToroExists) ixs.push(ixCreateAtaIdempotent(caller, callerToroAta, caller, TORO_MINT_PK, TOKEN_2022_PROGRAM_PK))
        ixs.push(
          new TransactionInstruction({
            programId: TORO_PROGRAM_PK,
            keys: [
              { pubkey: caller, isSigner: true, isWritable: false },
              { pubkey: PROTOCOL_CONFIG_PK, isSigner: false, isWritable: true },
              { pubkey: managedPairPda, isSigner: false, isWritable: true },
              { pubkey: mintPk, isSigner: false, isWritable: true },
              { pubkey: TORO_MINT_PK, isSigner: false, isWritable: true },
              { pubkey: whirlpoolPk, isSigner: false, isWritable: true },
              { pubkey: positionPk, isSigner: false, isWritable: true },
              { pubkey: posTokenAccPk, isSigner: false, isWritable: false },
              { pubkey: pairAssetAta, isSigner: false, isWritable: true },
              { pubkey: pairTorosolAta, isSigner: false, isWritable: true },
              { pubkey: tokenVaultA, isSigner: false, isWritable: true },
              { pubkey: tokenVaultB, isSigner: false, isWritable: true },
              { pubkey: taLower, isSigner: false, isWritable: true },
              { pubkey: taUpper, isSigner: false, isWritable: true },
              { pubkey: callerAssetAta, isSigner: false, isWritable: true },
              { pubkey: callerToroAta, isSigner: false, isWritable: true },
              { pubkey: creatorFeeAssetAta, isSigner: false, isWritable: true },
              { pubkey: creatorFeeTorosolAta, isSigner: false, isWritable: true },
              { pubkey: tpA, isSigner: false, isWritable: false },
              { pubkey: tpB, isSigner: false, isWritable: false },
              { pubkey: MEMO_PROGRAM_PK, isSigner: false, isWritable: false },
              { pubkey: ORCA_PROGRAM_PK, isSigner: false, isWritable: false },
              { pubkey: EVENT_AUTH_PK, isSigner: false, isWritable: false },
              { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
            ],
            data: Uint8Array.of(21, 0, 1, 0, 0, 0),
          }),
        )
        candidates.push({
          action: 'crank_60_40',
          disc: 21,
          label: 'Run 60/40 Burn + Auto-LP Crank (disc 21)',
          mint: rawMint,
          withheldAccountsFound: withheldSources.length,
          totalWithheldAtoms: totalWithheld,
          estimatedBountyBps: mpCrankTipBps,
          waterfall,
          ixs,
        })
      }

      // 3c. `crank_adaptive_fee` (disc 24)
      if (reqAction === 'auto' || reqAction === 'crank_adaptive_fee') {
        const wrapEscrowPk = pairKind === 1 && wrapBuf ? new PublicKey(wrapBuf.subarray(104, 136)) : managedPairPda
        const wrapUwMintPk = pairKind === 1 && wrapBuf ? new PublicKey(wrapBuf.subarray(8, 40)) : managedPairPda
        const ixs: TransactionInstruction[] = [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          new TransactionInstruction({
            programId: TORO_PROGRAM_PK,
            keys: [
              { pubkey: caller, isSigner: true, isWritable: false },
              { pubkey: managedPairPda, isSigner: false, isWritable: true },
              { pubkey: backingPk, isSigner: false, isWritable: false },
              { pubkey: TORO_STAKE_POOL_PK, isSigner: false, isWritable: false },
              { pubkey: wrapEscrowPk, isSigner: false, isWritable: false },
              { pubkey: wrapUwMintPk, isSigner: false, isWritable: false },
              { pubkey: mintPk, isSigner: false, isWritable: false },
              { pubkey: whirlpoolsConfigPk, isSigner: false, isWritable: false },
              { pubkey: whirlpoolPk, isSigner: false, isWritable: true },
              { pubkey: ORCA_PROGRAM_PK, isSigner: false, isWritable: false },
              { pubkey: EVENT_AUTH_PK, isSigner: false, isWritable: false },
              { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
            ],
            data: Uint8Array.of(24),
          }),
        ]
        candidates.push({
          action: 'crank_adaptive_fee',
          disc: 24,
          label: 'Crank Adaptive TWAP Fee Lever (disc 24)',
          mint: rawMint,
          withheldAccountsFound: withheldSources.length,
          totalWithheldAtoms: 0n,
          estimatedBountyBps: 0,
          waterfall,
          ixs,
        })
      }
    }
  }

  // Always offer router fee vault flush if requested or as fallback on toroSOL / auto
  if (reqAction === 'flush_router_fee_vault' || !rawMint || rawMint === ADDR.TORO_MINT || candidates.length === 0) {
    maybeAddRouterFlushCandidate()
  }

  if (candidates.length === 0) {
    throw new Error('No pending crankable fees found on-chain for this asset right now.')
  }

  // Simulate candidates in priority order and return the first live-passing 1-tx crank!
  let lastAttempt: {
    cand: BuiltCrankCandidate
    b64: string
    bytes: number
    sim: { ok: boolean; err: unknown; unitsConsumed: number; logs: string[] }
  } | null = null

  for (const cand of candidates) {
    const msgV0 = new TransactionMessage({
      payerKey: caller,
      recentBlockhash,
      instructions: cand.ixs,
    }).compileToV0Message()
    const rawBytes = new VersionedTransaction(msgV0).serialize()
    const b64 = bytesToBase64(rawBytes)
    const simRes = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
      env,
      'simulateTransaction',
      [b64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
    ).catch(() => ({ value: { err: 'RPC simulation error', unitsConsumed: 0, logs: [] } }))

    const sim = {
      ok: simRes?.value?.err === null,
      err: simRes?.value?.err ?? null,
      unitsConsumed: Number(simRes?.value?.unitsConsumed ?? 0),
      logs: (simRes?.value?.logs ?? []).slice(-12),
    }
    lastAttempt = { cand, b64, bytes: rawBytes.length, sim }
    if (sim.ok) break
  }

  const chosen = lastAttempt!
  return {
    ok: true,
    action: chosen.cand.action,
    disc: chosen.cand.disc,
    label: chosen.cand.label,
    mint: chosen.cand.mint,
    txVersion: 'v0' as const,
    txBytes: chosen.bytes,
    unsignedTxBase64: chosen.b64,
    withheldAccountsFound: chosen.cand.withheldAccountsFound,
    totalWithheldAtoms: chosen.cand.totalWithheldAtoms.toString(),
    estimatedBountyBps: chosen.cand.estimatedBountyBps,
    waterfall: chosen.cand.waterfall,
    simulation: chosen.sim,
    programId: ADDR.TORO_PROTOCOL_PROGRAM,
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as PrepareCrankRequest
    const data = await handlePrepareCrank(env, body)
    return jsonResponse(data, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-crank failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
