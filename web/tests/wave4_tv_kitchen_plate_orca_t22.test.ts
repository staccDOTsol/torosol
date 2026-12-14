import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ADDR } from '../functions/api/_shared'
import { calcT22OrcaTokenMax, handlePrepareCreate } from '../functions/api/prepare-create'
import { resolveWrapVaultOnChain } from '../functions/api/prepare-wrap-trade'
import { buildHonestPostGenesisCandles } from '../functions/api/candles'
import {
  isDeadProgramSymbol,
  isLivePlayableAsset,
  parseWrapSubRoute,
  serializeWrapSubRoute,
} from '../src/components/WrapLaunchpadData'
import worker, { isValidTorosolSpaRoute, type Env } from '../src/worker'

describe('Wave 4 & 5: TradingView (#1113), Zero-GPA MintAuthority (#1134), Honest Candles (#1136), Live-Only /wrap (#1132), Visible ?how (#1130) & Orca T22 (#1129)', () => {
  it('computes exact T22 gross-up tokenMax for Orca IncreaseLiquidityV2 at 10% spicy + 5% toroSOL (#1129)', () => {
    const req = 1_000_000n
    const gross10 = (req * 10_000n + 8_999n) / 9_000n
    const max10 = calcT22OrcaTokenMax(req, 1000)
    expect(max10).toBeGreaterThanOrEqual(gross10)
    expect(max10).toBeGreaterThan(1_111_112n)

    const gross5 = (req * 10_000n + 9_499n) / 9_500n
    const max5 = calcT22OrcaTokenMax(req, 500)
    expect(max5).toBeGreaterThanOrEqual(gross5)

    const gross25 = (req * 10_000n + 7_499n) / 7_500n
    expect(calcT22OrcaTokenMax(req, 2500)).toBeGreaterThanOrEqual(gross25)
  })

  it('builds bootstrapPool: true launch at 10% spicy transferFeeBps with valid tx1 simulation (#1129)', async () => {
    const fundedCreator = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'
    const res = await handlePrepareCreate({} as any, {
      creator: fundedCreator,
      mode: 'wrap',
      symbol: 'xSPICY',
      name: 'Spicy Test Wrap',
      underlyingMint: ADDR.USDC_MINT,
      transferFeeBps: 1000,
      mintBurnFeeBps: 100,
      unwrapFeeBps: 100,
      burnShareBps: 9000,
      bootstrapPool: true,
    })
    expect(res.ok).toBe(true)
    expect(res.walletTransactions.length).toBeGreaterThanOrEqual(2)
    expect(res.simulation?.ok).toBe(true)
    expect(res.simulation?.err).toBeNull()
  })

  it('resolves live 62sN5ruW WrapVault directly from mint.mintAuthority with 0 getProgramAccounts calls (#1134)', async () => {
    // BiFTmLPu is a live 62sN5ruW xSOL mint whose mintAuthority IS its WrapVault PDA
    const vault = await resolveWrapVaultOnChain({} as any, 'BiFTmLPu1jvfv3tJ6QLYBTDCHaDTG42sxZL6FAjgdk7w')
    expect(vault).not.toBeNull()
    expect(vault?.programId).toBe(ADDR.TORO_PROTOCOL_V2_PROGRAM)
    expect(vault?.wrappedMint).toBe('BiFTmLPu1jvfv3tJ6QLYBTDCHaDTG42sxZL6FAjgdk7w')
  })

  it('emits strictly honest post-genesis candles with 0 synthetic pre-launch bars (#1136)', () => {
    const nowSec = 1_776_000_000
    // 1. Brand-new coin launched 20s ago -> EXACTLY 1 bar (open=1.0, close=1.052692)
    const fresh = buildHonestPostGenesisCandles({
      existingCandles: [],
      doWrapEvents: [{ tsMs: (nowSec - 20) * 1000, backing: 1.0, amountIn: 0.1, kind: 'LAUNCH' }],
      tfSec: 900,
      nowSec,
      liveFloor: 1.052692,
      liveSpot: 1.052692,
      limit: 300,
    })
    expect(fresh.length).toBe(1)
    expect(fresh[0]!.open).toBe(1)
    expect(fresh[0]!.high).toBeCloseTo(1.052692, 5)
    expect(fresh[0]!.low).toBe(1)
    expect(fresh[0]!.close).toBeCloseTo(1.052692, 5)

    // 2. 30-min-old coin on 15m -> at most 3 bars, quiet middle bucket strictly flat with 0 volume
    const aged = buildHonestPostGenesisCandles({
      existingCandles: [],
      doWrapEvents: [
        { tsMs: (nowSec - 1800) * 1000, backing: 1.0, amountIn: 1.0, kind: 'LAUNCH' },
      ],
      tfSec: 900,
      nowSec,
      liveFloor: 1.02,
      liveSpot: 1.02,
      limit: 300,
    })
    expect(aged.length).toBeGreaterThanOrEqual(2)
    expect(aged.length).toBeLessThanOrEqual(3)
    // 3. On-chain getSignaturesForAddress genesis anchor (e.g. 9XNZc3f2: genesis 1797214225 -> lift 1797214227 -> 1.067251) (#1143)
    const sigBars = buildHonestPostGenesisCandles({
      existingCandles: [],
      doWrapEvents: [],
      sigGenesisSec: 1797214225,
      sigLiftSec: 1797214227,
      sigTxCount: 3,
      tfSec: 60,
      nowSec: 1797215220,
      liveFloor: 1.067251,
      liveSpot: 1.067251,
      limit: 300,
    })
    expect(sigBars[0]!.time).toBe(1797214200)
    expect(sigBars[0]!.open).toBe(1)
    expect(sigBars[0]!.close).toBe(1)
    expect(sigBars[1]!.time).toBe(1797214260)
    expect(sigBars[1]!.open).toBe(1)
    expect(sigBars[1]!.high).toBeCloseTo(1.067251, 5)
    expect(sigBars[1]!.close).toBeCloseTo(1.067251, 5)
    expect(sigBars[sigBars.length - 1]!.close).toBeCloseTo(1.067251, 5)
    expect(sigBars.every((b) => b.time >= 1797214200)).toBe(true)

    const tvSrc = readFileSync(join(import.meta.dir, '..', 'src', 'components', 'TradingViewWrapChart.tsx'), 'utf8')
    expect(tvSrc).toContain("'mainSeriesProperties.style': 3")
    expect(tvSrc).toContain('#10B981')
  })

  it('strictly hides ALL dead 62c8kgj1 coins and dead rigs on /wrap* (#1132)', () => {
    expect(isDeadProgramSymbol('toroUSDC')).toBe(true)
    expect(isDeadProgramSymbol('WSOL / HQUD (2JFwRaPC POL)')).toBe(true)
    expect(isDeadProgramSymbol('SOL / stacc')).toBe(true)
    expect(isDeadProgramSymbol('SOL / toroSOL (Flagship)')).toBe(false)
    expect(isDeadProgramSymbol('USDC / toroSOL')).toBe(false)

    const deadAsset = {
      mint: 'FYyD1er1V81X1y6sS5n7vL6oK5N3E8kE8P1W6rF2p4t1',
      symbol: 'toroUSDC',
      name: 'toroUSDC',
      kind: 'WRAPPED_SPL_T22',
      underlyingMint: ADDR.USDC_MINT,
      torosolPool: '',
      aggroPreset: 'Balanced',
      feeMode: 'AutoTwap',
      currentFeeBps: 150,
      navFloorSol: 1.095,
      spotPriceSol: 1.095,
      premiumBps: 0,
      tvlSol: 0,
      vol24hUsd: 0,
      totalBurned: 0,
      totalToroSolBurned: 0,
      creator: '',
      createdSlot: 476026000,
      liveOnChain: true,
      playableNow: false,
      programAuthority: {
        programId: ADDR.TORO_PROTOCOL_PROGRAM,
        programData: '',
        upgradeAuthority: null,
        lastDeploySlot: 0,
        auditStatus: 'Archived',
      },
    } as any
    expect(isLivePlayableAsset(deadAsset)).toBe(false)

    const liveV2Asset = {
      ...deadAsset,
      mint: '6P4sLxA2test',
      symbol: 'xUSDC',
      createdSlot: 481211574,
      playableNow: true,
      programAuthority: {
        ...deadAsset.programAuthority,
        programId: ADDR.TORO_PROTOCOL_V2_PROGRAM,
      },
    }
    expect(isLivePlayableAsset(liveV2Asset)).toBe(true)
  })

  it('parses and serializes /wrap/kitchens?mint=<ca> without hijacking to /wrap/launch (#1122)', () => {
    const usdc = ADDR.USDC_MINT
    const parsed = parseWrapSubRoute({
      pathname: '/wrap/kitchens',
      search: `?mint=${usdc}&sort=burnt`,
      hash: '',
    })
    expect(parsed.tab).toBe('kitchens')
    expect(parsed.kitchenMint).toBe(usdc)
    expect(parsed.kitchenSort).toBe('burnt')
    expect(serializeWrapSubRoute(parsed)).toBe(`/wrap/kitchens?mint=${usdc}&sort=burnt`)

    const launchParsed = parseWrapSubRoute({
      pathname: '/wrap/launch',
      search: `?mint=${usdc}`,
      hash: '',
    })
    expect(launchParsed.tab).toBe('launch')
    expect(launchParsed.prefillMint).toBe(usdc)
  })

  it('mounts TradingView on /wrap & / terminal, exposes ? how + link ?how everywhere, and ignores charting_library in git (#1113 #1130 #1132)', () => {
    const viewsSrc = readFileSync(join(import.meta.dir, '..', 'src', 'components', 'WrapLaunchpadViews.tsx'), 'utf8')
    const launchSrc = readFileSync(join(import.meta.dir, '..', 'src', 'components', 'CreateLaunchpadView.tsx'), 'utf8')
    const termSrc = readFileSync(join(import.meta.dir, '..', 'src', 'components', 'TerminalChartView.tsx'), 'utf8')
    const appSrc = readFileSync(join(import.meta.dir, '..', 'src', 'App.tsx'), 'utf8')
    const gitignore = readFileSync(join(import.meta.dir, '..', '..', '.gitignore'), 'utf8')

    // TradingView on both /wrap and / Pro Terminal
    expect(viewsSrc).toContain('<TradingViewWrapChart')
    expect(viewsSrc).toContain("defaultInterval={dish.isFlagship ? '15' : '1'}")
    expect(termSrc).toContain('<TradingViewWrapChart')
    expect(termSrc).toContain('theme="dark"')
    expect(termSrc).not.toContain('lightweight-charts')

    // #1130 visible ? how + link ?how in headers & share strips
    expect(launchSrc).toContain('data-testid="header-how-btn"')
    expect(launchSrc).toContain('? how')
    expect(launchSrc).toContain('data-testid="header-copy-how-btn"')
    expect(launchSrc).toContain('link ?how')
    expect(launchSrc).toContain('data-testid="share-copy-how-btn"')
    expect(viewsSrc).toContain('data-testid="share-copy-how-btn"')
    expect(appSrc).toContain('data-testid="header-how-btn"')
    expect(appSrc).toContain('data-testid="header-copy-how-btn"')
    expect(termSrc).toContain('data-testid="share-copy-how-btn"')

    // #1132 MyPlate hides dead 62c8kgj1 coins completely & excludes native SOL
    expect(viewsSrc).not.toContain('plate-archived-section')
    expect(viewsSrc).toContain('mint === CHAIN.WSOL_MINT')
    expect(viewsSrc).toContain('give-it-a-kitchen-btn')
    expect(viewsSrc).toContain('kitchen-filter-bar')
    expect(viewsSrc).toContain('be the first kitchen for')

    // License hygiene
    expect(gitignore).toContain('public/charting_library/')
    expect(gitignore).toContain('dist/charting_library/')
  })

  it('allows all canonical SPA routes and rejects unknown page paths with genuine 404 (#1168)', async () => {
    const wranglerToml = readFileSync(join(import.meta.dir, '..', 'wrangler.toml'), 'utf8')
    expect(wranglerToml).toContain('not_found_handling = "none"')

    for (const ok of [
      '/',
      '/terminal',
      '/wrap',
      '/wrap/explore',
      '/wrap/launch',
      '/wrap/kitchens',
      '/wrap/plate',
      '/wrap/how',
      '/wrap/how/2',
      '/wrap/coin/9XNZc3f2j4eYSPPF5YYbZ8JuCXBgCpk1giSpAdWK5QB',
      '/coin/9XNZc3f2j4eYSPPF5YYbZ8JuCXBgCpk1giSpAdWK5QB',
      '/token/Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt',
      '/explore',
      '/create',
      '/router',
      '/mint',
      '/crank',
      '/fleet',
      '/portfolio',
    ]) {
      expect(isValidTorosolSpaRoute(ok)).toBe(true)
    }
    for (const bad of [
      '/nonexistent-404-check',
      '/wrap/does-not-exist',
      '/wrap/coin/not-a-valid-mint',
      '/wp-admin',
      '/random/path/here',
    ]) {
      expect(isValidTorosolSpaRoute(bad)).toBe(false)
    }

    const mockEnv = {
      ASSETS: {
        fetch: async (req: Request) => {
          const p = new URL(req.url).pathname
          if (p === '/') {
            return new Response('<!doctype html><html><head></head><body>spa</body></html>', {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            })
          }
          return new Response('Not Found', { status: 404 })
        },
      },
    } as unknown as Env
    const mockCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext

    const res404 = await worker.fetch(new Request('https://torosol.fun/nonexistent-404-check'), mockEnv, mockCtx)
    expect(res404.status).toBe(404)
    expect(res404.headers.get('X-Robots-Tag')).toBe('noindex')
    const html404 = await res404.text()
    expect(html404).toContain('href="/wrap"')
    expect(html404).toContain('href="/"')

    const head404 = await worker.fetch(
      new Request('https://torosol.fun/nonexistent-404-check', { method: 'HEAD' }),
      mockEnv,
      mockCtx,
    )
    expect(head404.status).toBe(404)
    expect(await head404.text()).toBe('')

    const resTerm = await worker.fetch(new Request('https://torosol.fun/terminal'), mockEnv, mockCtx)
    expect(resTerm.status).toBe(200)
    expect(resTerm.headers.get('Content-Type')).toContain('text/html')

    const resCoin = await worker.fetch(
      new Request('https://torosol.fun/coin/9XNZc3f2j4eYSPPF5YYbZ8JuCXBgCpk1giSpAdWK5QB'),
      mockEnv,
      mockCtx,
    )
    expect(resCoin.status).toBe(200)
    expect(resCoin.headers.get('Content-Type')).toContain('text/html')
  })
})
