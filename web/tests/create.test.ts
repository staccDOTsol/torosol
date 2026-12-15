import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { handlePrepareCreate } from '../functions/api/prepare-create'
import { serveToroFee } from './_toroFeeRpc'
import { ADDR, resetRpcCircuitBreakersForTest, type WorkerEnv } from '../functions/api/_shared'

// Offline, only the live toroSOL fee is answered: a launch is never built on an assumed fee.
let restore = () => {}
beforeEach(() => {
  if (!LIVE_RPC) restore = serveToroFee()
})
afterEach(() => restore())

afterAll(() => {
  resetRpcCircuitBreakersForTest()
})

const LIVE_RPC = process.env.HELIUS_RPC_URL || process.env.RPC_URL || ''
// Arbitrary non-operator wallet (12Nqk2jy) to prove ZERO hardcoded wallet assumptions (#880)
const ANY_SOL_WALLET = '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2'

describe('Launch Pad /api/prepare-create (New LST + Shield Wrap for ANY wallet)', () => {
  test(
    'rejects missing wallet fail-closed and accepts creator, payer, wallet, or walletAddress',
    async () => {
      const env: WorkerEnv = LIVE_RPC ? { HELIUS_RPC_URL: LIVE_RPC } : { RPC_URL: 'http://127.0.0.1:1' }
      await expect(handlePrepareCreate(env, { mode: 'lst', name: 'stacc', symbol: 'stacc' })).rejects.toThrow(
        'Missing creator wallet address',
      )

      // Frontend historically sent `payer` + `metadataUrl`; all 4 wallet key aliases must work seamlessly!
      for (const key of ['creator', 'payer', 'wallet', 'walletAddress'] as const) {
        const res = await handlePrepareCreate(env, {
          [key]: ANY_SOL_WALLET,
          mode: 'lst',
          name: 'stacc',
          symbol: 'stacc',
          metadataUrl: 'https://torosol.fun/api/meta/05cc85f130.json',
          seedSol: 0.1,
        }, true)
        expect(res.ok).toBe(true)
        expect(res.programId).toBe(ADDR.TORO_PROTOCOL_V2_PROGRAM)
        expect(res.walletTransactions.length).toBeGreaterThanOrEqual(3)
        expect(res.walletTransactions.length).toBeLessThanOrEqual(6)
        for (const tx of res.walletTransactions) {
          expect(tx.bytes).toBeGreaterThan(200)
          expect(tx.bytes).toBeLessThanOrEqual(1232)
        }
        expect(res.txBytes).toBeLessThanOrEqual(4096)
      }
    },
    20_000,
  )

  test(
    'builds valid single-signer Shield Wrap (x1 + recursive x2) for ANY connected wallet',
    async () => {
      const env: WorkerEnv = LIVE_RPC ? { HELIUS_RPC_URL: LIVE_RPC } : { RPC_URL: 'http://127.0.0.1:1' }
      const wrap1 = await handlePrepareCreate(env, {
        payer: ANY_SOL_WALLET,
        mode: 'wrap',
        name: 'Stacc USDC',
        symbol: 'sUSDC',
        underlyingMint: ADDR.USDC_MINT,
        aggroPreset: 'ponzi-max',
        feeMode: 'Hybrid',
        slotRefEnabled: true,
      }, true)
      expect(wrap1.ok).toBe(true)
      expect(wrap1.programId).toBe(ADDR.TORO_PROTOCOL_V2_PROGRAM)
      expect(wrap1.settings.mintBurnFeeBps).toBe(500)
      expect(wrap1.settings.transferFeeBps).toBe(690)
      expect(wrap1.settings.burnShareBps).toBe(9000)
      expect(wrap1.floorLiftPreview.floorLiftAt10xVolPct).toBeGreaterThan(50)
      expect(wrap1.walletTransactions.length).toBe(1)
      expect(wrap1.walletTransactions[0]!.bytes).toBeLessThanOrEqual(1232)

      const wrapCustom = await handlePrepareCreate(env, {
        payer: ANY_SOL_WALLET,
        mode: 'wrap',
        name: 'Custom Burn',
        symbol: 'cBURN',
        underlyingMint: ADDR.TORO_MINT,
        aggroPreset: 'custom',
        mintBurnFeeBps: 333,
        transferFeeBps: 420,
        burnShareBps: 8500,
        creatorHarvestBps: 500,
      }, true)
      expect(wrapCustom.ok).toBe(true)
      expect(wrapCustom.settings.mintBurnFeeBps).toBe(333)
      expect(wrapCustom.settings.transferFeeBps).toBe(420)
      expect(wrapCustom.settings.burnShareBps).toBe(8500)
      expect(wrapCustom.settings.creatorHarvestBps).toBe(500)
      expect(wrapCustom.walletTransactions.length).toBe(1)
      expect(wrapCustom.walletTransactions[0]!.bytes).toBeLessThanOrEqual(1232)

      const wrap2 = await handlePrepareCreate(env, {
        creator: ANY_SOL_WALLET,
        mode: 'wrap',
        name: 'Stacc 2x USDC',
        symbol: 's2USDC',
        underlyingMint: 'FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4',
        aggroPreset: 'most-aggro',
        feeMode: 'Hybrid',
      }, true)
      expect(wrap2.ok).toBe(true)
      expect(wrap2.walletTransactions.length).toBeGreaterThanOrEqual(1)
      expect(wrap2.walletTransactions.length).toBeLessThanOrEqual(4)
      for (const tx of wrap2.walletTransactions) {
        expect(tx.bytes).toBeLessThanOrEqual(1232)
      }
    },
    20_000,
  )

  test(
    'live mainnet RPC simulation PASSES end-to-end for BOTH New LST (stacc) AND Shield Wrap',
    async () => {
    if (!LIVE_RPC) return
    const env: WorkerEnv = { HELIUS_RPC_URL: LIVE_RPC }

    // 1. Stacc's exact failing New LST launch (`stacc` / `stacc` / `0.1 SOL`) simulates ALL 3 steps end-to-end!
    const lstRes = await handlePrepareCreate(env, {
      payer: ADDR.OPERATOR,
      mode: 'lst',
      name: 'stacc',
      symbol: 'stacc',
      metadataUrl: 'https://torosol.fun/api/meta/05cc85f130.json',
      aggroPreset: 'most-aggro',
      feeMode: 'AutoTwap',
      seedSol: 0.1,
      slotRefEnabled: true,
    })
    expect(lstRes.simulation).not.toBeNull()
    expect(lstRes.simulation!.ok).toBe(true)
    expect(lstRes.simulation!.err).toBeNull()
    expect(lstRes.simulation!.unitsConsumed).toBeGreaterThan(50_000)

    // 2. New LST for a DIFFERENT wallet (12Nqk2jy) proving zero hardcoded wallet assumptions!
    const lstAny = await handlePrepareCreate(env, {
      creator: ANY_SOL_WALLET,
      mode: 'lst',
      name: 'anyUserLST',
      symbol: 'anyLST',
      metadataUri: 'https://torosol.fun/api/meta/test.json',
      aggroPreset: 'balanced',
      feeMode: 'AutoTwap',
      seedSol: 0.05,
    })
    expect(lstAny.simulation?.ok).toBe(true)

    // 3. Shield Wrap (USDC -> sUSDC) live mainnet simulation
    const wrapUsdc = await handlePrepareCreate(env, {
      payer: ADDR.OPERATOR,
      mode: 'wrap',
      name: 'Stacc USDC',
      symbol: 'sUSDC',
      underlyingMint: ADDR.USDC_MINT,
      aggroPreset: 'most-aggro',
      feeMode: 'Hybrid',
    })
    expect(wrapUsdc.simulation?.ok).toBe(true)
    expect(wrapUsdc.simulation?.err).toBeNull()

    // 4. Recursive Shield Wrap x2 (toroUSDC -> s2USDC) live mainnet simulation
    const wrapRec = await handlePrepareCreate(env, {
      creator: ANY_SOL_WALLET,
      mode: 'wrap',
      name: 'Stacc 2x USDC',
      symbol: 's2USDC',
      underlyingMint: 'FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4',
      aggroPreset: 'most-aggro',
      feeMode: 'Hybrid',
    })
    expect(wrapRec.simulation?.ok).toBe(true)
    expect(wrapRec.simulation?.err).toBeNull()
    },
    20_000,
  )
})
