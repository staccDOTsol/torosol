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
  TOKEN_2022_PROGRAM_PK,
  TOKEN_PROGRAM_PK,
  TORO_PROTOCOL_PROGRAM_PK,
  USDC_MINT_PK,
} from '../src/lib/protocolTx'
import { handlePrepareRoute, resetRouterDiscoveryCacheForTest } from '../functions/api/prepare-route'
import type { LaunchedAssetItem } from '../src/lib/types'

// Test fixtures representing live mainnet mints (NEVER hardcoded in production router code!)
const TORO_USDC_MINT = 'FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4'
const TORO_2USDC_MINT = '3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde'
const TORO_LST_MINT = 'ARpP8tFULRYiqoMmdAi4yMycVEuqgBnMkUbj8qBmE1av'
const STACC_LST_MINT = '8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq'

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
    torosolPool: 'AowCFrJnuwXFCqXrukTpnrAwUsN8TjKcLLWdDg5ENrW6',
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
    torosolPool: 'BDVSAJqju1thg2KtCn3ei3QLpjqFoyKeTTo24XzzKwh8',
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
    torosolPool: 'qLxb9oJRdBDor24jca3pFLempEsDujDWKTctgRXyQpN',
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
  {
    mint: STACC_LST_MINT,
    symbol: 'stacc',
    name: 'stacc',
    kind: 'LAUNCHED_LST',
    underlyingMint: CHAIN.WSOL_MINT,
    torosolPool: '',
    aggroPreset: 'MostAggro',
    feeMode: 'AutoTwap',
    currentFeeBps: 200,
    navFloorSol: 1.0,
    spotPriceSol: 1.0,
    premiumBps: 0,
    tvlSol: 0.05,
    vol24hUsd: 0,
    totalBurned: 0,
    totalToroSolBurned: 0,
    creator: CHAIN.OPERATOR,
    createdSlot: 476_056_000,
    liveOnChain: true,
    wrapDepth: 0,
    stackedFloorMultiplier: 1.0,
  },
]

// Needs live Solana mainnet. CI sets OFFLINE=1 because public RPCs refuse these reads at random.
const live = process.env.OFFLINE ? test.skip : test

describe('toroWtvp /router 100% Dynamic Discovery, USD-Normalized Quotes & Live Mainnet Execution (#876/#901/#904)', () => {
  test('ZERO static launch, WrapVault, or Whirlpool tables in prepare-route.ts and protocolTx.ts', () => {
    const routerSrc = fs.readFileSync(path.join(import.meta.dir, '../functions/api/prepare-route.ts'), 'utf8')
    const txSrc = fs.readFileSync(path.join(import.meta.dir, '../src/lib/protocolTx.ts'), 'utf8')
    const viewSrc = fs.readFileSync(path.join(import.meta.dir, '../src/components/RouterSwapView.tsx'), 'utf8')

    // Zero external jup.ag redirects
    expect(viewSrc).not.toContain('jup.ag/swap')
    expect(viewSrc).not.toContain('window.open')
    expect(viewSrc).toContain('/api/prepare-route')
    expect(viewSrc).toContain('onSignAndBroadcast')
    expect(viewSrc).toContain('inline-token-swap')
    expect(viewSrc).toContain('swap-modal-card')

    // #912: Inline Swap dock on /token/:mint + global SwapModal across Explore, Portfolio & Arena
    const modalSrc = fs.readFileSync(path.join(import.meta.dir, '../src/components/SwapModal.tsx'), 'utf8')
    const termSrc = fs.readFileSync(path.join(import.meta.dir, '../src/components/TerminalChartView.tsx'), 'utf8')
    const expSrc = fs.readFileSync(path.join(import.meta.dir, '../src/components/ExploreDiscoveryView.tsx'), 'utf8')
    const portSrc = fs.readFileSync(path.join(import.meta.dir, '../src/components/PortfolioView.tsx'), 'utf8')
    const appSrc = fs.readFileSync(path.join(import.meta.dir, '../src/App.tsx'), 'utf8')
    expect(modalSrc).toContain('createPortal')
    expect(modalSrc).toContain("e.key === 'Escape'")
    expect(modalSrc).toContain('role="dialog"')
    expect(modalSrc).toContain('aria-modal="true"')
    expect(termSrc).toContain('renderTokenSwapSlot')
    expect(termSrc).toContain('chart-quick-swap-btn')
    expect(expSrc).toContain('onOpenSwap')
    expect(portSrc).toContain('Quick swap')
    expect(appSrc).toContain('<SwapModal')
    expect(appSrc).toContain('variant="embedded"')

    // #998: ZERO native <select> token pickers in Swap dock, SwapModal, /router, or Chart header — custom <TokenSelector> with rich metadata!
    const selectorSrc = fs.readFileSync(path.join(import.meta.dir, '../src/components/TokenSelector.tsx'), 'utf8')
    expect(viewSrc).not.toContain('<select')
    expect(termSrc).not.toContain('<select')
    expect(viewSrc).toContain('<TokenSelector')
    expect(termSrc).toContain('<TokenSelector')
    expect(selectorSrc).toContain('TokenAvatar')
    expect(selectorSrc).toContain('t22FeeBps')
    expect(selectorSrc).toContain('token-selector-search')
    expect(selectorSrc).toContain('stopImmediatePropagation')
    expect(selectorSrc).not.toContain('—')
    expect(selectorSrc).not.toContain('–')

    // #1007: normalizeLaunchedAsset preserves Wave B authorities, programAuthority, feeRails, and schedule fields;
    // TerminalChartView strictly scopes non-toroSOL flow banner stats to asset (zero toroSOL leak!)
    const apiSrc = fs.readFileSync(path.join(import.meta.dir, '../src/lib/api.ts'), 'utf8')
    expect(apiSrc).toContain('authorities,')
    expect(apiSrc).toContain('programAuthority,')
    expect(apiSrc).toContain('feeRails,')
    expect(apiSrc).toContain('nextEpochFeeBps:')
    expect(apiSrc).toContain('pendingLiftPct:')
    expect(termSrc).toContain('const assetElimDisplay = isToroSol ? totalBurntToroSol : asset.totalBurned')
    expect(termSrc).toContain('const vol24hUsd = firstKnown(asset.vol24hUsd, isToroSol ? state?.prices.vol24hUsd : null)')

    // Iron-Law #904: ZERO static tables of toroWtvp launches, wraps, pairs, or Whirlpools!
    const forbiddenStaticTokens = [
      'KNOWN_WRAP_VAULTS',
      'KNOWN_LAUNCHED_LSTS',
      'KNOWN_STAKE_POOLS',
      'KNOWN_WRAP_VAULT_PDAS',
      'CANONICAL_WHIRLPOOLS',
      STACC_LST_MINT,
      TORO_LST_MINT,
      TORO_USDC_MINT,
      TORO_2USDC_MINT,
      '54gbPDBLWzNP3bjFVfc43cMp4QNUeFVucUkwADDPZsDL',
      '7pK3m1kMLgzGgyNvXAqKvdyWmk497ELJv8QujJptCPqt',
      'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',
      'AowCFrJnuwXFCqXrukTpnrAwUsN8TjKcLLWdDg5ENrW6',
      'BDVSAJqju1thg2KtCn3ei3QLpjqFoyKeTTo24XzzKwh8',
      'Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb',
    ]
    for (const tok of forbiddenStaticTokens) {
      expect(routerSrc).not.toContain(tok)
      expect(txSrc).not.toContain(tok)
    }
  })

  test('USD-normalized quote engine prices 0.1 SOL -> toro2USDC & 0.05 SOL -> stacc accurately', () => {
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
    const staccTok = catalog.find((t) => t.mint === STACC_LST_MINT)!

    expect(toroUsdcTok.usdPrice).toBeCloseTo(1.0397, 3)
    expect(toro2UsdcTok.usdPrice).toBeCloseTo(1.0583, 3)
    expect(toro2UsdcTok.solPerToken).toBeLessThan(0.02)
    expect(toroLstTok.usdPrice).toBeCloseTo(1.0152 * solUsd, 2)
    expect(staccTok.symbol).toBe('stacc')
    expect(staccTok.usdPrice).toBeCloseTo(1.0 * solUsd, 2)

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

    const qSolToStacc = computeLocalRouteQuote({
      inTok: solTok,
      outTok: staccTok,
      amountIn: 0.05,
      catalog,
      navSol: 2.178,
      solUsd,
    })
    expect(qSolToStacc.routeKind).toBe('DIRECT_STAKEPOOL_MINT')
    expect(qSolToStacc.netReceived).toBeCloseTo(0.05, 4)
  })

  test('toroWtvp wrap/unwrap/actorRef PDA derivations and instruction layouts match deployed mainnet PDAs', () => {
    // These vaults were created by the first program, which still owns them on mainnet.
    const firstProgram = new PublicKey('toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG')
    const pdas1 = deriveWrapVaultSubPdas(USDC_MINT_PK, 1n, firstProgram)
    expect(pdas1.wrapVault.toBase58()).toBe('54gbPDBLWzNP3bjFVfc43cMp4QNUeFVucUkwADDPZsDL')
    expect(pdas1.wrappedMint.toBase58()).toBe(TORO_USDC_MINT)
    expect(pdas1.escrow.toBase58()).toBe('68GF6dQP2hnf2KLPvAZTjKmebbvGSiJBrwhSjjcZLpRH')

    const pdas2 = deriveWrapVaultSubPdas(pdas1.wrappedMint, 2n, firstProgram)
    expect(pdas2.wrapVault.toBase58()).toBe('7pK3m1kMLgzGgyNvXAqKvdyWmk497ELJv8QujJptCPqt')
    expect(pdas2.wrappedMint.toBase58()).toBe(TORO_2USDC_MINT)
    expect(pdas2.escrow.toBase58()).toBe('9xr4TdDa4imHxZEgvere2ptc4Cwyr8XKL18VwySmR7WL')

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

  live(
    'live mainnet dynamic handlePrepareRoute builds & simulates <= 1232B v0 txs for stacc, toro2USDC, toroLST, and JitoSOL',
    async () => {
      resetRouterDiscoveryCacheForTest()
      const rpcUrl = process.env.HELIUS_RPC_URL || process.env.RPC_URL || 'https://api.mainnet-beta.solana.com'
      const env = { HELIUS_RPC_URL: rpcUrl, SOLANA_RPC_URL: rpcUrl } as any

      // 1. Live net-new LaunchedLst: 0.05 SOL -> stacc (8DBGSYB2...) for 331n & 12N & fresh 0-ATA wallet!
      const rStacc331: any = await handlePrepareRoute(env, {
        payer: CHAIN.OPERATOR,
        inMint: CHAIN.WSOL_MINT,
        outMint: STACC_LST_MINT,
        amount: 0.05,
      })
      expect(rStacc331.ok).toBe(true)
      expect(rStacc331.txVersion).toBe('v0')
      expect(rStacc331.txBytes).toBeLessThanOrEqual(1232)
      expect(rStacc331.quote.inSymbol).toBe('SOL')
      expect(rStacc331.quote.outSymbol).toBe('stacc')
      expect(rStacc331.quote.netOutPostT22).toBeGreaterThan(0.035)
      expect(rStacc331.quote.netOutPostT22).toBeLessThan(0.055)
      expect(rStacc331.simulation?.ok).toBe(true)

      const rStacc12n: any = await handlePrepareRoute(env, {
        payer: CHAIN.ORCA_AUTH_WALLET,
        inMint: CHAIN.WSOL_MINT,
        outMint: STACC_LST_MINT,
        amount: 0.05,
      })
      expect(rStacc12n.txVersion).toBe('v0')
      expect(rStacc12n.txBytes).toBeLessThanOrEqual(1232)
      expect(rStacc12n.quote.outSymbol).toBe('stacc')
      expect(rStacc12n.simulation?.ok).toBe(true)

      // 2. Live net-new LaunchedLst swap: 0.002 stacc -> toroSOL (disc 36 + auto disc 33) for 331n!
      const rStaccToToro: any = await handlePrepareRoute(env, {
        payer: CHAIN.OPERATOR,
        inMint: STACC_LST_MINT,
        outMint: CHAIN.TORO_MINT,
        amount: 0.002,
      })
      expect(rStaccToToro.ok).toBe(true)
      expect(rStaccToToro.txVersion).toBe('v0')
      expect(rStaccToToro.txBytes).toBeLessThanOrEqual(1232)
      expect(rStaccToToro.quote.inSymbol).toBe('stacc')
      expect(rStaccToToro.quote.outSymbol).toBe('toroSOL')
      expect(rStaccToToro.quote.netOutPostT22).toBeGreaterThan(0.0005)
      expect(rStaccToToro.simulation?.ok).toBe(true)

      // 3. Live net-new LaunchedLst redeem: 0.002 stacc -> SOL (disc 35) for 331n!
      const rStaccToSol: any = await handlePrepareRoute(env, {
        payer: CHAIN.OPERATOR,
        inMint: STACC_LST_MINT,
        outMint: CHAIN.WSOL_MINT,
        amount: 0.002,
      })
      expect(rStaccToSol.ok).toBe(true)
      expect(rStaccToSol.txVersion).toBe('v0')
      expect(rStaccToSol.txBytes).toBeLessThanOrEqual(1232)
      expect(rStaccToSol.quote.inSymbol).toBe('stacc')
      expect(rStaccToSol.quote.outSymbol).toBe('SOL')
      expect(rStaccToSol.quote.netOutPostT22).toBeGreaterThan(0.0018)
      expect(rStaccToSol.simulation?.ok).toBe(true)

      // 3b. Live net-new LaunchedLst -> USDC (disc 35 + Orca 4bp) for 331n!
      const rStaccToUsdc: any = await handlePrepareRoute(env, {
        payer: CHAIN.OPERATOR,
        inMint: STACC_LST_MINT,
        outMint: CHAIN.USDC_MINT,
        amount: 0.002,
      })
      expect(rStaccToUsdc.ok).toBe(true)
      expect(rStaccToUsdc.txVersion).toBe('v0')
      expect(rStaccToUsdc.txBytes).toBeLessThanOrEqual(1232)
      expect(rStaccToUsdc.quote.inSymbol).toBe('stacc')
      expect(rStaccToUsdc.quote.outSymbol).toBe('USDC')
      expect(rStaccToUsdc.simulation?.ok).toBe(true)

      // 4. Live dynamic recursive WrapVault: 0.1 SOL -> toro2USDC for 331n, 12N, and 0-ATA fresh wallet!
      const r331: any = await handlePrepareRoute(env, {
        payer: CHAIN.OPERATOR,
        inMint: CHAIN.WSOL_MINT,
        outMint: TORO_2USDC_MINT,
        amount: 0.1,
      })
      expect(r331.ok).toBe(true)
      expect(r331.txVersion).toBe('v0')
      expect(r331.txBytes).toBeLessThanOrEqual(1232)
      expect(r331.quote.outSymbol).toBe('toro2USDC')
      expect(r331.quote.netOutPostT22).toBeGreaterThan(5.0)
      expect(r331.quote.netOutPostT22).toBeLessThan(8.5)
      expect(r331.quote.netOutUsd).toBeGreaterThan(6.0)
      expect(r331.quote.routeProgram).toBe(CHAIN.TORO_PROTOCOL_PROGRAM)
      expect(r331.simulation?.ok).toBe(true)
      const vtx331 = VersionedTransaction.deserialize(Buffer.from(r331.unsignedTxBase64, 'base64'))
      expect(vtx331.message.compiledInstructions.length).toBeGreaterThanOrEqual(5)

      const r12n: any = await handlePrepareRoute(env, {
        payer: CHAIN.ORCA_AUTH_WALLET,
        inMint: CHAIN.WSOL_MINT,
        outMint: TORO_2USDC_MINT,
        amount: 0.1,
      })
      expect(r12n.txVersion).toBe('v0')
      expect(r12n.txBytes).toBeLessThanOrEqual(1232)
      expect(r12n.simulation?.ok).toBe(true)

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

      // 5. Live dynamic LaunchedLst toroLST-ARpP: 0.1 SOL -> toroLST-ARpP
      const rLst: any = await handlePrepareRoute(env, {
        payer: CHAIN.OPERATOR,
        inMint: CHAIN.WSOL_MINT,
        outMint: TORO_LST_MINT,
        amount: 0.1,
      })
      expect(rLst.txVersion).toBe('v0')
      expect(rLst.txBytes).toBeLessThanOrEqual(1232)
      expect(rLst.quote.outSymbol).toBe('toroLST-ARpP')
      expect(rLst.simulation?.ok).toBe(true)
      expect(rLst.quote.netOutPostT22).toBeGreaterThan(0.08)
      expect(rLst.quote.netOutPostT22).toBeLessThan(0.11)

      // 6. Live dynamic external SPL StakePool (ZERO static table!): 0.05 SOL -> JitoSOL
      const rJito: any = await handlePrepareRoute(env, {
        payer: CHAIN.OPERATOR,
        inMint: CHAIN.WSOL_MINT,
        outMint: CHAIN.JITOSOL_MINT,
        amount: 0.05,
      })
      expect(rJito.txVersion).toBe('v0')
      expect(rJito.txBytes).toBeLessThanOrEqual(1232)
      expect(rJito.quote.outSymbol).toBe('JitoSOL')
      expect(rJito.simulation?.ok).toBe(true)
    },
    30_000,
  )
})
