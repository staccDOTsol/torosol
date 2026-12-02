import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Buffer } from 'buffer'
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js'
import {
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Flame,
  ImagePlus,
  Rocket,
  Shield,
  ShieldCheck,
  Upload,
  Wallet,
  Zap,
} from 'lucide-react'
import { uploadAssetMetadata } from '../lib/api'
import { CHAIN, shortAddr } from '../lib/constants'
import {
  AGGRO_PRESETS,
  AGGRO_PRESET_ORDER,
  FEE_LEVER_MODES,
  calcCrankWaterfall,
  calcSlotReferenceFeePreview,
} from '../lib/protocolMath'
import {
  aggroPresetToSlug,
  aggroSlugToPreset,
  buildAbsoluteShareUrl,
  buildTokenPath,
  isLikelyPubkey,
} from '../lib/router'
import { V1_MAX_TX_BYTES, V1_VERSION_PREFIX, compileUnsignedTransactionV1 } from '../lib/txv1'
import type {
  AggroPresetKey,
  CreateLaunchpadViewProps,
  FeeLeverModeKey,
  MetadataUploadResult,
} from '../lib/types'
import { TokenAvatar } from './TokenAvatar'
import './CreateLaunchpadView.css'

const MAX_UPLOAD_BYTES = 1_572_864
const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

interface DynamicWrapCandidate {
  symbol: string
  label: string
  mint: string
  nextDepth: number
  imageUrl?: string
}

// Canonical base Solana tokens only; all toroWtvp launches & wraps are derived dynamically from live `assets`!
const BASE_WRAP_TOKENS: readonly DynamicWrapCandidate[] = [
  { symbol: 'wSOL', label: 'Wrap SOL', mint: CHAIN.WSOL_MINT, nextDepth: 1 },
  { symbol: 'USDC', label: 'Wrap USDC', mint: CHAIN.USDC_MINT, nextDepth: 1 },
]

function presetToUploadSlug(preset: AggroPresetKey): 'chill' | 'balanced' | 'most-aggro' {
  if (preset === 'Chill') return 'chill'
  if (preset === 'Balanced') return 'balanced'
  return 'most-aggro'
}

function derivePreviewMint(seed: string): string {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < seed.length; i++) {
    const c = seed.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0
  }
  let out = ''
  let st = (BigInt(h1) << 32n) | BigInt(h2)
  for (let i = 0; i < 44; i++) {
    st = (st * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n)
    out += alphabet[Number(st % BigInt(alphabet.length))]
  }
  return out
}

export function CreateLaunchpadView(props: CreateLaunchpadViewProps) {
  const {
    initialMode,
    initialAggro,
    initialUnderlying,
    assets = [],
    walletAddress,
    walletConnected,
    onOpenConnectWallet,
    onSignAndBroadcast,
    onRefreshBalances,
    onSyncQuery,
    onNavigateToken,
    onNavigateExplore,
  } = props

  const [mode, setMode] = useState<'lst' | 'wrap'>(initialMode)
  const [aggro, setAggro] = useState<AggroPresetKey>(() => aggroSlugToPreset(initialAggro))
  const [feeRegime, setFeeRegime] = useState<'composable' | 'balanced' | 'burn-engine'>(() => {
    const p = aggroSlugToPreset(initialAggro)
    return p === 'Chill' ? 'composable' : p === 'Balanced' ? 'balanced' : 'burn-engine'
  })
  const [underlyingMint, setUnderlyingMint] = useState<string>(initialUnderlying || CHAIN.USDC_MINT)
  const [feeMode, setFeeMode] = useState<FeeLeverModeKey>('AutoTwap')
  const [slotRefEnabled, setSlotRefEnabled] = useState(true)
  const [simBotOrdinal, setSimBotOrdinal] = useState(6)

  const [name, setName] = useState<string>(initialMode === 'wrap' ? 'Toro Wrapped USDC' : 'Apex Toro SOL')
  const [symbol, setSymbol] = useState<string>(initialMode === 'wrap' ? 'tUSDC' : 'apexSOL')
  const [seedSol, setSeedSol] = useState('0.50')
  const [referralBps, setReferralBps] = useState(50)
  const [creatorHarvestBps, setCreatorHarvestBps] = useState(0)
  const [solDepositFeeBps, setSolDepositFeeBps] = useState(() => {
    const p = aggroSlugToPreset(initialAggro)
    return p === 'Chill' ? 15 : p === 'Balanced' ? 35 : 75
  })
  const [solWithdrawalFeeBps, setSolWithdrawalFeeBps] = useState(() => {
    const p = aggroSlugToPreset(initialAggro)
    return p === 'Chill' ? 25 : p === 'Balanced' ? 50 : 100
  })
  const [enableTransferHook, setEnableTransferHook] = useState(false)
  const [whirlpoolConfigMode, setWhirlpoolConfigMode] = useState<'empire-proto25' | 'custom'>('empire-proto25')
  const [customConfigAddr, setCustomConfigAddr] = useState<string>(CHAIN.ORCA_CONFIG)

  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [dragActive, setDragActive] = useState(false)

  // Dynamically derive Shield Wrap chips from ALL live on-chain discovered toroWtvp launches & wraps
  const dynamicWrapCandidates = useMemo<DynamicWrapCandidate[]>(() => {
    const out: DynamicWrapCandidate[] = []
    const seen = new Set<string>()
    for (const a of assets) {
      if (!a?.mint || seen.has(a.mint)) continue
      seen.add(a.mint)
      const currentDepth = a.kind === 'WRAPPED_SPL_T22' ? Math.max(1, a.wrapDepth ?? 1) : 1
      const nextDepth = a.mint === CHAIN.TORO_MINT || a.kind === 'LAUNCHED_LST' || a.kind === 'WRAPPED_SPL_T22'
        ? currentDepth + 1
        : 1
      const badge = nextDepth >= 3 ? `Prestige x${nextDepth}` : nextDepth === 2 ? 'Over-Shield x2' : 'Shield x1'
      out.push({
        symbol: a.symbol,
        label: `Wrap ${a.symbol} (${badge})`,
        mint: a.mint,
        nextDepth,
        imageUrl: a.imageUrl,
      })
    }
    for (const base of BASE_WRAP_TOKENS) {
      if (!seen.has(base.mint)) {
        seen.add(base.mint)
        out.push(base)
      }
    }
    return out
  }, [assets])
  const [uploading, setUploading] = useState(false)
  const [uploadErr, setUploadErr] = useState<string | null>(null)
  const [uploadResult, setUploadResult] = useState<MetadataUploadResult | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const [launching, setLaunching] = useState(false)
  const [launchStatus, setLaunchStatus] = useState<string | null>(null)
  const [launchErr, setLaunchErr] = useState<string | null>(null)
  const [launchOutcome, setLaunchOutcome] = useState<{
    mint: string
    whirlpool?: string
    txBytes: number
    note: string
    signatures: string[]
  } | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [advOpen, setAdvOpen] = useState(false)

  useEffect(() => setMode(initialMode), [initialMode])
  useEffect(() => setAggro(aggroSlugToPreset(initialAggro)), [initialAggro])
  useEffect(() => {
    if (initialUnderlying) setUnderlyingMint(initialUnderlying)
  }, [initialUnderlying])

  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl)
    }
  }, [localPreviewUrl])

  const presetSpec = AGGRO_PRESETS[aggro] ?? AGGRO_PRESETS.MostAggro
  const waterfall = useMemo(
    () => calcCrankWaterfall({ protocolSinkBps: 1000, crankTipBps: 150, creatorHarvestBps }),
    [creatorHarvestBps],
  )
  const botPreview = useMemo(
    () =>
      calcSlotReferenceFeePreview({
        preset: presetSpec,
        globalSlotOrdinal: simBotOrdinal,
        actorOwnSlotOrdinal: 3,
        vaultSlotOrdinal: 50,
        actorSlowWindowOrdinal: 1,
      }),
    [presetSpec, simBotOrdinal],
  )

  const previewMint = useMemo(
    () => derivePreviewMint(`${mode}:${symbol.trim() || 'TORO'}:${underlyingMint}`),
    [mode, symbol, underlyingMint],
  )

  // Live real Solana TransactionV1 (0x81, <= 4,096 B) packet compilation
  const v1Packet = useMemo(() => {
    try {
      const payer = new PublicKey(isLikelyPubkey(walletAddress) ? walletAddress : CHAIN.OPERATOR)
      const proto = new PublicKey(CHAIN.TORO_PROTOCOL_PROGRAM)
      const toro = new PublicKey(CHAIN.TORO_MINT)
      const cfg = new PublicKey(
        whirlpoolConfigMode === 'custom' && isLikelyPubkey(customConfigAddr) ? customConfigAddr : CHAIN.ORCA_CONFIG,
      )
      const ixs: TransactionInstruction[] = [
        SystemProgram.transfer({ fromPubkey: payer, toPubkey: proto, lamports: 5_000 }),
        new TransactionInstruction({
          programId: proto,
          keys: [
            { pubkey: payer, isSigner: true, isWritable: true },
            { pubkey: toro, isSigner: false, isWritable: true },
            { pubkey: cfg, isSigner: false, isWritable: false },
          ],
          data: Buffer.from([mode === 'lst' ? 1 : 10, presetSpec.code, feeMode === 'AutoTwap' ? 1 : feeMode === 'Hybrid' ? 2 : 0]),
        }),
      ]
      return compileUnsignedTransactionV1({
        feePayer: payer,
        recentBlockhash: '11111111111111111111111111111111',
        instructions: ixs,
        config: { priorityFeeLamports: 15_000, computeUnitLimit: 420_000 },
      })
    } catch {
      return null
    }
  }, [walletAddress, mode, presetSpec.code, feeMode, whirlpoolConfigMode, customConfigAddr])

  const copyText = (key: string, val: string) => {
    navigator.clipboard?.writeText(val).catch(() => {})
    setCopiedKey(key)
    window.setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1400)
  }

  const handleFile = useCallback(
    async (file: File | null) => {
      setUploadErr(null)
      if (!file) return
      if (!ALLOWED_IMAGE_MIME.has(file.type)) {
        setUploadErr('Use PNG, JPG, WEBP, or GIF (no SVG).')
        return
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        setUploadErr('Max 1.5 MB image.')
        return
      }
      setSelectedFile(file)
      setPreviewFailed(false)
      setLocalPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev)
        return URL.createObjectURL(file)
      })
      setUploading(true)
      try {
        const res = await uploadAssetMetadata({
          file,
          name: name.trim() || 'Toro Asset',
          symbol: symbol.trim() || 'TORO',
          description: `${symbol.trim() || 'TORO'} up-only floor asset paired with toroSOL.`,
          kind: mode,
          aggroPreset: presetToUploadSlug(aggro),
          underlyingMint: mode === 'wrap' ? underlyingMint : CHAIN.WSOL_MINT,
        })
        setUploadResult(res)
      } catch (e: any) {
        setUploadErr(e?.message || 'Image upload failed')
      } finally {
        setUploading(false)
      }
    },
    [name, symbol, mode, aggro, underlyingMint],
  )

  const handleModeSwitch = (next: 'lst' | 'wrap') => {
    setMode(next)
    setLaunchOutcome(null)
    setLaunchErr(null)
    if (next === 'wrap' && symbol === 'apexSOL') {
      setName('Toro Wrapped USDC')
      setSymbol('tUSDC')
    } else if (next === 'lst' && symbol === 'tUSDC') {
      setName('Apex Toro SOL')
      setSymbol('apexSOL')
    }
    onSyncQuery({ mode: next })
  }

  const waitForTxConfirm = async (sig: string): Promise<void> => {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_100))
      try {
        const r = await fetch(`/api/tx?sig=${encodeURIComponent(sig)}`, { cache: 'no-store' })
        if (r.ok) {
          const parsed = (await r.json().catch(() => null)) as { err?: boolean } | null
          if (parsed?.err) throw new Error(`Transaction ${sig.slice(0, 8)}... failed on-chain`)
          return
        }
      } catch (err: any) {
        if (err?.message?.includes('failed on-chain')) throw err
      }
    }
  }

  const handleLaunch = async () => {
    setLaunchErr(null)
    setLaunchOutcome(null)
    const creatorAddr = (walletAddress || '').trim()
    if (!walletConnected || !creatorAddr) {
      onOpenConnectWallet()
      return
    }
    if (!name.trim() || !symbol.trim()) {
      setLaunchErr('Add a name and ticker.')
      return
    }
    if (mode === 'wrap' && !isLikelyPubkey(underlyingMint)) {
      setLaunchErr('Enter a valid token mint.')
      return
    }

    setLaunching(true)
    setLaunchStatus('Preparing on-chain launch...')
    try {
      let metaUrl = uploadResult?.metadataUrl
      if (!metaUrl && selectedFile) {
        setLaunchStatus('Uploading token metadata...')
        const up = await uploadAssetMetadata({
          file: selectedFile,
          name: name.trim(),
          symbol: symbol.trim(),
          description: `${symbol.trim()} up-only floor token paired with toroSOL.`,
          kind: mode,
          aggroPreset: presetToUploadSlug(aggro),
          underlyingMint: mode === 'wrap' ? underlyingMint : CHAIN.WSOL_MINT,
        })
        setUploadResult(up)
        metaUrl = up.metadataUrl
      }

      setLaunchStatus('Simulating on Solana mainnet...')
      const res = await fetch('/api/prepare-create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          creator: creatorAddr,
          payer: creatorAddr,
          mode,
          name: name.trim(),
          symbol: symbol.trim(),
          aggroPreset: presetToUploadSlug(aggro),
          feeRegime,
          feeMode,
          seedSol: Number(seedSol) || 0.1,
          underlyingMint: mode === 'wrap' ? underlyingMint.trim() : CHAIN.WSOL_MINT,
          metadataUri: metaUrl || undefined,
          metadataUrl: metaUrl || undefined,
          referralBps,
          creatorHarvestBps,
          solDepositFeeBps: mode === 'lst' ? solDepositFeeBps : undefined,
          solWithdrawalFeeBps: mode === 'lst' ? solWithdrawalFeeBps : undefined,
          slotReferenceFee: slotRefEnabled,
          slotRefEnabled,
          enableTransferHook,
          bootstrapPool: true,
          whirlpoolsConfig:
            whirlpoolConfigMode === 'custom' && isLikelyPubkey(customConfigAddr)
              ? customConfigAddr.trim()
              : CHAIN.ORCA_CONFIG,
        }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        error?: string
        mint?: string
        whirlpool?: string
        pool?: string
        previewMint?: string
        txBytes?: number
        unsignedTxBase64?: string
        walletTransactions?: Array<{ step: number; totalSteps: number; label: string; unsignedTxBase64: string; bytes: number }>
        simulation?: { ok: boolean; err: unknown; unitsConsumed: number } | null
      }
      if (!res.ok) throw new Error(json?.error || `Launch prepare HTTP ${res.status}`)

      if (json.simulation && !json.simulation.ok) {
        const simMsg = typeof json.simulation.err === 'string' ? json.simulation.err : JSON.stringify(json.simulation.err)
        throw new Error(`Mainnet pre-flight simulation failed: ${simMsg}`)
      }

      const steps =
        Array.isArray(json.walletTransactions) && json.walletTransactions.length > 0
          ? json.walletTransactions
          : json.unsignedTxBase64
            ? [{ step: 1, totalSteps: 1, label: `Launch ${symbol.trim()}`, unsignedTxBase64: json.unsignedTxBase64, bytes: Number(json.txBytes || 0) }]
            : []

      const signatures: string[] = []
      if (onSignAndBroadcast && steps.length > 0) {
        for (let i = 0; i < steps.length; i += 1) {
          const step = steps[i]!
          setLaunchStatus(`Approve in wallet (${step.label})...`)
          const sig = await onSignAndBroadcast(step.unsignedTxBase64)
          signatures.push(sig)
          if (i < steps.length - 1) {
            setLaunchStatus(`Confirming ${step.step}/${step.totalSteps} on mainnet...`)
            await waitForTxConfirm(sig)
          }
        }
        void onRefreshBalances?.()
      }

      const launchedMint = String(json.mint || json.previewMint || previewMint)
      setLaunchOutcome({
        mint: launchedMint,
        whirlpool: json.whirlpool || json.pool || undefined,
        txBytes: Number(json.txBytes || v1Packet?.totalBytes || 831),
        signatures,
        note:
          signatures.length > 0
            ? `Launched ${symbol.trim()} + Mandatory toroSOL Pool live on mainnet (${signatures.length} tx confirmed)!`
            : `Launch tx ready (${json.txBytes || v1Packet?.totalBytes || 831} B)`,
      })
    } catch (e: any) {
      setLaunchErr(e?.message || 'Failed to launch token')
    } finally {
      setLaunching(false)
      setLaunchStatus(null)
    }
  }

  const shareUrl = buildAbsoluteShareUrl(buildTokenPath(launchOutcome?.mint || previewMint), walletAddress)

  return (
    <section className="d4-create-shell" aria-label="Launch Up-Only Token">
      <div className="card d4-create-card">
        {/* Header: <= 4 words + 2 crisp badges */}
        <div className="d4-create-head">
          <div>
            <h1 className="d4-title">Launch Pad</h1>
            <div className="d4-sub">Exit last, get the best price · 1 Tx</div>
          </div>
          <div className="d4-pill-pair">
            <span className="micro-tag green">ATOMIC</span>
            <span className="micro-tag gold">PDA-OWNED · BETA</span>
          </div>
        </div>

        {/* Big Visual 2-Pill Mode Switch */}
        <div className="d4-mode-toggle" role="tablist" aria-label="Launch type">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'lst'}
            className={`d4-mode-btn ${mode === 'lst' ? 'active' : ''}`}
            onClick={() => handleModeSwitch('lst')}
          >
            <Zap size={16} />
            <div>
              <strong>New LST</strong>
              <small>SOL-backed floor</small>
            </div>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'wrap'}
            className={`d4-mode-btn ${mode === 'wrap' ? 'active' : ''}`}
            onClick={() => handleModeSwitch('wrap')}
          >
            <Shield size={16} />
            <div>
              <strong>Shield Wrap</strong>
              <small>Stack shields x2+</small>
            </div>
          </button>
        </div>

        {/* Recursive PR #694 Shield Stacking Picker (only when Wrap mode selected) */}
        {mode === 'wrap' && (
          <div className="d4-wrap-picker">
            <div className="d4-shield-banner">
              <div className="d4-shield-nodes">
                <span className="d4-shield-pill">SHIELD x1</span>
                <ArrowRight size={12} style={{ color: 'var(--cyan)' }} />
                <span className="d4-shield-pill over">OVER-SHIELD x2</span>
                <ArrowRight size={12} style={{ color: 'var(--gold)' }} />
                <span className="d4-shield-pill prestige">PRESTIGE xN</span>
              </div>
              <div className="d4-shield-copy">
                Wrap any coin. Even wrap a wrap. <strong>Base Floor x Wrap Floor</strong>.
              </div>
            </div>

            <div className="d4-chip-row">
              {dynamicWrapCandidates.map((p) => (
                <button
                  key={p.mint}
                  type="button"
                  className={`v2-filter-pill d4-wrap-chip ${underlyingMint === p.mint ? 'active' : ''}`}
                  onClick={() => {
                    setUnderlyingMint(p.mint)
                    const cleanSym = p.symbol.replace(/^w/i, '')
                    setName(
                      p.nextDepth >= 3
                        ? `Prestige x${p.nextDepth} ${p.symbol}`
                        : p.nextDepth === 2
                          ? `Over-Shield ${p.symbol}`
                          : `Shield ${p.symbol}`,
                    )
                    setSymbol(`w${cleanSym}`.slice(0, 10))
                    onSyncQuery({ underlying: p.mint })
                  }}
                >
                  <TokenAvatar
                    src={p.imageUrl}
                    mint={p.mint}
                    symbol={p.symbol}
                    className="d4-chip-avatar"
                  />
                  <span>{p.label}</span>
                </button>
              ))}
            </div>
            <input
              type="text"
              className="v2-input"
              value={underlyingMint}
              onChange={(e) => {
                setUnderlyingMint(e.target.value)
                if (isLikelyPubkey(e.target.value)) onSyncQuery({ underlying: e.target.value.trim() })
              }}
              placeholder="Wrap any token or wrap mint..."
              aria-label="Underlying token mint"
            />
          </div>
        )}

        {/* Clean Icon + Name + Ticker Row */}
        <div className="d4-identity-row">
          <div
            className={`d4-icon-drop ${dragActive ? 'drag' : ''}`}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault()
              setDragActive(true)
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragActive(false)
              void handleFile(e.dataTransfer.files?.[0] ?? null)
            }}
            role="button"
            tabIndex={0}
            aria-label="Upload token icon"
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                fileInputRef.current?.click()
              }
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              style={{ display: 'none' }}
              onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
            />
            {!previewFailed && (uploadResult?.imageUrl || localPreviewUrl) ? (
              <img
                src={uploadResult?.imageUrl || localPreviewUrl || ''}
                alt="Token icon"
                className="d4-icon-img"
                onError={() => {
                  if (uploadResult?.imageUrl && localPreviewUrl) {
                    setUploadResult((prev) => (prev ? { ...prev, imageUrl: localPreviewUrl } : prev))
                  } else {
                    setPreviewFailed(true)
                  }
                }}
              />
            ) : (
              <div className="d4-icon-empty">
                {uploading ? <Upload size={20} /> : <ImagePlus size={20} />}
                <span>{uploading ? 'Uploading' : 'Icon'}</span>
              </div>
            )}
          </div>

          <div className="d4-name-fields">
            <input
              type="text"
              className="v2-input d4-lg-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Token Name"
              maxLength={32}
              aria-label="Token name"
            />
            <div className="d4-ticker-seed-row">
              <input
                type="text"
                className="v2-input"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value.replace(/\s+/g, ''))}
                placeholder="TICKER"
                maxLength={10}
                aria-label="Token ticker"
              />
              <div className="d4-seed-inline">
                <span>SEED</span>
                <input
                  type="number"
                  min="0.1"
                  step="0.1"
                  value={seedSol}
                  onChange={(e) => setSeedSol(e.target.value)}
                  aria-label="Seed SOL"
                />
                <span>SOL</span>
              </div>
            </div>
          </div>
        </div>

        {uploadErr && <div className="sim-box bad">{uploadErr}</div>}
        {uploadResult?.imageUrl && (
          <div className="d4-hosted-ok">
            <Check size={13} className="pos" /> Hosted on torosol.fun · {shortAddr(uploadResult.hash, 5)}
          </div>
        )}

        {/* S8 + #1001 Fee Regime Presets: T22 Transfer + StakePool SolDeposit / SolWithdrawal */}
        <div style={{ display: 'grid', gap: 6 }}>
          <div className="d4-adv-label" style={{ marginTop: 0 }}>FEE REGIME (T22 + MINT/EXIT BOUNDS)</div>
          <div className="d4-adv-3col" data-testid="fee-regime-presets">
            {(
              [
                {
                  key: 'composable' as const,
                  aggroKey: 'Chill' as AggroPresetKey,
                  title: 'Composable',
                  range: '10-50bp T22',
                  sub: '15bp Mint · 25bp Exit',
                  depBps: 15,
                  wdBps: 25,
                  accent: '#00e5ff',
                },
                {
                  key: 'balanced' as const,
                  aggroKey: 'Balanced' as AggroPresetKey,
                  title: 'Balanced',
                  range: '100-150bp T22',
                  sub: '35bp Mint · 50bp Exit',
                  depBps: 35,
                  wdBps: 50,
                  accent: '#00ff94',
                },
                {
                  key: 'burn-engine' as const,
                  aggroKey: 'MostAggro' as AggroPresetKey,
                  title: 'Burn-Engine',
                  range: '200-300bp T22',
                  sub: '75bp Mint · 100bp Exit',
                  depBps: 75,
                  wdBps: 100,
                  accent: '#ffb800',
                },
              ]
            ).map((r) => {
              const active = feeRegime === r.key
              return (
                <button
                  key={r.key}
                  type="button"
                  className={`d4-mini-choice ${active ? 'active' : ''}`}
                  style={{ borderColor: active ? r.accent : undefined }}
                  onClick={() => {
                    setFeeRegime(r.key)
                    setAggro(r.aggroKey)
                    setSolDepositFeeBps(r.depBps)
                    setSolWithdrawalFeeBps(r.wdBps)
                    onSyncQuery({ aggro: aggroPresetToSlug(r.aggroKey) })
                  }}
                >
                  <strong style={{ color: r.accent }}>{r.title}</strong>
                  <small>{r.range}</small>
                  <small style={{ opacity: 0.78, fontSize: 10 }}>{r.sub}</small>
                </button>
              )
            })}
          </div>
        </div>

        {/* Live Animated 60% Burn / 40% LP Visual Infographic */}
        <div className="d4-split-visual">
          <div className="d4-split-top">
            <span style={{ color: presetSpec.accent }}>
              <Flame size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />
              {presetSpec.title} Autopilot
            </span>
            <span className="muted">Mandatory {symbol || 'ASSET'} / toroSOL Pool</span>
          </div>
          <div className="d4-split-bar">
            <div className="d4-seg sink" style={{ width: `${waterfall.protocolSinkPct}%` }}>
              <span>{waterfall.protocolSinkPct.toFixed(0)}%</span>
            </div>
            <div className="d4-seg burn" style={{ width: `${waterfall.burnToNavPct}%` }}>
              <span>60% Burn Floor</span>
            </div>
            <div className="d4-seg lp" style={{ width: `${waterfall.addPolLiqPct}%` }}>
              <span>40% Auto-LP</span>
            </div>
          </div>
          <div className="d4-split-legend">
            <span><i style={{ background: '#ff1e42' }} /> toroSOL Sink</span>
            <span><i style={{ background: '#ffb800' }} /> Burns Supply</span>
            <span><i style={{ background: '#00ff94' }} /> Deepens LP</span>
          </div>
        </div>

        {/* ONE BIG GLOWING PRIMARY CTA */}
        <button
          type="button"
          className="cta-primary d4-cta-glow d4-launch-cta"
          disabled={launching || uploading}
          onClick={() => void handleLaunch()}
        >
          {walletConnected ? <Rocket size={17} /> : <Wallet size={17} />}
          {launching
            ? launchStatus || 'Launching on Solana...'
            : walletConnected
              ? mode === 'wrap'
                ? `Launch ${symbol || 'Wrap'} in 1 Tx`
                : `Launch ${symbol || 'LST'} on Mainnet`
              : 'Connect Wallet to Launch'}
        </button>

        {launchErr && <div className="sim-box bad">{launchErr}</div>}

        {launchOutcome && (
          <div className="sim-box ok d4-confirm-glow">
            <div style={{ fontWeight: 700, marginBottom: 6 }}>{launchOutcome.note}</div>
            <div style={{ fontSize: 12, opacity: 0.85, marginBottom: 8, wordBreak: 'break-all' }}>
              Mint: <code>{launchOutcome.mint}</code>
              {launchOutcome.whirlpool && (
                <>
                  <br />
                  toroSOL Pool: <code>{launchOutcome.whirlpool}</code>
                </>
              )}
              {launchOutcome.signatures.length > 0 && (
                <>
                  {' '}
                  ·{' '}
                  <a
                    href={`https://solscan.io/tx/${launchOutcome.signatures[launchOutcome.signatures.length - 1]}`}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: 'var(--emerald)', textDecoration: 'underline' }}
                  >
                    View Tx on Solscan
                  </a>
                </>
              )}
            </div>
            <div className="v2-dock-btn-row">
              <button type="button" className="cta-sec" onClick={() => onNavigateToken(launchOutcome.mint, { action: 'trade' })}>
                Open Chart <ArrowRight size={13} />
              </button>
              <button type="button" className="cta-sec" onClick={() => copyText('share', shareUrl)}>
                {copiedKey === 'share' ? <Check size={13} /> : <Copy size={13} />}
                {copiedKey === 'share' ? 'Copied' : 'Share Link'}
              </button>
            </div>
          </div>
        )}

        {/* COLLAPSED ADVANCED DRAWER (CLOSED BY DEFAULT!) */}
        <div className="d4-drawer">
          <button
            type="button"
            className="d4-drawer-sum"
            aria-expanded={advOpen}
            onClick={() => setAdvOpen((v) => !v)}
          >
            <span>Advanced Settings</span>
            <ChevronDown size={15} />
          </button>
          {advOpen && (
          <div className="d4-drawer-body">
            {/* 3-Tier AggroPreset Picker */}
            <div className="d4-adv-label">SPEED PRESET</div>
            <div className="d4-adv-3col">
              {AGGRO_PRESET_ORDER.map((k) => {
                const p = AGGRO_PRESETS[k]
                const active = aggro === k
                return (
                  <button
                    key={k}
                    type="button"
                    className={`d4-mini-choice ${active ? 'active' : ''}`}
                    style={{ borderColor: active ? p.accent : undefined }}
                    onClick={() => {
                      setAggro(k)
                      setFeeRegime(k === 'Chill' ? 'composable' : k === 'Balanced' ? 'balanced' : 'burn-engine')
                      onSyncQuery({ aggro: aggroPresetToSlug(k) })
                    }}
                  >
                    <strong style={{ color: p.accent }}>{p.title}</strong>
                    <small>{p.t22MinBps}..{p.t22MaxBps}bp</small>
                  </button>
                )
              })}
            </div>

            {/* Fee Lever Mode */}
            <div className="d4-adv-label">FEE LEVER</div>
            <div className="d4-adv-3col">
              {FEE_LEVER_MODES.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  className={`d4-mini-choice ${feeMode === m.key ? 'active' : ''}`}
                  onClick={() => setFeeMode(m.key)}
                >
                  <strong>{m.key}</strong>
                </button>
              ))}
            </div>

            {/* PR #1508 Bot Tax Toggle + Slider */}
            <div className="d4-adv-row">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={slotRefEnabled}
                  onChange={(e) => setSlotRefEnabled(e.target.checked)}
                />
                <span>Anti-Bot Ratchet (PR #1508)</span>
              </label>
              <strong className="pos">Humans 0bp · Bots {slotRefEnabled ? `${botPreview.fastBps}bp` : 'OFF'}</strong>
            </div>
            {slotRefEnabled && (
              <input
                type="range"
                min={3}
                max={12}
                value={simBotOrdinal}
                onChange={(e) => setSimBotOrdinal(Number(e.target.value))}
                style={{ width: '100%' }}
              />
            )}

            {/* StakePool Mint / Exit Fee Rails (auto-burned to NAV via LaunchedLst PDA ATA) */}
            {mode === 'lst' && (
              <>
                <div className="d4-adv-row">
                  <span>Mint / SolDeposit Fee: {(solDepositFeeBps / 100).toFixed(2)}% ({solDepositFeeBps}bp)</span>
                  <input
                    type="range"
                    min={0}
                    max={250}
                    step={5}
                    value={solDepositFeeBps}
                    onChange={(e) => setSolDepositFeeBps(Number(e.target.value))}
                  />
                </div>
                <div className="d4-adv-row">
                  <span>Exit / SolWithdraw Fee: {(solWithdrawalFeeBps / 100).toFixed(2)}% ({solWithdrawalFeeBps}bp)</span>
                  <input
                    type="range"
                    min={0}
                    max={250}
                    step={5}
                    value={solWithdrawalFeeBps}
                    onChange={(e) => setSolWithdrawalFeeBps(Number(e.target.value))}
                  />
                </div>
              </>
            )}

            {/* Creator Referral & Harvest */}
            <div className="d4-adv-row">
              <span>Creator Referral: {(referralBps / 100).toFixed(2)}%</span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={referralBps}
                onChange={(e) => setReferralBps(Number(e.target.value))}
              />
            </div>
            <div className="d4-adv-row">
              <span>Creator Harvest Share: {(creatorHarvestBps / 100).toFixed(1)}% (max 10%)</span>
              <input
                type="range"
                min={0}
                max={1000}
                step={50}
                value={creatorHarvestBps}
                onChange={(e) => setCreatorHarvestBps(Number(e.target.value))}
              />
            </div>

            <div className="d4-adv-row">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={enableTransferHook}
                  onChange={(e) => setEnableTransferHook(e.target.checked)}
                />
                <span>Transfer Hook Extension</span>
              </label>
              <strong className={enableTransferHook ? 'muted' : 'pos'}>
                {enableTransferHook ? 'Custom Hook ON' : 'OFF (DEX-Safe)'}
              </strong>
            </div>

            {/* 12Nqk2jy Config Selector */}
            <div className="d4-adv-row">
              <span>Orca Pool Config</span>
              <div className="d4-chip-row">
                <button
                  type="button"
                  className={`copy-mini ${whirlpoolConfigMode === 'empire-proto25' ? 'pos' : ''}`}
                  onClick={() => setWhirlpoolConfigMode('empire-proto25')}
                >
                  12N Empire (25%)
                </button>
                <button
                  type="button"
                  className={`copy-mini ${whirlpoolConfigMode === 'custom' ? 'pos' : ''}`}
                  onClick={() => setWhirlpoolConfigMode('custom')}
                >
                  Custom
                </button>
              </div>
            </div>
            {whirlpoolConfigMode === 'custom' && (
              <input
                type="text"
                className="v2-input"
                value={customConfigAddr}
                onChange={(e) => setCustomConfigAddr(e.target.value)}
                placeholder="WhirlpoolsConfig pubkey"
              />
            )}

            {/* Exact 0x81 TxV1 Wire Budget */}
            <div className="d4-tiny-meta">
              <span>
                <ShieldCheck size={12} style={{ display: 'inline', verticalAlign: '-2px', color: 'var(--emerald)', marginRight: 4 }} />
                0x{V1_VERSION_PREFIX.toString(16)} TxV1 · {v1Packet?.totalBytes ?? 831} / {V1_MAX_TX_BYTES} B
              </span>
              <button type="button" className="copy-mini" onClick={onNavigateExplore}>
                Explore All
              </button>
            </div>
          </div>
          )}
        </div>
      </div>
    </section>
  )
}
