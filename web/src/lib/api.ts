import { CHAIN } from './constants'
import type {
  AggroPresetKey,
  AssetsResponse,
  CandleBar,
  CandleBurnMarker,
  CandlesResponse,
  CandleTimeframe,
  FeeLeverModeKey,
  LaunchedAssetItem,
  LaunchedAssetKind,
  MetadataUploadResult,
  PortfolioResponse,
  ProtocolEventItem,
  ProtocolEventsResponse,
} from './types'

function num(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function normAggro(raw: unknown): AggroPresetKey {
  const s = String(raw || '').toLowerCase()
  if (s === 'chill' || s === '0') return 'Chill'
  if (s === 'balanced' || s === '1') return 'Balanced'
  return 'MostAggro'
}

function normFeeMode(raw: unknown): FeeLeverModeKey {
  const s = String(raw || '').toLowerCase()
  if (s === 'creatorset' || s === 'creator_set' || s === 'creator' || s === '0') return 'CreatorSet'
  if (s === 'hybrid' || s === '2') return 'Hybrid'
  return 'AutoTwap'
}

function normAssetKind(raw: unknown): LaunchedAssetKind {
  const s = String(raw || '').toUpperCase()
  if (s.includes('WRAP')) return 'WRAPPED_SPL_T22'
  if (s.includes('LAUNCH') || s === 'LST') return 'LAUNCHED_LST'
  return 'TOROSOL'
}

export function normalizeCandleBar(raw: any): CandleBar | null {
  if (!raw || typeof raw !== 'object') return null
  const time = Math.floor(num(raw.time ?? raw.bucket_ts ?? raw.bucketTs ?? raw.ts, 0))
  const open = num(raw.open, 0)
  const high = num(raw.high, 0)
  const low = num(raw.low, 0)
  const close = num(raw.close, 0)
  if (time <= 0 || close <= 0) return null
  const navFloor = num(raw.navFloor ?? raw.nav_floor, close)
  return {
    time,
    open: open > 0 ? open : close,
    high: Math.max(high, open > 0 ? open : close, close),
    low: low > 0 ? Math.min(low, open > 0 ? open : close, close) : Math.min(open > 0 ? open : close, close),
    close,
    navFloor: navFloor > 0 ? navFloor : close,
    volSol: Math.max(0, num(raw.volSol ?? raw.vol_sol, 0)),
    volUsd: Math.max(0, num(raw.volUsd ?? raw.vol_usd, 0)),
    burnsCount: Math.max(0, Math.floor(num(raw.burnsCount ?? raw.burns_count, 0))),
    swapsCount: Math.max(0, Math.floor(num(raw.swapsCount ?? raw.swaps_count, 0))),
  }
}

export function normalizeProtocolEvent(raw: any): ProtocolEventItem | null {
  if (!raw || typeof raw !== 'object') return null
  const sig = String(raw.sig ?? raw.signature ?? '')
  if (!sig) return null
  return {
    sig,
    ixIndex: Math.floor(num(raw.ixIndex ?? raw.ix_index, 0)),
    slot: Math.floor(num(raw.slot, 0)),
    blockTime: Math.floor(num(raw.blockTime ?? raw.block_time, Math.floor(Date.now() / 1000))),
    kind: String(raw.kind || 'SWAP').toUpperCase(),
    decodeSource: String(raw.decodeSource ?? raw.decode_source ?? 'tx_parse'),
    mint: String(raw.mint || CHAIN.TORO_MINT),
    symbol: String(raw.symbol || 'toroSOL'),
    actor: String(raw.actor || ''),
    amountIn: num(raw.amountIn ?? raw.amount_in, 0),
    amountOut: num(raw.amountOut ?? raw.amount_out, 0),
    toroBurned: num(raw.toroBurned ?? raw.toro_burned, 0),
    navAfter: num(raw.navAfter ?? raw.nav_after, 0),
    feeBps: num(raw.feeBps ?? raw.fee_bps, 0),
    label: String(raw.label || raw.kind || 'ON-CHAIN EVENT'),
    detail: String(raw.detail || ''),
  }
}

export function normalizeLaunchedAsset(raw: any): LaunchedAssetItem | null {
  if (!raw || typeof raw !== 'object') return null
  const mint = String(raw.mint || '')
  if (!mint) return null
  const navFloorSol = num(raw.navFloorSol ?? raw.nav_floor ?? raw.navSol, 1)
  const spotPriceSol = num(raw.spotPriceSol ?? raw.spot_price ?? raw.spotSol, navFloorSol)
  const premiumBps = num(
    raw.premiumBps ?? raw.premium_bps,
    navFloorSol > 0 ? Math.round(((spotPriceSol / navFloorSol) - 1) * 10_000) : 0,
  )
  const floorGainPct = num(
    raw.floorGainPct ?? raw.floor_gain_pct ?? raw.floorClimbPct ?? raw.floor_climb_pct,
    navFloorSol > 0 ? Number(((navFloorSol - 1) * 100).toFixed(2)) : 0,
  )
  const optNum = (v: unknown): number | undefined => {
    if (v === undefined || v === null || v === '') return undefined
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  const optNullableNum = (v: unknown): number | null | undefined => {
    if (v === undefined) return undefined
    if (v === null) return null
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  const rawAuth = raw.authorities && typeof raw.authorities === 'object' ? raw.authorities : null
  const authorities: LaunchedAssetItem['authorities'] = rawAuth
    ? {
        mintAuthority: typeof rawAuth.mintAuthority === 'string' ? rawAuth.mintAuthority : null,
        freezeAuthority: typeof rawAuth.freezeAuthority === 'string' ? rawAuth.freezeAuthority : null,
        transferFeeConfigAuthority:
          typeof rawAuth.transferFeeConfigAuthority === 'string' ? rawAuth.transferFeeConfigAuthority : null,
        withdrawWithheldAuthority:
          typeof rawAuth.withdrawWithheldAuthority === 'string' ? rawAuth.withdrawWithheldAuthority : null,
        feeAuthorityOwner: typeof rawAuth.feeAuthorityOwner === 'string' ? rawAuth.feeAuthorityOwner : null,
        feeAuthorityKind:
          rawAuth.feeAuthorityKind === 'EOA Wallet' ||
          rawAuth.feeAuthorityKind === 'Program PDA' ||
          rawAuth.feeAuthorityKind === 'Program Account' ||
          rawAuth.feeAuthorityKind === 'Revoked'
            ? rawAuth.feeAuthorityKind
            : 'Revoked',
      }
    : undefined
  const rawProg = raw.programAuthority && typeof raw.programAuthority === 'object' ? raw.programAuthority : null
  const programAuthority: LaunchedAssetItem['programAuthority'] = rawProg
    ? {
        programId: String(rawProg.programId || CHAIN.TORO_PROTOCOL_PROGRAM),
        programData: String(rawProg.programData || ''),
        upgradeAuthority: typeof rawProg.upgradeAuthority === 'string' ? rawProg.upgradeAuthority : null,
        lastDeploySlot: Math.floor(num(rawProg.lastDeploySlot, 0)),
        auditStatus: String(rawProg.auditStatus || 'Unaudited / Live Mainnet Beta'),
      }
    : undefined
  const rawRails = raw.feeRails && typeof raw.feeRails === 'object' ? raw.feeRails : null
  const feeRails: LaunchedAssetItem['feeRails'] = rawRails
    ? {
        transferFeeBps: num(rawRails.transferFeeBps, 0),
        nextEpochTransferFeeBps: optNullableNum(rawRails.nextEpochTransferFeeBps) ?? null,
        nextTransferFeeEpoch: optNullableNum(rawRails.nextTransferFeeEpoch) ?? null,
        scheduledFeeEtaHours: optNullableNum(rawRails.scheduledFeeEtaHours) ?? null,
        solDepositFeeBps: num(rawRails.solDepositFeeBps, 0),
        solWithdrawalFeeBps: num(rawRails.solWithdrawalFeeBps, 0),
        nextSolWithdrawalFeeBps: optNullableNum(rawRails.nextSolWithdrawalFeeBps) ?? null,
        wrapFeeBps: num(rawRails.wrapFeeBps, 0),
        unwrapFeeBps: num(rawRails.unwrapFeeBps, 0),
        slotRefEnabled: Boolean(rawRails.slotRefEnabled),
        slotRefFloorBps: num(rawRails.slotRefFloorBps, 0),
        slotRefCapBps: num(rawRails.slotRefCapBps, 0),
        slotRefSlowFloorBps: num(rawRails.slotRefSlowFloorBps, 0),
        slotRefSlowCapBps: num(rawRails.slotRefSlowCapBps, 0),
      }
    : undefined

  return {
    mint,
    symbol: String(raw.symbol || 'ASSET'),
    name: String(raw.name || raw.symbol || 'Launched Asset'),
    kind: normAssetKind(raw.kind),
    underlyingMint: String(raw.underlyingMint ?? raw.underlying_mint ?? CHAIN.WSOL_MINT),
    torosolPool: String(raw.torosolPool ?? raw.torosol_pool ?? CHAIN.ORCA_SOL_POOL),
    aggroPreset: normAggro(raw.aggroPreset ?? raw.aggro_preset),
    feeMode: normFeeMode(raw.feeMode ?? raw.fee_mode),
    currentFeeBps: num(raw.currentFeeBps ?? raw.current_fee_bps, 200),
    navFloorSol,
    spotPriceSol,
    premiumBps,
    tvlSol: num(raw.tvlSol ?? raw.tvl_sol, 0),
    vol24hUsd: num(raw.vol24hUsd ?? raw.vol_24h_usd, 0),
    totalBurned: num(raw.totalBurned ?? raw.total_burned, 0),
    totalToroSolBurned: num(raw.totalToroSolBurned ?? raw.total_torosol_burned, 0),
    creator: String(raw.creator || CHAIN.OPERATOR),
    createdSlot: Math.floor(num(raw.createdSlot ?? raw.created_slot, 0)),
    liveOnChain: Boolean(raw.liveOnChain ?? raw.live_on_chain ?? true),
    imageUrl: typeof raw.imageUrl === 'string' ? raw.imageUrl : typeof raw.image_url === 'string' ? raw.image_url : undefined,
    metadataUrl: typeof raw.metadataUrl === 'string' ? raw.metadataUrl : typeof raw.metadata_url === 'string' ? raw.metadata_url : undefined,
    sparkline: Array.isArray(raw.sparkline) ? raw.sparkline.map((x: unknown) => num(x, 0)).filter((x: number) => x > 0) : undefined,
    floorGainPct,
    wrapDepth: num(raw.wrapDepth ?? raw.wrap_depth, raw.kind === 'WRAPPED_SPL_T22' ? 1 : 0),
    stackedFloorMultiplier: optNum(raw.stackedFloorMultiplier ?? raw.stacked_floor_multiplier),
    protocolSinkBps: optNum(raw.protocolSinkBps ?? raw.protocol_sink_bps),
    crankTipBps: optNum(raw.crankTipBps ?? raw.crank_tip_bps),
    creatorHarvestBps: optNum(raw.creatorHarvestBps ?? raw.creator_harvest_bps),
    burnShareBps: optNum(raw.burnShareBps ?? raw.burn_share_bps),
    addLiqShareBps: optNum(raw.addLiqShareBps ?? raw.add_liq_share_bps),
    managedPairPda: typeof raw.managedPairPda === 'string' ? raw.managedPairPda : undefined,
    hasManagedPair: typeof raw.hasManagedPair === 'boolean' ? raw.hasManagedPair : undefined,
    onChainCreator: typeof raw.onChainCreator === 'string' ? raw.onChainCreator : undefined,
    creatorRenounced: typeof raw.creatorRenounced === 'boolean' ? raw.creatorRenounced : undefined,
    vaultId: typeof raw.vaultId === 'string' ? raw.vaultId : undefined,
    nextEpochFeeBps: optNullableNum(raw.nextEpochFeeBps ?? raw.next_epoch_fee_bps),
    nextFeeEpoch: optNullableNum(raw.nextFeeEpoch ?? raw.next_fee_epoch),
    scheduledFeeEtaHours: optNullableNum(raw.scheduledFeeEtaHours ?? raw.scheduled_fee_eta_hours),
    pendingWithheldAtoms: typeof raw.pendingWithheldAtoms === 'string' ? raw.pendingWithheldAtoms : undefined,
    pendingLiftPct: optNum(raw.pendingLiftPct ?? raw.pending_lift_pct),
    authorities,
    programAuthority,
    feeRails,
  }
}

export async function fetchCandles(
  mint: string,
  tf: CandleTimeframe,
  limit = 300,
  signal?: AbortSignal,
): Promise<CandlesResponse | null> {
  const qs = new URLSearchParams({ mint, tf, limit: String(limit) })
  const res = await fetch(`/api/candles?${qs.toString()}`, { cache: 'no-store', signal })
  if (!res.ok) return null
  const json = await res.json()
  const rawBars = Array.isArray(json?.candles) ? json.candles : []
  const byTime = new Map<number, CandleBar>()
  for (const item of rawBars) {
    const bar = normalizeCandleBar(item)
    if (bar) byTime.set(bar.time, bar)
  }
  const candles = Array.from(byTime.values()).sort((a, b) => a.time - b.time)
  const rawMarkers = Array.isArray(json?.burnMarkers ?? json?.burn_markers)
    ? (json.burnMarkers ?? json.burn_markers)
    : []
  const burnMarkers: CandleBurnMarker[] = rawMarkers
    .map((m: any) => ({
      time: Math.floor(num(m.time ?? m.block_time ?? m.bucket_ts, 0)),
      toroBurned: num(m.toroBurned ?? m.toro_burned, 0),
      navAfter: num(m.navAfter ?? m.nav_after, 0),
      sig: String(m.sig ?? m.signature ?? ''),
      label: String(m.label || 'BURN'),
    }))
    .filter((m: CandleBurnMarker) => m.time > 0)
    .sort((a: CandleBurnMarker, b: CandleBurnMarker) => a.time - b.time)

  const last = candles[candles.length - 1]
  return {
    mint: String(json?.mint || mint),
    tf: (json?.tf || tf) as CandleTimeframe,
    source: String(json?.source || 'live'),
    updatedAt: String(json?.updatedAt ?? json?.updated_at ?? new Date().toISOString()),
    latestSpotSol: num(json?.latestSpotSol ?? json?.latest_spot_sol, last?.close ?? 0),
    latestNavFloorSol: num(json?.latestNavFloorSol ?? json?.latest_nav_floor_sol, last?.navFloor ?? 0),
    candles,
    burnMarkers,
  }
}

export async function fetchProtocolEvents(
  mint?: string,
  kind?: string,
  limit = 100,
  signal?: AbortSignal,
): Promise<ProtocolEventsResponse | null> {
  const qs = new URLSearchParams({ limit: String(limit) })
  if (mint) qs.set('mint', mint)
  if (kind && kind !== 'ALL') qs.set('kind', kind)
  const res = await fetch(`/api/events?${qs.toString()}`, { cache: 'no-store', signal })
  if (!res.ok) return null
  const json = await res.json()
  const events = (Array.isArray(json?.events) ? json.events : [])
    .map(normalizeProtocolEvent)
    .filter((x: ProtocolEventItem | null): x is ProtocolEventItem => x !== null)
  return {
    updatedAt: String(json?.updatedAt ?? json?.updated_at ?? new Date().toISOString()),
    source: String(json?.source || 'live'),
    totalBurntToroSol: num(json?.totalBurntToroSol ?? json?.total_burnt_torosol, 0),
    totalBurnsCount: Math.floor(num(json?.totalBurnsCount ?? json?.total_burns_count, 0)),
    events,
  }
}

export async function fetchAssets(signal?: AbortSignal): Promise<AssetsResponse | null> {
  const res = await fetch('/api/assets', { cache: 'no-store', signal })
  if (!res.ok) return null
  const json = await res.json()
  const assets = (Array.isArray(json?.assets) ? json.assets : [])
    .map(normalizeLaunchedAsset)
    .filter((x: LaunchedAssetItem | null): x is LaunchedAssetItem => x !== null)
  return {
    updatedAt: String(json?.updatedAt ?? json?.updated_at ?? new Date().toISOString()),
    totalToroRigs: Math.floor(num(json?.totalToroRigs ?? json?.total_toro_rigs, 51)),
    totalBurntToroSol: num(json?.totalBurntToroSol ?? json?.total_burnt_torosol, 0),
    assets,
    rigs: Array.isArray(json?.rigs) ? json.rigs : undefined,
  }
}

export async function fetchPortfolio(wallet: string, signal?: AbortSignal): Promise<PortfolioResponse> {
  const res = await fetch(`/api/portfolio?wallet=${encodeURIComponent(wallet)}`, { cache: 'no-store', signal })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(json?.error || `Portfolio HTTP ${res.status}`)
  }
  return json as PortfolioResponse
}

export async function uploadAssetMetadata(payload: {
  file?: File | null
  imageDataBase64?: string
  imageMimeType?: string
  name: string
  symbol: string
  description: string
  externalUrl?: string
  twitter?: string
  telegram?: string
  kind: 'lst' | 'wrap'
  aggroPreset: 'chill' | 'balanced' | 'most-aggro'
  underlyingMint?: string
}): Promise<MetadataUploadResult> {
  let res: Response
  if (payload.file) {
    const fd = new FormData()
    fd.append('file', payload.file)
    fd.append('name', payload.name)
    fd.append('symbol', payload.symbol)
    fd.append('description', payload.description)
    fd.append('kind', payload.kind)
    fd.append('aggroPreset', payload.aggroPreset)
    if (payload.externalUrl) fd.append('externalUrl', payload.externalUrl)
    if (payload.twitter) fd.append('twitter', payload.twitter)
    if (payload.telegram) fd.append('telegram', payload.telegram)
    if (payload.underlyingMint) fd.append('underlyingMint', payload.underlyingMint)
    res = await fetch('/api/metadata/upload', { method: 'POST', body: fd })
  } else {
    res = await fetch('/api/metadata/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: payload.imageDataBase64,
        mimeType: payload.imageMimeType,
        name: payload.name,
        symbol: payload.symbol,
        description: payload.description,
        externalUrl: payload.externalUrl,
        twitter: payload.twitter,
        telegram: payload.telegram,
        kind: payload.kind,
        aggroPreset: payload.aggroPreset,
        underlyingMint: payload.underlyingMint,
      }),
    })
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(json?.error || `Metadata upload HTTP ${res.status}`)
  }
  return {
    hash: String(json.metaHash ?? json.imageHash ?? json.hash ?? ''),
    imageUrl: String(json.imageUrl ?? json.image_url ?? ''),
    metadataUrl: String(json.metadataUrl ?? json.metadata_url ?? ''),
    metadata: json.metadata ?? {
      name: payload.name,
      symbol: payload.symbol,
      description: payload.description,
      image: String(json.imageUrl ?? json.image_url ?? ''),
    },
  }
}
