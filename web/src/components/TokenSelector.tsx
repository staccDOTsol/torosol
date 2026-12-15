import { byKnownDesc, derive, show } from '../lib/nullable'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Search, Shield, Sparkles, X } from 'lucide-react'
import { CHAIN, formatUsd, shortAddr } from '../lib/constants'
import type { RouterTokenOption } from '../lib/protocolTx'
import { isLikelyPubkey } from '../lib/router'
import { TokenAvatar } from './TokenAvatar'

export interface TokenSelectorProps {
  options: RouterTokenOption[]
  selectedMint: string
  selectedOption: RouterTokenOption
  onSelect: (mint: string) => void
  title?: string
  ariaLabel?: string
  variant?: 'swap' | 'compact'
  walletConnected?: boolean
  walletBalances?: Record<string, number>
  allowCustomMint?: boolean
  otherMint?: string
  testId?: string
}

function formatFeePct(bps: number): string {
  const pct = bps / 100
  if (bps % 100 === 0) return `${pct.toFixed(0)}%`
  if (bps % 10 === 0) return `${pct.toFixed(1)}%`
  return `${pct.toFixed(2)}%`
}

function formatCompactBalance(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0'
  if (val >= 10_000) return val.toLocaleString(undefined, { maximumFractionDigits: 1 })
  if (val >= 100) return val.toFixed(2)
  if (val >= 1) return val.toFixed(4).replace(/\.?0+$/, '')
  return val.toFixed(5).replace(/\.?0+$/, '')
}

function formatKindBadge(opt: RouterTokenOption): { label: string; cls: string } {
  if (opt.kind === 'NATIVE') return { label: 'SOL', cls: 'sol' }
  if (opt.kind === 'TOROSOL') return { label: 'FLAGSHIP', cls: 'gold' }
  if (opt.kind === 'WRAPPED') {
    return {
      label: opt.wrapDepth >= 2 ? `WRAP x${opt.wrapDepth}` : 'WRAP',
      cls: 'cyan',
    }
  }
  if (opt.kind === 'STABLE') return { label: 'STABLE', cls: 'stable' }
  if (opt.kind === 'LST') return { label: opt.isProtocolLaunch ? 'TORO LST' : 'LST', cls: 'lst' }
  return { label: 'CUSTOM', cls: 'custom' }
}

function TokenBadgeIcon({
  option,
  sizeClass,
}: {
  option: RouterTokenOption
  sizeClass: 'ts-av-sm' | 'ts-av-md' | 'ts-av-lg'
}) {
  // Zero-latency crisp vector marks for SOL / USDC / USDT (never 404 or flicker)
  if (!option.imageUrl && option.mint === CHAIN.WSOL_MINT) {
    return (
      <div className={`${sizeClass} ts-av-svg sol`} aria-hidden="true">
        <svg viewBox="0 0 32 32" fill="none">
          <defs>
            <linearGradient id="tsSolGrad" x1="4" y1="26" x2="28" y2="6" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#00ffa3" />
              <stop offset="52%" stopColor="#03e1ff" />
              <stop offset="100%" stopColor="#dc1fff" />
            </linearGradient>
          </defs>
          <path d="M8.5 21.4a1 1 0 0 1 .7-.3h15.6c.44 0 .66.53.35.85l-2.65 2.75a1 1 0 0 1-.7.3H6.2c-.44 0-.66-.53-.35-.85l2.65-2.75Z" fill="url(#tsSolGrad)" />
          <path d="M8.5 7.3a1 1 0 0 1 .7-.3h15.6c.44 0 .66.53.35.85l-2.65 2.75a1 1 0 0 1-.7.3H6.2c-.44 0-.66-.53-.35-.85L8.5 7.3Z" fill="url(#tsSolGrad)" />
          <path d="M22.5 14.3a1 1 0 0 0-.7-.3H6.2c-.44 0-.66.53-.35.85l2.65 2.75a1 1 0 0 0 .7.3h15.6c.44 0 .66-.53.35-.85l-2.65-2.75Z" fill="url(#tsSolGrad)" />
        </svg>
      </div>
    )
  }

  if (!option.imageUrl && option.mint === CHAIN.USDC_MINT) {
    return (
      <div className={`${sizeClass} ts-av-svg usdc`} aria-hidden="true">
        <svg viewBox="0 0 32 32" fill="none">
          <circle cx="16" cy="16" r="15" fill="#2775ca" />
          <path
            d="M19.8 18.6c0-2-1.2-2.7-3.6-3-1.7-.25-2.1-.68-2.1-1.45 0-.77.6-1.28 1.82-1.28 1.1 0 1.72.37 2.02 1.24.08.22.28.37.51.37h1.18c.32 0 .56-.28.5-.6-.32-1.44-1.35-2.46-2.93-2.72v-1.6c0-.3-.24-.56-.55-.56h-1.08c-.31 0-.55.26-.55.56v1.56c-1.92.27-3.14 1.47-3.14 3.12 0 1.92 1.18 2.66 3.56 2.95 1.62.24 2.16.62 2.16 1.52 0 .88-.77 1.48-1.92 1.48-1.38 0-1.94-.55-2.2-1.45a.54.54 0 0 0-.52-.39h-1.2c-.32 0-.56.29-.49.6.35 1.6 1.44 2.64 3.23 2.94v1.58c0 .3.24.56.55.56h1.08c.31 0 .55-.26.55-.56v-1.56c1.98-.28 3.22-1.55 3.22-3.21Z"
            fill="#ffffff"
          />
        </svg>
      </div>
    )
  }

  if (!option.imageUrl && option.mint === CHAIN.USDT_MINT) {
    return (
      <div className={`${sizeClass} ts-av-svg usdt`} aria-hidden="true">
        <svg viewBox="0 0 32 32" fill="none">
          <circle cx="16" cy="16" r="15" fill="#26a17b" />
          <path
            d="M17.9 17.1v-.01c-.11.01-.66.04-1.88.04-1 0-1.68-.03-1.93-.04v.01c-3.8-.17-6.64-.83-6.64-1.62 0-.78 2.84-1.44 6.64-1.62v2.58c.26.02.96.06 1.95.06 1.18 0 1.77-.05 1.86-.06v-2.58c3.79.18 6.62.84 6.62 1.62 0 .79-2.83 1.45-6.62 1.62Zm0-3.51v-2.31h5.27V7.75H8.83v3.53h5.26v2.31c-4.29.2-7.52 1.05-7.52 2.08 0 1.03 3.23 1.88 7.52 2.08v7.45h3.81v-7.45c4.28-.2 7.5-1.05 7.5-2.08 0-1.03-3.22-1.88-7.5-2.08Z"
            fill="#ffffff"
          />
        </svg>
      </div>
    )
  }

  return (
    <TokenAvatar
      src={option.imageUrl}
      mint={option.mint}
      symbol={option.symbol}
      name={option.name || option.symbol}
      accentColor={option.accentColor || '#ffb800'}
      className={sizeClass}
      loading="eager"
    />
  )
}

export function TokenSelector({
  options,
  selectedMint,
  selectedOption,
  onSelect,
  title = 'Select Token',
  ariaLabel = 'Select token',
  variant = 'swap',
  walletConnected = false,
  walletBalances = {},
  allowCustomMint = true,
  otherMint,
  testId,
}: TokenSelectorProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  // Focus search input cleanly when opened
  useEffect(() => {
    if (!open) {
      setQuery('')
      setActiveIdx(0)
      return
    }
    const timer = window.setTimeout(() => searchRef.current?.focus(), 20)
    return () => window.clearTimeout(timer)
  }, [open])

  // Capture-phase Escape handler so pressing Esc closes ONLY TokenSelector (not parent SwapModal)
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open])

  // Popular quick-pills: SOL, toroSOL, USDC + top live protocol launches (dynamically from options)
  const quickPills = useMemo(() => {
    const out: RouterTokenOption[] = []
    const added = new Set<string>()
    const addIfFound = (mint: string) => {
      const found = options.find((o) => o.mint === mint)
      if (found && !added.has(found.mint)) {
        added.add(found.mint)
        out.push(found)
      }
    }
    addIfFound(CHAIN.WSOL_MINT)
    addIfFound(CHAIN.TORO_MINT)
    addIfFound(CHAIN.USDC_MINT)
    for (const o of options) {
      if (out.length >= 7) break
      if (o.isProtocolLaunch && !added.has(o.mint)) {
        added.add(o.mint)
        out.push(o)
      }
    }
    return out
  }, [options])

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase()
    const matches = options.filter((o) => {
      if (!q) return true
      return (
        o.symbol.toLowerCase().includes(q) ||
        (o.name ?? '').toLowerCase().includes(q) ||
        o.mint.toLowerCase().includes(q) ||
        o.kind.toLowerCase().includes(q)
      )
    })

    const rank = (o: RouterTokenOption): number => {
      const bal = walletConnected ? (walletBalances[o.mint] ?? 0) : 0
      if (bal > 0) return 0
      if (o.mint === CHAIN.TORO_MINT) return 1
      if (o.isProtocolLaunch) return 2
      if (o.mint === CHAIN.WSOL_MINT) return 3
      if (o.kind === 'STABLE') return 4
      return 5
    }

    return [...matches].sort((a, b) => {
      if (q) {
        const aExact = a.symbol.toLowerCase() === q ? 0 : a.symbol.toLowerCase().startsWith(q) ? 1 : 2
        const bExact = b.symbol.toLowerCase() === q ? 0 : b.symbol.toLowerCase().startsWith(q) ? 1 : 2
        if (aExact !== bExact) return aExact - bExact
      }
      const ra = rank(a)
      const rb = rank(b)
      if (ra !== rb) return ra - rb
      if (ra === 0) {
        const va = (walletBalances[a.mint] ?? 0) * (a.usdPrice || 0)
        const vb = (walletBalances[b.mint] ?? 0) * (b.usdPrice || 0)
        if (va !== vb) return vb - va
      }
      if (a.isProtocolLaunch && b.isProtocolLaunch) {
        return byKnownDesc(a.tvlUsd, b.tvlUsd)
      }
      return 0
    })
  }, [options, query, walletConnected, walletBalances])

  const trimmedQuery = query.trim()
  const customMintCandidate =
    allowCustomMint &&
    isLikelyPubkey(trimmedQuery) &&
    !options.some((o) => o.mint === trimmedQuery)
      ? trimmedQuery
      : null

  useEffect(() => {
    setActiveIdx(0)
  }, [query, open])

  const handleSelectMint = (mint: string) => {
    onSelect(mint)
    setOpen(false)
    window.setTimeout(() => triggerRef.current?.focus(), 0)
  }

  const handleListKeyDown = (e: React.KeyboardEvent) => {
    const total = filteredOptions.length + (customMintCandidate ? 1 : 0)
    if (total === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIdx((i) => (i + 1) % total)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx((i) => (i - 1 + total) % total)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (customMintCandidate && activeIdx === 0) {
        handleSelectMint(customMintCandidate)
        return
      }
      const optIdx = customMintCandidate ? activeIdx - 1 : activeIdx
      const chosen = filteredOptions[optIdx]
      if (chosen) handleSelectMint(chosen.mint)
    }
  }

  const isCompact = variant === 'compact'

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`ts-trigger ${isCompact ? 'compact' : ''} ${open ? 'open' : ''}`}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid={testId}
        onClick={() => setOpen(true)}
      >
        <TokenBadgeIcon option={selectedOption} sizeClass={isCompact ? 'ts-av-sm' : 'ts-av-md'} />
        <span className="ts-trigger-sym">{selectedOption.symbol}</span>
        {!isCompact && selectedOption.t22FeeBps > 0 && (
          <span className="ts-trigger-fee" title={`Live on-chain T22 fee: ${formatFeePct(selectedOption.t22FeeBps)}`}>
            {formatFeePct(selectedOption.t22FeeBps)}
          </span>
        )}
        <ChevronDown size={isCompact ? 13 : 14} className="ts-trigger-caret" />
      </button>

      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="ts-backdrop"
              role="dialog"
              aria-modal="true"
              aria-label={title}
              data-testid="token-selector-modal"
              onClick={() => setOpen(false)}
            >
              <div
                className="ts-modal"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={handleListKeyDown}
              >
                {/* Header */}
                <div className="ts-head">
                  <div className="ts-head-left">
                    <h2 className="ts-title">{title}</h2>
                    <span className="ts-count">{options.length} tokens</span>
                  </div>
                  <button
                    type="button"
                    className="ts-close"
                    aria-label="Close token selector"
                    onClick={() => setOpen(false)}
                  >
                    <X size={16} />
                  </button>
                </div>

                {/* Search Input */}
                <div className="ts-search-wrap">
                  <Search size={15} className="ts-search-ico" />
                  <input
                    ref={searchRef}
                    type="text"
                    className="ts-search-input"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={
                      allowCustomMint
                        ? 'Search symbol, name, or paste mint address...'
                        : 'Search symbol, name, or mint...'
                    }
                    aria-label="Search tokens"
                    data-testid="token-selector-search"
                  />
                  {query && (
                    <button
                      type="button"
                      className="ts-search-clear"
                      aria-label="Clear search"
                      onClick={() => {
                        setQuery('')
                        searchRef.current?.focus()
                      }}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                {/* Popular Quick-Pills */}
                {quickPills.length > 0 && !query && (
                  <div className="ts-quick-row" role="group" aria-label="Popular tokens">
                    {quickPills.map((opt) => {
                      const isSel = opt.mint === selectedMint
                      return (
                        <button
                          key={opt.mint}
                          type="button"
                          className={`ts-quick-pill ${isSel ? 'active' : ''}`}
                          onClick={() => handleSelectMint(opt.mint)}
                        >
                          <TokenBadgeIcon option={opt} sizeClass="ts-av-sm" />
                          <span>{opt.symbol}</span>
                        </button>
                      )
                    })}
                  </div>
                )}

                {/* Column labels */}
                <div className="ts-col-hdr">
                  <span>TOKEN &amp; LIVE FEE</span>
                  <span>{walletConnected ? 'BALANCE / FLOOR NAV' : 'ON-CHAIN FLOOR NAV'}</span>
                </div>

                {/* Scrollable Rich Token List */}
                <div className="ts-list" role="listbox" aria-label="Token options">
                  {customMintCandidate && (
                    <button
                      type="button"
                      role="option"
                      aria-selected={activeIdx === 0}
                      className={`ts-row custom ${activeIdx === 0 ? 'focused' : ''}`}
                      onMouseEnter={() => setActiveIdx(0)}
                      onClick={() => handleSelectMint(customMintCandidate)}
                    >
                      <div className="ts-av-lg ts-av-custom">
                        <Sparkles size={15} />
                      </div>
                      <div className="ts-row-main">
                        <div className="ts-row-top">
                          <strong className="ts-row-sym">Use Custom Mint</strong>
                          <span className="ts-kind-pill custom">CUSTOM</span>
                        </div>
                        <div className="ts-row-sub mono">{shortAddr(customMintCandidate, 8)}</div>
                      </div>
                      <div className="ts-row-right">
                        <span className="ts-floor-val gold">Route Live</span>
                      </div>
                    </button>
                  )}

                  {filteredOptions.length === 0 && !customMintCandidate && (
                    <div className="ts-empty">
                      No tokens match &ldquo;{trimmedQuery}&rdquo;.
                      {allowCustomMint && <span> Paste any Solana mint pubkey to route directly.</span>}
                    </div>
                  )}

                  {filteredOptions.map((opt, idx) => {
                    const rowIdx = customMintCandidate ? idx + 1 : idx
                    const isSelected = opt.mint === selectedMint
                    const isOther = Boolean(otherMint && opt.mint === otherMint)
                    const badge = formatKindBadge(opt)
                    const bal = walletConnected ? (walletBalances[opt.mint] ?? 0) : 0
                    const hasBal = walletConnected && bal > 0
                    const balUsd = derive([opt.usdPrice], (p) => bal * p)
                    const hasFloor =
                      opt.kind === 'TOROSOL' || opt.kind === 'WRAPPED' || opt.kind === 'LST'
                    const floorText =
                      opt.kind === 'WRAPPED'
                        ? opt.wrapDepth >= 2
                          ? show(opt.stackedFloorMultiplier, (n) => `${n.toFixed(4)}x`)
                          : show(opt.floorInUnderlying, (n) => `${n.toFixed(4)}x`)
                        : hasFloor
                          ? show(opt.floorInUnderlying, (n) => `${n.toFixed(4)} SOL`)
                          : formatUsd(opt.usdPrice, opt.kind === 'STABLE' ? 4 : 2)
                    const gainPct =
                      opt.floorGainPct !== undefined
                        ? opt.floorGainPct
                        : (opt.stackedFloorMultiplier ?? 0) > 1
                          ? ((opt.stackedFloorMultiplier ?? 1) - 1) * 100
                          : 0

                    return (
                      <button
                        key={opt.mint}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        data-testid={`token-option-${opt.mint}`}
                        className={`ts-row ${isSelected ? 'selected' : ''} ${rowIdx === activeIdx ? 'focused' : ''}`}
                        onMouseEnter={() => setActiveIdx(rowIdx)}
                        onClick={() => handleSelectMint(opt.mint)}
                      >
                        <TokenBadgeIcon option={opt} sizeClass="ts-av-lg" />

                        <div className="ts-row-main">
                          <div className="ts-row-top">
                            <strong className="ts-row-sym">{opt.symbol}</strong>
                            <span className={`ts-kind-pill ${badge.cls}`}>
                              {opt.kind === 'WRAPPED' && <Shield size={9} />}
                              {badge.label}
                            </span>
                            {opt.t22FeeBps > 0 && (
                              <span
                                className="ts-fee-pill"
                                title={`Live active on-chain Token-2022 transfer fee: ${formatFeePct(opt.t22FeeBps)}`}
                              >
                                {formatFeePct(opt.t22FeeBps)} FEE
                              </span>
                            )}
                            {isOther && !isSelected && (
                              <span className="ts-other-pill">FLIP</span>
                            )}
                            {isSelected && <Check size={13} className="ts-check-ico" />}
                          </div>

                          <div className="ts-row-sub">
                            <span className="ts-row-name">{opt.name || opt.symbol}</span>
                            <span className="ts-row-dot" aria-hidden="true">·</span>
                            <span className="ts-row-mint mono">{shortAddr(opt.mint, 5)}</span>
                          </div>
                        </div>

                        <div className="ts-row-right">
                          {hasBal ? (
                            <>
                              <div className="ts-bal-val mono">{formatCompactBalance(bal)}</div>
                              <div className="ts-bal-sub mono">
                                {balUsd !== null && balUsd > 0 ? formatUsd(balUsd, 2) : ''}
                                {hasFloor && (
                                  <span className="ts-floor-inline">
                                    {balUsd !== null && balUsd > 0 ? ' · ' : ''}
                                    NAV {floorText}
                                  </span>
                                )}
                              </div>
                            </>
                          ) : (
                            <>
                              <div className={`ts-floor-val mono ${hasFloor ? 'gold' : ''}`}>
                                {hasFloor ? `NAV ${floorText}` : floorText}
                              </div>
                              <div className="ts-bal-sub mono">
                                {hasFloor && gainPct !== null && gainPct >= 0.01 ? (
                                  <span className="pos">+{gainPct.toFixed(gainPct >= 10 ? 1 : 2)}% floor</span>
                                ) : hasFloor ? (
                                  <span>{formatUsd(opt.usdPrice, (opt.usdPrice ?? 0) < 10 ? 3 : 2)}</span>
                                ) : (
                                  <span>0% T22 fee</span>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
