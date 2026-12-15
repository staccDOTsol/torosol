// Dynamic OpenGraph & Twitter Card HTML Injector for Deep Links
// Rewrites <title>, <meta name="description">, og:*, twitter:* on `/token/:mint`, `/create`, `/explore`, `/router`, `/fleet`
// with strict HTML escaping (0 XSS) and zero KV writes!

import { ADDR, type WorkerEnv } from './_shared'
import { getIndexerStore } from './_indexerStore'
import { loadHostedMetadataByMint } from './_mediaStore'

export interface OgMetaTags {
  title: string
  description: string
  image: string
  url: string
}

export function escapeHtmlAttr(input: string): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

const NAV_MAX_AGE_MS = 15 * 60_000

export async function resolveDynamicOgTags(
  pathname: string,
  env: WorkerEnv,
): Promise<OgMetaTags | null> {
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const defaultImage = `${origin}/og-torosol.png`

  if (pathname.startsWith('/token/')) {
    const rawMint = decodeURIComponent(pathname.slice('/token/'.length).split('/')[0] || '').trim()
    if (!rawMint) return null

    const store = getIndexerStore(env)
    const [asset, hostedMeta] = await Promise.all([
      store.getAsset(rawMint).catch(() => null),
      loadHostedMetadataByMint(env, rawMint).catch(() => null),
    ])

    // Old rows and the seed row (NAV 1, never measured) are not a live floor.
    const measured = asset && Date.now() - Date.parse(asset.updatedAt) < NAV_MAX_AGE_MS && asset.navFloor > 0 ? asset.navFloor : null
    if (rawMint === ADDR.TORO_MINT) {
      const nav = measured
      if (nav === null) {
        return {
          title: 'toroSOL | torosol.fun Terminal',
          description: 'toroSOL StakePool LST terminal: mint, redeem, and burn-to-NAV.',
          image: defaultImage,
          url: `${origin}/token/${encodeURIComponent(rawMint)}`,
        }
      }
      const gain = (nav - 1) * 100
      const gainPct = `${gain >= 0 ? '+' : ''}${gain.toFixed(2)}`
      return {
        title: `toroSOL (${nav.toFixed(4)} SOL Floor, ${gainPct}%) | torosol.fun Terminal`,
        description: `Live toroSOL up-only floor at ${nav.toFixed(4)} SOL (${gainPct}%), 51+ live Orca rigs, MostAggro fee levers, and atomic 1x 4KB TransactionV1 Mint/Redeem/Burn-to-NAV.`,
        image: defaultImage,
        url: `${origin}/token/${encodeURIComponent(rawMint)}`,
      }
    }

    const symbol = hostedMeta?.symbol || asset?.symbol || rawMint.slice(0, 8)
    const name = hostedMeta?.name || asset?.name || `Token ${rawMint.slice(0, 8)}`
    const navStr = measured !== null ? `${measured.toFixed(4)} SOL Floor` : 'Up-Only Floor'
    const preset = asset?.aggroPreset || 'MostAggro'
    const image = hostedMeta?.metadata?.image || asset?.imageUrl || defaultImage
    return {
      title: `${symbol} (${name}) | ${navStr} on torosol.fun`,
      description: `Trade, wrap, or crank ${symbol} (${name}) paired with toroSOL on torosol.fun. ${preset} AutoTwap fee levers, PDA-owned 60/40 POL, and burnt-toroSOL sink.`,
      image,
      url: `${origin}/token/${encodeURIComponent(rawMint)}`,
    }
  }

  if (pathname === '/create') {
    return {
      title: 'Launch StakePool LST or PR #694 Wrapper | torosol.fun',
      description: '1-click atomic TransactionV1 launchpad for Token-2022 transfer-fee StakePool LSTs and Any-SPL appreciating wrappers paired with toroSOL and PDA-owned 60/40 POL.',
      image: defaultImage,
      url: `${origin}/create`,
    }
  }

  if (pathname === '/explore') {
    return {
      title: 'Explore Up-Only LSTs & Wrapped Assets | torosol.fun',
      description: 'Discover live toroSOL-paired StakePool LSTs, PR #694 appreciating wrappers, floor climb rankings, and the 51+ rig / 384-config empire graph.',
      image: defaultImage,
      url: `${origin}/explore`,
    }
  }

  if (pathname === '/router') {
    return {
      title: 'Permissionless LST & Wrap Router | torosol.fun',
      description: 'Zero-registry atomic TransactionV1 router across wSOL, SPL/T22 StakePool LSTs, toroSOL, and PR #694 appreciating wrappers with post-T22-fee quotes.',
      image: defaultImage,
      url: `${origin}/router`,
    }
  }

  if (pathname === '/fleet') {
    return {
      title: '51+ Rig Fleetmap & 384-Config POL Ops | torosol.fun',
      description: 'Live hub-and-spoke toroSOL constellation, 384 Orca configs, 178+ proto25 pools, MostAggro AutoTwap dials, and permissionless 60/40 cranker.',
      image: defaultImage,
      url: `${origin}/fleet`,
    }
  }

  if (pathname === '/portfolio' || pathname.startsWith('/portfolio/')) {
    const rawWallet = pathname.startsWith('/portfolio/')
      ? decodeURIComponent(pathname.slice('/portfolio/'.length).split('/')[0] || '').trim()
      : ''
    const shortWallet =
      rawWallet.length >= 12 ? `${rawWallet.slice(0, 4)}...${rawWallet.slice(-4)}` : rawWallet
    return {
      title: shortWallet ? `Portfolio ${shortWallet} | toroSOL` : 'Portfolio | toroSOL',
      description: shortWallet
        ? `Live toroSOL floor value, automatic gain vs plain SOL, holder rank, and burn score for ${shortWallet} on torosol.fun.`
        : 'Track live toroSOL floor value, automatic up-only gain vs plain SOL, holder rank, and burn score on torosol.fun.',
      image: defaultImage,
      url: rawWallet ? `${origin}/portfolio/${encodeURIComponent(rawWallet)}` : `${origin}/portfolio`,
    }
  }

  return null
}

/**
 * Replaces `<title>` and OG/Twitter meta tags cleanly with HTML-attribute-escaped values.
 */
export function injectOgTagsIntoHtml(html: string, og: OgMetaTags): string {
  const t = escapeHtmlAttr(og.title)
  const d = escapeHtmlAttr(og.description)
  const img = escapeHtmlAttr(og.image)
  const url = escapeHtmlAttr(og.url)

  let out = html
  out = out.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${t}</title>`)
  out = out.replace(
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
    () => `<link rel="canonical" href="${url}" />`,
  )
  out = out.replace(
    /<meta\s+name="description"[\s\S]*?content="[^"]*"\s*\/?>/i,
    () => `<meta name="description" content="${d}" />`,
  )
  out = out.replace(
    /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta property="og:url" content="${url}" />`,
  )
  out = out.replace(
    /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta property="og:title" content="${t}" />`,
  )
  out = out.replace(
    /<meta\s+property="og:description"[\s\S]*?content="[^"]*"\s*\/?>/i,
    () => `<meta property="og:description" content="${d}" />`,
  )
  out = out.replace(
    /<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta property="og:image" content="${img}" />`,
  )
  out = out.replace(
    /<meta\s+property="og:image:secure_url"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta property="og:image:secure_url" content="${img}" />`,
  )
  out = out.replace(
    /<meta\s+property="og:image:alt"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta property="og:image:alt" content="${t}" />`,
  )
  out = out.replace(
    /<meta\s+name="twitter:url"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta name="twitter:url" content="${url}" />`,
  )
  out = out.replace(
    /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta name="twitter:title" content="${t}" />`,
  )
  out = out.replace(
    /<meta\s+name="twitter:description"[\s\S]*?content="[^"]*"\s*\/?>/i,
    () => `<meta name="twitter:description" content="${d}" />`,
  )
  out = out.replace(
    /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta name="twitter:image" content="${img}" />`,
  )
  out = out.replace(
    /<meta\s+name="twitter:image:alt"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta name="twitter:image:alt" content="${t}" />`,
  )
  return out
}
