import { CHAIN } from './constants'
import type {
  AggroPresetKey,
  AggroSlug,
  AppRoute,
  CandleTimeframe,
  ExploreAggroFilter,
  ExploreKindFilter,
  ExploreSortKey,
  FleetViewKey,
  TokenActionKey,
} from './types'

const VALID_TF = new Set<CandleTimeframe>(['1m', '5m', '15m', '1h', '4h', '1d'])
const VALID_ACTION = new Set<TokenActionKey>(['trade', 'mint', 'wrap', 'crank'])
const VALID_SORT = new Set<ExploreSortKey>(['activity', 'climb', 'tvl', 'burned', 'new'])
const VALID_KIND = new Set<ExploreKindFilter>(['all', 'lst', 'wrap'])
const VALID_AGGRO = new Set<ExploreAggroFilter>(['all', 'chill', 'balanced', 'aggro'])
const VALID_FLEET_VIEW = new Set<FleetViewKey>(['map', 'heatmap', 'dials', 'pol'])

export function isLikelyPubkey(s: string | null | undefined): s is string {
  if (!s) return false
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim())
}

export function aggroSlugToPreset(slug: AggroSlug): AggroPresetKey {
  if (slug === 'chill') return 'Chill'
  if (slug === 'balanced') return 'Balanced'
  return 'MostAggro'
}

export function aggroPresetToSlug(preset: AggroPresetKey): AggroSlug {
  if (preset === 'Chill') return 'chill'
  if (preset === 'Balanced') return 'balanced'
  return 'aggro'
}

function parseAggroSlug(raw: string | null, fallback: AggroSlug = 'aggro'): AggroSlug {
  const s = (raw || '').trim().toLowerCase()
  if (s === 'chill') return 'chill'
  if (s === 'balanced') return 'balanced'
  if (s === 'aggro' || s === 'most-aggro' || s === 'mostaggro') return 'aggro'
  return fallback
}

export function parseRouteFromLocation(loc?: { pathname: string; search: string; hash: string }): AppRoute {
  const pathname = (loc?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/'))
    .replace(/\/+$/, '') || '/'
  const search = loc?.search ?? (typeof window !== 'undefined' ? window.location.search : '')
  const hash = (loc?.hash ?? (typeof window !== 'undefined' ? window.location.hash : ''))
    .replace(/^#/, '')
    .trim()
    .toLowerCase()
  const params = new URLSearchParams(search)

  // Legacy compatibility: /?tab=fleet, /?tab=lp, /#fleet, /#lp, /lp
  const legacyTab = (params.get('tab') || '').trim().toLowerCase()
  if (
    pathname === '/lp' ||
    legacyTab === 'lp' ||
    hash === 'lp' ||
    hash === 'orca-lp-opps'
  ) {
    return { view: 'fleet', rig: params.get('rig') || null, subview: 'pol' }
  }
  if (legacyTab === 'fleet' || hash === 'fleet') {
    const svRaw = (params.get('view') || '').toLowerCase()
    const sv = (svRaw === 'grid' ? 'heatmap' : svRaw) as FleetViewKey
    return {
      view: 'fleet',
      rig: params.get('rig') || null,
      subview: VALID_FLEET_VIEW.has(sv) ? sv : 'map',
    }
  }

  if (pathname === '/explore' || legacyTab === 'explore') {
    const sortRaw = (params.get('sort') || 'activity').toLowerCase() as ExploreSortKey
    const kindRaw = (params.get('kind') || 'all').toLowerCase() as ExploreKindFilter
    const aggroRaw = (params.get('aggro') || 'all').toLowerCase()
    const aggroNorm: ExploreAggroFilter =
      aggroRaw === 'most-aggro' || aggroRaw === 'mostaggro'
        ? 'aggro'
        : VALID_AGGRO.has(aggroRaw as ExploreAggroFilter)
          ? (aggroRaw as ExploreAggroFilter)
          : 'all'
    return {
      view: 'explore',
      sort: VALID_SORT.has(sortRaw) ? sortRaw : 'activity',
      kind: VALID_KIND.has(kindRaw) ? kindRaw : 'all',
      aggro: aggroNorm,
      q: (params.get('q') || '').slice(0, 80),
    }
  }

  if (
    pathname === '/wrap' ||
    pathname.startsWith('/wrap/') ||
    pathname === '/create' ||
    pathname === '/launch' ||
    pathname.startsWith('/launch/') ||
    legacyTab === 'create' ||
    legacyTab === 'launchpad' ||
    legacyTab === 'wrap'
  ) {
    const modeRaw = (params.get('mode') || '').toLowerCase()
    const defaultMode: 'lst' | 'wrap' = modeRaw === 'lst' ? 'lst' : 'wrap'
    const underlyingRaw = (params.get('u') || params.get('underlying') || '').trim()
    return {
      view: 'create',
      mode: defaultMode,
      aggro: parseAggroSlug(params.get('aggro'), 'aggro'),
      underlying: isLikelyPubkey(underlyingRaw) ? underlyingRaw : CHAIN.TORO_MINT,
    }
  }

  if (pathname === '/router' || legacyTab === 'router') {
    const inRaw = (params.get('in') || '').trim()
    const outRaw = (params.get('out') || '').trim()
    const amountRaw = (params.get('amount') || '1.0').trim()
    const refRaw = (params.get('ref') || '').trim()
    return {
      view: 'router',
      inMint: isLikelyPubkey(inRaw) ? inRaw : CHAIN.WSOL_MINT,
      outMint: isLikelyPubkey(outRaw) ? outRaw : CHAIN.TORO_MINT,
      amount: /^\d*\.?\d*$/.test(amountRaw) && amountRaw.length <= 16 ? amountRaw : '1.0',
      ref: isLikelyPubkey(refRaw) ? refRaw : null,
    }
  }

  if (pathname === '/fleet') {
    const svRaw = (params.get('view') || 'map').toLowerCase()
    const sv = (svRaw === 'grid' ? 'heatmap' : svRaw) as FleetViewKey
    const rigRaw = (params.get('rig') || '').trim()
    return {
      view: 'fleet',
      rig: isLikelyPubkey(rigRaw) ? rigRaw : null,
      subview: VALID_FLEET_VIEW.has(sv) ? sv : 'map',
    }
  }

  const portfolioMatch = pathname.match(/^\/portfolio(?:\/([1-9A-HJ-NP-Za-km-z]{32,44}))?$/)
  if (portfolioMatch || legacyTab === 'portfolio' || legacyTab === 'locker') {
    const wParam = (portfolioMatch?.[1] || params.get('wallet') || '').trim()
    return {
      view: 'portfolio',
      wallet: isLikelyPubkey(wParam) ? wParam : null,
    }
  }

  // /token/:mint or /
  const tokenMatch = pathname.match(/^\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})$/)
  const mint = tokenMatch ? tokenMatch[1]! : CHAIN.TORO_MINT
  const tfRaw = (params.get('tf') || '15m').toLowerCase() as CandleTimeframe
  const actionRaw = (params.get('action') || '').toLowerCase()
  const actionNorm: TokenActionKey =
    actionRaw === 'burn' || actionRaw === 'redeem'
      ? 'mint'
      : actionRaw === 'swap'
        ? 'trade'
        : VALID_ACTION.has(actionRaw as TokenActionKey)
          ? (actionRaw as TokenActionKey)
          : 'trade'
  const refRaw = (params.get('ref') || '').trim()
  return {
    view: 'terminal',
    mint,
    tf: VALID_TF.has(tfRaw) ? tfRaw : '15m',
    action: actionNorm,
    ref: isLikelyPubkey(refRaw) ? refRaw : null,
  }
}

export function serializeRoute(route: AppRoute): string {
  const qs = new URLSearchParams()

  if (route.view === 'terminal') {
    const base = route.mint === CHAIN.TORO_MINT ? '/' : `/token/${route.mint}`
    if (route.tf !== '15m') qs.set('tf', route.tf)
    if (route.action !== 'trade') qs.set('action', route.action)
    if (route.ref) qs.set('ref', route.ref)
    const s = qs.toString()
    return s ? `${base}?${s}` : base
  }

  if (route.view === 'explore') {
    if (route.sort !== 'activity') qs.set('sort', route.sort)
    if (route.kind !== 'all') qs.set('kind', route.kind)
    if (route.aggro !== 'all') qs.set('aggro', route.aggro)
    if (route.q.trim()) qs.set('q', route.q.trim())
    const s = qs.toString()
    return s ? `/explore?${s}` : '/explore'
  }

  if (route.view === 'create') {
    const base = route.mode === 'wrap' ? '/wrap' : '/create'
    if (route.mode === 'lst') qs.set('mode', 'lst')
    if (route.aggro !== 'aggro') qs.set('aggro', route.aggro)
    if (route.underlying && route.underlying !== CHAIN.TORO_MINT) qs.set('u', route.underlying)
    const s = qs.toString()
    return s ? `${base}?${s}` : base
  }

  if (route.view === 'router') {
    if (route.inMint !== CHAIN.WSOL_MINT) qs.set('in', route.inMint)
    if (route.outMint !== CHAIN.TORO_MINT) qs.set('out', route.outMint)
    if (route.amount && route.amount !== '1.0') qs.set('amount', route.amount)
    if (route.ref) qs.set('ref', route.ref)
    const s = qs.toString()
    return s ? `/router?${s}` : '/router'
  }

  if (route.view === 'portfolio') {
    return route.wallet ? `/portfolio/${route.wallet}` : '/portfolio'
  }

  // fleet
  if (route.subview !== 'map') qs.set('view', route.subview)
  if (route.rig) qs.set('rig', route.rig)
  const s = qs.toString()
  return s ? `/fleet?${s}` : '/fleet'
}

export function buildTokenPath(
  mint: string,
  opts?: { tf?: CandleTimeframe; action?: TokenActionKey; ref?: string | null },
): string {
  const qs = new URLSearchParams()
  if (opts?.tf && opts.tf !== '15m') qs.set('tf', opts.tf)
  if (opts?.action && opts.action !== 'trade') qs.set('action', opts.action)
  if (opts?.ref && isLikelyPubkey(opts.ref)) qs.set('ref', opts.ref)
  const s = qs.toString()
  return s ? `/token/${mint}?${s}` : `/token/${mint}`
}

export function buildAbsoluteShareUrl(path: string, refWallet?: string | null): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://torosol.fun'
  const url = new URL(path, origin)
  if (refWallet && isLikelyPubkey(refWallet) && !url.searchParams.has('ref')) {
    url.searchParams.set('ref', refWallet)
  }
  return url.toString()
}

export function pushRoute(route: AppRoute, replace = false): string {
  const url = serializeRoute(route)
  if (typeof window !== 'undefined') {
    const current = window.location.pathname + window.location.search
    if (current !== url) {
      if (replace) window.history.replaceState({}, '', url)
      else window.history.pushState({}, '', url)
    }
  }
  return url
}
