// Anchor v2 Event Decoder (`emit!` logs + truncation-proof self-CPI `emit_cpi!` inner instructions)
// + Live Mainnet `toroSOL` (StakePool, Token-2022 Burn/Withheld, Orca Whirlpool Swap/Fee) Parser
// Supports BOTH Solana RPC `getTransaction` (jsonParsed) AND Helius Enhanced Webhook batches!

import {
  ADDR,
  base64ToBytes,
  readI32LE,
  readU16LE,
  readU64LE,
} from './_shared'
import { bs58Decode, PublicKey, sha256Sync } from './_sol'
import {
  roundNum,
  safeFinite,
  safeNonNeg,
  type AggroPresetName,
  type AssetKindName,
  type DecodeSource,
  type FeeLeverModeName,
  type StoredLaunchedAsset,
  type StoredProtocolEvent,
} from './_indexerStore'

export const TORO_PROTOCOL_PROGRAM_ID = ADDR.TORO_PROTOCOL_PROGRAM

/**
 * Exact Anchor self-CPI event instruction tag (little-endian):
 * `EVENT_IX_TAG_LE = [0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]`
 * Emitted by `emit_cpi!` / `try_emit_self_cpi_event` in `toro-protocol/src/cpi.rs`.
 */
export const EVENT_IX_TAG_LE = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d])

const Q64_DIVISOR = 2 ** 64

export function anchorEventDiscriminator(eventName: string): Uint8Array {
  const preimage = new TextEncoder().encode(`event:${eventName}`)
  return sha256Sync(preimage).slice(0, 8)
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

function bytesEqualAt(buf: Uint8Array, offset: number, expected: Uint8Array): boolean {
  if (offset + expected.length > buf.length) return false
  for (let i = 0; i < expected.length; i++) {
    if (buf[offset + i] !== expected[i]) return false
  }
  return true
}

class BinaryReader {
  private off: number
  constructor(
    private readonly buf: Uint8Array,
    startOffset = 0,
  ) {
    this.off = startOffset
  }

  get remaining(): number {
    return this.buf.length - this.off
  }

  u8(): number {
    if (this.off + 1 > this.buf.length) throw new Error('EOF reading u8')
    const v = this.buf[this.off]!
    this.off += 1
    return v
  }

  u16(): number {
    if (this.off + 2 > this.buf.length) throw new Error('EOF reading u16')
    const v = readU16LE(this.buf, this.off)
    this.off += 2
    return v
  }

  i32(): number {
    if (this.off + 4 > this.buf.length) throw new Error('EOF reading i32')
    const v = readI32LE(this.buf, this.off)
    this.off += 4
    return v
  }

  u64(): bigint {
    if (this.off + 8 > this.buf.length) throw new Error('EOF reading u64')
    const v = readU64LE(this.buf, this.off)
    this.off += 8
    return v
  }

  pubkey(): string {
    if (this.off + 32 > this.buf.length) throw new Error('EOF reading pubkey')
    const pk = new PublicKey(this.buf.slice(this.off, this.off + 32)).toBase58()
    this.off += 32
    return pk
  }
}

export function aggroU8ToName(v: number): AggroPresetName {
  if (v === 0) return 'Chill'
  if (v === 1) return 'Balanced'
  return 'MostAggro'
}

export function feeModeU8ToName(v: number): FeeLeverModeName {
  if (v === 0) return 'CreatorSet'
  if (v === 2) return 'Hybrid'
  return 'AutoTwap'
}

export interface DecodedAnchorEvent {
  eventName: string
  decodeSource: 'emit_cpi' | 'emit'
  discriminatorHex: string
  kind: string
  mint: string
  symbol: string
  actor: string
  amountIn: number
  amountOut: number
  toroBurned: number
  navAfter: number
  feeBps: number
  label: string
  detail: string
  fields: Record<string, string | number>
  assetUpsert?: Partial<StoredLaunchedAsset> & { mint: string }
}

type EventFieldDecoder = (r: BinaryReader) => Omit<DecodedAnchorEvent, 'eventName' | 'decodeSource' | 'discriminatorHex'>

function u64ToSol(v: bigint, dec = 9): number {
  return roundNum(Number(v) / 10 ** dec, 8)
}

function fmtCleanQty(n: number): string {
  const a = Math.abs(n)
  if (!Number.isFinite(a) || a === 0) return '0'
  if (a >= 0.0001) return a.toFixed(4)
  if (a >= 0.000001) return a.toFixed(6).replace(/0+$/, '')
  return a.toFixed(8).replace(/0+$/, '')
}

function q64PartsToFloat(lo: bigint, hi: bigint): number {
  const full = (hi << 64n) | lo
  if (full <= 0n) return 0
  return roundNum(Number(full) / Q64_DIVISOR, 8)
}

// ---------------------------------------------------------------------------
// Bit-Exact Anchor v2 `toro-protocol` Event Schema Table
// Synced with `toro-launchpad-v2/programs/toro-protocol/src/{state.rs, liq_manager.rs, wrap.rs, router.rs}`
// ---------------------------------------------------------------------------

const EVENT_DECODERS: Record<string, EventFieldDecoder> = {
  ProtocolInitialized: (r) => {
    const torosolMint = r.pubkey()
    const protocolFeeBps = r.u16()
    const crankTipBps = r.u16()
    const launchFeeLamports = r.remaining >= 8 ? r.u64() : 0n
    const routerFeeBps = r.remaining >= 2 ? r.u16() : 0
    const aggroPreset = r.remaining >= 1 ? r.u8() : 2
    const aggroName = aggroU8ToName(aggroPreset)
    return {
      kind: 'PROTOCOL_INIT',
      mint: torosolMint,
      symbol: 'toroSOL',
      actor: TORO_PROTOCOL_PROGRAM_ID,
      amountIn: u64ToSol(launchFeeLamports),
      amountOut: 0,
      toroBurned: 0,
      navAfter: 0,
      feeBps: protocolFeeBps,
      label: `PROTOCOL INIT (${aggroName})`,
      detail: `Protocol fee ${protocolFeeBps}bp, crank tip ${crankTipBps}bp, router ${routerFeeBps}bp`,
      fields: {
        torosolMint,
        protocolFeeBps,
        crankTipBps,
        launchFeeLamports: launchFeeLamports.toString(),
        routerFeeBps,
        aggroPreset: aggroName,
      },
    }
  },

  LstLaunched: (r) => {
    const mint = r.pubkey()
    const stakePool = r.pubkey()
    const stakePoolProgram = r.pubkey()
    const pairedQuoteMint = r.pubkey()
    const managedPairPda = r.pubkey()
    const creator = r.pubkey()
    const transferFeeBps = r.u16()
    const creatorHarvestBps = r.u16()
    const aggroPreset = r.u8()
    const feeMode = r.u8()
    const launchFeeToroBurned = r.u64()
    const launchSlot = r.remaining >= 8 ? r.u64() : 0n
    const toroBurned = u64ToSol(launchFeeToroBurned)
    const aggroName = aggroU8ToName(aggroPreset)
    const feeModeName = feeModeU8ToName(feeMode)
    return {
      kind: 'LAUNCH_LST',
      mint,
      symbol: mint.slice(0, 6),
      actor: creator,
      amountIn: 0,
      amountOut: 0,
      toroBurned,
      navAfter: 1.0,
      feeBps: transferFeeBps,
      label: `LST LAUNCHED (${aggroName})`,
      detail: `T22 LST ${mint.slice(0, 8)} paired w/ toroSOL, ${transferFeeBps}bp fee${toroBurned > 0 ? `, burned ${fmtCleanQty(toroBurned)} toroSOL` : ''}`,
      fields: {
        mint,
        stakePool,
        stakePoolProgram,
        pairedQuoteMint,
        managedPairPda,
        creator,
        transferFeeBps,
        creatorHarvestBps,
        aggroPreset: aggroName,
        feeMode: feeModeName,
        launchFeeToroBurned: launchFeeToroBurned.toString(),
        launchSlot: launchSlot.toString(),
      },
      assetUpsert: {
        mint,
        symbol: `t${mint.slice(0, 4).toUpperCase()}`,
        name: `Launched LST ${mint.slice(0, 6)}`,
        kind: 'LAUNCHED_LST' as AssetKindName,
        underlyingMint: ADDR.WSOL_MINT,
        torosolPool: managedPairPda,
        aggroPreset: aggroName,
        feeMode: feeModeName,
        currentFeeBps: transferFeeBps,
        navFloor: 1.0,
        spotPrice: 1.0,
        totalToroSolBurned: toroBurned,
        creator,
        createdSlot: Number(launchSlot),
        liveOnChain: true,
      },
    }
  },

  LstCrankHarvested: (r) => {
    const mint = r.pubkey()
    const cranker = r.pubkey()
    const harvested = r.u64()
    const burnedLst = r.u64()
    const addLiqLst = r.u64()
    const protocolFeeLst = r.u64()
    const torosolBurnedRaw = r.u64()
    const creatorShare = r.u64()
    const crankTip = r.u64()
    const navLo = r.u64()
    const navHi = r.u64()
    const toroBurned = u64ToSol(torosolBurnedRaw)
    const navAfter = q64PartsToFloat(navLo, navHi)
    return {
      kind: 'CRANK_60_40',
      mint,
      symbol: mint === ADDR.TORO_MINT ? 'toroSOL' : mint.slice(0, 6),
      actor: cranker,
      amountIn: u64ToSol(harvested),
      amountOut: u64ToSol(addLiqLst),
      toroBurned,
      navAfter,
      feeBps: 0,
      label: '60/40 LST CRANK + BURN',
      detail: [
        burnedLst > 0n ? `Burned ${fmtCleanQty(u64ToSol(burnedLst))} LST` : '',
        toroBurned > 0 ? `+ ${fmtCleanQty(toroBurned)} toroSOL sink` : '',
        addLiqLst > 0n ? `+${fmtCleanQty(u64ToSol(addLiqLst))} POL` : '',
      ].filter(Boolean).join(', ') || `Harvested ${fmtCleanQty(u64ToSol(harvested))} LST fees`,
      fields: {
        mint,
        cranker,
        harvested: harvested.toString(),
        burnedLst: burnedLst.toString(),
        addLiqLst: addLiqLst.toString(),
        protocolFeeLst: protocolFeeLst.toString(),
        torosolBurned: torosolBurnedRaw.toString(),
        creatorShare: creatorShare.toString(),
        crankTip: crankTip.toString(),
        navAfter,
      },
    }
  },

  ToroSolBurnedToSink: (r) => {
    const funder = r.pubkey()
    const solLamports = r.u64()
    const torosolBurnedRaw = r.u64()
    const totalTorosolBurnedRaw = r.u64()
    const sourceTag = r.u8()
    const toroBurned = u64ToSol(torosolBurnedRaw)
    const solIn = u64ToSol(solLamports)
    return {
      kind: 'BURN',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: funder,
      amountIn: solIn,
      amountOut: 0,
      toroBurned,
      navAfter: 0,
      feeBps: 0,
      label: 'BURNT-TOROSOL SINK',
      detail: `Sink burned ${fmtCleanQty(toroBurned)} toroSOL (${fmtCleanQty(solIn)} SOL, cum ${fmtCleanQty(u64ToSol(totalTorosolBurnedRaw))})`,
      fields: {
        funder,
        solLamports: solLamports.toString(),
        torosolBurned: torosolBurnedRaw.toString(),
        totalTorosolBurned: totalTorosolBurnedRaw.toString(),
        sourceTag,
      },
    }
  },

  FeeLeverCranked: (r) => {
    const scope = r.pubkey()
    const leverKind = r.u8()
    const oldBps = r.u16()
    const newBps = r.u16()
    const twapVolBps = r.u16()
    const observed = r.u8()
    const slot = r.u64()
    return {
      kind: 'FEE_LEVER',
      mint: scope,
      symbol: scope === ADDR.TORO_MINT ? 'toroSOL' : scope.slice(0, 6),
      actor: scope,
      amountIn: 0,
      amountOut: 0,
      toroBurned: 0,
      navAfter: 0,
      feeBps: newBps,
      label: `FEE LEVER ${oldBps} -> ${newBps}bp`,
      detail: `Lever #${leverKind} stepped ${oldBps}bp -> ${newBps}bp (TWAP vol ${twapVolBps}bp, obs=${observed})`,
      fields: {
        scope,
        leverKind,
        oldBps,
        newBps,
        twapVolBps,
        observed,
        slot: slot.toString(),
      },
    }
  },

  SlotRefFeeAssessed: (r) => {
    const scope = r.pubkey()
    const actor = r.pubkey()
    const preFeeAmount = r.u64()
    const effectiveBps = r.u16()
    const feeAmount = r.u64()
    const ownSlotOrdinal = r.u64()
    const windowM = r.u64()
    const slot = r.u64()
    return {
      kind: 'FEE_LEVER',
      mint: scope,
      symbol: scope === ADDR.TORO_MINT ? 'toroSOL' : scope.slice(0, 6),
      actor,
      amountIn: u64ToSol(preFeeAmount),
      amountOut: u64ToSol(feeAmount),
      toroBurned: 0,
      navAfter: 0,
      feeBps: effectiveBps,
      label: `PR #1508 RATCHET ${effectiveBps}bp`,
      detail: `Slot ordinal #${ownSlotOrdinal.toString()} (window #${windowM.toString()}) charged ${effectiveBps}bp`,
      fields: {
        scope,
        actor,
        preFeeAmount: preFeeAmount.toString(),
        effectiveBps,
        feeAmount: feeAmount.toString(),
        ownSlotOrdinal: ownSlotOrdinal.toString(),
        windowM: windowM.toString(),
        slot: slot.toString(),
      },
    }
  },

  CreatorRenounced: (r) => {
    const scope = r.pubkey()
    const previousCreator = r.pubkey()
    const zeroedHarvestShare = r.u8()
    return {
      kind: 'CREATOR_RENOUNCED',
      mint: scope,
      symbol: scope.slice(0, 6),
      actor: previousCreator,
      amountIn: 0,
      amountOut: 0,
      toroBurned: 0,
      navAfter: 0,
      feeBps: 0,
      label: 'CREATOR RENOUNCED',
      detail: `Creator authority renounced for ${scope.slice(0, 8)} (harvestZeroed=${zeroedHarvestShare})`,
      fields: { scope, previousCreator, zeroedHarvestShare },
    }
  },

  ManagedPairBootstrapped: (r) => {
    const managedPair = r.pubkey()
    const assetMint = r.pubkey()
    const whirlpool = r.pubkey()
    const pairKind = r.u8()
    const torosolIsA = r.u8()
    const tickLower = r.i32()
    const tickUpper = r.i32()
    const burnBps = r.u16()
    const creatorHarvestBps = r.u16()
    const assetKind: AssetKindName = pairKind === 1 ? 'WRAPPED_SPL_T22' : 'LAUNCHED_LST'
    return {
      kind: 'PAIR_BOOTSTRAP',
      mint: assetMint,
      symbol: assetMint.slice(0, 6),
      actor: managedPair,
      amountIn: 0,
      amountOut: 0,
      toroBurned: 0,
      navAfter: 0,
      feeBps: burnBps,
      label: 'PDA-OWNED TOROSOL POOL LIVE',
      detail: `Paired ${assetMint.slice(0, 8)}/toroSOL on Whirlpool ${whirlpool.slice(0, 8)} [${tickLower},${tickUpper}]`,
      fields: {
        managedPair,
        assetMint,
        whirlpool,
        pairKind,
        torosolIsA,
        tickLower,
        tickUpper,
        burnBps,
        creatorHarvestBps,
      },
      assetUpsert: {
        mint: assetMint,
        kind: assetKind,
        torosolPool: whirlpool,
        liveOnChain: true,
      },
    }
  },

  Crank6040Executed: (r) => {
    const managedPair = r.pubkey()
    const assetBurned = r.u64()
    const torosolBurnedRaw = r.u64()
    const assetAddedLiq = r.u64()
    const torosolAddedLiq = r.u64()
    const liquidityDeltaLo = r.u64()
    const protocolSinkAsset = r.u64()
    const burnBpsUsed = r.u16()
    const toroBurned = u64ToSol(torosolBurnedRaw)
    const assetBurnedUi = u64ToSol(assetBurned)
    const crankParts: string[] = []
    if (toroBurned > 0) crankParts.push(`Burned ${fmtCleanQty(toroBurned)} toroSOL`)
    if (assetBurnedUi > 0) crankParts.push(`${crankParts.length ? '+' : 'Burned'} ${fmtCleanQty(assetBurnedUi)} asset`)
    if (liquidityDeltaLo > 0n) crankParts.push(`+POL ${liquidityDeltaLo.toString()}`)
    const crankDetail = crankParts.length > 0 ? crankParts.join(' · ') : '60/40 Crank fee sweep'
    return {
      kind: 'CRANK_60_40',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: managedPair,
      amountIn: assetBurnedUi,
      amountOut: u64ToSol(assetAddedLiq) + u64ToSol(torosolAddedLiq),
      toroBurned,
      navAfter: 0,
      feeBps: burnBpsUsed,
      label: `60/40 CRANK (${Math.round(burnBpsUsed / 100)}% BURN)`,
      detail: crankDetail,
      fields: {
        managedPair,
        assetBurned: assetBurned.toString(),
        torosolBurned: torosolBurnedRaw.toString(),
        assetAddedLiq: assetAddedLiq.toString(),
        torosolAddedLiq: torosolAddedLiq.toString(),
        liquidityDeltaLo: liquidityDeltaLo.toString(),
        protocolSinkAsset: protocolSinkAsset.toString(),
        burnBpsUsed,
      },
    }
  },

  RangeManaged: (r) => {
    const managedPair = r.pubkey()
    const oldTickLower = r.i32()
    const oldTickUpper = r.i32()
    const newTickLower = r.i32()
    const newTickUpper = r.i32()
    const floorTick = r.i32()
    const newLiquidityLo = r.u64()
    const mode = r.u8()
    return {
      kind: 'MANAGE_LIQ',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: managedPair,
      amountIn: 0,
      amountOut: 0,
      toroBurned: 0,
      navAfter: 0,
      feeBps: 0,
      label: mode === 1 ? 'FLOOR RECENTER POL' : 'REBALANCE POL RANGE',
      detail: `[${oldTickLower},${oldTickUpper}] -> [${newTickLower},${newTickUpper}] anchored to floor tick ${floorTick}`,
      fields: {
        managedPair,
        oldTickLower,
        oldTickUpper,
        newTickLower,
        newTickUpper,
        floorTick,
        newLiquidityLo: newLiquidityLo.toString(),
        mode,
      },
    }
  },

  AdaptiveFeeCranked: (r) => {
    const managedPair = r.pubkey()
    const whirlpoolFeeBps = r.u16()
    const burnBps = r.u16()
    const twapVolBps = r.u64()
    const spotVsFloorDivBps = r.u64()
    const obsRecorded = r.u8()
    return {
      kind: 'FEE_LEVER',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: managedPair,
      amountIn: 0,
      amountOut: 0,
      toroBurned: 0,
      navAfter: 0,
      feeBps: whirlpoolFeeBps,
      label: `ADAPTIVE LP FEE ${whirlpoolFeeBps}bp`,
      detail: `LP fee ${whirlpoolFeeBps}bp, burn split ${burnBps}bp, TWAP vol ${twapVolBps.toString()}bp, div ${spotVsFloorDivBps.toString()}bp`,
      fields: {
        managedPair,
        whirlpoolFeeBps,
        burnBps,
        twapVolBps: twapVolBps.toString(),
        spotVsFloorDivBps: spotVsFloorDivBps.toString(),
        obsRecorded,
      },
    }
  },

  ManagedSwapExecuted: (r) => {
    const managedPair = r.pubkey()
    const actor = r.pubkey()
    const amountIn = r.u64()
    const amountOut = r.u64()
    const slotRefFeeBps = r.u16()
    const slotRefFeePaid = r.u64()
    const aToB = r.u8()
    return {
      kind: 'SWAP',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor,
      amountIn: u64ToSol(amountIn),
      amountOut: u64ToSol(amountOut),
      toroBurned: 0,
      navAfter: 0,
      feeBps: slotRefFeeBps,
      label: aToB ? 'MANAGED POOL SWAP A->B' : 'MANAGED POOL SWAP B->A',
      detail: `${fmtCleanQty(u64ToSol(amountIn))} -> ${fmtCleanQty(u64ToSol(amountOut))} (PR #1508 fee ${slotRefFeeBps}bp)`,
      fields: {
        managedPair,
        actor,
        amountIn: amountIn.toString(),
        amountOut: amountOut.toString(),
        slotRefFeeBps,
        slotRefFeePaid: slotRefFeePaid.toString(),
        aToB,
      },
    }
  },

  PairCreatorRenounced: (r) => {
    const managedPair = r.pubkey()
    return {
      kind: 'CREATOR_RENOUNCED',
      mint: managedPair,
      symbol: 'PAIR',
      actor: managedPair,
      amountIn: 0,
      amountOut: 0,
      toroBurned: 0,
      navAfter: 0,
      feeBps: 0,
      label: 'PAIR CREATOR RENOUNCED',
      detail: `ManagedPair ${managedPair.slice(0, 8)} creator renounced`,
      fields: { managedPair },
    }
  },

  InventoryRebalanced: (r) => {
    const managedPair = r.pubkey()
    const assetConverted = r.u64()
    const torosolReceived = r.u64()
    const keeperBountyPaid = r.u64()
    const direction = r.u8()
    return {
      kind: 'MANAGE_LIQ',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: managedPair,
      amountIn: u64ToSol(assetConverted),
      amountOut: u64ToSol(torosolReceived),
      toroBurned: 0,
      navAfter: 0,
      feeBps: 0,
      label: direction === 0 ? 'PDA INVENTORY REBALANCE' : 'INVENTORY REBALANCE REV',
      detail: `Converted ${fmtCleanQty(u64ToSol(assetConverted))} -> ${fmtCleanQty(u64ToSol(torosolReceived))} toroSOL${keeperBountyPaid > 0n ? ` (bounty ${fmtCleanQty(u64ToSol(keeperBountyPaid))})` : ''}`,
      fields: {
        managedPair,
        assetConverted: assetConverted.toString(),
        torosolReceived: torosolReceived.toString(),
        keeperBountyPaid: keeperBountyPaid.toString(),
        direction,
      },
    }
  },

  GraphHandled: (r) => {
    const managedPair = r.pubkey()
    const targetWhirlpool = r.pubkey()
    const mode = r.u8() // 0 = depth, 1 = width_expand
    const edgeTier = r.u8() // 0 = member, 1 = empire_263k, 2 = pyth_verified
    const amountRouted = r.u64()
    const depthTotal = r.u64()
    const widthTotal = r.u64()
    const bridgeEdgesCount = r.u16()
    const keeperBounty = r.u64()
    const tierLabel =
      edgeTier === 0 ? 'member' : edgeTier === 1 ? 'empire_263k' : 'pyth_verified'
    const modeLabel = mode === 1 ? 'WIDTH EXPAND' : 'DEPTH COMPOUND'
    return {
      kind: 'GRAPH_HANDLED',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: managedPair,
      amountIn: u64ToSol(amountRouted),
      amountOut: u64ToSol(keeperBounty),
      toroBurned: 0,
      navAfter: 0,
      feeBps: 0,
      label: `50/50 GRAPH ${modeLabel} (${tierLabel})`,
      detail: `Routed ${fmtCleanQty(u64ToSol(amountRouted))} to ${targetWhirlpool.slice(0, 8)} (edges=${bridgeEdgesCount}${keeperBounty > 0n ? `, bounty=${fmtCleanQty(u64ToSol(keeperBounty))}` : ''})`,
      fields: {
        managedPair,
        targetWhirlpool,
        mode,
        edgeTier,
        edgeTierLabel: tierLabel,
        amountRouted: amountRouted.toString(),
        depthTotal: depthTotal.toString(),
        widthTotal: widthTotal.toString(),
        bridgeEdgesCount,
        keeperBounty: keeperBounty.toString(),
      },
    }
  },

  // Exact `wrap.rs` Anchor v2 events (8 structs - synced with toro-protocol/src/wrap.rs!)
  WrappedMintCreated: (r) => {
    const wrapVault = r.pubkey()
    const unwrappedMint = r.pubkey()
    const wrappedMint = r.pubkey()
    const escrow = r.pubkey()
    const creator = r.pubkey()
    const vaultId = r.u64()
    const transferFeeBps = r.u16()
    const unwrapFeeBps = r.u16()
    const wrapReferralBps = r.u16()
    const protocolFeeBps = r.u16()
    const creatorHarvestBps = r.u16()
    const aggroPreset = r.u8()
    const feeLeverMode = r.u8()
    const enableTransferHook = r.u8()
    const launchTorosolBurned = r.u64()
    const aggroName = aggroU8ToName(aggroPreset)
    const feeModeName = feeModeU8ToName(feeLeverMode)
    const toroBurned = u64ToSol(launchTorosolBurned)
    return {
      kind: 'WRAP',
      mint: wrappedMint,
      symbol: `t${wrappedMint.slice(0, 4).toUpperCase()}`,
      actor: creator,
      amountIn: 0,
      amountOut: 0,
      toroBurned,
      navAfter: 1.0,
      feeBps: transferFeeBps,
      label: `PR #694 WRAP CREATED (${aggroName})`,
      detail: `Wrapped ${wrappedMint.slice(0, 8)} over ${unwrappedMint.slice(0, 8)} (${transferFeeBps}bp T22, ${unwrapFeeBps}bp unwrap)`,
      fields: {
        wrapVault,
        unwrappedMint,
        wrappedMint,
        escrow,
        creator,
        vaultId: vaultId.toString(),
        transferFeeBps,
        unwrapFeeBps,
        wrapReferralBps,
        protocolFeeBps,
        creatorHarvestBps,
        aggroPreset: aggroName,
        feeMode: feeModeName,
        enableTransferHook,
        launchTorosolBurned: launchTorosolBurned.toString(),
      },
      assetUpsert: {
        mint: wrappedMint,
        symbol: `t${wrappedMint.slice(0, 4).toUpperCase()}`,
        name: `toroWrap ${wrappedMint.slice(0, 6)}`,
        kind: 'WRAPPED_SPL_T22',
        underlyingMint: unwrappedMint,
        torosolPool: wrapVault,
        aggroPreset: aggroName,
        feeMode: feeModeName,
        currentFeeBps: transferFeeBps,
        navFloor: 1.0,
        spotPrice: 1.0,
        totalToroSolBurned: toroBurned,
        creator,
        liveOnChain: true,
      },
    }
  },

  TokensWrapped: (r) => {
    const wrapVault = r.pubkey()
    const wrappedMint = r.pubkey()
    const user = r.pubkey()
    const referrer = r.pubkey()
    const actualIn = r.u64()
    const userWrappedOut = r.u64()
    const referrerWrappedOut = r.u64()
    const slotRefFeeTaken = r.u64()
    const escrowAfter = r.u64()
    const supplyAfter = r.u64()
    const navAfter = supplyAfter > 0n ? roundNum(Number(escrowAfter) / Number(supplyAfter), 8) : 1.0
    return {
      kind: 'WRAP',
      mint: wrappedMint,
      symbol: wrappedMint.slice(0, 6),
      actor: user,
      amountIn: u64ToSol(actualIn),
      amountOut: u64ToSol(userWrappedOut),
      toroBurned: 0,
      navAfter,
      feeBps: 0,
      label: 'PR #694 WRAP DEPOSIT',
      detail: `Wrapped ${fmtCleanQty(u64ToSol(actualIn))} -> ${fmtCleanQty(u64ToSol(userWrappedOut))} (floor ratio ${navAfter.toFixed(6)})`,
      fields: {
        wrapVault,
        wrappedMint,
        user,
        referrer,
        actualIn: actualIn.toString(),
        userWrappedOut: userWrappedOut.toString(),
        referrerWrappedOut: referrerWrappedOut.toString(),
        slotRefFeeTaken: slotRefFeeTaken.toString(),
        escrowAfter: escrowAfter.toString(),
        supplyAfter: supplyAfter.toString(),
      },
    }
  },

  TokensUnwrapped: (r) => {
    const wrapVault = r.pubkey()
    const wrappedMint = r.pubkey()
    const user = r.pubkey()
    const wrappedBurned = r.u64()
    const grossUnwrapped = r.u64()
    const actualUnwrappedOut = r.u64()
    const retainedFeeUnwrapped = r.u64()
    const slotRefFeeBps = r.u16()
    const escrowAfter = r.u64()
    const supplyAfter = r.u64()
    const navAfter = supplyAfter > 0n ? roundNum(Number(escrowAfter) / Number(supplyAfter), 8) : 1.0
    return {
      kind: 'UNWRAP',
      mint: wrappedMint,
      symbol: wrappedMint.slice(0, 6),
      actor: user,
      amountIn: u64ToSol(wrappedBurned),
      amountOut: u64ToSol(actualUnwrappedOut),
      toroBurned: 0,
      navAfter,
      feeBps: slotRefFeeBps,
      label: 'PR #694 UNWRAP REDEEM',
      detail: `Unwrapped ${fmtCleanQty(u64ToSol(wrappedBurned))} -> ${fmtCleanQty(u64ToSol(actualUnwrappedOut))} (floor ${navAfter.toFixed(6)})`,
      fields: {
        wrapVault,
        wrappedMint,
        user,
        wrappedBurned: wrappedBurned.toString(),
        grossUnwrapped: grossUnwrapped.toString(),
        actualUnwrappedOut: actualUnwrappedOut.toString(),
        retainedFeeUnwrapped: retainedFeeUnwrapped.toString(),
        slotRefFeeBps,
        escrowAfter: escrowAfter.toString(),
        supplyAfter: supplyAfter.toString(),
      },
    }
  },

  WrappedFeesHarvestedAndBurned: (r) => {
    const wrapVault = r.pubkey()
    const wrappedMint = r.pubkey()
    const cranker = r.pubkey()
    const harvestedWrapped = r.u64()
    const burnedWrapped = r.u64()
    const protocolUnwrapped = r.u64()
    const torosolBurnedRaw = r.u64()
    const crankTipWrapped = r.u64()
    const creatorWrapped = r.u64()
    const escrowAfter = r.u64()
    const supplyAfter = r.u64()
    const navAfter = supplyAfter > 0n ? roundNum(Number(escrowAfter) / Number(supplyAfter), 8) : 1.0
    const toroBurned = u64ToSol(torosolBurnedRaw)
    return {
      kind: 'CRANK_60_40',
      mint: wrappedMint,
      symbol: wrappedMint.slice(0, 6),
      actor: cranker,
      amountIn: u64ToSol(harvestedWrapped),
      amountOut: u64ToSol(burnedWrapped),
      toroBurned,
      navAfter,
      feeBps: 0,
      label: 'WRAP FEES HARVEST + BURN',
      detail: burnedWrapped > 0n || toroBurned > 0
        ? `Burned ${[
            burnedWrapped > 0n ? `${fmtCleanQty(u64ToSol(burnedWrapped))} wrapped` : '',
            toroBurned > 0 ? `${fmtCleanQty(toroBurned)} toroSOL` : '',
          ].filter(Boolean).join(' + ')} (floor ${navAfter.toFixed(6)})`
        : `Harvested ${fmtCleanQty(u64ToSol(harvestedWrapped))} wrapped fees (floor ${navAfter.toFixed(6)})`,
      fields: {
        wrapVault,
        wrappedMint,
        cranker,
        harvestedWrapped: harvestedWrapped.toString(),
        burnedWrapped: burnedWrapped.toString(),
        protocolUnwrapped: protocolUnwrapped.toString(),
        torosolBurned: torosolBurnedRaw.toString(),
        crankTipWrapped: crankTipWrapped.toString(),
        creatorWrapped: creatorWrapped.toString(),
        escrowAfter: escrowAfter.toString(),
        supplyAfter: supplyAfter.toString(),
      },
    }
  },

  WsolProtocolFeesFlushed: (r) => {
    const wrapVault = r.pubkey()
    const cranker = r.pubkey()
    const wsolFlushed = r.u64()
    const torosolBurnedRaw = r.u64()
    const totalTorosolBurned = r.u64()
    const toroBurned = u64ToSol(torosolBurnedRaw)
    return {
      kind: 'BURN',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: cranker,
      amountIn: u64ToSol(wsolFlushed),
      amountOut: 0,
      toroBurned,
      navAfter: 0,
      feeBps: 0,
      label: 'WRAP WSOL -> BURNT-TOROSOL',
      detail: `Flushed ${fmtCleanQty(u64ToSol(wsolFlushed))} wSOL -> burned ${fmtCleanQty(toroBurned)} toroSOL`,
      fields: {
        wrapVault,
        cranker,
        wsolFlushed: wsolFlushed.toString(),
        torosolBurned: torosolBurnedRaw.toString(),
        totalTorosolBurned: totalTorosolBurned.toString(),
      },
    }
  },

  ProtocolFeesAuctionedToToroSolBurn: (r) => {
    const wrapVault = r.pubkey()
    const unwrappedMint = r.pubkey()
    const buyer = r.pubkey()
    const torosolBurnedRaw = r.u64()
    const tokensClaimed = r.u64()
    const nextStartPriceTorosol = r.u64()
    const totalTorosolBurned = r.u64()
    const toroBurned = u64ToSol(torosolBurnedRaw)
    return {
      kind: 'BURN',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: buyer,
      amountIn: toroBurned,
      amountOut: u64ToSol(tokensClaimed),
      toroBurned,
      navAfter: 0,
      feeBps: 0,
      label: 'DUTCH AUCTION -> BURNT-TOROSOL',
      detail: `Auction burned ${fmtCleanQty(toroBurned)} toroSOL for ${fmtCleanQty(u64ToSol(tokensClaimed))} fees`,
      fields: {
        wrapVault,
        unwrappedMint,
        buyer,
        torosolBurned: torosolBurnedRaw.toString(),
        tokensClaimed: tokensClaimed.toString(),
        nextStartPriceTorosol: nextStartPriceTorosol.toString(),
        totalTorosolBurned: totalTorosolBurned.toString(),
      },
    }
  },

  WrapFeeLeversUpdated: (r) => {
    const wrapVault = r.pubkey()
    const wrappedMint = r.pubkey()
    const actor = r.pubkey()
    const transferFeeBps = r.u16()
    const unwrapFeeBps = r.u16()
    const referralFeeBps = r.u16()
    const creatorHarvestBps = r.u16()
    const twapVolBps = r.u16()
    const keeperBountyPaid = r.u64()
    const isCreatorOverride = r.u8()
    return {
      kind: 'FEE_LEVER',
      mint: wrappedMint,
      symbol: wrappedMint.slice(0, 6),
      actor,
      amountIn: 0,
      amountOut: u64ToSol(keeperBountyPaid),
      toroBurned: 0,
      navAfter: 0,
      feeBps: transferFeeBps,
      label: `WRAP FEE LEVER ${transferFeeBps}bp`,
      detail: `T22 ${transferFeeBps}bp, unwrap ${unwrapFeeBps}bp, ref ${referralFeeBps}bp (TWAP vol ${twapVolBps}bp)`,
      fields: {
        wrapVault,
        wrappedMint,
        actor,
        transferFeeBps,
        unwrapFeeBps,
        referralFeeBps,
        creatorHarvestBps,
        twapVolBps,
        keeperBountyPaid: keeperBountyPaid.toString(),
        isCreatorOverride,
      },
    }
  },

  WrapCreatorRenounced: (r) => {
    const wrapVault = r.pubkey()
    const previousCreator = r.pubkey()
    const zeroedCreatorHarvest = r.u8()
    return {
      kind: 'CREATOR_RENOUNCED',
      mint: wrapVault,
      symbol: 'WRAP',
      actor: previousCreator,
      amountIn: 0,
      amountOut: 0,
      toroBurned: 0,
      navAfter: 0,
      feeBps: 0,
      label: 'WRAP CREATOR RENOUNCED',
      detail: `WrapVault ${wrapVault.slice(0, 8)} creator renounced (zeroed=${zeroedCreatorHarvest})`,
      fields: { wrapVault, previousCreator, zeroedCreatorHarvest },
    }
  },

  // Exact `router.rs` Anchor v2 events (5 structs - synced with toro-protocol/src/router.rs!)
  RouterConfigInitialized: (r) => {
    const creator = r.pubkey()
    const aggroPreset = r.u8()
    const mode = r.u8()
    const initialFeeBps = r.u16()
    const maxFeeBps = r.u16()
    const aggroName = aggroU8ToName(aggroPreset)
    return {
      kind: 'PROTOCOL_INIT',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: creator,
      amountIn: 0,
      amountOut: 0,
      toroBurned: 0,
      navAfter: 0,
      feeBps: initialFeeBps,
      label: `ROUTER INIT (${aggroName})`,
      detail: `Permissionless Router initialized (${initialFeeBps}..${maxFeeBps}bp, mode=${feeModeU8ToName(mode)})`,
      fields: { creator, aggroPreset: aggroName, mode: feeModeU8ToName(mode), initialFeeBps, maxFeeBps },
    }
  },

  RouterSwapEvent: (r) => {
    const routeKind = r.u8()
    const actor = r.pubkey()
    const inputMint = r.pubkey()
    const outputMint = r.pubkey()
    const amountIn = r.u64()
    const amountOut = r.u64()
    const routerFeeLamports = r.u64()
    const slotRefBps = r.u16()
    const torosolBurnedRaw = r.u64()
    const toroBurned = u64ToSol(torosolBurnedRaw)
    const isToro = inputMint === ADDR.TORO_MINT || outputMint === ADDR.TORO_MINT
    return {
      kind: 'ROUTER_SWAP',
      mint: isToro ? ADDR.TORO_MINT : outputMint,
      symbol: isToro ? 'toroSOL' : outputMint.slice(0, 6),
      actor,
      amountIn: u64ToSol(amountIn),
      amountOut: u64ToSol(amountOut),
      toroBurned,
      navAfter: 0,
      feeBps: slotRefBps,
      label: `ROUTER SWAP (KIND #${routeKind})`,
      detail: `${fmtCleanQty(u64ToSol(amountIn))} -> ${fmtCleanQty(u64ToSol(amountOut))} (${toroBurned > 0 ? `burned ${fmtCleanQty(toroBurned)} toroSOL, ` : ''}PR #1508 ${slotRefBps}bp)`,
      fields: {
        routeKind,
        actor,
        inputMint,
        outputMint,
        amountIn: amountIn.toString(),
        amountOut: amountOut.toString(),
        routerFeeLamports: routerFeeLamports.toString(),
        slotRefBps,
        torosolBurned: torosolBurnedRaw.toString(),
      },
    }
  },

  RouterFeeLeverUpdated: (r) => {
    const actor = r.pubkey()
    const newBps = r.u16()
    const twapVolBps = r.u16()
    const observed = r.u8()
    const mode = r.u8()
    return {
      kind: 'FEE_LEVER',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor,
      amountIn: 0,
      amountOut: 0,
      toroBurned: 0,
      navAfter: 0,
      feeBps: newBps,
      label: `ROUTER FEE LEVER ${newBps}bp`,
      detail: `Router AutoTwap fee -> ${newBps}bp (TWAP vol ${twapVolBps}bp, mode=${feeModeU8ToName(mode)})`,
      fields: { actor, newBps, twapVolBps, observed, mode: feeModeU8ToName(mode) },
    }
  },

  RouterSinkBurnEvent: (r) => {
    const solDeposited = r.u64()
    const torosolBurnedRaw = r.u64()
    const totalRouterTorosolBurned = r.u64()
    const toroBurned = u64ToSol(torosolBurnedRaw)
    return {
      kind: 'BURN',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: TORO_PROTOCOL_PROGRAM_ID,
      amountIn: u64ToSol(solDeposited),
      amountOut: 0,
      toroBurned,
      navAfter: 0,
      feeBps: 0,
      label: 'ROUTER SINK -> BURNT-TOROSOL',
      detail: `Router sink deposited ${fmtCleanQty(u64ToSol(solDeposited))} SOL -> burned ${fmtCleanQty(toroBurned)} toroSOL`,
      fields: {
        solDeposited: solDeposited.toString(),
        torosolBurned: torosolBurnedRaw.toString(),
        totalRouterTorosolBurned: totalRouterTorosolBurned.toString(),
      },
    }
  },

  RouterQuoteResult: (r) => {
    const routeKind = r.u8()
    const amountIn = r.u64()
    const quotedOut = r.u64()
    const routerFeeLamports = r.u64()
    const referralFeeTokens = r.u64()
    return {
      kind: 'ROUTER_SWAP',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: TORO_PROTOCOL_PROGRAM_ID,
      amountIn: u64ToSol(amountIn),
      amountOut: u64ToSol(quotedOut),
      toroBurned: 0,
      navAfter: 0,
      feeBps: 0,
      label: `ROUTER QUOTE (KIND #${routeKind})`,
      detail: `Quoted ${fmtCleanQty(u64ToSol(amountIn))} -> ${fmtCleanQty(u64ToSol(quotedOut))}`,
      fields: {
        routeKind,
        amountIn: amountIn.toString(),
        quotedOut: quotedOut.toString(),
        routerFeeLamports: routerFeeLamports.toString(),
        referralFeeTokens: referralFeeTokens.toString(),
      },
    }
  },
}

// Precompute discriminator lookup map once per isolate
const DISCRIMINATOR_TO_EVENT = new Map<string, { eventName: string; decode: EventFieldDecoder }>()
for (const [eventName, decode] of Object.entries(EVENT_DECODERS)) {
  const hex = bytesToHex(anchorEventDiscriminator(eventName))
  DISCRIMINATOR_TO_EVENT.set(hex, { eventName, decode })
}

/**
 * Decode raw event payload bytes starting with the 8-byte Anchor event discriminator.
 */
export function decodeAnchorEventPayload(
  payload: Uint8Array,
  decodeSource: 'emit_cpi' | 'emit',
): DecodedAnchorEvent | null {
  if (payload.length < 8) return null
  const discHex = bytesToHex(payload.subarray(0, 8))
  const entry = DISCRIMINATOR_TO_EVENT.get(discHex)
  if (!entry) return null
  try {
    const decoded = entry.decode(new BinaryReader(payload, 8))
    return {
      eventName: entry.eventName,
      decodeSource,
      discriminatorHex: discHex,
      ...decoded,
    }
  } catch {
    return null
  }
}

/**
 * Decode a truncation-proof Anchor self-CPI (`emit_cpi!`) inner instruction payload:
 * `[EVENT_IX_TAG_LE (8B) || event_discriminator (8B) || event_data]`
 */
export function decodeSelfCpiInstructionBytes(ixBytes: Uint8Array): DecodedAnchorEvent | null {
  if (ixBytes.length < 16) return null
  if (!bytesEqualAt(ixBytes, 0, EVENT_IX_TAG_LE)) return null
  return decodeAnchorEventPayload(ixBytes.subarray(8), 'emit_cpi')
}

/**
 * Decode standard Anchor `emit!` events from `meta.logMessages` (`Program data: <b64>`).
 * Tracks invoke stack so only events emitted by `programId` (default `TORO_PROTOCOL_PROGRAM_ID`) match.
 */
export function decodeAnchorLogEvents(
  logs: string[],
  programId = TORO_PROTOCOL_PROGRAM_ID,
): DecodedAnchorEvent[] {
  const stack: string[] = []
  const out: DecodedAnchorEvent[] = []
  for (const line of logs) {
    if (typeof line !== 'string') continue
    if (line.startsWith('Program ')) {
      if (line.startsWith('Program data: ')) {
        const activeProg = stack[stack.length - 1]
        if (!programId || !activeProg || activeProg === programId) {
          const b64 = line.slice('Program data: '.length).trim()
          try {
            const bytes = base64ToBytes(b64)
            const ev = decodeAnchorEventPayload(bytes, 'emit')
            if (ev) out.push(ev)
          } catch {
            // Skip non-base64 / unrelated program data
          }
        }
        continue
      }
      const invokeMatch = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) invoke \[\d+\]/.exec(line)
      if (invokeMatch) {
        stack.push(invokeMatch[1]!)
        continue
      }
      if (line.includes(' success') || line.includes(' failed:')) {
        if (stack.length > 0) stack.pop()
      }
    }
  }
  return out
}

/**
 * Extract all truncation-proof Anchor self-CPI (`emit_cpi!`) events from a transaction's
 * `meta.innerInstructions` (supports both Solana RPC `jsonParsed` AND Helius Enhanced webhook shapes).
 */
export function decodeSelfCpiEventsFromTx(
  tx: any,
  programId = TORO_PROTOCOL_PROGRAM_ID,
): DecodedAnchorEvent[] {
  const out: DecodedAnchorEvent[] = []
  const accountKeys: string[] = extractAccountKeys(tx)

  const inspectIx = (ix: any) => {
    if (!ix || typeof ix !== 'object') return
    let ixProg = ''
    if (typeof ix.programId === 'string') {
      ixProg = ix.programId
    } else if (typeof ix.programIdIndex === 'number' && accountKeys[ix.programIdIndex]) {
      ixProg = accountKeys[ix.programIdIndex]!
    }
    if (programId && ixProg && ixProg !== programId) return
    if (typeof ix.data !== 'string' || !ix.data) return

    let bytes: Uint8Array | null = null
    try {
      bytes = bs58Decode(ix.data)
    } catch {
      try {
        bytes = base64ToBytes(ix.data)
      } catch {
        bytes = null
      }
    }
    if (!bytes) return
    const decoded = decodeSelfCpiInstructionBytes(bytes)
    if (decoded) out.push(decoded)
  }

  // Standard Solana RPC shape: tx.meta.innerInstructions[].instructions[]
  const innerGroups = tx?.meta?.innerInstructions ?? tx?.transaction?.meta?.innerInstructions ?? []
  if (Array.isArray(innerGroups)) {
    for (const grp of innerGroups) {
      const ixs = grp?.instructions
      if (Array.isArray(ixs)) {
        for (const ix of ixs) inspectIx(ix)
      }
    }
  }

  // Helius Enhanced Webhook shape: tx.instructions[].innerInstructions[]
  if (Array.isArray(tx?.instructions)) {
    for (const topIx of tx.instructions) {
      inspectIx(topIx)
      if (Array.isArray(topIx?.innerInstructions)) {
        for (const subIx of topIx.innerInstructions) inspectIx(subIx)
      }
    }
  }

  return out
}

function extractAccountKeys(tx: any): string[] {
  const keys =
    tx?.transaction?.message?.accountKeys ??
    tx?.message?.accountKeys ??
    []
  const base = Array.isArray(keys)
    ? keys.map((k: any) => (typeof k === 'string' ? k : String(k?.pubkey ?? '')))
    : []
  const loadedW: string[] = Array.isArray(tx?.meta?.loadedAddresses?.writable)
    ? tx.meta.loadedAddresses.writable
    : []
  const loadedR: string[] = Array.isArray(tx?.meta?.loadedAddresses?.readonly)
    ? tx.meta.loadedAddresses.readonly
    : []
  // Helius enhanced transactions carry no message.accountKeys: read accountData and instruction program ids instead,
  // so Orca/aggregator swaps are still recognised as swaps (not plain transfers).
  const enhanced: string[] = []
  if (Array.isArray(tx?.accountData)) {
    for (const a of tx.accountData) if (a?.account) enhanced.push(String(a.account))
  }
  const walkIx = (ixs: any) => {
    if (!Array.isArray(ixs)) return
    for (const ix of ixs) {
      if (typeof ix?.programId === 'string') enhanced.push(ix.programId)
      if (Array.isArray(ix?.accounts)) for (const a of ix.accounts) if (typeof a === 'string') enhanced.push(a)
      walkIx(ix?.innerInstructions)
    }
  }
  walkIx(tx?.instructions)
  return [...base, ...loadedW, ...loadedR, ...enhanced]
}

// ---------------------------------------------------------------------------
// Live Mainnet `toroSOL` + Anchor v2 Unified Transaction Parser
// ---------------------------------------------------------------------------

export interface DecodedTransactionResult {
  events: StoredProtocolEvent[]
  assetUpserts: Array<Partial<StoredLaunchedAsset> & { mint: string }>
  candleTick?: {
    mint: string
    blockTime: number
    spotSol: number
    navFloorSol: number
    volSol: number
    volUsd: number
    isBurn: boolean
    isSwap: boolean
  }
}

export function decodeSolanaTransaction(
  tx: any,
  opts: { fallbackSignature?: string; solUsd?: number; currentNavSol?: number } = {},
): DecodedTransactionResult {
  const sig = String(
    tx?.signature ??
      tx?.transaction?.signatures?.[0] ??
      opts.fallbackSignature ??
      '',
  ).trim()
  if (!sig) return { events: [], assetUpserts: [] }

  // Skip failed transactions
  if (tx?.meta?.err || tx?.transactionError) {
    return { events: [], assetUpserts: [] }
  }

  const slot = Math.max(0, Math.floor(safeFinite(tx?.slot, 0)))
  const blockTime = Math.max(
    1,
    Math.floor(safeFinite(tx?.blockTime ?? tx?.timestamp, Math.floor(Date.now() / 1000))),
  )
  const solUsd = safeNonNeg(opts.solUsd, 0) // unknown price: USD volume is not estimated
  const currentNavSol = safeNonNeg(opts.currentNavSol, 0)

  const logs: string[] = Array.isArray(tx?.meta?.logMessages)
    ? tx.meta.logMessages
    : Array.isArray(tx?.transaction?.meta?.logMessages)
      ? tx.transaction.meta.logMessages
      : []

  // 1. Decode Anchor v2 events via BOTH self-CPI (`emit_cpi!`) AND `Program data:` (`emit!`)
  // Deduplicate identical (discriminatorHex + fields) preferring `emit_cpi` (truncation-proof!)
  const selfCpiDecoded = decodeSelfCpiEventsFromTx(tx)
  const logDecoded = decodeAnchorLogEvents(logs)

  const combinedAnchor: DecodedAnchorEvent[] = []
  const seenKeys = new Set<string>()
  for (const ev of [...selfCpiDecoded, ...logDecoded]) {
    const dedupKey = `${ev.discriminatorHex}|${JSON.stringify(ev.fields)}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)
    combinedAnchor.push(ev)
  }

  const events: StoredProtocolEvent[] = []
  const assetUpserts: Array<Partial<StoredLaunchedAsset> & { mint: string }> = []

  for (let i = 0; i < combinedAnchor.length; i++) {
    const ev = combinedAnchor[i]!
    const isToroEvent = ev.mint === ADDR.TORO_MINT
    events.push({
      sig,
      ixIndex: i,
      slot,
      blockTime,
      kind: ev.kind,
      decodeSource: ev.decodeSource,
      mint: ev.mint,
      symbol: ev.symbol,
      actor: ev.actor,
      amountIn: ev.amountIn,
      amountOut: ev.amountOut,
      toroBurned: ev.toroBurned,
      // CRITICAL: NEVER stamp toroSOL's currentNavSol (~2.23) onto non-toroSOL mints!
      navAfter: ev.navAfter > 0 ? ev.navAfter : isToroEvent ? currentNavSol : 0,
      feeBps: ev.feeBps,
      label: ev.label,
      detail: ev.detail,
      rawJson: JSON.stringify({ eventName: ev.eventName, decodeSource: ev.decodeSource, ...ev.fields }),
    })
    if (ev.assetUpsert) {
      assetUpserts.push({ ...ev.assetUpsert, createdSlot: slot })
    }
  }

  // Derive per-mint candle tick from Anchor events first (never from non-price admin/lever events,
  // and NEVER falling back to toroSOL's currentNavSol for a non-toroSOL mint!).
  const NON_PRICE_KINDS = new Set([
    'FEE_LEVER',
    'PAIR_INIT',
    'PAIR_BOOTSTRAP',
    'RANGE_MANAGE',
    'MANAGE_LIQ',
    'CREATOR_RENOUNCED',
    'PROTOCOL_INIT',
    'GRAPH_HANDLED',
  ])
  let anchorCandleTick: DecodedTransactionResult['candleTick']
  for (const ev of events) {
    if (NON_PRICE_KINDS.has(ev.kind)) continue
    const isToroEvent = ev.mint === ADDR.TORO_MINT
    const isBurn = ev.toroBurned > 0 || ev.kind === 'BURN' || ev.kind === 'CRANK_60_40'
    const isSwap = ev.kind === 'SWAP' || ev.kind === 'ROUTER_SWAP'
    if (ev.navAfter > 0 || (isToroEvent && (isBurn || isSwap))) {
      const spot = ev.navAfter > 0 ? ev.navAfter : isToroEvent ? currentNavSol : 0
      const volSol = isSwap ? ev.amountIn : ev.toroBurned * (spot || 1)
      if (spot > 0) {
        anchorCandleTick = {
          mint: ev.mint,
          blockTime,
          spotSol: spot,
          navFloorSol: ev.navAfter > 0 ? ev.navAfter : isToroEvent ? currentNavSol || spot : spot,
          volSol: safeNonNeg(volSol, 0),
          volUsd: roundNum(safeNonNeg(volSol, 0) * solUsd, 4),
          isBurn,
          isSwap,
        }
        break
      }
    }
  }

  // 2. Parse live mainnet `toroSOL` facts (Token-2022 Burn/Withheld, StakePool Deposit/Withdraw/Crank, Orca Swaps)
  const mainnetFact = parseLiveToroSolMainnetFact(sig, tx, logs, slot, blockTime, solUsd, currentNavSol)
  if (mainnetFact) {
    // Only append tx_parse event if Anchor events didn't already cover this tx
    if (events.length === 0) {
      events.push(mainnetFact.event)
    }
    return {
      events,
      assetUpserts,
      // Prefer a decoded non-toroSOL Anchor event's real navAfter tick over the toroSOL sink leg!
      candleTick: anchorCandleTick ?? mainnetFact.candleTick,
    }
  }

  return { events, assetUpserts, candleTick: anchorCandleTick }
}

function parseLiveToroSolMainnetFact(
  sig: string,
  tx: any,
  logs: string[],
  slot: number,
  blockTime: number,
  solUsd: number,
  currentNavSol: number,
): { event: StoredProtocolEvent; candleTick?: DecodedTransactionResult['candleTick'] } | null {
  const accountKeys = extractAccountKeys(tx)
  const actor = String(tx?.feePayer ?? accountKeys[0] ?? '')
  const logStr = logs.join('\n')

  // Support Helius Enhanced Webhook tokenTransfers / nativeTransfers AND RPC pre/postTokenBalances
  let toroDelta = 0
  let toroBurnedDirect = 0
  let toroBurnedFromTopIx = 0
  let solLeg = 0

  // Parse top-level jsonParsed T22 burn / burnChecked instructions for ADDR.TORO_MINT.
  // This captures exact 60/40 NAV-accreting burns even when WithdrawWithheld + BurnChecked
  // happen in the same tx (where postBalance - preBalance == 0), while excluding SP12tWFx
  // inner WithdrawSol burns (which are SOL redemptions, not pure supply burns).
  const topIxs: any[] = tx?.transaction?.message?.instructions ?? []
  for (const ix of topIxs) {
    const parsedType = ix?.parsed?.type
    if (parsedType !== 'burn' && parsedType !== 'burnChecked') continue
    const info = ix?.parsed?.info
    if (!info || info.mint !== ADDR.TORO_MINT) continue
    const uiAmt = safeNonNeg(info?.tokenAmount?.uiAmount, 0)
    if (uiAmt > 0) {
      toroBurnedFromTopIx += uiAmt
    } else if (info?.amount !== undefined) {
      const raw = Number(info.amount)
      if (Number.isFinite(raw) && raw > 0) toroBurnedFromTopIx += raw / 1e9
    }
  }

  if (Array.isArray(tx?.tokenTransfers) && tx.tokenTransfers.length > 0) {
    for (const tr of tx.tokenTransfers) {
      if (tr?.mint === ADDR.TORO_MINT) {
        const amt = safeNonNeg(tr?.tokenAmount, 0)
        if (!tr?.toUserAccount && !tr?.toTokenAccount) {
          toroBurnedDirect += amt
        }
        if (tr?.toUserAccount === actor) toroDelta += amt
        else if (tr?.fromUserAccount === actor) toroDelta -= amt
        else if (Math.abs(amt) > Math.abs(toroDelta)) toroDelta = amt
      } else if (tr?.mint === ADDR.WSOL_MINT) {
        solLeg = Math.max(solLeg, safeNonNeg(tr?.tokenAmount, 0))
      }
    }
    if (Array.isArray(tx?.nativeTransfers)) {
      for (const nt of tx.nativeTransfers) {
        const s = safeNonNeg(nt?.amount, 0) / 1e9
        if (s > solLeg) solLeg = s
      }
    }
  } else {
    const preToks: any[] = tx?.meta?.preTokenBalances ?? []
    const postToks: any[] = tx?.meta?.postTokenBalances ?? []
    let maxToroDelta = 0
    let actorToroDelta = 0
    let totalPreToro = 0
    let totalPostToro = 0
    const preMap = new Map<number, number>()
    for (const b of preToks) {
      if (b?.mint === ADDR.TORO_MINT) {
        const amt = safeNonNeg(b?.uiTokenAmount?.uiAmount, 0)
        preMap.set(Number(b.accountIndex), amt)
        totalPreToro += amt
      }
    }
    const seenIdx = new Set<number>()
    for (const b of postToks) {
      if (b?.mint === ADDR.TORO_MINT) {
        const idx = Number(b.accountIndex)
        const amt = safeNonNeg(b?.uiTokenAmount?.uiAmount, 0)
        seenIdx.add(idx)
        totalPostToro += amt
        const diff = amt - (preMap.get(idx) ?? 0)
        if (Math.abs(diff) > Math.abs(maxToroDelta)) maxToroDelta = diff
        if (b?.owner === actor) actorToroDelta += diff
      }
    }
    for (const [idx, pre] of preMap) {
      if (!seenIdx.has(idx)) {
        const diff = -pre
        if (Math.abs(diff) > Math.abs(maxToroDelta)) maxToroDelta = diff
      }
    }
    if (totalPreToro > totalPostToro + 1e-7) {
      toroBurnedDirect = totalPreToro - totalPostToro
    }
    toroDelta = actorToroDelta !== 0 ? actorToroDelta : maxToroDelta

    // Check WSOL token deltas + native SOL balance delta
    const preWsol = new Map<number, number>()
    for (const b of preToks) {
      if (b?.mint === ADDR.WSOL_MINT) preWsol.set(Number(b.accountIndex), safeNonNeg(b?.uiTokenAmount?.uiAmount, 0))
    }
    for (const b of postToks) {
      if (b?.mint === ADDR.WSOL_MINT) {
        const diff = Math.abs(safeNonNeg(b?.uiTokenAmount?.uiAmount, 0) - (preWsol.get(Number(b.accountIndex)) ?? 0))
        if (diff > solLeg) solLeg = diff
      }
    }
    const preSol0 = safeNonNeg(tx?.meta?.preBalances?.[0], 0) / 1e9
    const postSol0 = safeNonNeg(tx?.meta?.postBalances?.[0], 0) / 1e9
    const nativeDiff = Math.abs(postSol0 - preSol0)
    if (nativeDiff > solLeg) solLeg = nativeDiff
  }

  const txType = String(tx?.type ?? '').toUpperCase()
  const touchesToro =
    toroDelta !== 0 ||
    toroBurnedDirect > 0 ||
    accountKeys.includes(ADDR.TORO_MINT) ||
    accountKeys.includes(ADDR.STAKE_POOL) ||
    accountKeys.includes(ADDR.ORCA_SOL_POOL)
  if (!touchesToro) return null

  const hasBurn =
    txType === 'BURN' ||
    toroBurnedFromTopIx > 0 ||
    logStr.includes('Instruction: Burn') ||
    logStr.includes('BurnChecked')
  const hasWithheld =
    logStr.includes('WithdrawWithheld') || logStr.includes('HarvestWithheld')
  const txSource = String(tx?.source ?? '').toUpperCase()
  // Enhanced (Helius) transactions carry no logs. Infer a swap from the legs only then, and never for a liquidity
  // change or a fee collection: those move both legs through the pool too, and would be counted as trade volume.
  const inferSwap =
    !logStr &&
    !/LIQUIDITY|POSITION|FEE|REWARD|STAKE|BURN|MINT/.test(txType) &&
    (accountKeys.includes(ADDR.ORCA_SOL_POOL) || txSource === 'ORCA' || txSource === 'JUPITER') &&
    Math.abs(toroDelta) > 0.000001 &&
    solLeg > 0.0005
  const hasSwap =
    txType === 'SWAP' ||
    logStr.includes('Instruction: Swap') ||
    logStr.includes('TwoHopSwap') ||
    inferSwap
  const hasDepositSol = logStr.includes('Instruction: DepositSol')
  const hasWithdraw =
    logStr.includes('Instruction: WithdrawSol') || logStr.includes('WithdrawStake')
  const hasLpMutation =
    logStr.includes('IncreaseLiquidity') ||
    logStr.includes('DecreaseLiquidity') ||
    logStr.includes('OpenPosition') ||
    logStr.includes('ClosePosition')
  const hasFeeLever =
    logStr.includes('Instruction: SetFeeRate') || logStr.includes('SetTransferFee')
  const hasStakeCrank =
    logStr.includes('UpdateStakePoolBalance') || logStr.includes('UpdateValidatorListBalance')
  // Distinguish pure NAV-accreting top-level burns from SP12tWFx WithdrawSol inner redemption burns
  const hasDirectBurn = toroBurnedFromTopIx > 0 || (hasBurn && !hasWithdraw)

  const absToro = Math.abs(toroDelta)
  let kind = 'SWAP'
  let label = 'MAINNET TOROSOL PULSE'
  let detail = absToro > 0 ? `${fmtCleanQty(absToro)} toroSOL` : 'toroSOL mainnet tx'
  let amountIn = solLeg
  let amountOut = absToro
  let toroBurned = 0
  let feeBps = 0 // none recorded

  if (hasDirectBurn && hasWithheld) {
    kind = 'CRANK_60_40'
    toroBurned =
      toroBurnedFromTopIx > 0
        ? toroBurnedFromTopIx
        : toroBurnedDirect > 0
          ? toroBurnedDirect
          : absToro
    label = 'T22 FEE SWEEP + 60/40 BURN'
    detail = toroBurned > 0 ? `Burned ${fmtCleanQty(toroBurned)} toroSOL from withheld fees + NAV crank` : 'Withheld T22 fee sweep + NAV crank'
    amountIn = toroBurned
    amountOut = solLeg
  } else if (hasWithheld && hasWithdraw) {
    kind = 'REDEEM'
    label = 'T22 FEE SWEEP -> SOL'
    detail = solLeg >= 0.0001 ? `Swept withheld toroSOL fees -> ${fmtCleanQty(solLeg)} SOL (StakePool redeem)` : 'Swept withheld toroSOL fees (StakePool redeem)'
    amountIn = absToro
    amountOut = solLeg
    feeBps = 50
  } else if (hasDirectBurn) {
    kind = 'BURN'
    toroBurned =
      toroBurnedFromTopIx > 0
        ? toroBurnedFromTopIx
        : toroBurnedDirect > 0
          ? toroBurnedDirect
          : absToro
    label = 'BURN TO NAV FLOOR'
    detail = toroBurned > 0
      ? `Permanently burned ${fmtCleanQty(toroBurned)} toroSOL${hasStakeCrank ? ' + StakePool crank' : ''}`
      : `Burn to NAV floor${hasStakeCrank ? ' + StakePool crank' : ''}`
    amountIn = toroBurned
    amountOut = 0
  } else if (hasDepositSol) {
    kind = 'MINT'
    label = 'DIRECT 0% NAV MINT'
    detail =
      solLeg >= 0.0001 && absToro >= 0.000001
        ? `${fmtCleanQty(solLeg)} SOL -> ${fmtCleanQty(absToro)} toroSOL`
        : absToro >= 0.000001
          ? `Minted ${fmtCleanQty(absToro)} toroSOL (0% NAV)`
          : solLeg >= 0.0001
            ? `Deposited ${fmtCleanQty(solLeg)} SOL (0% NAV)`
            : 'Direct 0% NAV mint'
    amountIn = solLeg
    amountOut = absToro
    feeBps = 0
  } else if (hasWithdraw) {
    kind = 'REDEEM'
    label = 'NATIVE STAKE REDEEM'
    detail =
      absToro >= 0.000001 && solLeg >= 0.0001
        ? `${fmtCleanQty(absToro)} toroSOL -> ${fmtCleanQty(solLeg)} SOL`
        : solLeg >= 0.0001
          ? `Redeemed ${fmtCleanQty(solLeg)} SOL`
          : absToro >= 0.000001
            ? `Redeemed ${fmtCleanQty(absToro)} toroSOL`
            : 'Native StakePool redeem'
    amountIn = absToro
    amountOut = solLeg
    feeBps = 50
  } else if (hasFeeLever) {
    kind = 'FEE_LEVER'
    label = 'ORCA / T22 FEE LEVER ADJUST'
    detail = 'Adaptive MostAggro fee lever update on mainnet'
    feeBps = 30
  } else if (hasSwap) {
    kind = 'SWAP'
    const isBuy = toroDelta >= 0
    label = isBuy ? 'ORCA WHIRLPOOL BUY' : 'ORCA WHIRLPOOL SELL'
    if (absToro >= 0.0001 && solLeg >= 0.0001) {
      detail = `${fmtCleanQty(absToro)} toroSOL (${fmtCleanQty(solLeg)} SOL)`
    } else if (solLeg >= 0.0001) {
      detail = `Orca swap (${fmtCleanQty(solLeg)} SOL)`
    } else if (absToro >= 0.000001) {
      detail = `${fmtCleanQty(absToro)} toroSOL swap`
    } else {
      return null
    }
    amountIn = isBuy ? solLeg : absToro
    amountOut = isBuy ? absToro : solLeg
    feeBps = 30
  } else if (hasStakeCrank) {
    kind = 'CRANK_60_40'
    label = 'SANCTUM NAV CRANK'
    detail = 'Updated validator & StakePool NAV ledger'
    feeBps = 0
  } else {
    if (absToro < 0.000001) return null
    // Plain wallet-to-wallet transfer: not a trade, so it must not count as a swap bar.
    kind = 'TRANSFER'
    label = 'TOROSOL TRANSFER'
    detail = `${fmtCleanQty(absToro)} toroSOL transfer (T22 burn fee accrued)`
  }

  // Implied spot SOL/toroSOL for pure swaps only (never multi-leg LP/sweep/mint/redeem txs!).
  // Tight 0.85x..1.25x NAV sanity band prevents multi-hop keeper SOL legs from creating fake wick spikes.
  let impliedSpot = 0
  if (
    hasSwap &&
    !hasWithheld &&
    !hasDepositSol &&
    !hasWithdraw &&
    !hasLpMutation &&
    Math.abs(toroDelta) > 0.0005 &&
    solLeg > 0.0005
  ) {
    const rawSpot = solLeg / Math.abs(toroDelta)
    const ref = currentNavSol // 0 here means no live NAV was read, so there is nothing to sanity-check against
    if (ref > 0 && rawSpot >= ref * 0.85 && rawSpot <= ref * 1.25) {
      impliedSpot = roundNum(rawSpot, 8)
    }
  }

  const navAfter = currentNavSol > 0 ? roundNum(currentNavSol, 8) : 0
  const event: StoredProtocolEvent = {
    sig,
    ixIndex: 0,
    slot,
    blockTime,
    kind,
    decodeSource: 'tx_parse',
    mint: ADDR.TORO_MINT,
    symbol: 'toroSOL',
    actor,
    amountIn: roundNum(safeNonNeg(amountIn, 0), 8),
    amountOut: roundNum(safeNonNeg(amountOut, 0), 8),
    toroBurned: roundNum(safeNonNeg(toroBurned, 0), 8),
    navAfter,
    feeBps,
    label,
    detail,
    rawJson: JSON.stringify({
      txType: txType || undefined,
      toroDelta: roundNum(toroDelta, 8),
      solLeg: roundNum(solLeg, 8),
      hasBurn,
      hasSwap,
      hasWithheld,
      hasStakeCrank,
    }),
  }

  let candleTick: DecodedTransactionResult['candleTick']
  const priceForCandle = impliedSpot > 0 ? impliedSpot : navAfter
  if (priceForCandle > 0 && (hasSwap || hasBurn || hasDepositSol || hasWithdraw)) {
    const volSol = solLeg > 0 ? solLeg : Math.abs(toroDelta) * priceForCandle
    candleTick = {
      mint: ADDR.TORO_MINT,
      blockTime,
      spotSol: priceForCandle,
      navFloorSol: navAfter > 0 ? navAfter : priceForCandle,
      volSol: roundNum(safeNonNeg(volSol, 0), 8),
      volUsd: roundNum(safeNonNeg(volSol, 0) * solUsd, 4),
      isBurn: hasDirectBurn || toroBurned > 0,
      isSwap: hasSwap,
    }
  }

  return { event, candleTick }
}

/**
 * Helper used by tests & tooling to encode a mock Anchor `emit!` or `emit_cpi!` payload
 * for any event in `EVENT_DECODERS` (bit-exact with Anchor v2's `Event::try_write_data`).
 */
export function buildSelfCpiInstructionData(eventName: string, bodyBytes: Uint8Array): Uint8Array {
  const disc = anchorEventDiscriminator(eventName)
  const out = new Uint8Array(EVENT_IX_TAG_LE.length + disc.length + bodyBytes.length)
  out.set(EVENT_IX_TAG_LE, 0)
  out.set(disc, EVENT_IX_TAG_LE.length)
  out.set(bodyBytes, EVENT_IX_TAG_LE.length + disc.length)
  return out
}
