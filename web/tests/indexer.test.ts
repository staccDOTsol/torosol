import { beforeEach, describe, expect, test } from 'bun:test'
import {
  ADDR,
  bytesToBase64,
  concatBytes,
  writeU64LE,
  type WorkerEnv,
} from '../functions/api/_shared'
import {
  bs58Encode,
  buildUnsignedV1Transaction,
  PublicKey,
  SystemProgram,
  V1_MAX_TX_BYTES,
  V1_VERSION_PREFIX,
} from '../functions/api/_sol'
import {
  anchorEventDiscriminator,
  buildSelfCpiInstructionData,
  decodeAnchorLogEvents,
  decodeSelfCpiEventsFromTx,
  decodeSelfCpiInstructionBytes,
  decodeSolanaTransaction,
  EVENT_IX_TAG_LE,
  TORO_PROTOCOL_PROGRAM_ID,
} from '../functions/api/_anchorDecoder'
import {
  aggregateCandlesToHigherTf,
  bucketTimestamp,
  buildCandlesFromRealNavHistory,
  extractBurnMarkers,
  fetchAndBackfillCandles,
  interpolateMonotonicNavFloor,
  resetBackfillCooldownForTest,
  rollupTickAcrossAllTimeframes,
} from '../functions/api/_candlesEngine'
import {
  ALL_CANDLE_TFS,
  getIndexerStore,
  resetMemoryIndexerStoreForTest,
  subscribeStreamDeltas,
  type StreamDeltaMessage,
} from '../functions/api/_indexerStore'
import {
  detectImageMimeFromMagicBytes,
  isSafePublicHttpsUrl,
  MAX_IMAGE_BYTES,
  readResponseTextCapped,
  resetMediaStoreForTest,
} from '../functions/api/_mediaStore'
import { injectOgTagsIntoHtml, resolveDynamicOgTags } from '../functions/api/_ogInject'
import { handleGetCandles, resetCandlesCacheForTest } from '../functions/api/candles'
import { cleanEventForDisplay, handleGetEvents, resetEventsCacheForTest } from '../functions/api/events'
import { handleGetAssets, resetAssetsCacheForTest } from '../functions/api/assets'
import { resetProtocolDiscoveryCacheForTest } from '../functions/api/_protocolDiscovery'
import { handleGetPortfolio, onRequestGet as portfolioGet, resetPortfolioCacheForTest } from '../functions/api/portfolio'
import { handleHeliusWebhook } from '../functions/api/webhook/helius'
import { handleMetadataUpload } from '../functions/api/metadata/upload'
import { onRequestGet as imgGet } from '../functions/api/img/[hash]'
import { onRequestGet as metaGet } from '../functions/api/meta/[hash]'
import { handlePrepareCreate } from '../functions/api/prepare-create'
import { handlePrepareRoute } from '../functions/api/prepare-route'
import { DROPIN_FACTORY_RIGS_SEED, EMPIRE_ENGINES_SEED } from '../functions/api/_empireEnginesSeed'

function u16LE(v: number): Uint8Array {
  return Uint8Array.from([v & 0xff, (v >>> 8) & 0xff])
}

function i32LE(v: number): Uint8Array {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setInt32(0, v, true)
  return b
}

// Trap KV binding that throws if ANY write is ever attempted!
function createZeroWriteTrapKv(): { kv: KVNamespace; writes: number } {
  const tracker = { writes: 0 }
  const kv = {
    get: async () => null,
    getWithMetadata: async () => ({ value: null, metadata: null, cacheStatus: null }),
    list: async () => ({ keys: [], list_complete: true, cacheStatus: null }),
    put: async () => {
      tracker.writes++
      throw new Error('FORBIDDEN KV WRITE DETECTED!')
    },
    delete: async () => {
      tracker.writes++
      throw new Error('FORBIDDEN KV DELETE DETECTED!')
    },
  } as unknown as KVNamespace
  return { kv, get writes() { return tracker.writes } }
}

// Minimal valid 1x1 PNG magic-byte payload
const VALID_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
])

beforeEach(() => {
  resetMemoryIndexerStoreForTest()
  resetMediaStoreForTest()
  resetCandlesCacheForTest()
  resetEventsCacheForTest()
  resetAssetsCacheForTest()
  resetProtocolDiscoveryCacheForTest()
  resetPortfolioCacheForTest()
  resetBackfillCooldownForTest()
})

describe('Anchor v2 emit! & truncation-proof self-CPI emit_cpi! decoder', () => {
  test('pins canonical vanity mainnet toro-protocol program ID', () => {
    expect(TORO_PROTOCOL_PROGRAM_ID).toBe('62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm')
    expect(ADDR.TORO_PROTOCOL_PROGRAM).toBe('62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm')
  })

  test('decodes standard Anchor emit! Program data logs bit-for-bit', () => {
    const toroMint = new PublicKey(ADDR.TORO_MINT)
    const body = concatBytes(
      toroMint.toBytes(),
      u16LE(150), // protocol_fee_bps
      u16LE(50), // crank_tip_bps
      writeU64LE(100_000_000n), // launch_fee_lamports
      u16LE(15), // router_fee_bps
      Uint8Array.of(2), // MostAggro
    )
    const rawEvent = concatBytes(anchorEventDiscriminator('ProtocolInitialized'), body)
    const logs = [
      `Program ${TORO_PROTOCOL_PROGRAM_ID} invoke [1]`,
      `Program data: ${bytesToBase64(rawEvent)}`,
      `Program ${TORO_PROTOCOL_PROGRAM_ID} success`,
    ]

    const decoded = decodeAnchorLogEvents(logs)
    expect(decoded.length).toBe(1)
    expect(decoded[0]!.eventName).toBe('ProtocolInitialized')
    expect(decoded[0]!.decodeSource).toBe('emit')
    expect(decoded[0]!.mint).toBe(ADDR.TORO_MINT)
    expect(decoded[0]!.feeBps).toBe(150)
    expect(decoded[0]!.fields.aggroPreset).toBe('MostAggro')
    expect(decoded[0]!.fields.routerFeeBps).toBe(15)
  })

  test('decodes truncation-proof self-CPI emit_cpi! even when logs are completely truncated', () => {
    const funder = new PublicKey(ADDR.OPERATOR)
    const body = concatBytes(
      funder.toBytes(),
      writeU64LE(500_000_000n), // 0.5 SOL
      writeU64LE(235_000_000n), // 0.235 toroSOL burned
      writeU64LE(1_855_000_000n), // 1.855 total
      Uint8Array.of(4), // liq_mgr source tag
    )
    const selfCpiData = buildSelfCpiInstructionData('ToroSolBurnedToSink', body)
    expect(Array.from(selfCpiData.subarray(0, 8))).toEqual(Array.from(EVENT_IX_TAG_LE))

    const direct = decodeSelfCpiInstructionBytes(selfCpiData)
    expect(direct).not.toBeNull()
    expect(direct!.decodeSource).toBe('emit_cpi')
    expect(direct!.eventName).toBe('ToroSolBurnedToSink')
    expect(direct!.toroBurned).toBeCloseTo(0.235, 6)

    // Simulate Solana 10KB log truncation: meta.logMessages = []!
    const fakeTx = {
      slot: 390_000_123,
      blockTime: 1796095000,
      transaction: {
        signatures: ['5SelfCpiTruncationProofSig111111111111111111111111111111111'],
        message: { accountKeys: [ADDR.OPERATOR, TORO_PROTOCOL_PROGRAM_ID] },
      },
      meta: {
        err: null,
        logMessages: [], // TRUNCATED!
        innerInstructions: [
          {
            index: 0,
            instructions: [
              {
                programId: TORO_PROTOCOL_PROGRAM_ID,
                data: bs58Encode(selfCpiData),
              },
            ],
          },
        ],
      },
    }

    const innerOnly = decodeSelfCpiEventsFromTx(fakeTx)
    expect(innerOnly.length).toBe(1)
    expect(innerOnly[0]!.decodeSource).toBe('emit_cpi')

    const txRes = decodeSolanaTransaction(fakeTx, { solUsd: 73, currentNavSol: 2.13 })
    expect(txRes.events.length).toBe(1)
    expect(txRes.events[0]!.decodeSource).toBe('emit_cpi')
    expect(txRes.events[0]!.kind).toBe('BURN')
    expect(txRes.events[0]!.toroBurned).toBeCloseTo(0.235, 6)
    expect(txRes.candleTick?.isBurn).toBe(true)
  })

  test('deduplicates identical emit! and emit_cpi! events preferring emit_cpi', () => {
    const pairPk = new PublicKey(ADDR.ORCA_SOL_POOL)
    const body = concatBytes(
      pairPk.toBytes(),
      writeU64LE(120_000_000n), // asset_burned
      writeU64LE(80_000_000n), // torosol_burned
      writeU64LE(80_000_000n), // asset_added_liq
      writeU64LE(53_000_000n), // torosol_added_liq
      writeU64LE(9_000_000n), // liquidity_delta_lo
      writeU64LE(10_000_000n), // protocol_sink_asset
      u16LE(6000), // 60% burn
    )
    const rawEvent = concatBytes(anchorEventDiscriminator('Crank6040Executed'), body)
    const selfCpiData = buildSelfCpiInstructionData('Crank6040Executed', body)

    const tx = {
      slot: 390_000_456,
      blockTime: 1796095120,
      transaction: {
        signatures: ['5DedupBothEmitAndSelfCpiSig11111111111111111111111111111111'],
        message: { accountKeys: [ADDR.OPERATOR, TORO_PROTOCOL_PROGRAM_ID] },
      },
      meta: {
        err: null,
        logMessages: [
          `Program ${TORO_PROTOCOL_PROGRAM_ID} invoke [1]`,
          `Program data: ${bytesToBase64(rawEvent)}`,
          `Program ${TORO_PROTOCOL_PROGRAM_ID} success`,
        ],
        innerInstructions: [
          {
            index: 0,
            instructions: [{ programIdIndex: 1, data: bs58Encode(selfCpiData) }],
          },
        ],
      },
    }

    const res = decodeSolanaTransaction(tx, { solUsd: 73, currentNavSol: 2.13 })
    expect(res.events.length).toBe(1)
    expect(res.events[0]!.decodeSource).toBe('emit_cpi')
    expect(res.events[0]!.kind).toBe('CRANK_60_40')
    expect(res.events[0]!.toroBurned).toBeCloseTo(0.08, 6)
    expect(res.events[0]!.feeBps).toBe(6000)
  })

  test('decodes LstLaunched with launch_slot and registers launched_assets upsert', () => {
    const newMint = new PublicKey('9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin')
    const pool = new PublicKey(ADDR.STAKE_POOL)
    const prog = new PublicKey(ADDR.STAKE_POOL_PROGRAM)
    const toro = new PublicKey(ADDR.TORO_MINT)
    const pair = new PublicKey(ADDR.ORCA_SOL_POOL)
    const creator = new PublicKey(ADDR.OPERATOR)

    const body = concatBytes(
      newMint.toBytes(),
      pool.toBytes(),
      prog.toBytes(),
      toro.toBytes(),
      pair.toBytes(),
      creator.toBytes(),
      u16LE(300), // transfer_fee_bps
      u16LE(1000), // creator_harvest_bps
      Uint8Array.of(2, 1), // MostAggro, AutoTwap
      writeU64LE(50_000_000n), // 0.05 toroSOL burned
      writeU64LE(390_123_456n), // launch_slot
    )
    const selfCpi = buildSelfCpiInstructionData('LstLaunched', body)
    const ev = decodeSelfCpiInstructionBytes(selfCpi)
    expect(ev).not.toBeNull()
    expect(ev!.kind).toBe('LAUNCH_LST')
    expect(ev!.assetUpsert?.mint).toBe(newMint.toBase58())
    expect(ev!.assetUpsert?.aggroPreset).toBe('MostAggro')
    expect(ev!.assetUpsert?.feeMode).toBe('AutoTwap')
    expect(ev!.assetUpsert?.createdSlot).toBe(390_123_456)
  })

  test('decodes RangeManaged i32 ticks cleanly', () => {
    const pair = new PublicKey(ADDR.ORCA_SOL_POOL)
    const body = concatBytes(
      pair.toBytes(),
      i32LE(-7624),
      i32LE(-6644),
      i32LE(-7800),
      i32LE(-6800),
      i32LE(-7500),
      writeU64LE(13_740_000_000n),
      Uint8Array.of(1),
    )
    const ev = decodeSelfCpiInstructionBytes(buildSelfCpiInstructionData('RangeManaged', body))
    expect(ev).not.toBeNull()
    expect(ev!.kind).toBe('MANAGE_LIQ')
    expect(ev!.fields.oldTickLower).toBe(-7624)
    expect(ev!.fields.floorTick).toBe(-7500)
  })

  test('decodes wrap.rs, router.rs & liq_manager InventoryRebalanced self-CPI events bit-for-bit', () => {
    const vault = new PublicKey(ADDR.ORCA_SOL_POOL)
    const unwrapped = new PublicKey(ADDR.USDC_MINT)
    const wrapped = new PublicKey('9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin')
    const escrow = new PublicKey(ADDR.RESERVE_STAKE)
    const creator = new PublicKey(ADDR.OPERATOR)

    // WrappedMintCreated
    const wrapCreatedBody = concatBytes(
      vault.toBytes(),
      unwrapped.toBytes(),
      wrapped.toBytes(),
      escrow.toBytes(),
      creator.toBytes(),
      writeU64LE(1n), // vault_id
      u16LE(300), // transfer_fee_bps
      u16LE(50), // unwrap_fee_bps
      u16LE(25), // wrap_referral_bps
      u16LE(100), // protocol_fee_bps
      u16LE(500), // creator_harvest_bps
      Uint8Array.of(2, 1, 0), // MostAggro, AutoTwap, no hook
      writeU64LE(40_000_000n), // 0.04 toroSOL burned
    )
    const evWrapCreate = decodeSelfCpiInstructionBytes(
      buildSelfCpiInstructionData('WrappedMintCreated', wrapCreatedBody),
    )
    expect(evWrapCreate).not.toBeNull()
    expect(evWrapCreate!.kind).toBe('WRAP')
    expect(evWrapCreate!.toroBurned).toBeCloseTo(0.04, 6)
    expect(evWrapCreate!.assetUpsert?.kind).toBe('WRAPPED_SPL_T22')
    expect(evWrapCreate!.assetUpsert?.underlyingMint).toBe(ADDR.USDC_MINT)

    // TokensWrapped (PR #694 floor ratio = escrow_after / supply_after = 1.50001)
    const wrappedBody = concatBytes(
      vault.toBytes(),
      wrapped.toBytes(),
      creator.toBytes(),
      creator.toBytes(),
      writeU64LE(750_000_000n),
      writeU64LE(499_000_000n),
      writeU64LE(1_000_000n),
      writeU64LE(0n),
      writeU64LE(150_001_000_000n),
      writeU64LE(100_000_000_000n),
    )
    const evWrapped = decodeSelfCpiInstructionBytes(
      buildSelfCpiInstructionData('TokensWrapped', wrappedBody),
    )
    expect(evWrapped).not.toBeNull()
    expect(evWrapped!.navAfter).toBeCloseTo(1.50001, 5)

    // RouterSwapEvent
    const routerBody = concatBytes(
      Uint8Array.of(3), // composed route_kind
      creator.toBytes(),
      new PublicKey(ADDR.WSOL_MINT).toBytes(),
      new PublicKey(ADDR.TORO_MINT).toBytes(),
      writeU64LE(2_000_000_000n),
      writeU64LE(940_000_000n),
      writeU64LE(3_000_000n),
      u16LE(40), // slot_ref_bps
      writeU64LE(1_400_000n), // torosol_burned
    )
    const evRouter = decodeSelfCpiInstructionBytes(
      buildSelfCpiInstructionData('RouterSwapEvent', routerBody),
    )
    expect(evRouter).not.toBeNull()
    expect(evRouter!.kind).toBe('ROUTER_SWAP')
    expect(evRouter!.feeBps).toBe(40)
    expect(evRouter!.toroBurned).toBeCloseTo(0.0014, 6)

    // InventoryRebalanced
    const invBody = concatBytes(
      vault.toBytes(),
      writeU64LE(500_000_000n),
      writeU64LE(235_000_000n),
      writeU64LE(1_000_000n),
      Uint8Array.of(0),
    )
    const evInv = decodeSelfCpiInstructionBytes(
      buildSelfCpiInstructionData('InventoryRebalanced', invBody),
    )
    expect(evInv).not.toBeNull()
    expect(evInv!.kind).toBe('MANAGE_LIQ')
    expect(evInv!.amountOut).toBeCloseTo(0.235, 6)

    // GraphHandled (disc 30 - 50/50 width expand + edge_tier 0=member, 1=empire_263k, 2=pyth_verified)
    for (const [tier, expectedLabel] of [
      [0, 'member'],
      [1, 'empire_263k'],
      [2, 'pyth_verified'],
    ] as const) {
      const graphBody = concatBytes(
        vault.toBytes(),
        new PublicKey(ADDR.ORCA_DROPIN_PIPPIN_POOL).toBytes(),
        Uint8Array.of(1, tier), // mode=1 (width_expand), edge_tier=tier
        writeU64LE(400_000_000n), // amount_routed
        writeU64LE(1_000_000_000n), // depth_total
        writeU64LE(900_000_000n), // width_total
        u16LE(7), // bridge_edges_count
        writeU64LE(4_000_000n), // keeper_bounty
      )
      const evGraph = decodeSelfCpiInstructionBytes(
        buildSelfCpiInstructionData('GraphHandled', graphBody),
      )
      expect(evGraph).not.toBeNull()
      expect(evGraph!.kind).toBe('GRAPH_HANDLED')
      expect(evGraph!.fields.mode).toBe(1)
      expect(evGraph!.fields.edgeTier).toBe(tier)
      expect(evGraph!.fields.edgeTierLabel).toBe(expectedLabel)
      expect(evGraph!.fields.bridgeEdgesCount).toBe(7)
      expect(evGraph!.amountOut).toBeCloseTo(0.004, 6)
    }
  })
})

describe('OHLCV candle rollups across 1m..1d + zero NaN/Infinity invariants', () => {
  test('rolls ticks across all 6 timeframes and aggregates cleanly', async () => {
    const store = getIndexerStore({})
    const baseTs = 1796090400 // aligned to 15m / 1h boundary
    const ticks = [
      { blockTime: baseTs + 10, spotSol: 2.11, navFloorSol: 2.10, volSol: 1.5, volUsd: 109.5, isSwap: true, isBurn: false },
      { blockTime: baseTs + 45, spotSol: 2.16, navFloorSol: 2.105, volSol: 2.0, volUsd: 146.0, isSwap: true, isBurn: true },
      { blockTime: baseTs + 75, spotSol: 2.13, navFloorSol: 2.11, volSol: 0.8, volUsd: 58.4, isSwap: true, isBurn: false },
      { blockTime: baseTs + 320, spotSol: 2.19, navFloorSol: 2.12, volSol: 3.1, volUsd: 226.3, isSwap: true, isBurn: true },
    ]

    for (const t of ticks) {
      const bars = rollupTickAcrossAllTimeframes({ mint: ADDR.TORO_MINT, ...t })
      expect(bars.length).toBe(ALL_CANDLE_TFS.length)
      await store.upsertCandles(bars, 'accumulate')
    }

    const m1 = await store.getCandles(ADDR.TORO_MINT, '1m', 100)
    expect(m1.length).toBe(3)
    expect(m1[0]!.open).toBe(2.11)
    expect(m1[0]!.high).toBe(2.16)
    expect(m1[0]!.low).toBe(2.11)
    expect(m1[0]!.close).toBe(2.16)
    expect(m1[0]!.burnsCount).toBe(1)
    expect(m1[0]!.swapsCount).toBe(2)

    const m15 = await store.getCandles(ADDR.TORO_MINT, '15m', 100)
    expect(m15.length).toBe(1)
    expect(m15[0]!.open).toBe(2.11)
    expect(m15[0]!.high).toBe(2.19)
    expect(m15[0]!.low).toBe(2.11)
    expect(m15[0]!.close).toBe(2.19)
    expect(m15[0]!.navFloor).toBe(2.12)
    expect(m15[0]!.burnsCount).toBe(2)
    expect(m15[0]!.swapsCount).toBe(4)
    expect(m15[0]!.volSol).toBeCloseTo(7.4, 5)

    // Pure aggregation from 1m -> 1h must match 1h rolled bars
    const agg1h = aggregateCandlesToHigherTf(m1, '1h')
    const direct1h = await store.getCandles(ADDR.TORO_MINT, '1h', 100)
    expect(agg1h.length).toBe(1)
    expect(agg1h[0]!.high).toBe(direct1h[0]!.high)
    expect(agg1h[0]!.low).toBe(direct1h[0]!.low)
    expect(agg1h[0]!.close).toBe(direct1h[0]!.close)
    expect(agg1h[0]!.volSol).toBeCloseTo(direct1h[0]!.volSol, 5)

    // Verify monotonic navFloor interpolation
    const nowSec = Math.floor(Date.now() / 1000)
    const f1 = interpolateMonotonicNavFloor(1795600000, 2.13, nowSec)
    const f2 = interpolateMonotonicNavFloor(1795800000, 2.13, nowSec)
    const f3 = interpolateMonotonicNavFloor(nowSec, 2.13, nowSec)
    expect(f1).toBeGreaterThanOrEqual(1.0)
    expect(f2).toBeGreaterThanOrEqual(f1)
    expect(f3).toBeGreaterThanOrEqual(f2)
    expect(f3).toBeCloseTo(2.13, 5)
    expect(bucketTimestamp(1796090459, '15m')).toBe(1796090400)
  })
})

describe('Helius Webhook auth, ingestion, SSE delta publish & ZERO KV writes', () => {
  test('fails closed 503 when secret unset, 401 on wrong token, 200 on valid Helius batch', async () => {
    const trap = createZeroWriteTrapKv()
    const envNoSecret: WorkerEnv = { TOROSOL_KV: trap.kv }
    const req1 = new Request('https://torosol.fun/api/webhook/helius', {
      method: 'POST',
      body: '[]',
    })
    const res503 = await handleHeliusWebhook(req1, envNoSecret)
    expect(res503.status).toBe(503)

    const envWithSecret: WorkerEnv = {
      TOROSOL_KV: trap.kv,
      HELIUS_WEBHOOK_SECRET: 'super-secret-helius-token',
    }
    const reqBad = new Request('https://torosol.fun/api/webhook/helius', {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
      body: '[]',
    })
    const res401 = await handleHeliusWebhook(reqBad, envWithSecret)
    expect(res401.status).toBe(401)

    // Subscribe to live stream deltas
    const deltas: StreamDeltaMessage[] = []
    const unsub = subscribeStreamDeltas((d) => deltas.push(d))

    const body = concatBytes(
      new PublicKey(ADDR.OPERATOR).toBytes(),
      writeU64LE(250_000_000n),
      writeU64LE(118_000_000n),
      writeU64LE(1_738_000_000n),
      Uint8Array.of(2),
    )
    const selfCpi = buildSelfCpiInstructionData('ToroSolBurnedToSink', body)
    const heliusBatch = [
      {
        signature: '4HeliusEnhancedWebhookSig1111111111111111111111111111111111',
        slot: 390_100_000,
        timestamp: 1796096000,
        type: 'BURN',
        feePayer: ADDR.OPERATOR,
        instructions: [
          {
            programId: TORO_PROTOCOL_PROGRAM_ID,
            innerInstructions: [
              { programId: TORO_PROTOCOL_PROGRAM_ID, data: bs58Encode(selfCpi) },
            ],
          },
        ],
      },
    ]

    const reqOk = new Request('https://torosol.fun/api/webhook/helius', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-secret-helius-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(heliusBatch),
    })
    const res200 = await handleHeliusWebhook(reqOk, envWithSecret)
    unsub()

    expect(res200.status).toBe(200)
    const out = (await res200.json()) as any
    expect(out.ok).toBe(true)
    expect(out.indexedEvents).toBe(1)
    expect(out.rolledCandles).toBe(6)
    expect(deltas.some((d) => d.event === 'protocol_event')).toBe(true)
    expect(deltas.some((d) => d.event === 'candle')).toBe(true)
    expect(trap.writes).toBe(0)
  })
})

describe('Hosted Media, Token-2022 Metadata Pipeline & Dynamic OG Security', () => {
  test('validates magic bytes, blocks SVG XSS & oversize > 1.5MB, serves immutable img & meta JSON', async () => {
    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = { TOROSOL_KV: trap.kv, PUBLIC_ORIGIN: 'https://torosol.fun' }

    // 1. SVG XSS payload must be strictly rejected (415)
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    expect(detectImageMimeFromMagicBytes(svgBytes)).toBeNull()
    const svgReq = new Request('https://torosol.fun/api/metadata/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: bytesToBase64(svgBytes),
        name: 'EvilSVG',
        symbol: 'EVIL',
      }),
    })
    const svgRes = await handleMetadataUpload(svgReq, env)
    expect(svgRes.status).toBe(415)

    // 2. Oversize > 1.5 MB rejected (413)
    const bigBuf = new Uint8Array(MAX_IMAGE_BYTES + 64)
    bigBuf.set(VALID_PNG_BYTES, 0)
    const bigForm = new FormData()
    bigForm.append('file', new Blob([bigBuf], { type: 'image/png' }), 'big.png')
    bigForm.append('name', 'TooBig')
    bigForm.append('symbol', 'BIG')
    const bigRes = await handleMetadataUpload(
      new Request('https://torosol.fun/api/metadata/upload', { method: 'POST', body: bigForm }),
      env,
    )
    expect(bigRes.status).toBe(413)

    // 3. Valid PNG upload via multipart/form-data -> serves immutable /api/img/:hash + /api/meta/:hash.json
    const okForm = new FormData()
    okForm.append('file', new Blob([VALID_PNG_BYTES], { type: 'image/png' }), 'bull.png')
    okForm.append('name', 'Super Bull LST')
    okForm.append('symbol', 'bullSOL')
    okForm.append('description', 'Up-only StakePool LST paired with toroSOL')
    okForm.append('kind', 'lst')
    okForm.append('aggroPreset', 'most-aggro')
    const okRes = await handleMetadataUpload(
      new Request('https://torosol.fun/api/metadata/upload', { method: 'POST', body: okForm }),
      env,
    )
    expect(okRes.status).toBe(200)
    const uploaded = (await okRes.json()) as any
    expect(uploaded.ok).toBe(true)
    expect(uploaded.contentType).toBe('image/png')
    expect(uploaded.imageUrl).toBe(`https://torosol.fun/api/img/${uploaded.imageHash}`)
    expect(uploaded.metadataUrl).toBe(`https://torosol.fun/api/meta/${uploaded.metaHash}.json`)
    expect(uploaded.hash).toBe(uploaded.metaHash)
    expect(uploaded.metadata.symbol).toBe('BULLSOL')
    expect(uploaded.metadata.image).toBe(uploaded.imageUrl)

    // Fetch hosted image
    const imgRes = await imgGet({
      request: new Request(`https://torosol.fun/api/img/${uploaded.imageHash}`),
      env,
      params: { hash: uploaded.imageHash },
    } as any)
    expect(imgRes.status).toBe(200)
    expect(imgRes.headers.get('Content-Type')).toBe('image/png')
    expect(imgRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(imgRes.headers.get('Content-Security-Policy')).toContain('sandbox')
    expect(imgRes.headers.get('Cache-Control')).toContain('immutable')

    // Fetch hosted metadata JSON
    const metaRes = await metaGet({
      request: new Request(`https://torosol.fun/api/meta/${uploaded.metaHash}.json`),
      env,
      params: { hash: `${uploaded.metaHash}.json` },
    } as any)
    expect(metaRes.status).toBe(200)
    const metaJson = (await metaRes.json()) as any
    expect(metaJson.name).toBe('Super Bull LST')
    expect(metaJson.properties.toro.pairedWith).toBe('toroSOL')
    expect(trap.writes).toBe(0)
  })

  test('injects HTML-escaped dynamic OG/Twitter tags for /token/:mint and /create', async () => {
    const html = `<html><head><title>Default</title><meta name="description" content="d" /><meta property="og:title" content="t" /><meta property="og:image" content="i" /><meta name="twitter:title" content="tt" /></head></html>`
    const env: WorkerEnv = { PUBLIC_ORIGIN: 'https://torosol.fun' }
    const ogToro = await resolveDynamicOgTags(`/token/${ADDR.TORO_MINT}`, env)
    expect(ogToro).not.toBeNull()
    const out = injectOgTagsIntoHtml(html, {
      ...ogToro!,
      title: `Bull "Quotes" <script>alert(1)</script>`,
    })
    expect(out).not.toContain('<script>alert(1)</script>')
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(out).toContain('&quot;Quotes&quot;')

    // Portfolio OG deep-link + XSS safety
    const ogPort = await resolveDynamicOgTags(`/portfolio/${ADDR.OPERATOR}`, env)
    expect(ogPort).not.toBeNull()
    expect(ogPort!.title).toContain('Portfolio')
    expect(ogPort!.title).toContain('331n...6Mth')
    const ogPortXss = await resolveDynamicOgTags('/portfolio/%22%3E%3Cscript%3Ealert(1)%3C/script%3E', env)
    expect(ogPortXss).not.toBeNull()
    const portHtml = injectOgTagsIntoHtml(html, ogPortXss!)
    expect(portHtml).not.toContain('<script>alert(1)</script>')
  })
})

describe('1x Atomic <= 4,096 B Solana TransactionV1 (0x81) & 51-Rig Tracking', () => {
  test('builds valid 0x81 TransactionV1 packets <= 4096 B for create & route', async () => {
    const payer = new PublicKey(ADDR.OPERATOR)
    const v1Raw = buildUnsignedV1Transaction({
      feePayer: payer,
      recentBlockhash: '11111111111111111111111111111111',
      instructions: [
        SystemProgram.transfer({
          fromPubkey: payer,
          toPubkey: new PublicKey(ADDR.TORO_MINT),
          lamports: 1_000n,
        }),
      ],
      config: { computeUnitLimit: 200_000, priorityFeeLamports: 1_000 },
    })
    expect(v1Raw.serializedTx[0]).toBe(V1_VERSION_PREFIX)
    expect(v1Raw.txBytesLength).toBeLessThanOrEqual(V1_MAX_TX_BYTES)

    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = { TOROSOL_KV: trap.kv, RPC_URL: 'http://127.0.0.1:1' }

    const createRes = await handlePrepareCreate(env, {
      creator: ADDR.OPERATOR,
      mode: 'lst',
      name: 'Apex Bull LST',
      symbol: 'apexSOL',
      metadataUri: 'https://torosol.fun/api/meta/abc.json',
      aggroPreset: 'most-aggro',
      feeMode: 'AutoTwap',
      slotReferenceFee: true,
      seedSol: 1.0,
    })
    expect(createRes.txVersion).toBe('v1')
    expect(createRes.txCount).toBe(1)
    expect(createRes.txBytes).toBeLessThanOrEqual(4096)
    expect(Buffer.from(createRes.unsignedTxV1Base64, 'base64')[0]).toBe(0x81)

    const routeRes = await handlePrepareRoute(env, {
      payer: ADDR.OPERATOR,
      inMint: ADDR.WSOL_MINT,
      outMint: ADDR.TORO_MINT,
      amount: 0.1,
      txVersion: 'v1',
    })
    expect(routeRes.txVersion).toBe('v1')
    expect(routeRes.txCount).toBe(1)
    expect(routeRes.txBytes).toBeLessThanOrEqual(4096)
    expect(Buffer.from(routeRes.unsignedTxV1Base64 ?? '', 'base64')[0]).toBe(0x81)
    expect(routeRes.quote.netOutPostT22).toBeGreaterThan(0)
    expect(routeRes.quote.estToroSolBurned).toBeGreaterThanOrEqual(0)
    expect(trap.writes).toBe(0)
  }, 15_000)

  test('tracks all 51+ live toroSOL rigs including Round 5 pippin, AVA, ORE', () => {
    expect(ADDR.ORCA_DROPIN_PIPPIN_POOL).toBe('J3pu5nkJpw3v7rQvErV5gQuurkt69MGf8Y7mmpkndAtV')
    expect(ADDR.ORCA_DROPIN_AVA_POOL).toBe('9HNZs7XTfdScbD2gSK6UuTLbafHvhTCr33JRhc2y7PD3')
    expect(ADDR.ORCA_DROPIN_ORE_POOL).toBe('Vc86AV7jHnkA9kG8vMc2R66BHZ46YYHvfzRFFcsAPZp')
    const toroBridgeCount = DROPIN_FACTORY_RIGS_SEED.filter((r) => r.kind === 'toro_bridge').length
    expect(8 + toroBridgeCount).toBeGreaterThanOrEqual(51)
    expect(EMPIRE_ENGINES_SEED.keeper.activeToroRigs).toBeGreaterThanOrEqual(51)
  })
})

describe('Live Mainnet toroSOL Backfill & Read APIs (0 NaN, 0 Infinity, 0 KV writes)', () => {
  test('backfills real mainnet toroSOL candles, events & assets with 0 NaN and 0 KV writes', async () => {
    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = {
      TOROSOL_KV: trap.kv,
      RPC_URL: 'https://api.mainnet-beta.solana.com',
    }
    const store = getIndexerStore(env)

    const backfilled = await fetchAndBackfillCandles(env, store, ADDR.TORO_MINT, '15m', 60, ADDR.ORCA_SOL_POOL)
    expect(backfilled.candles.length).toBeGreaterThan(0)
    expect(Number.isFinite(backfilled.latestSpotSol)).toBe(true)
    expect(Number.isFinite(backfilled.latestNavFloorSol)).toBe(true)
    expect(backfilled.latestNavFloorSol).toBeGreaterThanOrEqual(1.0)

    for (let i = 0; i < backfilled.candles.length; i++) {
      const c = backfilled.candles[i]!
      expect(Number.isFinite(c.open) && c.open > 0).toBe(true)
      expect(Number.isFinite(c.high) && c.high >= c.open && c.high >= c.close).toBe(true)
      expect(Number.isFinite(c.low) && c.low > 0 && c.low <= c.open && c.low <= c.close).toBe(true)
      expect(Number.isFinite(c.close) && c.close > 0).toBe(true)
      expect(Number.isFinite(c.navFloor) && c.navFloor > 0).toBe(true)
      expect(Number.isFinite(c.volSol) && c.volSol >= 0).toBe(true)
      expect(Number.isFinite(c.volUsd) && c.volUsd >= 0).toBe(true)
      if (i > 0) {
        expect(c.bucketTs).toBeGreaterThan(backfilled.candles[i - 1]!.bucketTs)
        expect(c.navFloor).toBeGreaterThanOrEqual(backfilled.candles[i - 1]!.navFloor - 1e-6)
      }
    }

    const [candlesRes, eventsRes, assetsRes] = await Promise.all([
      handleGetCandles(env, { mint: ADDR.TORO_MINT, tf: '15m', limit: 60 }),
      handleGetEvents(env, { mint: ADDR.TORO_MINT, limit: 25 }),
      handleGetAssets(env),
    ])

    expect(candlesRes.candles.length).toBeGreaterThan(0)
    expect(assetsRes.totalToroRigs).toBeGreaterThanOrEqual(51)
    expect(assetsRes.assets.some((a) => a.mint === ADDR.TORO_MINT)).toBe(true)
    expect(assetsRes.rigs.some((r) => r.pool === ADDR.ORCA_DROPIN_PIPPIN_POOL)).toBe(true)
    expect(assetsRes.rigs.some((r) => r.pool === ADDR.ORCA_DROPIN_AVA_POOL)).toBe(true)
    expect(assetsRes.rigs.some((r) => r.pool === ADDR.ORCA_DROPIN_ORE_POOL)).toBe(true)
    expect(Number.isFinite(eventsRes.totalBurntToroSol)).toBe(true)
    expect(trap.writes).toBe(0)
  }, 20_000)

  test('serves GET /api/portfolio for live mainnet wallet with 0 NaN and 0 KV writes', async () => {
    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = {
      TOROSOL_KV: trap.kv,
      RPC_URL: 'https://api.mainnet-beta.solana.com',
    }

    // Reject missing or invalid wallet cleanly with 400
    const badRes = await portfolioGet({
      request: new Request('https://torosol.fun/api/portfolio?wallet=not-a-valid-pubkey'),
      env,
    } as any)
    expect(badRes.status).toBe(400)

    const missingRes = await portfolioGet({
      request: new Request('https://torosol.fun/api/portfolio'),
      env,
    } as any)
    expect(missingRes.status).toBe(400)

    const data = await handleGetPortfolio(env, ADDR.OPERATOR)
    expect(data.wallet).toBe(ADDR.OPERATOR)
    expect(Number.isFinite(data.navSol) && data.navSol >= 1).toBe(true)
    expect(Number.isFinite(data.solUsd) && data.solUsd > 0).toBe(true)
    expect(Number.isFinite(data.summary.totalFloorValueSol) && data.summary.totalFloorValueSol >= 0).toBe(true)
    expect(Number.isFinite(data.summary.totalFloorValueUsd) && data.summary.totalFloorValueUsd >= 0).toBe(true)
    expect(Number.isFinite(data.summary.autoFloorGainSol) && data.summary.autoFloorGainSol >= 0).toBe(true)
    expect(Number.isFinite(data.summary.autoFloorGainPct) && data.summary.autoFloorGainPct >= 0).toBe(true)
    expect(data.holdings.length).toBeGreaterThan(0)
    expect(trap.writes).toBe(0)
  }, 20_000)

  test('navHistory cold-PoP fallback produces multi-day bars & /api/assets computes recursive wrapDepth', async () => {
    // 1. Cold-PoP navHistory fallback guarantees rich multi-day chart even if both Jupiter & GeckoTerminal 429!
    const navBars = buildCandlesFromRealNavHistory(
      ADDR.TORO_MINT,
      '4h',
      [
        { ts: '2026-11-24T19:40:29Z', navSol: 1.0, fills: 0 },
        { ts: '2026-11-25T12:00:00Z', navSol: 1.15, fills: 900 },
        { ts: '2026-11-27T12:00:00Z', navSol: 1.22, fills: 1500 },
        { ts: '2026-11-29T18:00:00Z', navSol: 1.32, fills: 2200 },
        { ts: '2026-11-30T19:00:00Z', navSol: 2.04, fills: 5000 },
        { ts: '2026-12-01T03:00:00Z', navSol: 2.134, fills: 7145 },
      ],
      { navSol: 2.134, spotSol: 2.18, tvlSol: 19.6, solUsd: 73.5, nowSec: Math.floor(Date.now() / 1000) },
      new Map(),
      new Map(),
    )
    expect(navBars.length).toBe(6)
    for (let i = 1; i < navBars.length; i++) {
      expect(navBars[i]!.bucketTs).toBeGreaterThan(navBars[i - 1]!.bucketTs)
      expect(navBars[i]!.navFloor).toBeGreaterThanOrEqual(navBars[i - 1]!.navFloor)
    }

    // 2. Recursive PR #694 Shield Stacking wrapDepth & stackedFloorMultiplier on /api/assets
    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = { TOROSOL_KV: trap.kv, RPC_URL: 'http://127.0.0.1:1' }
    const store = getIndexerStore(env)
    await store.upsertAsset({
      mint: 'W111111111111111111111111111111111111111111',
      symbol: 'wUSDC',
      name: 'Wrapped USDC',
      kind: 'WRAPPED_SPL_T22',
      underlyingMint: ADDR.USDC_MINT,
      torosolPool: ADDR.ORCA_USDC_POOL,
      navFloor: 1.08,
      spotPrice: 1.1,
    })
    await store.upsertAsset({
      mint: 'W222222222222222222222222222222222222222222',
      symbol: 'wToroSOL',
      name: 'Over-Shield toroSOL',
      kind: 'WRAPPED_SPL_T22',
      underlyingMint: ADDR.TORO_MINT,
      torosolPool: ADDR.ORCA_SOL_POOL,
      navFloor: 1.15,
      spotPrice: 1.18,
    })
    await store.upsertAsset({
      mint: 'W333333333333333333333333333333333333333333',
      symbol: 'wwToroSOL',
      name: 'Prestige Shield x3 toroSOL',
      kind: 'WRAPPED_SPL_T22',
      underlyingMint: 'W222222222222222222222222222222222222222222',
      torosolPool: ADDR.ORCA_SOL_POOL,
      navFloor: 1.2,
      spotPrice: 1.25,
    })

    const assetsRes = await handleGetAssets(env)
    const toro = assetsRes.assets.find((a) => a.mint === ADDR.TORO_MINT)!
    const wUsdc = assetsRes.assets.find((a) => a.mint === 'W111111111111111111111111111111111111111111')!
    const wToro = assetsRes.assets.find((a) => a.mint === 'W222222222222222222222222222222222222222222')!
    const wwToro = assetsRes.assets.find((a) => a.mint === 'W333333333333333333333333333333333333333333')!

    expect(toro.wrapDepth).toBe(0)
    expect(wUsdc.wrapDepth).toBe(1)
    expect(wToro.wrapDepth).toBe(2)
    expect(wwToro.wrapDepth).toBe(3)
    expect(wToro.stackedFloorMultiplier).toBeGreaterThan(toro.navFloorSol)
    expect(wwToro.stackedFloorMultiplier).toBeGreaterThan(wToro.stackedFloorMultiplier)
    expect(trap.writes).toBe(0)
  }, 15_000)

  test('live mainnet v1 toroWtvp discovery & emit_cpi! decode (0 KV writes)', async () => {
    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = {
      TOROSOL_KV: trap.kv,
      RPC_URL: process.env.HELIUS_RPC_URL || process.env.RPC_URL || 'https://api.mainnet-beta.solana.com',
    }
    const [eventsRes, assetsRes] = await Promise.all([
      handleGetEvents(env, { limit: 60 }),
      handleGetAssets(env),
    ])

    // Must decode real mainnet toroWtvp emit_cpi! events from native 0x81 v1 txs!
    const emitCpiEvents = eventsRes.events.filter((e) => e.decodeSource === 'emit_cpi')
    expect(emitCpiEvents.length).toBeGreaterThan(0)

    // Must live-discover toroSOL + real mainnet launched LST + toroUSDC (depth 1) + toro2USDC (depth 2)!
    expect(assetsRes.assets.length).toBeGreaterThanOrEqual(4)
    expect(assetsRes.assets.some((a) => a.mint === ADDR.TORO_MINT)).toBe(true)
    expect(assetsRes.assets.some((a) => a.kind === 'LAUNCHED_LST')).toBe(true)
    const wraps = assetsRes.assets.filter((a) => a.kind === 'WRAPPED_SPL_T22')
    expect(wraps.length).toBeGreaterThanOrEqual(2)
    expect(wraps.some((w) => w.wrapDepth === 1)).toBe(true)
    expect(wraps.some((w) => w.wrapDepth >= 2 && w.stackedFloorMultiplier > w.navFloorSol)).toBe(true)
    expect(trap.writes).toBe(0)
  }, 25_000)

  test('Bug #3 regression: non-toroSOL FeeLeverCranked never leaks toroSOL navAfter or poisons candles', async () => {
    const STACC_MINT = '8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq'
    const TOROUSDC_MINT = 'FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4'
    const toroNav = 2.226164

    // 1. Non-toroSOL (stacc) FeeLeverCranked must have navAfter === 0 and candleTick === undefined
    const staccLeverBody = concatBytes(
      new PublicKey(STACC_MINT).toBytes(),
      Uint8Array.of(0), // lever_kind
      u16LE(10), // old_bps
      u16LE(15), // new_bps
      u16LE(22), // twap_vol_bps
      Uint8Array.of(1), // observed
      writeU64LE(476_100_000n), // slot
    )
    const staccLeverIx = buildSelfCpiInstructionData('FeeLeverCranked', staccLeverBody)
    const staccTx = {
      slot: 476_100_000,
      blockTime: 1796115700,
      transaction: {
        signatures: ['3VfvexsiKsBug3RegressionTestSig111111111111111111111111111111111111111111111111111111'],
        message: { accountKeys: [TORO_PROTOCOL_PROGRAM_ID, STACC_MINT], instructions: [] },
      },
      meta: {
        logMessages: [`Program ${TORO_PROTOCOL_PROGRAM_ID} invoke [1]`, `Program ${TORO_PROTOCOL_PROGRAM_ID} success`],
        innerInstructions: [
          {
            index: 0,
            instructions: [{ programId: TORO_PROTOCOL_PROGRAM_ID, data: bs58Encode(staccLeverIx) }],
          },
        ],
      },
    }
    const decodedStacc = decodeSolanaTransaction(staccTx, { currentNavSol: toroNav, solUsd: 84.5 })
    expect(decodedStacc.events.length).toBe(1)
    expect(decodedStacc.events[0]!.kind).toBe('FEE_LEVER')
    expect(decodedStacc.events[0]!.mint).toBe(STACC_MINT)
    expect(decodedStacc.events[0]!.navAfter).toBe(0)
    expect(decodedStacc.candleTick).toBeUndefined()

    // 2. toroSOL FeeLeverCranked retains toroSOL navAfter but still emits no fake price candleTick
    const toroLeverBody = concatBytes(
      new PublicKey(ADDR.TORO_MINT).toBytes(),
      Uint8Array.of(0),
      u16LE(15),
      u16LE(20),
      u16LE(18),
      Uint8Array.of(1),
      writeU64LE(476_100_001n),
    )
    const toroLeverIx = buildSelfCpiInstructionData('FeeLeverCranked', toroLeverBody)
    const toroTx = {
      ...staccTx,
      transaction: {
        signatures: ['4ToroLeverRegressionTestSig11111111111111111111111111111111111111111111111111111111111'],
        message: { accountKeys: [TORO_PROTOCOL_PROGRAM_ID, ADDR.TORO_MINT], instructions: [] },
      },
      meta: {
        ...staccTx.meta,
        innerInstructions: [
          {
            index: 0,
            instructions: [{ programId: TORO_PROTOCOL_PROGRAM_ID, data: bs58Encode(toroLeverIx) }],
          },
        ],
      },
    }
    const decodedToro = decodeSolanaTransaction(toroTx, { currentNavSol: toroNav, solUsd: 84.5 })
    expect(decodedToro.events.length).toBe(1)
    expect(decodedToro.events[0]!.navAfter).toBe(toroNav)
    expect(decodedToro.candleTick).toBeUndefined()

    // 3. Read-time outlier sanitizer repairs partially polluted stacc bar and drops fully poisoned toroUSDC bar
    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = { TOROSOL_KV: trap.kv }
    const store = getIndexerStore(env)

    // Pre-seed poisoned stacc bucket 1796115600 (exact prod bug shape!) + clean prior bucket
    await store.upsertCandles(
      [
        {
          mint: STACC_MINT,
          tf: '1h',
          bucketTs: 1796112000,
          open: 1.03,
          high: 1.035,
          low: 1.029,
          close: 1.034,
          navFloor: 1.034,
          volSol: 1.2,
          volUsd: 101.4,
          burnsCount: 0,
          swapsCount: 3,
        },
        {
          mint: STACC_MINT,
          tf: '1h',
          bucketTs: 1796115600,
          open: 1.031,
          high: 2.226164,
          low: 1.028,
          close: 2.226164,
          navFloor: 2.226164,
          volSol: 0.4,
          volUsd: 33.8,
          burnsCount: 0,
          swapsCount: 1,
        },
      ],
      'replace',
    )
    await store.upsertEvents([
      {
        sig: 'legacyPoisonedFeeLeverSig',
        ixIndex: 0,
        slot: 476_100_000,
        blockTime: 1796115700,
        kind: 'FEE_LEVER',
        decodeSource: 'emit_cpi',
        mint: STACC_MINT,
        symbol: 'stacc',
        actor: STACC_MINT,
        amountIn: 0,
        amountOut: 0,
        toroBurned: 0,
        navAfter: 2.226164,
        feeBps: 15,
        label: 'FEE LEVER',
        detail: 'legacy poisoned row',
        rawJson: '{}',
      },
    ])

    const staccResult = await fetchAndBackfillCandles(env, store, STACC_MINT, '1h', 100, undefined, 1.034128)
    expect(staccResult.candles.length).toBeGreaterThan(0)
    for (const bar of staccResult.candles) {
      expect(bar.high).toBeLessThan(1.55)
      expect(bar.close).toBeLessThan(1.55)
      expect(bar.navFloor).toBeLessThanOrEqual(1.034128 + 1e-6)
    }
    const bucket115600 = staccResult.candles.find((b) => b.bucketTs === 1796115600)
    if (bucket115600) {
      expect(bucket115600.high).toBeLessThan(1.55)
      expect(bucket115600.navFloor).toBeLessThanOrEqual(1.034128 + 1e-6)
    }

    // Pre-seed completely poisoned toroUSDC synthetic FEE_LEVER bar (all OHLC = 2.226164)
    await store.upsertCandles(
      [
        {
          mint: TOROUSDC_MINT,
          tf: '1h',
          bucketTs: 1796115600,
          open: 2.226164,
          high: 2.226164,
          low: 2.226164,
          close: 2.226164,
          navFloor: 2.226164,
          volSol: 0,
          volUsd: 0,
          burnsCount: 0,
          swapsCount: 0,
        },
      ],
      'replace',
    )
    const usdcResult = await fetchAndBackfillCandles(env, store, TOROUSDC_MINT, '1h', 100, undefined, 1.087375)
    for (const bar of usdcResult.candles) {
      expect(bar.high).toBeLessThan(1.65)
      expect(bar.navFloor).toBeLessThanOrEqual(1.087375 + 1e-6)
    }
    expect(trap.writes).toBe(0)
  }, 15_000)

  test('[improve-whole-shebang] flagship spike guard, exact 60/40 burnChecked parse, live non-toroSOL bar & diff-only writes', async () => {
    const toroNav = 2.36

    // 1. Multi-leg keeper tx with distorted solLeg/toroDelta (~6.8 SOL) must NEVER stamp 6.8 spotSol
    const lpSwapTx = {
      slot: 476_388_000,
      blockTime: 1796176000,
      transaction: {
        signatures: ['LpSwapSpikeGuardTestSig111111111111111111111111111111111111111111111111111111111111'],
        message: { accountKeys: [ADDR.OPERATOR, ADDR.TORO_MINT, ADDR.ORCA_SOL_POOL], instructions: [] },
      },
      meta: {
        logMessages: [
          'Program whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc invoke [1]',
          'Program log: Instruction: SwapV2',
          'Program log: Instruction: IncreaseLiquidity',
        ],
        preBalances: [2_000_000_000],
        postBalances: [1_320_000_000], // 0.68 SOL diff
        preTokenBalances: [{ accountIndex: 1, mint: ADDR.TORO_MINT, owner: ADDR.OPERATOR, uiTokenAmount: { uiAmount: 1.0 } }],
        postTokenBalances: [{ accountIndex: 1, mint: ADDR.TORO_MINT, owner: ADDR.OPERATOR, uiTokenAmount: { uiAmount: 1.1 } }], // 0.1 toroSOL -> 6.8 ratio!
      },
    }
    const decodedSpike = decodeSolanaTransaction(lpSwapTx, { currentNavSol: toroNav, solUsd: 72.5 })
    expect(decodedSpike.candleTick?.spotSol).toBe(toroNav)

    // 2. Exact 60/40 WithdrawWithheld + top-level burnChecked + WithdrawSol (pre == post balance!) captures exact burn
    const crank6040Tx = {
      slot: 476_388_001,
      blockTime: 1796176010,
      transaction: {
        signatures: ['ExactBurnCheckedCrankSig11111111111111111111111111111111111111111111111111111111111'],
        message: {
          accountKeys: [ADDR.OPERATOR, ADDR.TORO_MINT, ADDR.STAKE_POOL],
          instructions: [
            { program: 'spl-token', parsed: { type: 'withdrawWithheldTokensFromAccounts', info: { mint: ADDR.TORO_MINT } } },
            {
              program: 'spl-token',
              parsed: {
                type: 'burnChecked',
                info: {
                  mint: ADDR.TORO_MINT,
                  tokenAmount: { amount: '678777', decimals: 9, uiAmount: 0.000678777 },
                },
              },
            },
          ],
        },
      },
      meta: {
        logMessages: [
          'Program log: TransferFeeInstruction: WithdrawWithheldTokensFromAccounts',
          'Program log: Instruction: BurnChecked',
          'Program log: Instruction: WithdrawSol',
          'Program log: Instruction: Burn',
        ],
        preBalances: [2_000_000_000],
        postBalances: [2_001_068_000],
        preTokenBalances: [{ accountIndex: 1, mint: ADDR.TORO_MINT, owner: ADDR.OPERATOR, uiTokenAmount: { uiAmount: 0.0789 } }],
        postTokenBalances: [{ accountIndex: 1, mint: ADDR.TORO_MINT, owner: ADDR.OPERATOR, uiTokenAmount: { uiAmount: 0.0789 } }],
      },
    }
    const decodedCrank = decodeSolanaTransaction(crank6040Tx, { currentNavSol: toroNav, solUsd: 72.5 })
    expect(decodedCrank.events[0]!.kind).toBe('CRANK_60_40')
    expect(decodedCrank.events[0]!.toroBurned).toBeCloseTo(0.00067878, 7)

    // 3. WithdrawWithheld + WithdrawSol (no top-level burnChecked) classifies honestly as REDEEM (not 0-burn CRANK_60_40)
    const sweepRedeemTx = {
      ...crank6040Tx,
      transaction: {
        signatures: ['SweepRedeemOnlyTestSig1111111111111111111111111111111111111111111111111111111111111'],
        message: {
          accountKeys: [ADDR.OPERATOR, ADDR.TORO_MINT, ADDR.STAKE_POOL],
          instructions: [
            { program: 'spl-token', parsed: { type: 'withdrawWithheldTokensFromAccounts', info: { mint: ADDR.TORO_MINT } } },
          ],
        },
      },
      meta: {
        ...crank6040Tx.meta,
        logMessages: [
          'Program log: TransferFeeInstruction: WithdrawWithheldTokensFromAccounts',
          'Program log: Instruction: WithdrawSol',
          'Program log: Instruction: Burn',
        ],
      },
    }
    const decodedSweep = decodeSolanaTransaction(sweepRedeemTx, { currentNavSol: toroNav, solUsd: 72.5 })
    expect(decodedSweep.events[0]!.kind).toBe('REDEEM')
    expect(decodedSweep.events[0]!.label).toBe('T22 FEE SWEEP -> SOL')
    expect(decodedSweep.events[0]!.toroBurned).toBe(0)

    // 4. Read-time toroSOL spike repair + historical burn markers + live non-toroSOL current bucket + diff-only persistence
    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = { TOROSOL_KV: trap.kv }
    const store = getIndexerStore(env)
    const nowSec = Math.floor(Date.now() / 1000)
    const staleBucket = bucketTimestamp(nowSec - 72_000, '15m')
    const toroSpikeBucket = bucketTimestamp(nowSec - 3_600, '15m')
    const toroDownWickBucket = bucketTimestamp(nowSec - 5_400, '15m')

    await store.upsertCandles(
      [
        {
          mint: ADDR.TORO_MINT,
          tf: '15m',
          bucketTs: toroSpikeBucket,
          open: 2.21,
          high: 8.3756,
          low: 2.18,
          close: 2.22,
          navFloor: 2.21,
          volSol: 12.5,
          volUsd: 900,
          burnsCount: 42,
          swapsCount: 15,
        },
        {
          mint: ADDR.TORO_MINT,
          tf: '15m',
          bucketTs: toroDownWickBucket,
          open: 2.203,
          high: 2.262,
          low: 1.1553,
          close: 2.212,
          navFloor: 2.212657,
          volSol: 10.8,
          volUsd: 791,
          burnsCount: 5,
          swapsCount: 12,
        },
      ],
      'replace',
    )
    const toroRes = await fetchAndBackfillCandles(env, store, ADDR.TORO_MINT, '15m', 200, ADDR.ORCA_SOL_POOL)
    for (const bar of toroRes.candles) {
      expect(bar.high).toBeLessThan(bar.navFloor * 1.36)
      expect(bar.low).toBeGreaterThanOrEqual(bar.navFloor * 0.84)
    }
    const markers = extractBurnMarkers([], '15m', toroRes.candles[0]!.bucketTs, toroRes.candles[toroRes.candles.length - 1]!.bucketTs, toroRes.candles)
    expect(markers.some((m) => m.time === toroSpikeBucket && m.label === '42 BURNS')).toBe(true)

    // Non-toroSOL stale bar (20h old at 1.0102) must get live current bucket at 1.087375
    const TOROUSDC_MINT = 'FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4'
    await store.upsertCandles(
      [
        {
          mint: TOROUSDC_MINT,
          tf: '15m',
          bucketTs: staleBucket,
          open: 1.0102,
          high: 1.0102,
          low: 1.0102,
          close: 1.0102,
          navFloor: 1.0102,
          volSol: 0,
          volUsd: 0,
          burnsCount: 1,
          swapsCount: 0,
        },
      ],
      'replace',
    )
    const usdcFresh = await fetchAndBackfillCandles(env, store, TOROUSDC_MINT, '15m', 100, undefined, 1.087375, 1.087375)
    const lastBar = usdcFresh.candles[usdcFresh.candles.length - 1]!
    expect(nowSec - lastBar.bucketTs).toBeLessThan(1_800)
    expect(lastBar.navFloor).toBeCloseTo(1.087375, 5)

    // Diff-only persistence: second read with identical state performs 0 candle writes!
    let spyWrites = 0
    const spyStore = {
      ...store,
      upsertCandles: async (bars: any[], mode?: 'replace' | 'accumulate') => {
        spyWrites += bars.length
        return store.upsertCandles(bars, mode)
      },
    }
    await fetchAndBackfillCandles(env, spyStore, TOROUSDC_MINT, '15m', 100, undefined, 1.087375, 1.087375)
    expect(spyWrites).toBe(0)
    expect(trap.writes).toBe(0)
  }, 20_000)

  test('#1148 red-team security hardenings: SSRF + 65KB stream cap, OG callback replacers, webhook secret isolation', async () => {
    // 1. SSRF guard blocks http:, RFC1918, loopback, link-local, IPv6, credentials, non-443, and self-origin
    const blocked = [
      'http://arweave.net/meta.json',
      'https://127.0.0.1/meta.json',
      'https://localhost/meta.json',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.1/meta.json',
      'https://172.16.0.1/meta.json',
      'https://192.168.1.1/meta.json',
      'https://[::1]/meta.json',
      'https://user:pass@arweave.net/meta.json',
      'https://arweave.net:8443/meta.json',
      'https://torosol.fun/api/state',
      'https://api.torosol.fun/meta.json',
      'https://metadata.google.internal/computeMetadata/v1/',
    ]
    for (const u of blocked) {
      expect(isSafePublicHttpsUrl(u, 'torosol.fun')).toBe(false)
    }
    expect(isSafePublicHttpsUrl('https://arweave.net/abc123', 'torosol.fun')).toBe(true)
    expect(isSafePublicHttpsUrl('https://ipfs.io/ipfs/QmTest', 'torosol.fun')).toBe(true)

    // 2. Streaming byte cap cancels > 65,536B response without buffering unbounded body
    let cancelled = false
    const bigStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(32_768).fill(65))
      },
      cancel() {
        cancelled = true
      },
    })
    const capped = await readResponseTextCapped(new Response(bigStream), 65_536)
    expect(capped).toBeNull()
    expect(cancelled).toBe(true)

    const smallOk = await readResponseTextCapped(new Response('{"image":"https://arweave.net/a.png"}'), 65_536)
    expect(smallOk).toBe('{"image":"https://arweave.net/a.png"}')

    // 3. OG injector uses callback replacers so $& / $' / $$ / $` never break out of attributes
    const baseHtml =
      '<html><head><title>Old</title><meta property="og:title" content="Old" /><meta name="description" content="Old" /></head><body>TAIL_MARKER</body></html>'
    const injected = injectOgTagsIntoHtml(baseHtml, {
      title: "Token $& $' $$ $` <script>",
      description: "Desc $' $&",
      image: 'https://torosol.fun/api/og/arena.png',
      url: 'https://torosol.fun/token/test',
    })
    expect(injected).toContain("<title>Token $&amp; $&#39; $$ $` &lt;script&gt;</title>")
    expect(injected).toContain('content="Desc $&#39; $&amp;"')
    // Must appear exactly once (proving $' did NOT duplicate the trailing HTML!)
    expect(injected.split('TAIL_MARKER').length - 1).toBe(1)

    // 4. Helius webhook fails closed 503 when HELIUS_WEBHOOK_SECRET is unset even if FLEET_INGEST_TOKEN is set!
    const trap = createZeroWriteTrapKv()
    const envOnlyFleet: WorkerEnv = {
      TOROSOL_KV: trap.kv,
      FLEET_INGEST_TOKEN: 'fleet-secret-only',
    }
    const reqWithFleetToken = new Request('https://torosol.fun/api/webhook/helius', {
      method: 'POST',
      headers: { Authorization: 'Bearer fleet-secret-only' },
      body: '[]',
    })
    const res503 = await handleHeliusWebhook(reqWithFleetToken, envOnlyFleet)
    expect(res503.status).toBe(503)
    expect(trap.writes).toBe(0)
  })

  test('small nonzero emit_cpi amounts & legacy D1 GraphHandled/WrapBurn rows never collapse to 0.0000', () => {
    const pairPk = new PublicKey('8uKf8dLQKbcdKobTD1DZ7Eb5eEWDk3wFbKcsPsdbnWjK').toBytes()
    const poolPk = new PublicKey('BDVSAJqjW9d3w6Q8Z5q6J9p7xN7eM1k2L3m4N5p6Q7r8').toBytes()
    const graphBody = concatBytes(
      pairPk,
      poolPk,
      Uint8Array.from([0, 0]), // mode=0 depth, edgeTier=0 member
      writeU64LE(15_480n), // amountRouted = 0.00001548
      writeU64LE(15_480n), // depthTotal
      writeU64LE(0n), // widthTotal
      u16LE(0), // bridgeEdgesCount
      writeU64LE(0n), // keeperBounty = 0
    )
    const graphEvent = decodeSelfCpiInstructionBytes(buildSelfCpiInstructionData('GraphHandled', graphBody))
    expect(graphEvent).not.toBeNull()
    expect(graphEvent!.detail).toContain('0.000015')
    expect(graphEvent!.detail).not.toMatch(/\b0\.0000\b/)
    expect(graphEvent!.detail).not.toContain('bounty=0')

    const vaultPk = new PublicKey('3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde').toBytes()
    const mintPk = new PublicKey('3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde').toBytes()
    const crankerPk = new PublicKey('12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2').toBytes()
    const wrapBurnBody = concatBytes(
      vaultPk,
      mintPk,
      crankerPk,
      writeU64LE(9_130n), // harvestedWrapped
      writeU64LE(4_030n), // burnedWrapped = 0.00000403
      writeU64LE(0n), // protocolUnwrapped
      writeU64LE(0n), // torosolBurned = 0
      writeU64LE(0n), // crankTipWrapped
      writeU64LE(0n), // creatorWrapped
      writeU64LE(105_196_836n), // escrowAfter
      writeU64LE(100_000_000n), // supplyAfter
    )
    const wrapBurnEvent = decodeSelfCpiInstructionBytes(
      buildSelfCpiInstructionData('WrappedFeesHarvestedAndBurned', wrapBurnBody),
    )
    expect(wrapBurnEvent).not.toBeNull()
    expect(wrapBurnEvent!.detail).toBe('Burned 0.000004 wrapped (floor 1.051968)')
    expect(wrapBurnEvent!.detail).not.toMatch(/\b0\.0000\b/)

    // Legacy D1 rows stored with pre-fix .toFixed(4) strings are rewritten cleanly on read
    const cleanedGraph = cleanEventForDisplay({
      sig: 'sig-graph',
      ixIndex: 0,
      slot: 476849706,
      blockTime: 1796274854,
      kind: 'GRAPH_HANDLED',
      decodeSource: 'emit_cpi',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: '8uKf8dLQKbcdKobTD1DZ7Eb5eEWDk3wFbKcsPsdbnWjK',
      amountIn: 0.00001548,
      amountOut: 0,
      toroBurned: 0,
      navAfter: 2.903197,
      feeBps: 0,
      label: '50/50 GRAPH DEPTH COMPOUND (member)',
      detail: 'Routed 0.0000 to BDVSAJqj (edges=0, bounty=0.000000)',
    })
    expect(cleanedGraph).not.toBeNull()
    expect(cleanedGraph!.detail).toBe('Routed 0.000015 to BDVSAJqj (edges=0)')

    const cleanedWrap = cleanEventForDisplay({
      sig: 'sig-wrap',
      ixIndex: 0,
      slot: 476849659,
      blockTime: 1796274845,
      kind: 'CRANK_60_40',
      decodeSource: 'emit_cpi',
      mint: '3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde',
      symbol: '3Sa4PB',
      actor: '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2',
      amountIn: 0.00000913,
      amountOut: 0.00000403,
      toroBurned: 0,
      navAfter: 1.05196836,
      feeBps: 0,
      label: 'WRAP FEES HARVEST + BURN',
      detail: 'Burned 0.0000 wrapped + 0.0000 toroSOL (floor 1.051968)',
    })
    expect(cleanedWrap).not.toBeNull()
    expect(cleanedWrap!.detail).toBe('Burned 0.000004 wrapped (floor 1.051968)')
  })
})
