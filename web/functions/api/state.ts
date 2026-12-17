import { fetchPoolVolume24h } from './_poolTrades'
import { derive } from '../../src/lib/nullable'
import { PublicKey } from './_sol'
import { loadLiveFleetSnapshot } from './fleet'
import {
  ALL_ORCA_VAULT_OWNERS,
  FIRST_MINT_ISO,
  FIRST_MINT_UNIX_SEC,
  HOLDER_LEDGER_GENERATED_AT,
  HOLDER_LEDGER_SEED,
  OPERATOR_OWNERS,
  ORCA_VAULT_LABELS,
  type HolderRole,
  type HolderStatus,
} from './_holderLedgerSeed'
import {
  ADDR,
  MONOLITH_BOOTSTRAPPED_ASSETS,
  MONOLITH_CAPABILITIES,
  ORCA_POL_MESH_POOLS,
  base64ToBytes,
  computeLiquidReserveLamports,
  deriveTransientStakeAccount,
  deriveValidatorStakeAccount,
  fetchSolUsd,
  getCachedInfPerSol,
  getCachedJitoPerSol,
  getCachedMsolPerSol,
  jsonResponse,
  parseMintT22,
  parseStakePool,
  parseValidatorList,
  parseWhirlpoolBasic,
  readU16LE,
  readU32LE,
  readU64LE,
  rpcCall,
  sqrtPriceX64ToPrice,
  type WorkerEnv,
} from './_shared'

export interface ParsedEvent {
  signature: string
  blockTime: number
  slot: number
  kind: string
  label: string
  detail: string
  toroDelta: number
  solDelta: number
  actor: string
  err: boolean
}

export function classifyTransaction(signature: string, tx: any): ParsedEvent {
  const slot = Number(tx?.slot ?? 0)
  const blockTime = Number(tx?.blockTime ?? Math.floor(Date.now() / 1000))
  const err = Boolean(tx?.meta?.err)
  const logs: string[] = tx?.meta?.logMessages ?? []
  const logStr = logs.join('\n')
  const accountKeys: string[] = (tx?.transaction?.message?.accountKeys ?? []).map((k: any) =>
    typeof k === 'string' ? k : k?.pubkey ?? '',
  )
  const actor = accountKeys[0] ?? ''

  // Compute net toroSOL & SOL deltas for actor or pool
  const preToks: any[] = tx?.meta?.preTokenBalances ?? []
  const postToks: any[] = tx?.meta?.postTokenBalances ?? []
  let maxToroDelta = 0
  let actorToroDelta = 0
  const preMap = new Map<number, number>()
  for (const b of preToks) {
    if (b.mint === ADDR.TORO_MINT) preMap.set(b.accountIndex, Number(b.uiTokenAmount?.uiAmount ?? 0))
  }
  const seenIdx = new Set<number>()
  for (const b of postToks) {
    if (b.mint === ADDR.TORO_MINT) {
      seenIdx.add(b.accountIndex)
      const diff = Number(b.uiTokenAmount?.uiAmount ?? 0) - (preMap.get(b.accountIndex) ?? 0)
      if (Math.abs(diff) > Math.abs(maxToroDelta)) maxToroDelta = diff
      if (b.owner === actor) actorToroDelta += diff
    }
  }
  for (const [idx, pre] of preMap) {
    if (!seenIdx.has(idx)) {
      const diff = -pre
      if (Math.abs(diff) > Math.abs(maxToroDelta)) maxToroDelta = diff
    }
  }

  const preBal = Number(tx?.meta?.preBalances?.[0] ?? 0) / 1e9
  const postBal = Number(tx?.meta?.postBalances?.[0] ?? 0) / 1e9
  const solDelta = postBal - preBal
  const toroDelta = actorToroDelta !== 0 ? actorToroDelta : maxToroDelta
  const absToro = Math.abs(toroDelta)
  const absSol = Math.abs(solDelta)
  const fmtQty = (n: number): string => {
    const a = Math.abs(n)
    if (!Number.isFinite(a) || a === 0) return '0'
    if (a >= 0.0001) return a.toFixed(4)
    if (a >= 0.000001) return a.toFixed(6).replace(/0+$/, '')
    return a.toFixed(8).replace(/0+$/, '')
  }

  const hasBurn = logStr.includes('Instruction: Burn') || logStr.includes('BurnChecked')
  const hasWithheld = logStr.includes('WithdrawWithheld') || logStr.includes('HarvestWithheld')
  const hasSwap = logStr.includes('Instruction: Swap') || logStr.includes('TwoHopSwap')
  const hasDepositSol = logStr.includes('Instruction: DepositSol')
  const hasWithdraw = logStr.includes('Instruction: WithdrawSol') || logStr.includes('WithdrawStake')
  const hasLiquidity =
    logStr.includes('IncreaseLiquidity') ||
    logStr.includes('DecreaseLiquidity') ||
    logStr.includes('OpenPosition')
  const hasStakeCrank = logStr.includes('UpdateStakePoolBalance') || logStr.includes('UpdateValidatorListBalance')

  let kind = 'TRANSFER'
  let label = 'MAINNET PULSE'
  let detail = absToro >= 0.000001 ? `${fmtQty(absToro)} toroSOL transfer` : 'toroSOL mainnet pulse'

  if (hasWithdraw && hasWithheld) {
    kind = 'REDEEM_NAV'
    label = 'REDEEM + FEE SWEEP'
    detail =
      absToro >= 0.0001 && absSol >= 0.0001
        ? `${fmtQty(absToro)} toroSOL -> ${fmtQty(absSol)} SOL (+ T22 fee sweep)`
        : absSol >= 0.0001
          ? `Swept withheld fees -> ${fmtQty(absSol)} SOL`
          : absToro >= 0.000001
            ? `Swept ${fmtQty(absToro)} toroSOL fees`
            : 'T22 fee sweep + StakePool redeem'
  } else if (hasWithdraw) {
    kind = 'REDEEM_NAV'
    label = 'NATIVE STAKE REDEEM'
    detail =
      absToro >= 0.0001 && absSol >= 0.0001
        ? `${fmtQty(absToro)} toroSOL -> ${fmtQty(absSol)} SOL`
        : absSol >= 0.0001
          ? `Redeemed ${fmtQty(absSol)} SOL`
          : absToro >= 0.000001
            ? `Redeemed ${fmtQty(absToro)} toroSOL`
            : 'Native StakePool redeem'
  } else if (hasBurn && hasStakeCrank && !hasWithheld && absToro > 0.0001) {
    kind = 'BURN_TO_NAV'
    label = 'BURN TO NAV FLOOR ↑'
    detail = `Burned ${fmtQty(absToro)} toroSOL permanently (+crank)`
  } else if (hasBurn || hasWithheld) {
    kind = 'BURN_CRANK'
    label = 'T22 FEE BURN + NAV UP'
    detail = 'Fee harvest & NAV crank'
  } else if (hasDepositSol) {
    kind = 'MINT_NAV'
    label = 'DIRECT 0% NAV MINT'
    detail =
      absSol >= 0.0001 && absToro >= 0.000001
        ? `${fmtQty(absSol)} SOL -> ${fmtQty(absToro)} toroSOL`
        : absToro >= 0.000001
          ? `Minted ${fmtQty(absToro)} toroSOL (0% NAV)`
          : absSol >= 0.0001
            ? `Deposited ${fmtQty(absSol)} SOL (0% NAV)`
            : 'Direct 0% NAV mint'
  } else if (hasSwap && actor !== ADDR.OPERATOR) {
    kind = toroDelta >= 0 ? 'ORCA_BUY' : 'ORCA_SELL'
    label = toroDelta >= 0 ? 'ATOMIC ARB SNIPE' : 'ORCA WHIRLPOOL SELL'
    detail =
      absToro >= 0.0001 && absSol >= 0.0001
        ? `${fmtQty(absToro)} toroSOL (${fmtQty(absSol)} SOL)`
        : absSol >= 0.0001
          ? `Orca swap (${fmtQty(absSol)} SOL)`
          : absToro >= 0.000001
            ? `${fmtQty(absToro)} toroSOL swap`
            : 'Orca Whirlpool swap'
  } else if (hasLiquidity) {
    kind = 'LP_SHIFT'
    label = 'MULETA LP SHIFT'
    detail = absSol >= 0.0001 ? `CLMM range rebalance (${fmtQty(absSol)} SOL)` : 'CLMM range rebalance'
  } else if (hasStakeCrank) {
    kind = 'STAKE_CRANK'
    label = 'SANCTUM EPOCH CRANK'
    detail = 'Updated validator & pool NAV ledger'
  }

  return {
    signature,
    blockTime,
    slot,
    kind,
    label,
    detail,
    toroDelta,
    solDelta,
    actor,
    err,
  }
}

export async function buildArenaState(env: WorkerEnv) {
  const [epochInfo, solUsd, volInfo, liveFleetSnap, multiAccs, sigs] = await Promise.all([
    rpcCall<{ epoch: number; absoluteSlot: number; slotIndex: number; slotsInEpoch: number }>(
      env,
      'getEpochInfo',
      [{ commitment: 'confirmed' }],
    ),
    fetchSolUsd(env),
    fetchPoolVolume24h(env),
    loadLiveFleetSnapshot(env).catch(() => null),
    rpcCall<{ value: Array<{ data: [string, string]; lamports: number; owner?: string } | null> }>(
      env,
      'getMultipleAccounts',
      [
        [
          ADDR.STAKE_POOL,
          ADDR.TORO_MINT,
          ADDR.VALIDATOR_LIST,
          ADDR.RESERVE_STAKE,
          ADDR.OPERATOR,
          ADDR.ORCA_SOL_POOL,
          ADDR.ORCA_USDC_POOL,
          ADDR.ORCA_TIER0_POOL,
          ADDR.ORCA_TIER2_POOL,
          ADDR.ORCA_TIER4_POOL,
          ADDR.ORCA_TIER4B_POOL,
          ADDR.ORCA_TIER3B_POOL,
          ADDR.ORCA_TIER4C_POOL,
          ADDR.TORO_PROTOCOL_CONFIG,
          ADDR.TORO_PROTOCOL_PROGRAM_DATA,
          ...ORCA_POL_MESH_POOLS.map((p) => p.pool),
          ADDR.TORO_PROTOCOL_V2_PROGRAM_DATA,
          ADDR.TORO_PROTOCOL_V2_CONFIG,
          ADDR.TORO_PROTOCOL_V2_ROUTER_CONFIG,
        ],
        { encoding: 'base64', commitment: 'confirmed' },
      ],
    ),
    rpcCall<Array<{ signature: string; slot: number; blockTime?: number; err: unknown }>>(
      env,
      'getSignaturesForAddress',
      [ADDR.TORO_MINT, { limit: 10, commitment: 'confirmed' }],
    ).catch(() => []),
  ])

  const accs = multiAccs?.value ?? []
  const spBytes = accs[0]?.data?.[0] ? base64ToBytes(accs[0].data[0]) : null
  const mintBytes = accs[1]?.data?.[0] ? base64ToBytes(accs[1].data[0]) : null
  const vlBytes = accs[2]?.data?.[0] ? base64ToBytes(accs[2].data[0]) : null
  const reserveBytes = accs[3]?.data?.[0] ? base64ToBytes(accs[3].data[0]) : null
  const reserveLamports = Number(accs[3]?.lamports ?? 0)
  const liquidReserveSol = Number(computeLiquidReserveLamports(BigInt(Math.round(reserveLamports)), reserveBytes)) / 1e9
  const operatorLamports = Number(accs[4]?.lamports ?? 0)
  const solPoolBytes = accs[5]?.data?.[0] ? base64ToBytes(accs[5].data[0]) : null
  const usdcPoolBytes = accs[6]?.data?.[0] ? base64ToBytes(accs[6].data[0]) : null
  const tier0PoolBytes = accs[7]?.data?.[0] ? base64ToBytes(accs[7].data[0]) : null
  const tier2PoolBytes = accs[8]?.data?.[0] ? base64ToBytes(accs[8].data[0]) : null
  const tier4PoolBytes = accs[9]?.data?.[0] ? base64ToBytes(accs[9].data[0]) : null
  const tier4bPoolBytes = accs[10]?.data?.[0] ? base64ToBytes(accs[10].data[0]) : null
  const tier3bPoolBytes = accs[11]?.data?.[0] ? base64ToBytes(accs[11].data[0]) : null
  const tier4cPoolBytes = accs[12]?.data?.[0] ? base64ToBytes(accs[12].data[0]) : null
  const protoCfgAcc = accs[13] ?? null
  const protoCfgBytes = protoCfgAcc?.data?.[0] ? base64ToBytes(protoCfgAcc.data[0]) : null
  const protoProgDataBytes = accs[14]?.data?.[0] ? base64ToBytes(accs[14].data[0]) : null
  // A closed upgradeable program leaves its ProgramData account empty; never report it as live.
  const protocolProgramClosed = !(
    protoProgDataBytes && protoProgDataBytes.length >= 45 && readU32LE(protoProgDataBytes, 0) === 3
  )
  const protocolConfigInitialized = Boolean(
    !protocolProgramClosed &&
      protoCfgAcc &&
      protoCfgAcc.owner === ADDR.TORO_PROTOCOL_PROGRAM &&
      protoCfgBytes &&
      protoCfgBytes.length >= 1440,
  )
  let protocolLastDeploySlot = 0
  let protocolUpgradeAuthority: string | null = null
  if (protoProgDataBytes && protoProgDataBytes.length >= 45 && readU32LE(protoProgDataBytes, 0) === 3) {
    protocolLastDeploySlot = Number(readU64LE(protoProgDataBytes, 4))
    if (protoProgDataBytes[12] === 1) {
      protocolUpgradeAuthority = new PublicKey(protoProgDataBytes.subarray(13, 45)).toBase58()
    }
  }
  const protoV2ProgDataIdx = 15 + ORCA_POL_MESH_POOLS.length
  const protoV2ProgDataBytes = accs[protoV2ProgDataIdx]?.data?.[0]
    ? base64ToBytes(accs[protoV2ProgDataIdx]!.data[0])
    : null
  const toroProtocolV2Live = Boolean(
    protoV2ProgDataBytes && protoV2ProgDataBytes.length >= 45 && readU32LE(protoV2ProgDataBytes, 0) === 3,
  )
  const toroProtocolV2DeploySlot = toroProtocolV2Live ? Number(readU64LE(protoV2ProgDataBytes!, 4)) : 0
  const protoV2CfgAcc = accs[protoV2ProgDataIdx + 1] ?? null
  const protoV2CfgBytes = protoV2CfgAcc?.data?.[0] ? base64ToBytes(protoV2CfgAcc.data[0]) : null
  const toroProtocolV2ConfigInitialized = Boolean(
    toroProtocolV2Live &&
      protoV2CfgAcc?.owner === ADDR.TORO_PROTOCOL_V2_PROGRAM &&
      protoV2CfgBytes &&
      protoV2CfgBytes.length >= 1440,
  )
  const protoV2RouterAcc = accs[protoV2ProgDataIdx + 2] ?? null
  const protoV2RouterBytes = protoV2RouterAcc?.data?.[0] ? base64ToBytes(protoV2RouterAcc.data[0]) : null
  const toroProtocolV2RouterInitialized = Boolean(
    toroProtocolV2Live &&
      protoV2RouterAcc?.owner === ADDR.TORO_PROTOCOL_V2_PROGRAM &&
      protoV2RouterBytes &&
      protoV2RouterBytes.length >= 1336,
  )
  const polMeshPools = ORCA_POL_MESH_POOLS.map((spec, idx) => {
    const raw = accs[15 + idx]?.data?.[0] ? base64ToBytes(accs[15 + idx]!.data[0]) : null
    const wp = raw ? parseWhirlpoolBasic(raw) : null
    return {
      id: spec.id,
      pair: spec.pair,
      address: spec.pool,
      config: spec.config,
      quoteMint: spec.quoteMint,
      quoteSymbol: spec.quoteSymbol,
      baseMint: spec.baseMint,
      tickSpacing: spec.tickSpacing,
      feePct: wp ? wp.feeRate / 10_000 : spec.feeBps / 100,
      protocolRakePct: wp ? wp.protocolFeeRate / 100 : 25,
      tickCurrent: wp?.tickCurrent ?? 0,
      liquidity: (wp?.liquidity ?? 0n).toString(),
      active: (wp?.liquidity ?? 0n) > 0n,
    }
  })

  const sp = spBytes ? parseStakePool(spBytes) : null
  const mint = mintBytes
    ? parseMintT22(mintBytes, epochInfo.epoch)
    : null
  const validators = vlBytes ? parseValidatorList(vlBytes) : []
  const solWp = solPoolBytes ? parseWhirlpoolBasic(solPoolBytes) : null
  const usdcWp = usdcPoolBytes ? parseWhirlpoolBasic(usdcPoolBytes) : null
  const tier0Wp = tier0PoolBytes ? parseWhirlpoolBasic(tier0PoolBytes) : null
  const tier2Wp = tier2PoolBytes ? parseWhirlpoolBasic(tier2PoolBytes) : null
  const tier4Wp = tier4PoolBytes ? parseWhirlpoolBasic(tier4PoolBytes) : null
  const tier4bWp = tier4bPoolBytes ? parseWhirlpoolBasic(tier4bPoolBytes) : null
  const tier3bWp = tier3bPoolBytes ? parseWhirlpoolBasic(tier3bPoolBytes) : null
  const tier4cWp = tier4cPoolBytes ? parseWhirlpoolBasic(tier4cPoolBytes) : null

  // Fetch pool vaults + T22 holders + recent txs in parallel
  const vaultKeys = [
    solWp?.vaultA.toBase58(),
    solWp?.vaultB.toBase58(),
    usdcWp?.vaultA.toBase58(),
    usdcWp?.vaultB.toBase58(),
  ].filter(Boolean) as string[]

  const [vaultBalances, t22Accs, recentTxResults] = await Promise.all([
    vaultKeys.length > 0
      ? rpcCall<{ value: Array<{ data: [string, string] } | null> }>(env, 'getMultipleAccounts', [
          vaultKeys,
          { encoding: 'base64', commitment: 'confirmed' },
        ]).catch(() => ({ value: [] }))
      : Promise.resolve({ value: [] }),
    rpcCall<Array<{ pubkey: string; account: { data: [string, string] } }>>(env, 'getProgramAccounts', [
      ADDR.TOKEN_2022_PROGRAM,
      {
        commitment: 'confirmed',
        encoding: 'base64',
        filters: [{ memcmp: { offset: 0, bytes: ADDR.TORO_MINT } }],
      },
    ]).catch(() => []),
    Promise.all(
      (sigs ?? []).slice(0, 10).map((s) =>
        rpcCall(env, 'getTransaction', [
          s.signature,
          { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' },
        ])
          .then((tx) => (tx ? classifyTransaction(s.signature, tx) : null))
          .catch(() => null),
      ),
    ),
  ])

  const readTokenBal = (idx: number, dec: number): number | null => {
    const raw = vaultBalances?.value?.[idx]?.data?.[0]
    if (!raw) return null
    const b = base64ToBytes(raw)
    if (b.length < 72) return null
    return Number(readU64LE(b, 64)) / 10 ** dec
  }

  // Every figure below depends on the StakePool. Without it this build fails and the handler serves
  // the last measured state marked stale, or an error.
  if (!sp) throw new Error('Live toroSOL StakePool could not be read')
  const navSol = sp.navSol
  const navUsd = navSol * solUsd
  const navGainPct = (navSol - 1) * 100
  const tvlSol = Number(sp.totalLamports) / 1e9
  const poolTokenSupply = Number(sp.poolTokenSupply) / 1e9
  const mintSupply = mint ? Number(mint.supply) / 1e9 : null
  const shareSupply = mintSupply ?? poolTokenSupply // both are measured; only drift needs the two together

  // Parse holders & pending withheld T22 fees + merge live on-chain balances with verified cost-basis ledger
  let pendingWithheldAtoms = mint?.withheldInMint ?? 0n
  const extraBridgeVaultLabels: Record<string, string> = {
    [ADDR.ORCA_BRIDGE_BUCKINGHAM_POOL]: 'Orca BUCKINGHAM/toroSOL (30bp Bridge)',
    [ADDR.ORCA_BRIDGE_LIQENG_POOL]: 'Orca LIQENG/toroSOL (30bp Bridge)',
    [ADDR.ORCA_BRIDGE_TOKEN_POOL]: 'Orca TOKEN/toroSOL (30bp Bridge)',
    [ADDR.ORCA_DROPIN_HYPE_POOL]: 'Orca HYPE/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_WETH_POOL]: 'Orca WETH/toroSOL (25bp Drop-In)',
    [ADDR.ORCA_DROPIN_JUP_POOL]: 'Orca JUP/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_BONK_POOL]: 'Orca BONK/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_CARDS_POOL]: 'Orca CARDS/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_WBTC_POOL]: 'Orca WBTC/toroSOL (25bp Drop-In)',
    [ADDR.ORCA_DROPIN_GRIFFAIN_POOL]: 'Orca GRIFFAIN/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_PENGU_POOL]: 'Orca PENGU/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_MET_POOL]: 'Orca MET/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_RAY_POOL]: 'Orca RAY/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_TRUMP_POOL]: 'Orca TRUMP/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_KMNO_POOL]: 'Orca KMNO/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_ORCA_POOL]: 'Orca ORCA/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_WIF_POOL]: 'Orca $WIF/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_CBBTC_POOL]: 'Orca cbBTC/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_JLP_POOL]: 'Orca JLP/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_JUPSOL_POOL]: 'Orca JupSOL/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_FARTCOIN_POOL]: 'Orca FARTCOIN/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_MEW_POOL]: 'Orca MEW/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_PYTH_POOL]: 'Orca PYTH/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_ACT_POOL]: 'Orca ACT/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_USELESS_POOL]: 'Orca USELESS/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_HSOL_POOL]: 'Orca hSOL/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_BOME_POOL]: 'Orca BOME/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_ME_POOL]: 'Orca ME/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_CLOUD_POOL]: 'Orca CLOUD/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_POPCAT_POOL]: 'Orca POPCAT/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_GOAT_POOL]: 'Orca GOAT/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_PNUT_POOL]: 'Orca PNUT/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_SPX_POOL]: 'Orca SPX/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_HNT_POOL]: 'Orca HNT/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_BSOL_POOL]: 'Orca bSOL/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_SWARMS_POOL]: 'Orca SWARMS/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_ARC_POOL]: 'Orca ARC/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_ZEREBRO_POOL]: 'Orca ZEREBRO/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_ZBCN_POOL]: 'Orca ZBCN/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_MOODENG_POOL]: 'Orca MOODENG/toroSOL (30bp Drop-In)',
    [ADDR.ORCA_DROPIN_PIPPIN_POOL]: 'Orca pippin/toroSOL (30bp R5 Bridge)',
    [ADDR.ORCA_DROPIN_AVA_POOL]: 'Orca AVA/toroSOL (30bp R5 Bridge)',
    [ADDR.ORCA_DROPIN_ORE_POOL]: 'Orca ORE/toroSOL (30bp R5 Bridge)',
  }
  const vaultOwnerSet = new Set<string>([...ALL_ORCA_VAULT_OWNERS, ...Object.keys(extraBridgeVaultLabels)])
  const operatorOwnerSet = new Set<string>(OPERATOR_OWNERS)
  const liveByOwner = new Map<string, { owner: string; ata: string; amount: number; isPool: boolean; isOperator: boolean }>()
  let historicalAccounts = 0
  for (const item of t22Accs ?? []) {
    const d = base64ToBytes(item.account.data[0])
    if (d.length <= 165 || d[165] !== 2) continue
    historicalAccounts++
    const owner = new PublicKey(d.slice(32, 64)).toBase58()
    const amount = Number(readU64LE(d, 64)) / 1e9
    let off = 166
    while (off + 4 <= d.length) {
      const type = readU16LE(d, off)
      const len = readU16LE(d, off + 2)
      if (type === 0) break
      if (type === 2 && off + 12 <= d.length) {
        pendingWithheldAtoms += readU64LE(d, off + 4)
        break
      }
      off += 4 + len
    }
    if (amount > 0.000001) {
      const prev = liveByOwner.get(owner)
      if (prev) {
        prev.amount += amount
      } else {
        liveByOwner.set(owner, {
          owner,
          ata: item.pubkey,
          amount,
          isPool: vaultOwnerSet.has(owner),
          isOperator: operatorOwnerSet.has(owner),
        })
      }
    }
  }

  const nowSec = Math.floor(Date.now() / 1000)
  const rN = (v: number, dec = 6) => (Number.isFinite(v) ? Number(v.toFixed(dec)) : 0)
  const computeApr = (
    retPct: number,
    holdDays: number,
  ): {
    aprStatus: 'ready' | 'early'
    simpleAprPct: number | null
    compoundApyPct: number | null
    compound30dMult: number | null
  } => {
    if (!Number.isFinite(holdDays) || holdDays < 0.25) {
      return { aprStatus: 'early', simpleAprPct: null, compoundApyPct: null, compound30dMult: null }
    }
    const simpleAprPct = rN((retPct / holdDays) * 365, 1)
    let compoundApyPct: number | null = null
    let compound30dMult: number | null = null
    const base = 1 + retPct / 100
    if (base > 0.01) {
      const exp365 = (365 / holdDays) * Math.log(base)
      compoundApyPct = exp365 > 16 ? 9_999_999 : rN((Math.exp(exp365) - 1) * 100, 1)
      const exp30 = (30 / holdDays) * Math.log(base)
      compound30dMult = exp30 > 12 ? 99_999 : rN(Math.exp(exp30), 2)
    }
    return { aprStatus: 'ready', simpleAprPct, compoundApyPct, compound30dMult }
  }

  const allOwners = new Set<string>([...liveByOwner.keys(), ...Object.keys(HOLDER_LEDGER_SEED)])
  const leaderboardEntries: Array<Record<string, any>> = []

  for (const owner of allOwners) {
    const live = liveByOwner.get(owner)
    const seed = HOLDER_LEDGER_SEED[owner]
    const amount = live?.amount ?? 0
    const isPool = live?.isPool ?? vaultOwnerSet.has(owner)
    const isOperator = live?.isOperator ?? operatorOwnerSet.has(owner)
    const role: HolderRole = isPool ? 'vault' : isOperator ? 'operator' : (seed?.role ?? 'human')
    const ata = live?.ata ?? seed?.ata ?? ''
    const pct = shareSupply > 0 ? rN((amount / shareSupply) * 100, 3) : 0
    const solValue = rN(amount * navSol, 6)
    const usdValue = rN(solValue * solUsd, 2)

    if (role === 'vault') {
      const vaultLabel = ORCA_VAULT_LABELS[owner] ?? extraBridgeVaultLabels[owner] ?? seed?.label ?? 'Orca Vault'
      leaderboardEntries.push({
        owner,
        ata,
        amount: rN(amount, 6),
        pct,
        isPool: true,
        isOperator: false,
        role: 'vault',
        label: vaultLabel,
        vaultLabel,
        status: (amount > 0.000001 ? 'holding' : 'exited') as HolderStatus,
        solValue,
        usdValue,
      })
      continue
    }

    if (seed) {
      const deltaSinceSnap = amount - seed.snapshotToro
      let totalInToro = seed.totalInToro
      let costBasisSol = seed.costBasisSol
      let avgEntryNavSol = seed.avgEntryNavSol
      let weightedEntryTs = seed.weightedEntryTs
      let totalOutToro = seed.totalOutToro
      let exitProceedsSol = seed.exitProceedsSol
      let avgExitNavSol = seed.avgExitNavSol
      let txCount = seed.txCount
      let inCount = seed.inCount
      let outCount = seed.outCount
      let lastActivityTs = seed.lastActivityTs

      if (deltaSinceSnap > 0.000005) {
        totalInToro = seed.totalInToro + deltaSinceSnap
        costBasisSol = seed.costBasisSol + deltaSinceSnap * navSol
        avgEntryNavSol = totalInToro > 0 ? costBasisSol / totalInToro : navSol
        weightedEntryTs = totalInToro > 0 ? Math.round((seed.weightedEntryTs * seed.totalInToro + nowSec * deltaSinceSnap) / totalInToro) : nowSec
        txCount += 1
        inCount += 1
        lastActivityTs = nowSec
      } else if (deltaSinceSnap < -0.000005) {
        const soldExtra = -deltaSinceSnap
        totalOutToro = seed.totalOutToro + soldExtra
        exitProceedsSol = seed.exitProceedsSol + soldExtra * navSol
        avgExitNavSol = totalOutToro > 0 ? exitProceedsSol / totalOutToro : null
        txCount += 1
        outCount += 1
        lastActivityTs = nowSec
      }

      const realizedPnlSol =
        deltaSinceSnap < -0.000005
          ? seed.realizedPnlSol + -deltaSinceSnap * (navSol - avgEntryNavSol)
          : seed.realizedPnlSol
      const unrealizedPnlSol = amount > 0.000001 ? amount * (navSol - avgEntryNavSol) : 0
      const totalPnlSol = realizedPnlSol + unrealizedPnlSol
      const totalReturnPct = costBasisSol > 0 ? (totalPnlSol / costBasisSol) * 100 : 0
      const isActive = amount > 0.000001
      const status: HolderStatus = !isActive ? 'exited' : totalOutToro > 0.000001 ? 'partial' : 'holding'
      const holdDays = isActive
        ? Math.max(0, (nowSec - weightedEntryTs) / 86400)
        : Math.max(60, lastActivityTs - weightedEntryTs) / 86400
      const { aprStatus, simpleAprPct, compoundApyPct, compound30dMult } = computeApr(totalReturnPct, holdDays)

      leaderboardEntries.push({
        owner,
        ata,
        amount: rN(amount, 6),
        pct,
        isPool: false,
        isOperator,
        role,
        ...(seed.label ? { label: seed.label } : {}),
        status,
        solValue,
        usdValue,
        firstEntryTs: seed.firstEntryTs,
        lastActivityTs,
        weightedEntryTs,
        totalInToro: rN(totalInToro, 6),
        totalOutToro: rN(totalOutToro, 6),
        costBasisSol: rN(costBasisSol, 6),
        avgEntryNavSol: rN(avgEntryNavSol, 6),
        exitProceedsSol: rN(exitProceedsSol, 6),
        avgExitNavSol: avgExitNavSol !== null ? rN(avgExitNavSol, 6) : null,
        txCount,
        inCount,
        outCount,
        realizedPnlSol: rN(realizedPnlSol, 6),
        unrealizedPnlSol: rN(unrealizedPnlSol, 6),
        totalPnlSol: rN(totalPnlSol, 6),
        totalReturnPct: rN(totalReturnPct, 2),
        holdDays: rN(holdDays, 2),
        simpleAprPct,
        compoundApyPct,
        compound30dMult,
        aprStatus,
        ...(seed.isClosedAta && !isActive ? { isClosedAta: true } : {}),
      })
    } else if (amount > 0.000001) {
      // Brand-new wallet entered after seed snapshot
      leaderboardEntries.push({
        owner,
        ata,
        amount: rN(amount, 6),
        pct,
        isPool: false,
        isOperator,
        role,
        status: 'holding' as HolderStatus,
        solValue,
        usdValue,
        firstEntryTs: nowSec,
        lastActivityTs: nowSec,
        weightedEntryTs: nowSec,
        totalInToro: rN(amount, 6),
        totalOutToro: 0,
        costBasisSol: solValue,
        avgEntryNavSol: rN(navSol, 6),
        exitProceedsSol: 0,
        avgExitNavSol: null,
        txCount: 1,
        inCount: 1,
        outCount: 0,
        realizedPnlSol: 0,
        unrealizedPnlSol: 0,
        totalPnlSol: 0,
        totalReturnPct: 0,
        holdDays: 0,
        simpleAprPct: null,
        compoundApyPct: null,
        compound30dMult: null,
        aprStatus: 'early' as const,
      })
    }
  }

  leaderboardEntries.sort((a, b) => (b.amount - a.amount) || ((b.totalPnlSol ?? 0) - (a.totalPnlSol ?? 0)))
  const activeEntries = leaderboardEntries.filter((e) => e.amount > 0.000001)
  const exitedEntries = leaderboardEntries.filter((e) => e.amount <= 0.000001 && e.role === 'human')
  exitedEntries.sort((a, b) => (b.totalPnlSol ?? 0) - (a.totalPnlSol ?? 0) || (b.totalInToro ?? 0) - (a.totalInToro ?? 0))
  const holders = [...activeEntries.slice(0, 30), ...exitedEntries.slice(0, 20)]

  const humanEntries = leaderboardEntries.filter((e) => e.role === 'human')
  const activeHumansList = humanEntries.filter((e) => e.amount > 0.000001)
  const exitedHumansList = humanEntries.filter((e) => e.amount <= 0.000001)
  const vaultEntries = leaderboardEntries.filter((e) => e.role === 'vault')
  const totalHumanToro = activeHumansList.reduce((acc, e) => acc + e.amount, 0)
  const totalHumanSolValue = totalHumanToro * navSol
  const totalHumanRealizedPnlSol = humanEntries.reduce((acc, e) => acc + (e.realizedPnlSol ?? 0), 0)
  const totalHumanUnrealizedPnlSol = activeHumansList.reduce((acc, e) => acc + (e.unrealizedPnlSol ?? 0), 0)
  const totalHumanPnlSol = totalHumanRealizedPnlSol + totalHumanUnrealizedPnlSol
  const humanWeightedEntryNum = activeHumansList.reduce((acc, e) => acc + e.amount * (e.avgEntryNavSol ?? navSol), 0)
  const humanWeightedAvgEntryNavSol = totalHumanToro > 0 ? humanWeightedEntryNum / totalHumanToro : navSol

  // Live Since-First-Mint Yield Metrics (Simple APR vs Compounding APY)
  const elapsedDays = Math.max(0.25, (nowSec - FIRST_MINT_UNIX_SEC) / 86400)
  const safeNav = navSol
  const gainPct = (safeNav - 1) * 100
  const simpleDailyPct = gainPct / elapsedDays
  const simpleAprPct = (safeNav - 1) * (365 / elapsedDays) * 100
  const simpleAnnualMult = 1 + (safeNav - 1) * (365 / elapsedDays)
  const compoundDailyPct = (Math.pow(safeNav, 1 / elapsedDays) - 1) * 100
  const compound30dMult = Math.pow(safeNav, 30 / elapsedDays)
  const compoundAnnualLog10 = (365 / elapsedDays) * Math.log10(safeNav)
  const netDirectGainPct = (safeNav * 0.995 - 1) * 100
  const netDirectSimpleAprPct = (safeNav * 0.995 - 1) * (365 / elapsedDays) * 100
  const vsStakingMultiple = simpleAprPct / 7.0

  const yieldMetrics = {
    firstMintUnixSec: FIRST_MINT_UNIX_SEC,
    firstMintIso: FIRST_MINT_ISO,
    elapsedDays: rN(elapsedDays, 2),
    gainPct: rN(gainPct, 2),
    simpleDailyPct: rN(simpleDailyPct, 2),
    simpleAprPct: rN(simpleAprPct, 1),
    simpleAnnualMult: rN(simpleAnnualMult, 2),
    compoundDailyPct: rN(compoundDailyPct, 2),
    compound30dMult: rN(compound30dMult, 2),
    compoundAnnualLog10: rN(compoundAnnualLog10, 4),
    netDirectGainPct: rN(netDirectGainPct, 2),
    netDirectSimpleAprPct: rN(netDirectSimpleAprPct, 1),
    vsStakingMultiple: rN(vsStakingMultiple, 1),
  }

  const holderSummary = {
    activeHumans: activeHumansList.length,
    exitedHumans: exitedHumansList.length,
    totalHumans: humanEntries.length,
    vaultCount: vaultEntries.length,
    totalHumanToro: rN(totalHumanToro, 4),
    totalHumanSolValue: rN(totalHumanSolValue, 4),
    totalHumanRealizedPnlSol: rN(totalHumanRealizedPnlSol, 4),
    totalHumanUnrealizedPnlSol: rN(totalHumanUnrealizedPnlSol, 4),
    totalHumanPnlSol: rN(totalHumanPnlSol, 4),
    humanWeightedAvgEntryNavSol: rN(humanWeightedAvgEntryNavSol, 4),
  }

  const holderLeaderboard = {
    firstMintUnixSec: FIRST_MINT_UNIX_SEC,
    generatedAt: HOLDER_LEDGER_GENERATED_AT,
    liveNavSol: rN(navSol, 6),
    protocolAgeDays: rN(elapsedDays, 2),
    protocolSimpleAprPct: rN(simpleAprPct, 1),
    summary: holderSummary,
    entries: leaderboardEntries,
  }

  // Stakes list
  const stakes: Array<{
    address: string
    sol: number
    type: string
    voter: string | null
    label: string
    activationEpoch: number | null
    deactivationEpoch: number | null
    status: string
  }> = []
  const stakePoolPk = new PublicKey(ADDR.STAKE_POOL)
  for (const v of validators) {
    const isHolo = v.voteAccount.toBase58() === ADDR.HOLOSOL_VOTE
    if (v.transientStakeLamports > 0n) {
      const isCooling = v.transientStakeLamports > v.activeStakeLamports
      stakes.push({
        address: deriveTransientStakeAccount(v.voteAccount, stakePoolPk, v.transientSeedSuffix).toBase58(),
        sol: Number(v.transientStakeLamports) / 1e9,
        type: 'delegated',
        voter: v.voteAccount.toBase58(),
        label: isHolo ? 'Holosol' : 'Validator',
        activationEpoch: isCooling ? null : epochInfo.epoch,
        deactivationEpoch: isCooling ? epochInfo.epoch : null,
        status: isCooling ? 'COOLING -> LIQUID' : 'ACTIVATING',
      })
    }
    if (v.activeStakeLamports > 0n) {
      stakes.push({
        address: deriveValidatorStakeAccount(v.voteAccount, stakePoolPk, v.validatorSeedSuffix).toBase58(),
        sol: Number(v.activeStakeLamports) / 1e9,
        type: 'delegated',
        voter: v.voteAccount.toBase58(),
        label: isHolo ? 'Holosol' : 'Validator',
        activationEpoch: Math.max(0, epochInfo.epoch - 1),
        deactivationEpoch: null,
        status: 'ACTIVE',
      })
    }
  }
  stakes.push({
    address: ADDR.RESERVE_STAKE,
    sol: reserveLamports / 1e9,
    type: 'initialized',
    voter: null,
    label: 'Pool Reserve',
    activationEpoch: null,
    deactivationEpoch: null,
    status: 'RESERVE',
  })

  // Orca SOL/toroSOL pool (mintA=WSOL 9dec, mintB=toroSOL 9dec -> price = B/A, so SOL/toro = 1/price)
  // A pool that could not be read has no spot price. NAV is never shown in its place.
  type PoolRead = ReturnType<typeof parseWhirlpoolBasic> | null
  const perToro = (wp: PoolRead, quoteMint: string, quoteDec: number): number | null => {
    if (!wp) return null
    const quoteIsA = wp.mintA.toBase58() === quoteMint
    const raw = quoteIsA ? sqrtPriceX64ToPrice(wp.sqrtPrice, quoteDec, 9) : sqrtPriceX64ToPrice(wp.sqrtPrice, 9, quoteDec)
    if (!Number.isFinite(raw) || raw <= 0) return null
    return quoteIsA ? 1 / raw : raw
  }
  const spreadPct = (spot: number | null, nav: number) => derive([spot], (p) => (p / nav - 1) * 100)

  const solToroSpot = perToro(solWp, ADDR.WSOL_MINT, 9)
  const vaultSol = readTokenBal(0, 9)
  const vaultToroSolPool = readTokenBal(1, 9)

  const usdcIsA = usdcWp?.mintA.toBase58() === ADDR.USDC_MINT
  const usdcSpotUsd = perToro(usdcWp, ADDR.USDC_MINT, 6)
  const usdcImpliedSol = derive([usdcSpotUsd], (p) => p / solUsd)
  const vaultUsdc = readTokenBal(2, usdcIsA ? 6 : 9)
  const vaultToroUsdcPool = readTokenBal(3, usdcIsA ? 9 : 6)

  const tier0Spot = perToro(tier0Wp, ADDR.WSOL_MINT, 9)
  const tier2Spot = perToro(tier2Wp, ADDR.WSOL_MINT, 9)
  const tier4SpotJito = perToro(tier4Wp, ADDR.JITO_SOL_MINT, 9)
  const tier4SpotSol = derive([tier4SpotJito, getCachedJitoPerSol()], (p, r) => p * r)
  const tier4bSpotMsol = perToro(tier4bWp, ADDR.MSOL_MINT, 9)
  const tier4bSpotSol = derive([tier4bSpotMsol, getCachedMsolPerSol()], (p, r) => p * r)
  const tier3bSpotUsd = perToro(tier3bWp, ADDR.USDT_MINT, 6)
  const tier3bImpliedSol = derive([tier3bSpotUsd], (p) => p / solUsd)
  const tier4cSpotInf = perToro(tier4cWp, ADDR.INF_MINT, 9)
  const tier4cSpotSol = derive([tier4cSpotInf, getCachedInfPerSol()], (p, r) => p * r)

  const recentEvents = recentTxResults.filter((x): x is ParsedEvent => x !== null)
  const recentWindowUsd = recentEvents
    .filter((e) => ['ORCA_BUY', 'ORCA_SELL', 'MINT_NAV', 'REDEEM_NAV'].includes(e.kind))
    .reduce((s, e) => s + Math.abs(e.toroDelta) * navUsd, 0)

  return {
    fetchedAt: new Date().toISOString(),
    protocol: {
      programId: ADDR.TORO_PROTOCOL_PROGRAM,
      programData: ADDR.TORO_PROTOCOL_PROGRAM_DATA,
      protocolConfig: ADDR.TORO_PROTOCOL_CONFIG,
      protocolConfigInitialized,
      programClosed: protocolProgramClosed,
      protocolConfigBytes: protoCfgBytes?.length ?? 0,
      lastDeploySlot: protocolLastDeploySlot,
      upgradeAuthority: protocolUpgradeAuthority,
      moduleMask: MONOLITH_CAPABILITIES.moduleMask,
      moduleMaskHex: MONOLITH_CAPABILITIES.moduleMaskHex,
      liveModuleCount: protocolProgramClosed ? 0 : MONOLITH_CAPABILITIES.liveModuleCount,
      totalModuleCount: MONOLITH_CAPABILITIES.totalModuleCount,
      liveModules: MONOLITH_CAPABILITIES.liveModules,
      appUrl: MONOLITH_CAPABILITIES.appUrl,
      orcaPolConfig: ADDR.TORO_ORCA_CONFIG,
      bootstrappedAssets: MONOLITH_BOOTSTRAPPED_ASSETS,
      polMeshPools,
      toroProtocolV2: {
        programId: ADDR.TORO_PROTOCOL_V2_PROGRAM,
        programData: ADDR.TORO_PROTOCOL_V2_PROGRAM_DATA,
        protocolConfig: ADDR.TORO_PROTOCOL_V2_CONFIG,
        routerConfig: ADDR.TORO_PROTOCOL_V2_ROUTER_CONFIG,
        sinkTorosolAta: ADDR.TORO_PROTOCOL_V2_SINK_TOROSOL_ATA,
        live: toroProtocolV2Live,
        deploySlot: toroProtocolV2DeploySlot,
        deployTxSig: ADDR.TORO_PROTOCOL_V2_DEPLOY_SIG,
        configInitialized: toroProtocolV2ConfigInitialized,
        routerConfigInitialized: toroProtocolV2RouterInitialized,
      },
    },
    epoch: {
      current: epochInfo.epoch,
      slot: epochInfo.absoluteSlot,
      slotIndex: epochInfo.slotIndex,
      slotsInEpoch: epochInfo.slotsInEpoch,
      progressPct: (epochInfo.slotIndex / Math.max(1, epochInfo.slotsInEpoch)) * 100,
      poolLastUpdateEpoch: sp?.lastUpdateEpoch ?? epochInfo.epoch,
      needsEpochCrank: sp ? sp.lastUpdateEpoch < epochInfo.epoch : false,
      nextFeeEpoch: mint?.nextFeeEpoch ?? null,
      nextEpochFeeBps: mint?.nextEpochFeeBps ?? null,
      scheduledFeeEtaHours: mint?.scheduledFeeEtaHours ?? null,
    },
    prices: {
      solUsd,
      navSol,
      navUsd,
      navGainPct,
      // SOL / toroSOL pool, summed from its own on-chain swaps. Null until a full day has been read.
      vol24hUsd: volInfo.vol24hUsd,
      vol24hSource: volInfo.source,
      vol24hUpdatedAt: volInfo.updatedAt,
    },
    backing: {
      tvlSol,
      tvlUsd: tvlSol * solUsd,
      poolTokenSupply,
      solDepositFeeBps: sp.solDepositFeeBps,
      solWithdrawalFeeBps: sp.solWithdrawalFeeBps,
      mintSupply,
      supplyDrift: derive([mintSupply], (m) => m - poolTokenSupply),
      reserveSol: reserveLamports / 1e9,
      liquidReserveSol,
      operatorSol: operatorLamports / 1e9,
      transferFeeBps: mint?.transferFeeBps ?? null,
      nextEpochFeeBps: mint?.nextEpochFeeBps ?? null,
      nextFeeEpoch: mint?.nextFeeEpoch ?? null,
      scheduledFeeEtaHours: mint?.scheduledFeeEtaHours ?? null,
      freezeAuthority: mint?.freezeAuthority ?? null,
      transferFeeConfigAuthority: mint?.transferFeeConfigAuthority ?? ADDR.OPERATOR,
      managerFeeAccount: sp?.managerFeeAccount.toBase58() ?? ADDR.MANAGER_FEE_ATA,
      pendingWithheldToro: Number(pendingWithheldAtoms) / 1e9,
      holderCount: activeEntries.length,
      historicalAccounts,
    },
    stakes,
    pools: {
      solToro: {
        address: ADDR.ORCA_SOL_POOL,
        liquidity: (solWp?.liquidity ?? 0n).toString(),
        active: (solWp?.liquidity ?? 0n) > 0n,
        tickCurrent: solWp?.tickCurrent ?? 0,
        feePct: (solWp?.feeRate ?? 3000) / 10_000,
        protocolRakePct: (solWp?.protocolFeeRate ?? 2500) / 100,
        spotSolPerToro: solToroSpot,
        spotUsdPerToro: derive([solToroSpot], (p) => p * solUsd),
        spreadVsNavPct: spreadPct(solToroSpot, navSol),
        vaultSol,
        vaultToro: vaultToroSolPool,
        tvlUsd: derive([vaultSol, vaultToroSolPool], (q, t) => q * solUsd + t * navUsd),
      },
      usdcToro: {
        address: ADDR.ORCA_USDC_POOL,
        liquidity: (usdcWp?.liquidity ?? 0n).toString(),
        active: (usdcWp?.liquidity ?? 0n) > 0n,
        tickCurrent: usdcWp?.tickCurrent ?? 0,
        feePct: (usdcWp?.feeRate ?? 3000) / 10_000,
        protocolRakePct: (usdcWp?.protocolFeeRate ?? 2500) / 100,
        spotUsdPerToro: usdcSpotUsd,
        impliedSolPerToro: usdcImpliedSol,
        spreadVsNavPct: spreadPct(usdcSpotUsd, navUsd),
        vaultUsdc,
        vaultToro: vaultToroUsdcPool,
        tvlUsd: derive([vaultUsdc, vaultToroUsdcPool], (q, t) => q + t * navUsd),
      },
      tier0Funnel: {
        address: ADDR.ORCA_TIER0_POOL,
        config: ADDR.ORCA_TIER0_CONFIG,
        liquidity: (tier0Wp?.liquidity ?? 0n).toString(),
        active: (tier0Wp?.liquidity ?? 0n) > 0n,
        tickCurrent: tier0Wp?.tickCurrent ?? 0,
        feePct: (tier0Wp?.feeRate ?? 200) / 10_000,
        protocolRakePct: (tier0Wp?.protocolFeeRate ?? 2500) / 100,
        spotSolPerToro: tier0Spot,
        spreadVsNavPct: spreadPct(tier0Spot, navSol),
      },
      tier2Fomo: {
        address: ADDR.ORCA_TIER2_POOL,
        config: ADDR.ORCA_TIER2_CONFIG,
        liquidity: (tier2Wp?.liquidity ?? 0n).toString(),
        active: (tier2Wp?.liquidity ?? 0n) > 0n,
        tickCurrent: tier2Wp?.tickCurrent ?? 0,
        feePct: (tier2Wp?.feeRate ?? 30000) / 10_000,
        protocolRakePct: (tier2Wp?.protocolFeeRate ?? 2500) / 100,
        spotSolPerToro: tier2Spot,
        spreadVsNavPct: spreadPct(tier2Spot, navSol),
      },
      tier4Jito: {
        address: ADDR.ORCA_TIER4_POOL,
        config: ADDR.ORCA_TIER4_CONFIG,
        liquidity: (tier4Wp?.liquidity ?? 0n).toString(),
        active: (tier4Wp?.liquidity ?? 0n) > 0n,
        tickCurrent: tier4Wp?.tickCurrent ?? 0,
        feePct: (tier4Wp?.feeRate ?? 1000) / 10_000,
        protocolRakePct: (tier4Wp?.protocolFeeRate ?? 2500) / 100,
        spotJitoPerToro: tier4SpotJito,
        spotSolPerToro: tier4SpotSol,
        spreadVsNavPct: spreadPct(tier4SpotSol, navSol),
      },
      tier4bMsol: {
        address: ADDR.ORCA_TIER4B_POOL,
        config: ADDR.ORCA_TIER4B_CONFIG,
        liquidity: (tier4bWp?.liquidity ?? 0n).toString(),
        active: (tier4bWp?.liquidity ?? 0n) > 0n,
        tickCurrent: tier4bWp?.tickCurrent ?? 0,
        feePct: (tier4bWp?.feeRate ?? 7500) / 10_000,
        protocolRakePct: (tier4bWp?.protocolFeeRate ?? 2500) / 100,
        spotMsolPerToro: tier4bSpotMsol,
        spotSolPerToro: tier4bSpotSol,
        spreadVsNavPct: spreadPct(tier4bSpotSol, navSol),
      },
      tier3bUsdt: {
        address: ADDR.ORCA_TIER3B_POOL,
        config: ADDR.ORCA_TIER3B_CONFIG,
        liquidity: (tier3bWp?.liquidity ?? 0n).toString(),
        active: (tier3bWp?.liquidity ?? 0n) > 0n,
        tickCurrent: tier3bWp?.tickCurrent ?? 0,
        feePct: (tier3bWp?.feeRate ?? 400) / 10_000,
        protocolRakePct: (tier3bWp?.protocolFeeRate ?? 2500) / 100,
        spotUsdPerToro: tier3bSpotUsd,
        impliedSolPerToro: tier3bImpliedSol,
        spreadVsNavPct: spreadPct(tier3bSpotUsd, navUsd),
      },
      tier4cInf: {
        address: ADDR.ORCA_TIER4C_POOL,
        config: ADDR.ORCA_TIER4C_CONFIG,
        liquidity: (tier4cWp?.liquidity ?? 0n).toString(),
        active: (tier4cWp?.liquidity ?? 0n) > 0n,
        tickCurrent: tier4cWp?.tickCurrent ?? 0,
        feePct: (tier4cWp?.feeRate ?? 1500) / 10_000,
        protocolRakePct: (tier4cWp?.protocolFeeRate ?? 2500) / 100,
        spotInfPerToro: tier4cSpotInf,
        spotSolPerToro: tier4cSpotSol,
        spreadVsNavPct: spreadPct(tier4cSpotSol, navSol),
      },
    },
    hero: {
      yieldMetrics,
    },
    holders,
    holderSummary,
    holderLeaderboard,
    recentEvents,
  }
}

const STATE_EDGE_TTL_MS = 15_000
const STATE_STALE_FALLBACK_MAX_MS = 24 * 60 * 60 * 1000
const STATE_CACHE_KEY = 'https://torosol.fun/__internal_cache/arena_state_v54_62c8kgj1'
let stateIsolateCache: { data: Awaited<ReturnType<typeof buildArenaState>>; at: number } | null = null

export function resetStateCacheForTest(): void {
  stateIsolateCache = null
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      () => {
        clearTimeout(timer)
        resolve(null)
      },
    )
  })
}

async function readArenaSnapshotFromDo(
  env: WorkerEnv,
): Promise<{ state: Awaited<ReturnType<typeof buildArenaState>>; updatedAt: string } | null> {
  if (!env.TORO_INDEXER_DO) return null
  for (const hubName of ['global-hub', 'toro-mainnet-v2']) {
    try {
      const stub = env.TORO_INDEXER_DO.get(env.TORO_INDEXER_DO.idFromName(hubName))
      const r = await stub.fetch('https://toro-indexer.internal/internal/arena-state', { method: 'GET' })
      if (r.ok) {
        const parsed = (await r.json()) as Awaited<ReturnType<typeof buildArenaState>>
        if (parsed && typeof parsed === 'object' && parsed.prices) {
          return { state: parsed, updatedAt: r.headers.get('X-Updated-At') || '' }
        }
      }
    } catch {}
  }
  return null
}

async function writeArenaSnapshotToDo(
  env: WorkerEnv,
  state: Awaited<ReturnType<typeof buildArenaState>>,
): Promise<void> {
  if (!env.TORO_INDEXER_DO) return
  try {
    const stub = env.TORO_INDEXER_DO.get(env.TORO_INDEXER_DO.idFromName('global-hub'))
    await stub.fetch('https://toro-indexer.internal/internal/arena-state', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'X-Updated-At': new Date().toISOString(),
      },
      body: JSON.stringify(state),
    })
  } catch {}
}

async function buildEmergencyFallback(env: WorkerEnv): Promise<Awaited<ReturnType<typeof buildArenaState>>> {
  const [solUsdRaw, snap] = await Promise.all([
    withTimeout(fetchSolUsd(env), 2500).then((v) => v ?? 0),
    withTimeout(loadLiveFleetSnapshot(env), 2500),
  ])
  const solUsd = Number.isFinite(Number(solUsdRaw)) && Number(solUsdRaw) > 0 ? Number(solUsdRaw) : 0
  const summary = (snap?.summary || snap?.headline || {}) as Record<string, unknown>
  const navSolRaw = Number(summary.navSol ?? summary.nav_sol ?? 0)
  const navSol = Number.isFinite(navSolRaw) && navSolRaw > 0 ? navSolRaw : 0
  const gainRaw = Number(summary.navGainPct ?? summary.nav_gain_pct ?? (navSol > 0 ? (navSol - 1) * 100 : 0))
  const navGainPct = Number.isFinite(gainRaw) ? gainRaw : 0
  const fallback = {
    fetchedAt: new Date().toISOString(),
    stale: true,
    epoch: {
      current: 0,
      slot: 0,
      slotIndex: 0,
      slotsInEpoch: 0,
      progressPct: 0,
      poolLastUpdateEpoch: 0,
      needsEpochCrank: false,
    },
    prices: {
      solUsd,
      navSol,
      navUsd: solUsd * navSol,
      navGainPct,
      vol24hUsd: null,
      vol24hSource: 'unavailable',
      vol24hUpdatedAt: null,
    },
    backing: {
      tvlSol: 0,
      tvlUsd: 0,
      poolTokenSupply: 0,
      solDepositFeeBps: null,
      solWithdrawalFeeBps: null,
      mintSupply: null,
      supplyDrift: null,
      reserveSol: 0,
      liquidReserveSol: 0,
      operatorSol: 0,
      transferFeeBps: null,
      nextEpochFeeBps: null,
      nextFeeEpoch: null,
      scheduledFeeEtaHours: null,
    },
    stakes: [],
    pools: { solToro: { spotSolPerToro: 0, tvlUsd: 0 } },
    hero: {},
    holders: [],
    holderSummary: {},
    holderLeaderboard: { entries: [] },
    recentEvents: [],
  }
  return fallback as unknown as Awaited<ReturnType<typeof buildArenaState>>
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ env, waitUntil }) => {
  const now = Date.now()
  if (stateIsolateCache && now - stateIsolateCache.at < STATE_EDGE_TTL_MS) {
    return jsonResponse(stateIsolateCache.data, 200, {
      'Cache-Control': 'public, max-age=10, s-maxage=15, stale-while-revalidate=60',
      'X-State-Cache': 'isolate-hit',
    })
  }

  const cfCache = typeof caches !== 'undefined' ? (caches as any).default : null
  let edgeStale: Awaited<ReturnType<typeof buildArenaState>> | null = null
  if (cfCache) {
    try {
      const hit = await cfCache.match(STATE_CACHE_KEY)
      if (hit) {
        const parsed = (await hit.json()) as Awaited<ReturnType<typeof buildArenaState>>
        const ageMs = parsed?.fetchedAt ? now - Date.parse(parsed.fetchedAt) : STATE_EDGE_TTL_MS
        if (parsed && ageMs >= 0 && ageMs < STATE_EDGE_TTL_MS) {
          stateIsolateCache = { data: parsed, at: now - ageMs }
          return jsonResponse(parsed, 200, {
            'Cache-Control': 'public, max-age=10, s-maxage=15, stale-while-revalidate=60',
            'X-State-Cache': 'edge-hit',
          })
        }
        if (parsed && parsed.prices) edgeStale = parsed
      }
    } catch {}
  }

  const buildWithRetry = async () => {
    let lastErr: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await buildArenaState(env)
      } catch (err) {
        lastErr = err
        if (attempt === 0) await new Promise((r) => setTimeout(r, 250))
      }
    }
    throw lastErr
  }

  const persistStateSnapshot = async (state: Awaited<ReturnType<typeof buildArenaState>>) => {
    if (cfCache) {
      try {
        await cfCache.put(
          STATE_CACHE_KEY,
          new Response(JSON.stringify(state), {
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'public, max-age=15, stale-while-revalidate=60',
            },
          }),
        )
      } catch {}
    }
    await writeArenaSnapshotToDo(env, state)
  }

  try {
    const state = await buildWithRetry()
    stateIsolateCache = { data: state, at: now }
    const persist = persistStateSnapshot(state)
    if (typeof waitUntil === 'function') waitUntil(persist)
    else void persist
    return jsonResponse(state, 200, {
      'Cache-Control': 'public, max-age=10, s-maxage=15, stale-while-revalidate=60',
      'X-State-Cache': 'miss',
    })
  } catch (e: any) {
    // Recover immediately in the background so the next poll gets fresh values instead of staying stale.
    const refresh = buildWithRetry()
      .then(async (fresh) => {
        stateIsolateCache = { data: fresh, at: Date.now() }
        await persistStateSnapshot(fresh)
      })
      .catch(() => {})
    if (typeof waitUntil === 'function') waitUntil(refresh)

    let fallback: Awaited<ReturnType<typeof buildArenaState>> | null = null
    let fallbackSource = 'emergency-fallback'
    if (stateIsolateCache && now - stateIsolateCache.at < STATE_STALE_FALLBACK_MAX_MS) {
      fallback = stateIsolateCache.data
      fallbackSource = 'isolate-fallback'
    }
    if (!fallback && edgeStale) {
      fallback = edgeStale
      fallbackSource = 'edge-fallback'
    }
    if (!fallback) {
      const doSnap = await withTimeout(readArenaSnapshotFromDo(env), 1500)
      if (doSnap?.state) {
        fallback = doSnap.state
        fallbackSource = 'do-fallback'
        const at = doSnap.state.fetchedAt ? Date.parse(doSnap.state.fetchedAt) : now
        if (Number.isFinite(at)) stateIsolateCache = { data: doSnap.state, at }
      }
    }
    if (!fallback) {
      fallback = await buildEmergencyFallback(env)
    }
    const payload = { ...fallback, stale: true, staleReason: fallbackSource }
    return jsonResponse(payload, 200, {
      'Cache-Control': 'public, max-age=2, stale-while-revalidate=15',
      'X-State-Cache': fallbackSource,
    })
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
