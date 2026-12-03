import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { ADDR, type WorkerEnv } from '../functions/api/_shared'
import { handlePrepareBurn } from '../functions/api/prepare-burn'
import { handlePrepareMint } from '../functions/api/prepare-mint'
import { handlePrepareRoute, resetRouterDiscoveryCacheForTest } from '../functions/api/prepare-route'
import { handlePrepareCreate, ixAcceptStakePoolManager, rentExemptLamports } from '../functions/api/prepare-create'
import { PublicKey } from '../functions/api/_sol'
import { handlePrepareCrank } from '../functions/api/prepare-crank'
import { handlePrepareCreatorAction } from '../functions/api/prepare-creator-action'
import { handleGetAssets, resetAssetsCacheForTest } from '../functions/api/assets'
import { handleGetCandles, resetCandlesCacheForTest } from '../functions/api/candles'
import { buildArenaState } from '../functions/api/state'
import { onRequestPost as fleetIngestPost } from '../functions/api/fleet-ingest'
import { getIndexerStore, resetMemoryIndexerStoreForTest } from '../functions/api/_indexerStore'
import { ToroIndexerDO, type Env } from '../src/worker'

const LIVE_RPC = process.env.HELIUS_RPC_URL || process.env.RPC_URL || ''
const OPERATOR = ADDR.OPERATOR // 331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth
const OTHER_WALLET = '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2'
const STACC_MINT = '8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq'
const TOROUSDC_MINT = 'FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4'
const TORO2USDC_MINT = '5q32x7gU8kMUV98b6u1kP3fE1s8B2hF8V6Q1p2D3w4E5' // dynamically looked up below
const TOROLST_ARPP_MINT = 'ARpPeG1gG2gY8P2t9sK9d9vN3M6n4J1c1x3k8z9h8p2Q' // dynamically looked up below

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
  return {
    kv,
    get writes() {
      return tracker.writes
    },
  }
}

function createRealSqliteToroDoNamespace(): DurableObjectNamespace {
  const db = new Database(':memory:')
  const sqlShim = {
    exec: <T = Record<string, unknown>>(query: string, ...bindings: unknown[]) => {
      if (bindings.length === 0 && query.includes(';')) {
        db.exec(query)
        return { toArray: () => [] as T[] }
      }
      const trimmed = query.trim().toUpperCase()
      const stmt = db.query(query)
      if (trimmed.startsWith('SELECT')) {
        return { toArray: () => stmt.all(...(bindings as any[])) as T[] }
      }
      stmt.run(...(bindings as any[]))
      return { toArray: () => [] as T[] }
    },
  }
  const doState = {
    blockConcurrencyWhile: async (fn: () => Promise<void>) => {
      await fn()
    },
    storage: { sql: sqlShim },
    getWebSockets: () => [],
    acceptWebSocket: () => {},
  } as unknown as DurableObjectState
  const instance = new ToroIndexerDO(doState, {} as Env)
  return {
    idFromName: (name: string) => ({ toString: () => name }) as DurableObjectId,
    get: () =>
      ({
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          instance.fetch(input instanceof Request ? input : new Request(String(input), init)),
      }) as unknown as DurableObjectStub,
  } as unknown as DurableObjectNamespace
}

describe('Wave B + #978 Final Spec Lock: Full Live Mainnet Verification', () => {
  test('D1 7500 circuit-breaker opens cleanly and falls back to ToroIndexerDO SQLite with 0 KV writes', async () => {
    resetMemoryIndexerStoreForTest()
    const trap = createZeroWriteTrapKv()
    let d1Attempts = 0
    const brokenD1 = {
      prepare: () => ({
        bind: () => ({
          run: async () => {
            d1Attempts++
            throw new Error('D1_ERROR: write limit exceeded (code 7500)')
          },
          first: async () => null,
          all: async () => ({ results: [] }),
        }),
      }),
    } as unknown as D1Database

    const env: WorkerEnv = {
      TOROSOL_KV: trap.kv,
      TORO_DB: brokenD1,
      TORO_INDEXER_DO: createRealSqliteToroDoNamespace(),
    }

    const store = getIndexerStore(env)
    const nowBucket = Math.floor(Date.now() / 1000 / 900) * 900
    await store.upsertCandles([
      {
        mint: STACC_MINT,
        tf: '15m',
        bucketTs: nowBucket,
        open: 1.0,
        high: 1.01,
        low: 1.0,
        close: 1.01,
        navFloor: 1.0,
        volSol: 0.5,
        volUsd: 36,
        burnsCount: 1,
        swapsCount: 2,
      },
    ])
    // Second write immediately after 7500 should skip D1 via circuit breaker!
    const attemptsAfterFirst = d1Attempts
    await store.upsertCandles([
      {
        mint: STACC_MINT,
        tf: '15m',
        bucketTs: nowBucket + 900,
        open: 1.01,
        high: 1.02,
        low: 1.01,
        close: 1.02,
        navFloor: 1.005,
        volSol: 0.25,
        volUsd: 18,
        burnsCount: 1,
        swapsCount: 1,
      },
    ])
    expect(d1Attempts).toBe(attemptsAfterFirst)
    const bars = await store.getCandles(STACC_MINT, '15m', 10)
    expect(bars.length).toBeGreaterThanOrEqual(2)
    expect(trap.writes).toBe(0)
  })

  test('SIMD-0437 rent formula uses exact 5,080 lamports/byte', () => {
    expect(rentExemptLamports(0)).toBe(128n * 5_080n + 10_000n)
    expect(rentExemptLamports(346)).toBe(BigInt(128 + 346) * 5_080n + 10_000n)
  })

  test(
    'Phase 2 Burn (disc 4 & disc 3) + Mint (epoch auto-sync) simulate ok: true on live mainnet',
    async () => {
      if (!LIVE_RPC) return
      const env: WorkerEnv = { HELIUS_RPC_URL: LIVE_RPC }

      const burn4 = await handlePrepareBurn(env, { payer: OPERATOR, toroAmount: 0.001, includeCrank: false })
      expect((burn4 as any).simulation?.ok).toBe(true)

      const burn3 = await handlePrepareBurn(env, { payer: OPERATOR, mode: 'burn_sol', solAmount: 0.002 })
      expect((burn3 as any).simulation?.ok).toBe(true)

      const mintRes = await handlePrepareMint(env, { payer: OPERATOR, solAmount: 0.01 })
      expect(mintRes.simulation?.ok).toBe(true)
    },
    30_000,
  )

  test(
    'Phase 2 Router (disc 9, 27, 34, 35+SinkTail, 36+SinkTail) all compile v0 <= 1,232 B & simulate ok: true',
    async () => {
      if (!LIVE_RPC) return
      resetRouterDiscoveryCacheForTest()
      const env: WorkerEnv = { HELIUS_RPC_URL: LIVE_RPC }

      // SOL -> stacc (disc 9 + auto disc 8)
      const r1 = await handlePrepareRoute(env, {
        payer: OPERATOR,
        inMint: ADDR.WSOL_MINT,
        outMint: STACC_MINT,
        amount: 0.01,
      })
      expect(r1.ok).toBe(true)
      expect(r1.txVersion).toBe('v0')
      expect(r1.txBytes).toBeLessThanOrEqual(1232)
      expect(r1.simulation?.ok).toBe(true)

      // toroSOL -> toroUSDC (disc 27 swap_managed_pair)
      const r2 = await handlePrepareRoute(env, {
        payer: OPERATOR,
        inMint: ADDR.TORO_MINT,
        outMint: TOROUSDC_MINT,
        amount: 0.005,
      })
      expect(r2.ok).toBe(true)
      expect(r2.txVersion).toBe('v0')
      expect(r2.txBytes).toBeLessThanOrEqual(1232)
      expect(r2.simulation?.ok).toBe(true)

      // toroSOL -> stacc (disc 36 + RouterSinkTail(14))
      const r3 = await handlePrepareRoute(env, {
        payer: OPERATOR,
        inMint: ADDR.TORO_MINT,
        outMint: STACC_MINT,
        amount: 0.005,
      })
      expect(r3.ok).toBe(true)
      expect(r3.txVersion).toBe('v0')
      expect(r3.txBytes).toBeLessThanOrEqual(1232)
      expect(r3.simulation?.ok).toBe(true)

      // stacc -> SOL (disc 35 + RouterSinkTail(14))
      const r4 = await handlePrepareRoute(env, {
        payer: OPERATOR,
        inMint: STACC_MINT,
        outMint: ADDR.WSOL_MINT,
        amount: 0.002,
      })
      expect(r4.ok).toBe(true)
      expect(r4.txVersion).toBe('v0')
      expect(r4.txBytes).toBeLessThanOrEqual(1232)
      expect(r4.simulation?.ok).toBe(true)

      // SOL -> JitoSOL (external StakePool)
      const r5 = await handlePrepareRoute(env, {
        payer: OPERATOR,
        inMint: ADDR.WSOL_MINT,
        outMint: ADDR.JITO_SOL_MINT,
        amount: 0.01,
      })
      expect(r5.ok).toBe(true)
      expect(r5.txVersion).toBe('v0')
      expect(r5.txBytes).toBeLessThanOrEqual(1232)
      expect(r5.simulation?.ok).toBe(true)
    },
    45_000,
  )

  test(
    'Phase 3 /create (S8 3 Fee Regimes, mandatory toroSOL Whirlpool + ManagedPair, dynamic P0-5 parentWrapVault)',
    async () => {
      if (!LIVE_RPC) return
      const env: WorkerEnv = { HELIUS_RPC_URL: LIVE_RPC }

      // Composable 10-50bp LST 6-step launch with mandatory toroSOL pool
      const lst = await handlePrepareCreate(env, {
        payer: OPERATOR,
        mode: 'lst',
        name: 'Composable SOL',
        symbol: 'cmpSOL',
        feeRegime: 'composable',
        feeMode: 'AutoTwap',
        referralBps: 50,
        creatorHarvestBps: 500,
        seedSol: 0.1,
      })
      expect(lst.ok).toBe(true)
      expect(lst.walletTransactions.length).toBe(6)
      expect(lst.whirlpool).toBeTruthy()
      expect(lst.settings.solDepositFeeBps).toBe(15)
      expect(lst.settings.solWithdrawalFeeBps).toBe(25)
      expect(lst.settings.pdaStakePoolManager).toBe(true)
      for (const s of lst.walletTransactions) {
        expect(s.bytes).toBeLessThanOrEqual(1232)
      }
      expect(lst.simulation?.ok).toBe(true)
      expect(lst.simulation?.logs.some((l) => l.includes('Instruction: SetManager'))).toBe(true)

      // Exact 7-account v2.2 disc 56 layout check (launchpad.rs:2905-2922)
      const disc56Ix = ixAcceptStakePoolManager({
        currentManager: new PublicKey(OPERATOR),
        launchedLst: new PublicKey(lst.launchStatePda),
        stakePoolProgram: new PublicKey(ADDR.STAKE_POOL_PROGRAM),
        stakePool: new PublicKey(ADDR.STAKE_POOL),
        newManagerFeeAta: new PublicKey(OPERATOR),
        programId: new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM),
      })
      expect(Array.from(disc56Ix.data)).toEqual([56])
      expect(disc56Ix.keys.length).toBe(7)
      expect(disc56Ix.keys[0]!.isSigner).toBe(true)
      expect(disc56Ix.keys[1]!.isWritable).toBe(true)
      expect(disc56Ix.keys[3]!.isWritable).toBe(true)

      // Burn-Engine preset initializes higher non-zero SolDeposit/SolWithdrawal fees (75/100 bp) + disc 56 SetManager
      const lstBurn = await handlePrepareCreate(env, {
        payer: OPERATOR,
        mode: 'lst',
        name: 'Burn Engine SOL',
        symbol: 'brnSOL',
        feeRegime: 'burn-engine',
        seedSol: 0.1,
      })
      expect(lstBurn.ok).toBe(true)
      expect(lstBurn.settings.solDepositFeeBps).toBe(75)
      expect(lstBurn.settings.solWithdrawalFeeBps).toBe(100)
      expect(lstBurn.settings.pdaStakePoolManager).toBe(true)
      expect(lstBurn.simulation?.ok).toBe(true)
      expect(lstBurn.simulation?.logs.some((l) => l.includes('Instruction: SetManager'))).toBe(true)

      // Recursive Shield Wrap x2 (toroUSDC) dynamically discovers parentWrapVault 54gbPDBL... on-chain!
      const recWrap = await handlePrepareCreate(env, {
        payer: OPERATOR,
        mode: 'wrap',
        name: 'Balanced 2x USDC',
        symbol: 'b2USDC',
        underlyingMint: TOROUSDC_MINT,
        feeRegime: 'balanced',
        feeMode: 'AutoTwap',
        creatorHarvestBps: 250,
      })
      expect(recWrap.ok).toBe(true)
      expect(recWrap.whirlpool).toBeTruthy()
      for (const s of recWrap.walletTransactions) {
        expect(s.bytes).toBeLessThanOrEqual(1232)
      }
      expect(recWrap.simulation?.ok).toBe(true)
    },
    30_000,
  )

  test(
    'Phase 4 Cranks (disc 2 stacc + disc 21 toroUSDC) & Creator Controls (set_fee/renounce + renounced guard)',
    async () => {
      if (!LIVE_RPC) return
      const env: WorkerEnv = { HELIUS_RPC_URL: LIVE_RPC }

      const crankStacc = await handlePrepareCrank(env, { payer: OPERATOR, mint: STACC_MINT, action: 'auto' })
      expect(crankStacc.ok).toBe(true)
      expect(crankStacc.txBytes).toBeLessThanOrEqual(1232)
      expect(crankStacc.simulation?.ok).toBe(true)

      const crankToroUsdc = await handlePrepareCrank(env, {
        payer: OPERATOR,
        mint: TOROUSDC_MINT,
        action: 'crank_60_40',
      })
      expect(crankToroUsdc.ok).toBe(true)
      expect(crankToroUsdc.txBytes).toBeLessThanOrEqual(1232)
      expect(crankToroUsdc.simulation?.ok).toBe(true)

      // Dynamically look up toroUSDC's real active on-chain creator (ZERO hardcoded wallet assumption!)
      const assetsForCreator = await handleGetAssets(env)
      const toroUsdcAsset = assetsForCreator.assets.find((a) => a.mint === TOROUSDC_MINT)
      expect(toroUsdcAsset?.onChainCreator).toBeTruthy()
      const realCreator = toroUsdcAsset!.onChainCreator!
      const nonCreator = realCreator === OPERATOR ? OTHER_WALLET : OPERATOR

      // Creator controls on active unrenounced toroUSDC wrap
      const setFeeWrap = await handlePrepareCreatorAction(env, {
        payer: realCreator,
        mint: TOROUSDC_MINT,
        action: 'set_fee',
        newFeeBps: 175,
      })
      expect(setFeeWrap.ok).toBe(true)
      expect(setFeeWrap.simulation?.ok).toBe(true)

      const renounceWrap = await handlePrepareCreatorAction(env, {
        payer: realCreator,
        mint: TOROUSDC_MINT,
        action: 'renounce',
        zeroCreatorHarvest: true,
      })
      expect(renounceWrap.ok).toBe(true)
      expect(renounceWrap.simulation?.ok).toBe(true)

      // Non-creator wallet MUST be rejected fail-closed!
      await expect(
        handlePrepareCreatorAction(env, {
          payer: nonCreator,
          mint: TOROUSDC_MINT,
          action: 'set_fee',
          newFeeBps: 150,
        }),
      ).rejects.toThrow()

      // Renounced stacc MUST be rejected fail-closed even for operator!
      await expect(
        handlePrepareCreatorAction(env, {
          payer: OPERATOR,
          mint: STACC_MINT,
          action: 'set_fee',
          newFeeBps: 150,
        }),
      ).rejects.toThrow()
    },
    30_000,
  )

  test(
    '#978 S4/S5/S6/S7 Live /api/assets & /api/candles (authorities, ProgramData, dynamic fees, stacc bars, 0 KV writes)',
    async () => {
      if (!LIVE_RPC) return
      resetAssetsCacheForTest()
      resetCandlesCacheForTest()
      const trap = createZeroWriteTrapKv()
      const env: WorkerEnv = { HELIUS_RPC_URL: LIVE_RPC, TOROSOL_KV: trap.kv }

      const assetsRes = await handleGetAssets(env)
      expect(assetsRes.assets.length).toBeGreaterThanOrEqual(4)
      expect(assetsRes.empireSummary.redeemableProtocolBackingSol).toBeGreaterThan(0)
      expect(assetsRes.empireSummary.operatorFleetPoolCount).toBeGreaterThanOrEqual(51)
      expect((assetsRes.empireSummary as any).estimatedEmpireLiquidityUsd).toBeUndefined()

      const toro = assetsRes.assets.find((a) => a.mint === ADDR.TORO_MINT)
      expect(toro).toBeDefined()
      expect(toro!.authorities?.feeAuthorityKind).toBe('EOA Wallet')
      expect(toro!.authorities?.freezeAuthority).toBeNull()
      expect(toro!.programAuthority?.upgradeAuthority).toBe(OPERATOR)
      expect(toro!.programAuthority?.lastDeploySlot).toBeGreaterThan(400_000_000)
      expect(toro!.programAuthority?.auditStatus).toBe('Unaudited / Live Mainnet Beta')
      expect(toro!.currentFeeBps).toBeGreaterThan(0)
      expect(toro!.feeRails).toBeDefined()
      expect(toro!.feeRails!.transferFeeBps).toBe(toro!.currentFeeBps)
      expect(toro!.feeRails!.solDepositFeeBps).toBeGreaterThanOrEqual(0)
      expect(toro!.feeRails!.solWithdrawalFeeBps).toBeGreaterThanOrEqual(0)
      expect(typeof toro!.feeRails!.slotRefEnabled).toBe('boolean')

      const stacc = assetsRes.assets.find((a) => a.mint === STACC_MINT)
      expect(stacc).toBeDefined()
      expect(stacc!.authorities?.feeAuthorityKind).toBe('Program PDA')
      expect(stacc!.creator).toBe(OPERATOR)
      expect(stacc!.pendingWithheldAtoms).toBeDefined()
      expect(stacc!.feeRails).toBeDefined()
      expect(stacc!.feeRails!.transferFeeBps).toBe(stacc!.currentFeeBps)
      expect(stacc!.feeRails!.slotRefFloorBps).toBeGreaterThan(0)

      const toroUsdc = assetsRes.assets.find((a) => a.mint === TOROUSDC_MINT)
      expect(toroUsdc?.feeRails).toBeDefined()
      expect(toroUsdc!.feeRails!.unwrapFeeBps).toBeGreaterThanOrEqual(0)
      expect(toroUsdc!.feeRails!.wrapFeeBps).toBeGreaterThanOrEqual(0)

      const toro2Usdc = assetsRes.assets.find((a) => a.symbol === 'toro2USDC' || (a.wrapDepth ?? 0) >= 2)
      expect(toro2Usdc).toBeDefined()
      expect(toro2Usdc!.torosolPool.length).toBeGreaterThanOrEqual(32)

      // Fresh launch (stacc) renders immediate baseline floor candles (>= 2 bars, 0 NaN)
      const staccCandles = await handleGetCandles(env, { mint: STACC_MINT, tf: '15m', limit: 50 })
      expect(staccCandles.candles.length).toBeGreaterThanOrEqual(2)
      for (const bar of staccCandles.candles) {
        expect(Number.isFinite(bar.open) && bar.open > 0).toBe(true)
        expect(Number.isFinite(bar.navFloor) && bar.navFloor > 0).toBe(true)
      }

      // Silence unused constant lint
      expect(TORO2USDC_MINT.length).toBeGreaterThan(10)
      expect(TOROLST_ARPP_MINT.length).toBeGreaterThan(10)
      expect(trap.writes).toBe(0)
    },
    30_000,
  )

  test(
    '#1009 + #971 C3: fleet-ingest persists 69 rigs / 196 proto25 pools to ToroIndexerDO SQLite (KV-cap immune), drives /api/assets dynamically, and ToroIndexerDO.alarm() refreshes live state',
    async () => {
      resetAssetsCacheForTest()
      const db = new Database(':memory:')
      const sqlShim = {
        exec: <T = Record<string, unknown>>(query: string, ...bindings: unknown[]) => {
          if (bindings.length === 0 && query.includes(';')) {
            db.exec(query)
            return { toArray: () => [] as T[] }
          }
          const trimmed = query.trim().toUpperCase()
          const stmt = db.query(query)
          if (trimmed.startsWith('SELECT')) {
            return { toArray: () => stmt.all(...(bindings as any[])) as T[] }
          }
          stmt.run(...(bindings as any[]))
          return { toArray: () => [] as T[] }
        },
      }
      let scheduledAlarmAt: number | null = null
      const wsSent: string[] = []
      const fakeSocket = {
        send: (msg: string) => wsSent.push(msg),
      } as unknown as WebSocket
      const doState = {
        blockConcurrencyWhile: async (fn: () => Promise<void>) => {
          await fn()
        },
        storage: {
          sql: sqlShim,
          getAlarm: async () => scheduledAlarmAt,
          setAlarm: async (ts: number | Date) => {
            scheduledAlarmAt = typeof ts === 'number' ? ts : ts.getTime()
          },
        },
        getWebSockets: () => [fakeSocket],
        acceptWebSocket: () => {},
      } as unknown as DurableObjectState

      const doEnv: Env = {
        ...(LIVE_RPC ? { HELIUS_RPC_URL: LIVE_RPC } : {}),
        ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
      }
      const instance = new ToroIndexerDO(doState, doEnv)
      const doNs = {
        idFromName: (name: string) => ({ toString: () => name }) as DurableObjectId,
        get: () =>
          ({
            fetch: (input: RequestInfo | URL, init?: RequestInit) =>
              instance.fetch(input instanceof Request ? input : new Request(String(input), init)),
          }) as unknown as DurableObjectStub,
      } as unknown as DurableObjectNamespace

      const trap = createZeroWriteTrapKv()
      const env: WorkerEnv = {
        ...(LIVE_RPC ? { HELIUS_RPC_URL: LIVE_RPC } : {}),
        FLEET_INGEST_TOKEN: 'test-secret-1009',
        TOROSOL_KV: trap.kv,
        TORO_INDEXER_DO: doNs,
      }

      // 1. POST /api/fleet-ingest succeeds via ToroIndexerDO SQLite even when KV rejects writes (429 cap!)
      const ingestPayload = {
        updatedAt: new Date().toISOString(),
        totalArbFillsObserved: 2373,
        headline: {
          totalConfigs12N: 384,
          activePoolsCount: 196,
          toroSolActivePoolsCount: 69,
          proto25Count: 196,
          raydiumLockedPositionsCount: 8,
          orcaCustomLockedPositionsCount: 5,
        },
        toroSolKeeperSnapshot: {
          totalArbWaves: 5957,
          snipedWaves: 5914,
          snipeRatePct: 99.53,
        },
        watchedPools: [],
        kingmakerRigs: Array.from({ length: 69 }, (_, i) => ({
          id: `rig-${i}`,
          pair: `TOK${i} / toroSOL`,
          pool: `RigPool${String(i).padStart(2, '0')}111111111111111111111111111111111`,
          feeRateBp: 15,
          active: true,
        })),
      }
      const ingestReq = new Request('https://torosol.fun/api/fleet-ingest', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-secret-1009',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(ingestPayload),
      })
      const ingestRes = await fleetIngestPost({ request: ingestReq, env } as any)
      expect(ingestRes.status).toBe(200)
      const ingestJson = (await ingestRes.json()) as any
      expect(ingestJson.ok).toBe(true)
      expect(ingestJson.storage).toBe('do')
      // STRICT 0 KV WRITES when ToroIndexerDO persists cleanly (#1133) + no spurious idle alarm on fleet push!
      expect(trap.writes).toBe(0)
      expect(scheduledAlarmAt).toBeNull()

      // 2. /api/assets dynamically reflects live 69 rigs / 196 proto25 pools (NOT frozen at 51 / 178!)
      if (LIVE_RPC) {
        const assetsRes = await handleGetAssets(env)
        expect(assetsRes.totalToroRigs).toBeGreaterThanOrEqual(69)
        expect(assetsRes.empireSummary.activeProto25Pools).toBe(196)
        expect(assetsRes.empireSummary.operatorFleetPoolCount).toBeGreaterThanOrEqual(69)
      }

      // 3. ToroIndexerDO.alarm() (#971 C3) refreshes live NAV, updates alarm_runs, notifies sockets & re-arms (120s w/ WS)
      await instance.alarm()
      expect(scheduledAlarmAt).not.toBeNull()
      const statusRes = await instance.fetch(new Request('https://toro-indexer.internal/internal/status'))
      const status = (await statusRes.json()) as any
      expect(status.ok).toBe(true)
      expect(status.alarmRuns).toBe(1)
      expect(status.hasFleetSnapshot).toBe(true)
      expect(status.lastAlarmAt).toBeTruthy()
      if (LIVE_RPC) {
        expect(status.lastNavSol).toBeGreaterThan(1.0)
        expect(wsSent.some((m) => m.includes('"event":"heartbeat"'))).toBe(true)
      }
    },
    30_000,
  )

  test(
    'Bug #3 + #1052 live mainnet checks: stacc candles clean (no ~2.22 spike) & stacc -> USDC respects solWithdrawalFeeBps',
    async () => {
      if (!LIVE_RPC) return
      resetMemoryIndexerStoreForTest()
      resetCandlesCacheForTest()
      resetAssetsCacheForTest()
      resetRouterDiscoveryCacheForTest()
      const trap = createZeroWriteTrapKv()
      const env: WorkerEnv = { HELIUS_RPC_URL: LIVE_RPC, TOROSOL_KV: trap.kv }

      // 1. Live stacc & toroUSDC 1h candles must have zero toroSOL ~2.22 navAfter leaks (even on cold memory store!)
      const [staccCandles, usdcCandles] = await Promise.all([
        handleGetCandles(env, { mint: STACC_MINT, tf: '1h', limit: 100 }),
        handleGetCandles(env, { mint: TOROUSDC_MINT, tf: '1h', limit: 100 }),
      ])
      expect(staccCandles.candles.length).toBeGreaterThanOrEqual(6)
      for (const bar of staccCandles.candles) {
        expect(bar.high).toBeLessThan(1.6)
        expect(bar.close).toBeLessThan(1.6)
        expect(bar.navFloor).toBeLessThan(1.6)
      }
      expect(usdcCandles.candles.length).toBeGreaterThanOrEqual(6)
      for (const bar of usdcCandles.candles) {
        expect(bar.high).toBeLessThan(1.6)
        expect(bar.close).toBeLessThan(1.6)
        expect(bar.navFloor).toBeLessThan(1.6)
      }

      // 2. CANDIDATE 13 (STAKEPOOL_LST_TO_USDC) stacc -> USDC simulates ok with live solWithdrawalFeeBps margin
      const exitUsdc = await handlePrepareRoute(env, {
        payer: OPERATOR,
        inMint: STACC_MINT,
        outMint: ADDR.USDC_MINT,
        amount: 0.002,
      })
      expect(exitUsdc.ok).toBe(true)
      expect(exitUsdc.quote.routeKind).toBe('STAKEPOOL_LST_TO_USDC')
      expect(exitUsdc.txVersion).toBe('v0')
      expect(exitUsdc.txBytes).toBeLessThanOrEqual(1232)
      expect(exitUsdc.simulation?.ok).toBe(true)

      // 3. Live /api/assets sparklines (toroUSDC & toro2USDC clean, no 2.24 leak) + /api/state Epoch 1104 + tight 50bp slippage LST routes
      const [assetsRes, stateRes, solToStaccTight] = await Promise.all([
        handleGetAssets(env),
        buildArenaState(env),
        handlePrepareRoute(env, {
          payer: OPERATOR,
          inMint: ADDR.WSOL_MINT,
          outMint: STACC_MINT,
          amount: 0.01,
          slippageBps: 50,
        }),
      ])
      const usdcAsset = assetsRes.assets.find((a) => a.mint === TOROUSDC_MINT)
      expect(usdcAsset).toBeDefined()
      for (const pt of usdcAsset!.sparkline) {
        expect(pt).toBeLessThan(1.5)
      }
      expect(stateRes.epoch.current).toBeGreaterThanOrEqual(1104)
      expect(stateRes.backing.transferFeeBps).toBeGreaterThanOrEqual(0)
      expect(stateRes.backing.transferFeeBps).toBeLessThanOrEqual(2000)
      if (stateRes.epoch.nextFeeEpoch !== null) {
        expect(stateRes.epoch.nextFeeEpoch).toBeGreaterThan(stateRes.epoch.current)
        expect(stateRes.epoch.nextEpochFeeBps).toBeGreaterThanOrEqual(0)
        expect(stateRes.epoch.scheduledFeeEtaHours).toBeGreaterThan(0)
      } else {
        expect(stateRes.epoch.nextEpochFeeBps).toBeNull()
        expect(stateRes.epoch.scheduledFeeEtaHours).toBeNull()
      }
      expect(solToStaccTight.ok).toBe(true)
      expect(solToStaccTight.simulation?.ok).toBe(true)
      expect(trap.writes).toBe(0)
    },
    45_000,
  )
})
