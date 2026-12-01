import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js'
import { CHAIN } from '../src/lib/constants'
import {
  buildRouterTokenCatalog,
  computeLocalRouteQuote,
  deriveAtaPk,
  deriveWrapVaultSubPdas,
  ixInitWrapActorRef,
  ixUnwrapTokens,
  ixWrapTokens,
  KNOWN_WRAP_VAULTS,
  TOKEN_2022_PROGRAM_PK,
  TOKEN_PROGRAM_PK,
  TORO_PROTOCOL_PROGRAM_PK,
  USDC_MINT_PK,
} from '../src/lib/protocolTx'
import { handlePrepareRoute } from '../functions/api/prepare-route'
import type { LaunchedAssetItem } from '../src/lib/types'

const TORO_USDC_MINT = KNOWN_WRAP_VAULTS.TORO_USDC.wrappedMint
const TORO_2USDC_MINT = KNOWN_WRAP_VAULTS.TORO_2USDC.wrappedMint
const TORO_LST_MINT = 'ARpP8tFULRYiqoMmdAi4yMycVEuqgBnMkUbj8qBmE1av'

const MOCK_LIVE_ASSETS: LaunchedAssetItem[] = [
  {
    mint: CHAIN.TORO_MINT,
    symbol: 'toroSOL',
    name: 'toroSOL',
    kind: 'TOROSOL',
    underlyingMint: CHAIN.WSOL_MINT,
    torosolPool: CHAIN.ORCA_SOL_POOL,
    aggroPreset: 'MostAggro',
    feeMode: 'AutoTwap',
    currentFeeBps: 200,
    navFloorSol: 2.178,
    spotPriceSol: 2.228,
    premiumBps: 230,
    tvlSol: 21.7,
    vol24hUsd: 8000,
    totalBurned: 13.1,
    totalToroSolBurned: 13.1,
    creator: CHAIN.OPERATOR,
    createdSlot: 300_000_000,
    liveOnChain: true,
    wrapDepth: 0,
    stackedFloorMultiplier: 2.178,
  },
  {
    mint: TORO_USDC_MINT,
    symbol: 'toroUSDC',
    name: 'toroUSDC (Shield x1)',
    kind: 'WRAPPED_SPL_T22',
    underlyingMint: CHAIN.USDC_MINT,
    torosolPool: KNOWN_WRAP_VAULTS.TORO_USDC.whirlpoolWithToroSol,
    aggroPreset: 'MostAggro',
    feeMode: 'AutoTwap',
    currentFeeBps: 300,
    navFloorSol: 1.0397,
    spotPriceSol: 1.0397,
    premiumBps: 0,
    tvlSol: 0.4,
    vol24hUsd: 0,
    totalBurned: 0.05,
    totalToroSolBurned: 0.01,
    creator: CHAIN.ORCA_AUTH_WALLET,
    createdSlot: 476_025_000,
    liveOnChain: true,
    wrapDepth: 1,
    stackedFloorMultiplier: 1.0397,
  },
  {
    mint: TORO_2USDC_MINT,
    symbol: 'toro2USDC',
    name: 'toro2USDC (Over-Shield x2)',
    kind: 'WRAPPED_SPL_T22',
    underlyingMint: TORO_USDC_MINT,
    torosolPool: KNOWN_WRAP_VAULTS.TORO_2USDC.whirlpoolWithToroSol,
    aggroPreset: 'MostAggro',
    feeMode: 'AutoTwap',
    currentFeeBps: 300,
    navFloorSol: 1.0179,
    spotPriceSol: 1.0179,
    premiumBps: 0,
    tvlSol: 0.2,
    vol24hUsd: 0,
    totalBurned: 0.01,
    totalToroSolBurned: 0.01,
    creator: CHAIN.ORCA_AUTH_WALLET,
    createdSlot: 476_026_000,
    liveOnChain: true,
    wrapDepth: 2,
    stackedFloorMultiplier: 1.0583,
  },
  {
    mint: TORO_LST_MINT,
    symbol: 'toroLST-ARpP',
    name: 'toroLST (ARpP8t)',
    kind: 'LAUNCHED_LST',
    underlyingMint: CHAIN.WSOL_MINT,
    torosolPool: 'AQojK3Ez',
    aggroPreset: 'MostAggro',
    feeMode: 'AutoTwap',
    currentFeeBps: 200,
    navFloorSol: 1.0152,
    spotPriceSol: 1.0152,
    premiumBps: 0,
    tvlSol: 0.3,
    vol24hUsd: 0,
    totalBurned: 0.01,
    totalToroSolBurned: 0.01,
    creator: CHAIN.ORCA_AUTH_WALLET,
    createdSlot: 476_027_000,
    liveOnChain: true,
    wrapDepth: 0,
    stackedFloorMultiplier: 1.0152,
  },
]

describe('toroWtvp /router USD-Normalized Quotes, Ix Builders & Live Mainnet Execution (#876)', () => {
  test('RouterSwapView has ZERO external jup.ag redirects', () => {
    const src = fs.readFileSync(path.join(import.meta.dir, '../src/components/RouterSwapView.tsx'), 'utf8')
    expect(src).not.toContain('jup.ag/swap')
    expect(src).not.toContain('window.open')
    expect(src).toContain('/api/prepare-route')
    expect(src).toContain('onSignAndBroadcast')
  })

  test('USD-normalized quote engine prices 0.1 SOL -> toro2USDC accurately (~6.5-7.0, NEVER 0.095)', () => {
    const solUsd = 73.5
    const catalog = buildRouterTokenCatalog({
      assets: MOCK_LIVE_ASSETS,
      navSol: 2.178,
      solUsd,
      t22Bps: 200,
    })
    const solTok = catalog.find((t) => t.mint === CHAIN.WSOL_MINT)!
    const usdcTok = catalog.find((t) => t.mint === CHAIN.USDC_MINT)!
    const toroUsdcTok = catalog.find((t) => t.mint === TORO_USDC_MINT)!
    const toro2UsdcTok = catalog.find((t) => t.mint === TORO_2USDC_MINT)!
    const toroLstTok = catalog.find((t) => t.mint === TORO_LST_MINT)!

    // Bug #2 regression guard: toro2USDC must be priced in USD (~$1.0583), NOT 1.0583 SOL ($77.78)!
    expect(toroUsdcTok.usdPrice).toBeCloseTo(1.0397, 3)
    expect(toro2UsdcTok.usdPrice).toBeCloseTo(1.0583, 3)
    expect(toro2UsdcTok.solPerToken).toBeLessThan(0.02)
    expect(toroLstTok.usdPrice).toBeCloseTo(1.0152 * solUsd, 2)

    const qSolTo2Usdc = computeLocalRouteQuote({
      inTok: solTok,
      outTok: toro2UsdcTok,
      amountIn: 0.1,
      catalog,
      navSol: 2.178,
      solUsd,
    })
    expect(qSolTo2Usdc.inUsdValue).toBeCloseTo(7.35, 2)
    expect(qSolTo2Usdc.netReceived).toBeGreaterThan(6.5)
    expect(qSolTo2Usdc.netReceived).toBeLessThan(7.1)
    expect(qSolTo2Usdc.netReceivedUsd).toBeGreaterThan(6.9)
    expect(qSolTo2Usdc.hops.map((h) => h.label)).toEqual(['SOL', 'USDC', 'toroUSDC', 'toro2USDC'])

    const qUsdcTo2Usdc = computeLocalRouteQuote({
      inTok: usdcTok,
      outTok: toro2UsdcTok,
      amountIn: 10,
      catalog,
      navSol: 2.178,
      solUsd,
    })
    expect(qUsdcTo2Usdc.routeKind).toBe('RECURSIVE_WRAP_CHAIN')
    expect(qUsdcTo2Usdc.netReceived).toBeGreaterThan(8.9)
    expect(qUsdcTo2Usdc.netReceived).toBeLessThan(9.6)
  })

  test('toroWtvp wrap/unwrap/actorRef PDA derivations and instruction layouts match deployed mainnet PDAs', () => {
    const pdas1 = deriveWrapVaultSubPdas(USDC_MINT_PK, 1n)
    expect(pdas1.wrapVault.toBase58()).toBe(KNOWN_WRAP_VAULTS.TORO_USDC.wrapVault)
    expect(pdas1.wrappedMint.toBase58()).toBe(KNOWN_WRAP_VAULTS.TORO_USDC.wrappedMint)
    expect(pdas1.escrow.toBase58()).toBe(KNOWN_WRAP_VAULTS.TORO_USDC.escrow)

    const pdas2 = deriveWrapVaultSubPdas(pdas1.wrappedMint, 2n)
    expect(pdas2.wrapVault.toBase58()).toBe(KNOWN_WRAP_VAULTS.TORO_2USDC.wrapVault)
    expect(pdas2.wrappedMint.toBase58()).toBe(KNOWN_WRAP_VAULTS.TORO_2USDC.wrappedMint)
    expect(pdas2.escrow.toBase58()).toBe(KNOWN_WRAP_VAULTS.TORO_2USDC.escrow)

    const user = Keypair.generate().publicKey
    const ixRef = ixInitWrapActorRef({ payer: user, wrapVault: pdas1.wrapVault, actor: user })
    expect(ixRef.programId.equals(TORO_PROTOCOL_PROGRAM_PK)).toBe(true)
    expect(ixRef.data[0]).toBe(19)
    expect(ixRef.keys.length).toBe(5)

    const ixWrap = ixWrapTokens({
      user,
      wrapVault: pdas1.wrapVault,
      unwrappedMint: USDC_MINT_PK,
      unwrappedTokenProgram: TOKEN_PROGRAM_PK,
      wrappedMint: pdas1.wrappedMint,
      escrow: pdas1.escrow,
      protocolFeeTreasury: pdas1.protocolFeeTreasury,
      userUnwrappedAta: deriveAtaPk(user, USDC_MINT_PK, TOKEN_PROGRAM_PK),
      userWrappedAta: deriveAtaPk(user, pdas1.wrappedMint, TOKEN_2022_PROGRAM_PK),
      amount: 1_000_000n,
      minWrappedOut: 900_000n,
    })
    expect(ixWrap.data[0]).toBe(11)
    expect(ixWrap.data.length).toBe(17)
    expect(ixWrap.keys.length).toBe(14)

    const ixUnwrap = ixUnwrapTokens({
      user,
      wrapVault: pdas1.wrapVault,
      unwrappedMint: USDC_MINT_PK,
      unwrappedTokenProgram: TOKEN_PROGRAM_PK,
      wrappedMint: pdas1.wrappedMint,
      escrow: pdas1.escrow,
      userWrappedAta: deriveAtaPk(user, pdas1.wrappedMint, TOKEN_2022_PROGRAM_PK),
      userUnwrappedAta: deriveAtaPk(user, USDC_MINT_PK, TOKEN_PROGRAM_PK),
      amount: 900_000n,
      minUnwrappedOut: 850_000n,
    })
    expect(ixUnwrap.data[0]).toBe(12)
    expect(ixUnwrap.data.length).toBe(17)
    expect(ixUnwrap.keys.length).toBe(12)
  })

  test('live mainnet handlePrepareRoute builds & simulates <= 1232B v0 txs for ANY wallet (331n, 12N, brand-new 0-ATA)', async () => {
    const rpcUrl = process.env.HELIUS_RPC_URL || process.env.RPC_URL || 'https://api.mainnet-beta.solana.com'
    const env = { HELIUS_RPC_URL: rpcUrl, SOLANA_RPC_URL: rpcUrl } as any

    // 1. 0.1 SOL -> toro2USDC for 331n: MUST quote ~5.5-7.5 toro2USDC (NOT 0.095!), compile <= 1232B v0, simulate OK!
    const r331: any = await handlePrepareRoute(env, {
      payer: CHAIN.OPERATOR,
      inMint: CHAIN.WSOL_MINT,
      outMint: TORO_2USDC_MINT,
      amount: 0.1,
    })
    expect(r331.ok).toBe(true)
    expect(r331.txVersion).toBe('v0')
    expect(r331.txBytes).toBeLessThanOrEqual(1232)
    expect(r331.quote.netOutPostT22).toBeGreaterThan(5.0)
    expect(r331.quote.netOutPostT22).toBeLessThan(8.0)
    expect(r331.quote.netOutUsd).toBeGreaterThan(6.0)
    expect(r331.quote.routeProgram).toBe(CHAIN.TORO_PROTOCOL_PROGRAM)
    expect(r331.simulation?.ok).toBe(true)
    const vtx331 = VersionedTransaction.deserialize(Buffer.from(r331.unsignedTxBase64, 'base64'))
    expect(vtx331.message.compiledInstructions.length).toBeGreaterThanOrEqual(5)

    // 2. 0.1 SOL -> toro2USDC for non-operator 12N: MUST also simulate OK & <= 1232B v0!
    const r12n: any = await handlePrepareRoute(env, {
      payer: CHAIN.ORCA_AUTH_WALLET,
      inMint: CHAIN.WSOL_MINT,
      outMint: TORO_2USDC_MINT,
      amount: 0.1,
    })
    expect(r12n.txVersion).toBe('v0')
    expect(r12n.txBytes).toBeLessThanOrEqual(1232)
    expect(r12n.simulation?.ok).toBe(true)

    // 3. Brand-new zero-ATA wallet MUST ALSO compress <= 1232B standard v0!
    const fresh = Keypair.generate().publicKey.toBase58()
    const rFresh: any = await handlePrepareRoute(env, {
      payer: fresh,
      inMint: CHAIN.WSOL_MINT,
      outMint: TORO_2USDC_MINT,
      amount: 0.1,
    })
    expect(rFresh.txVersion).toBe('v0')
    expect(rFresh.txBytes).toBeLessThanOrEqual(1232)
    const vtxFresh = VersionedTransaction.deserialize(Buffer.from(rFresh.unsignedTxBase64, 'base64'))
    expect(vtxFresh.message.staticAccountKeys[0]!.toBase58()).toBe(fresh)

    // 4. 0.1 SOL -> toroLST-ARpP direct 0% NAV StakePool deposit: MUST simulate OK!
    const rLst: any = await handlePrepareRoute(env, {
      payer: CHAIN.OPERATOR,
      inMint: CHAIN.WSOL_MINT,
      outMint: TORO_LST_MINT,
      amount: 0.1,
    })
    expect(rLst.txVersion).toBe('v0')
    expect(rLst.txBytes).toBeLessThanOrEqual(1232)
    expect(rLst.simulation?.ok).toBe(true)
    expect(rLst.quote.netOutPostT22).toBeGreaterThan(0.08)
    expect(rLst.quote.netOutPostT22).toBeLessThan(0.11)
  })
})
