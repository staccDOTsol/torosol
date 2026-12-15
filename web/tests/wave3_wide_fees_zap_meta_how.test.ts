import { afterEach, describe, expect, it } from 'bun:test'
import { ADDR } from '../functions/api/_shared'
import { computeBalanceAwareFundingPlan } from '../functions/api/prepare-wrap-trade'
import { handlePrepareCreate } from '../functions/api/prepare-create'
import { handleMetadataUpload } from '../functions/api/metadata/upload'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildDirectCoinDish, parseWrapSubRoute, serializeWrapSubRoute } from '../src/components/WrapLaunchpadData'
import { buildHowStepsForView } from '../src/components/HowCursorTour'
import workerDefault from '../src/worker'
import { noNetwork } from './_network'

let restoreFetch = () => {}
afterEach(() => { restoreFetch(); restoreFetch = () => {} })

// Minimal valid 2-frame animated GIF89a (42 bytes)
const TINY_ANIM_GIF = Uint8Array.from([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0xff, 0x8f, 0xb1,
  0x00, 0x00, 0x00, 0x21, 0xf9, 0x04, 0x01, 0x0a, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
])

describe('Wave 3: Wide Fees (0..99%), SOL IN/OUT Top-Up, GIF Metadata Upload, & ?how Deep Links', () => {
  it('computes all 3 balance-aware funding states cleanly (#1065)', () => {
    // State 1: Full balance held (0 swap!)
    const s1 = computeBalanceAwareFundingPlan({
      fundingMode: 'auto',
      unwrappedMint: ADDR.USDC_MINT,
      rawSymbol: 'USDC',
      requestedRawUi: 100,
      heldRawUi: 250,
      heldSolUi: 1.5,
    })
    expect(s1.state).toBe('full-balance')
    expect(s1.solNeededUi).toBe(0)
    expect(s1.shortfallRawUi).toBe(0)
    expect(s1.swapVia).toBe('none')
    expect(s1.badge).toContain('0 SWAP')

    // State 2: Partial balance held -> use 100% held + swap ONLY shortfall from SOL!
    const s2 = computeBalanceAwareFundingPlan({
      fundingMode: 'auto',
      unwrappedMint: ADDR.USDC_MINT,
      rawSymbol: 'USDC',
      requestedRawUi: 100,
      heldRawUi: 40,
      heldSolUi: 2.0,
      estSolForShortfall: 0.72,
    })
    expect(s2.state).toBe('partial-topup')
    expect(s2.usedHeldRawUi).toBe(40)
    expect(s2.shortfallRawUi).toBe(60)
    expect(s2.solNeededUi).toBe(0.72)
    expect(s2.swapVia).toBe('jupiter')
    expect(s2.badge).toContain('TOP-UP')

    // State 3: Default SOL IN when 0 underlying held or fundingMode='sol'
    const s3 = computeBalanceAwareFundingPlan({
      fundingMode: 'sol',
      unwrappedMint: ADDR.USDC_MINT,
      rawSymbol: 'USDC',
      requestedRawUi: 20,
      solInAmount: 0.25,
      heldRawUi: 0,
      heldSolUi: 1.0,
      estRawFromSol: 21.5,
    })
    expect(s3.state).toBe('sol-in')
    expect(s3.solNeededUi).toBe(0.25)
    expect(s3.totalRawUi).toBe(21.5)
    expect(s3.badge).toContain('SOL IN')

    // toroSOL underlying uses native Sanctum SP12tWFx 0% deposit!
    const s4 = computeBalanceAwareFundingPlan({
      fundingMode: 'sol',
      unwrappedMint: ADDR.TORO_MINT,
      rawSymbol: 'toroSOL',
      requestedRawUi: 0.1,
      solInAmount: 0.25,
      heldRawUi: 0,
      heldSolUi: 1.0,
      estRawFromSol: 0.076,
    })
    expect(s4.swapVia).toBe('native-torosol-sp12t')
  })

  it('auto-routes wrap >10%..99% to Fwd8W2RJ, <=10% to 62sN5ruW, and LST 0..95% to SP12tWFx (#1065)', async () => {
    restoreFetch = noNetwork()
    const offlineEnv: any = { RPC_URL: 'http://127.0.0.1:1' }

    const wrap10 = await handlePrepareCreate(offlineEnv, {
      creator: ADDR.OPERATOR,
      mode: 'wrap',
      underlyingMint: ADDR.USDC_MINT,
      symbol: 'xUSDC10',
      name: 'Spicy USDC',
      transferFeeBps: 1000,
    }, true)
    expect(wrap10.programId).toBe(ADDR.TORO_PROTOCOL_V2_PROGRAM)
    expect(wrap10.settings.transferFeeBps).toBe(1000)

    const wrap50 = await handlePrepareCreate(offlineEnv, {
      creator: ADDR.OPERATOR,
      mode: 'wrap',
      underlyingMint: ADDR.USDC_MINT,
      symbol: 'xUSDC50',
      name: 'Nuclear USDC',
      transferFeeBps: 5000,
    }, true)
    expect(wrap50.programId).toBe(ADDR.WRAP_NAV_PINOCCHIO_PROGRAM)
    expect(wrap50.txCount).toBe(1)
    expect(wrap50.txBytes).toBeLessThanOrEqual(1232)
    expect(wrap50.settings.transferFeeBps).toBe(5000)
    expect(wrap50.settings.burnShareBps).toBe(10_000)

    const lst25 = await handlePrepareCreate(offlineEnv, {
      creator: ADDR.OPERATOR,
      mode: 'lst',
      symbol: 'nukeSOL',
      name: 'Nuclear SOL',
      solDepositFeeBps: 2500,
      solWithdrawalFeeBps: 2500,
      transferFeeBps: 2500,
      seedSol: 0.05,
    }, true)
    expect(lst25.programId).toBe(ADDR.STAKE_POOL_PROGRAM)
    expect(lst25.txCount).toBe(2)
    expect(lst25.settings.solDepositFeeBps).toBe(2500)
    expect(lst25.settings.solWithdrawalFeeBps).toBe(2500)
    expect(lst25.settings.transferFeeBps).toBe(2500)
  })

  it('uploads animated GIF89a + bio & socials cleanly via POST /api/metadata/upload (#1077)', async () => {
    const fd = new FormData()
    fd.append('file', new Blob([TINY_ANIM_GIF], { type: 'image/gif' }), 'party.gif')
    fd.append('name', 'Party Coin')
    fd.append('symbol', 'xPARTY')
    fd.append('description', 'Every trade burns supply forever')
    fd.append('twitter', 'https://x.com/torosol_fun')
    fd.append('telegram', 'https://t.me/torosol')
    fd.append('website', 'https://torosol.fun/wrap')
    fd.append('kind', 'wrap')

    const req = new Request('https://torosol.fun/api/metadata/upload', {
      method: 'POST',
      body: fd,
    })
    const res = await handleMetadataUpload(req, {})
    expect(res.status).toBe(200)
    const json = (await res.json()) as any
    expect(json.ok).toBe(true)
    expect(json.contentType).toBe('image/gif')
    expect(json.imageUrl).toContain('https://torosol.fun/api/img/')
    expect(json.metadataUrl).toContain('https://torosol.fun/api/meta/')
    expect(json.metadata.extensions.twitter).toBe('https://x.com/torosol_fun')
    expect(json.metadata.extensions.telegram).toBe('https://t.me/torosol')
    expect(json.metadata.extensions.website).toBe('https://torosol.fun/wrap')
  })

  it('deep-links /wrap/how/*, ?how on any view, and all filter/coin/plate params + OG (#1084..#1087)', async () => {
    expect(parseWrapSubRoute({ pathname: '/wrap/how/3', search: '', hash: '' })).toMatchObject({
      tab: 'explore',
      howOpen: true,
      howStep: 3,
    })
    expect(parseWrapSubRoute({ pathname: '/wrap/launch', search: '?how&mode=lst', hash: '' })).toMatchObject({
      tab: 'launch',
      howOpen: true,
      howStep: 1,
    })
    expect(
      parseWrapSubRoute({
        pathname: `/wrap/coin/${ADDR.TORO_MINT}`,
        search: '?side=sell&amount=2.5&out=raw&how=2',
        hash: '',
      }),
    ).toMatchObject({
      tab: 'coin',
      mint: ADDR.TORO_MINT,
      coinSide: 'uncook',
      coinAmount: '2.5',
      coinOut: 'raw',
      howOpen: true,
      howStep: 2,
    })
    expect(parseWrapSubRoute({ pathname: '/wrap/plate', search: `?wallet=${ADDR.OPERATOR}`, hash: '' })).toMatchObject({
      tab: 'plate',
      plateWallet: ADDR.OPERATOR,
    })
    expect(
      serializeWrapSubRoute({ tab: 'coin', mint: ADDR.TORO_MINT, coinSide: 'uncook', coinAmount: '1.5', coinOut: 'raw' }),
    ).toBe(`/wrap/coin/${ADDR.TORO_MINT}?side=sell&amount=1.5&out=raw`)

    // Context-aware LMGTFY cursor steps exist for all 6 views
    for (const v of ['discover', 'launch', 'coin', 'kitchens', 'plate', 'terminal'] as const) {
      const steps = buildHowStepsForView(v, 'xTORO')
      // Fees and floors move on chain, so the walkthrough never states a number for them.
      for (const st of steps) expect(st.bubble).not.toMatch(/\d\s*%|\d\.\d|\bbps?\b/i)
      expect(steps.length).toBeGreaterThanOrEqual(2)
      expect(steps[steps.length - 1]!.isCta).toBe(true)
    }

    // SSR OG tags for /wrap/how and /wrap/launch?how
    const baseHtml = `<!doctype html><html><head><title>toroSOL</title><meta property="og:title" content="old" /><meta property="og:description" content="old" /><meta property="og:image" content="https://torosol.fun/og-torosol.png" /></head><body></body></html>`
    const env: any = {
      ASSETS: {
        fetch: async () => new Response(baseHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }),
      },
    }
    for (const url of ['https://torosol.fun/wrap/how', 'https://torosol.fun/wrap/launch?how']) {
      const res = await workerDefault.fetch(new Request(url), env, {
        waitUntil: () => {},
        passThroughOnException: () => {},
      } as any)
      expect(res.status).toBe(200)
      const html = await res.text()
      expect(html).toContain('How Up-Only Coins Work in 15 Seconds')
      expect(html).toContain('https://torosol.fun/og-wrap.png')
    }
  })

  it('resolves newly launched Fwd8W2RJ coin directly without falling back to toroSOL (#1103)', () => {
    const tusdcMint = '4RnKJDZ3EKsWnFqQ5zVgFeZfuf9WPFLfX8ZG7uRzSkHf'
    const dish = buildDirectCoinDish(
      tusdcMint,
      {
        ok: true,
        found: true,
        mint: tusdcMint,
        symbol: 'tUSDC',
        name: 'Toro USDC',
        existingT22FeeBps: 2500,
        isWrapVault: true,
        wrapVaultPda: '6ij2CkmVqEas5q8fvoKaZycibDfw3rRnmgozJf9UravA',
        wrapEngine: 'wrap_nav_pinocchio',
        underlyingMint: ADDR.USDC_MINT,
        underlyingSymbol: 'USDC',
        backing: 1.0,
        wrapDepth: 1,
        programId: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
      },
      {
        ok: true,
        playableNow: true,
        engine: 'wrap_nav_pinocchio',
        programId: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
        mint: tusdcMint,
        unwrappedMint: ADDR.USDC_MINT,
        rawSymbol: 'USDC',
        quote: { backing: 1.0, transferFeeBps: 2500, feeBps: 0, burnShareBps: 10000 },
      },
    )
    expect(dish).not.toBeNull()
    expect(dish!.mint).toBe(tusdcMint)
    expect(dish!.wrappedSymbol).toBe('tUSDC')
    expect(dish!.rawSymbol).toBe('USDC')
    expect(dish!.transferFeeBps).toBe(2500)
    expect(dish!.isFlagship).toBe(false)
    expect(dish!.isLiveExecutable).toBe(true)
    expect(dish!.programBadge).toBe('Fwd8W2RJ live')

    // Missing / nonexistent mint returns null (never silently substitutes toroSOL!)
    const missing = buildDirectCoinDish('11111111111111111111111111111112', { ok: false, found: false }, null)
    expect(missing).toBeNull()
  })

  it('keeps all 4 tunable sliders, % inputs, and toggle pills visible inside tune knobs (#1103)', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'src', 'components', 'CreateLaunchpadView.tsx'), 'utf8')
    expect(src).toContain('data-testid="tune-knobs-drawer"')
    expect(src).toContain('data-testid="t22-slider"')
    expect(src).toContain('data-testid="t22-pct-input"')
    expect(src).toContain('data-testid="entry-exit-slider"')
    expect(src).toContain('data-testid="entry-exit-pct-input"')
    expect(src).toContain('data-testid="burn-split-slider"')
    expect(src).toContain('data-testid="burn-split-pct-input"')
    expect(src).toContain('data-testid="creator-cut-slider"')
    expect(src).toContain('data-testid="creator-cut-pct-input"')
    expect(src).toContain('data-testid="knob-antibot-btn"')
    expect(src).toContain('data-testid="knob-feemode-btn"')
    expect(src).toContain('data-testid="knob-pool-btn"')
    // Must never fall back /wrap/coin/:mint to liveDishes[0]!
    expect(src).not.toContain('liveDishes.find((d) => d.mint === subRoute.mint || d.mint.startsWith(subRoute.mint!)) ??\n      liveDishes[0]!')
  })
})
