import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, RotateCcw, X } from 'lucide-react'

export type HowTourView = 'discover' | 'launch' | 'coin' | 'kitchens' | 'plate' | 'terminal'

export interface HowTourStep {
  anchor: string
  bubble: string
  isCta?: boolean
}

export function buildHowStepsForView(view: HowTourView, coinSym?: string): HowTourStep[] {
  const sym = coinSym || 'toroSOL'
  if (view === 'discover') {
    return [
      { anchor: 'discover-tape', bubble: 'live floor climbs on every trade' },
      { anchor: 'discover-bowl', bubble: 'locked pot, shrinking ticket supply' },
      { anchor: 'discover-search', bubble: 'search or paste any Solana CA' },
      { anchor: 'discover-card', bubble: 'buy with SOL in 1 click' },
      { anchor: 'discover-launch-cta', bubble: 'your turn ->', isCta: true },
    ]
  }
  if (view === 'launch') {
    return [
      { anchor: 'launch-coin', bubble: 'pick or paste any Solana coin' },
      { anchor: 'launch-media', bubble: 'drop a pic or animated gif' },
      { anchor: 'launch-presets', bubble: 'dial 0.5% chill to 90% burn' },
      { anchor: 'launch-identity', bubble: 'name ticker, bio, or max seed' },
      { anchor: 'launch-cta', bubble: 'your turn ->', isCta: true },
    ]
  }
  if (view === 'coin') {
    return [
      { anchor: 'coin-floor', bubble: `every ${sym} trade lifts this floor` },
      { anchor: 'coin-amount', bubble: 'SOL in / SOL out + wallet max' },
      { anchor: 'coin-crank', bubble: 'anyone can burn fees & lift floor' },
      { anchor: 'coin-cta', bubble: 'your turn ->', isCta: true },
    ]
  }
  if (view === 'kitchens') {
    return [
      { anchor: 'kitchens-flow', bubble: 'every wrap funnels burns to floor' },
      { anchor: 'kitchens-grid', bubble: 'live vaults ranked by floor climb' },
      { anchor: 'kitchens-cta', bubble: 'your turn ->', isCta: true },
    ]
  }
  if (view === 'plate') {
    return [
      { anchor: 'plate-head', bubble: 'your live up-only holdings & gain' },
      { anchor: 'plate-cta', bubble: 'your turn ->', isCta: true },
    ]
  }
  return [
    { anchor: 'term-floor', bubble: 'live 3.285+ SOL monotonic floor' },
    { anchor: 'term-trade', bubble: '0% direct SOL mint or instant exit' },
    { anchor: 'term-cta', bubble: 'your turn ->', isCta: true },
  ]
}

export function readHowStepFromUrl(): { open: boolean; stepIdx: number; isPathMode: boolean } {
  if (typeof window === 'undefined') return { open: false, stepIdx: 0, isPathMode: false }
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/'
  const pathMatch = pathname.match(/^\/wrap\/how(?:\/(\d+))?$/)
  if (pathMatch) {
    const n = pathMatch[1] ? Math.max(1, parseInt(pathMatch[1], 10)) : 1
    return { open: true, stepIdx: n - 1, isPathMode: true }
  }
  const qs = new URLSearchParams(window.location.search)
  if (qs.has('how')) {
    const raw = qs.get('how')
    const n = raw && /^\d+$/.test(raw) ? Math.max(1, parseInt(raw, 10)) : 1
    return { open: true, stepIdx: n - 1, isPathMode: false }
  }
  return { open: false, stepIdx: 0, isPathMode: false }
}

export function buildCurrentHowShareUrl(stepNumber = 1): string {
  if (typeof window === 'undefined') return 'https://torosol.fun/wrap/how'
  const u = new URL(window.location.href)
  if (u.pathname.startsWith('/wrap/how')) {
    u.pathname = stepNumber > 1 ? `/wrap/how/${stepNumber}` : '/wrap/how'
    u.searchParams.delete('how')
    return u.toString()
  }
  u.searchParams.set('how', String(stepNumber))
  return u.toString()
}

export function HowCursorTour({
  open,
  view,
  coinSym,
  initialStep = 0,
  onClose,
  onStepUrlSync,
  onCopyToast,
}: {
  open: boolean
  view: HowTourView
  coinSym?: string
  initialStep?: number
  onClose: () => void
  onStepUrlSync?: (step1Based: number) => void
  onCopyToast?: (msg: string) => void
}) {
  const steps = useMemo(() => buildHowStepsForView(view, coinSym), [view, coinSym])
  const [stepIdx, setStepIdx] = useState(0)
  const [paused, setPaused] = useState(false)
  const [copied, setCopied] = useState(false)
  const [spot, setSpot] = useState<{ x: number; y: number; w: number; h: number; cx: number; cy: number; vw: number; vh: number } | null>(null)
  const [calloutSize, setCalloutSize] = useState<{ w: number; h: number } | null>(null)
  const calloutRef = useRef<HTMLDivElement | null>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    if (!open) return
    const clamped = Math.max(0, Math.min(steps.length - 1, initialStep))
    setStepIdx(clamped)
    setPaused(false)
  }, [open, view, initialStep, steps.length])

  const activeStep = steps[Math.min(stepIdx, steps.length - 1)] ?? steps[0]!

  const measureAnchor = useCallback(() => {
    if (!open || typeof document === 'undefined') return
    const vw = window.innerWidth
    const vh = window.innerHeight
    const el = document.querySelector(`[data-how-step="${activeStep.anchor}"]`) as HTMLElement | null
    if (!el) {
      setSpot({
        x: Math.max(6, vw / 2 - 120),
        y: Math.max(6, vh / 2 - 40),
        w: Math.min(vw - 12, 240),
        h: 80,
        cx: Math.min(vw - 44, Math.max(12, vw / 2)),
        cy: Math.min(vh - 150, Math.max(68, vh / 2)),
        vw,
        vh,
      })
      return
    }
    const r = el.getBoundingClientRect()
    // Gently scroll anchor into clear viewport sight if off-screen
    if (r.top < 72 || r.bottom > vh - 120) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
    const pad = 6
    const x = Math.max(6, r.left - pad)
    const y = Math.max(6, r.top - pad)
    const w = Math.min(vw - 12, r.width + pad * 2)
    const h = Math.min(vh - 12, r.height + pad * 2)
    const cx = Math.min(vw - 44, Math.max(12, r.left + r.width * 0.62))
    const cy = Math.min(vh - 150, Math.max(68, r.top + r.height * 0.56))
    setSpot({ x, y, w, h, cx, cy, vw, vh })
  }, [open, activeStep.anchor])

  useLayoutEffect(() => {
    if (!open || !spot || !calloutRef.current) return
    const w = Math.ceil(calloutRef.current.offsetWidth)
    const h = Math.ceil(calloutRef.current.offsetHeight)
    if (w > 0 && h > 0) {
      setCalloutSize((prev) => (prev && Math.abs(prev.w - w) <= 1 && Math.abs(prev.h - h) <= 1 ? prev : { w, h }))
    }
  }, [open, stepIdx, activeStep.bubble, spot?.vw, spot?.vh])

  useEffect(() => {
    if (!open) return undefined
    measureAnchor()
    const t1 = window.setTimeout(measureAnchor, 280)
    const onResize = () => measureAnchor()
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onResize, true)
    return () => {
      window.clearTimeout(t1)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onResize, true)
    }
  }, [open, stepIdx, measureAnchor])

  useEffect(() => {
    if (!open) return
    onStepUrlSync?.(stepIdx + 1)
  }, [open, stepIdx, onStepUrlSync])

  // Auto-play glide every 2.2s until final stop ("your turn ->")
  useEffect(() => {
    if (!open || paused) return undefined
    if (stepIdx >= steps.length - 1) return undefined
    timerRef.current = window.setTimeout(() => {
      setStepIdx((i) => Math.min(steps.length - 1, i + 1))
    }, 2200)
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [open, paused, stepIdx, steps.length])

  // Keyboard navigation + Escape closes immediately
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      } else if (e.key === 'ArrowRight') {
        setPaused(true)
        setStepIdx((i) => Math.min(steps.length - 1, i + 1))
      } else if (e.key === 'ArrowLeft') {
        setPaused(true)
        setStepIdx((i) => Math.max(0, i - 1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose, steps.length])

  if (!open || !spot) return null

  const edgePad = 10
  const maxCalloutW = Math.min(300, Math.max(180, spot.vw - edgePad * 2))
  const estW = Math.min(maxCalloutW, Math.max(140, Math.ceil(activeStep.bubble.length * 8.2 + 34)))
  const bubbleW = Math.min(maxCalloutW, calloutSize?.w ?? estW)
  const bubbleH = calloutSize?.h ?? 42
  const bottomBarSafe = spot.vw <= 760 ? 132 : 88

  let calloutX: number
  let calloutY: number
  if (spot.cx + 36 + bubbleW <= spot.vw - edgePad) {
    calloutX = spot.cx + 36
    calloutY = Math.max(edgePad, Math.min(spot.vh - bottomBarSafe - bubbleH, spot.cy + 10))
  } else if (spot.cx - 10 - bubbleW >= edgePad) {
    calloutX = spot.cx - 10 - bubbleW
    calloutY = Math.max(edgePad, Math.min(spot.vh - bottomBarSafe - bubbleH, spot.cy + 10))
  } else {
    calloutX = Math.max(edgePad, Math.min(spot.vw - edgePad - bubbleW, Math.round(spot.cx - bubbleW / 2 + 16)))
    const belowY = spot.cy + 38
    const aboveY = spot.cy - bubbleH - 10
    calloutY =
      belowY + bubbleH <= spot.vh - bottomBarSafe
        ? belowY
        : Math.max(edgePad, aboveY)
  }

  const handleCopyHow = () => {
    const share = buildCurrentHowShareUrl(stepIdx + 1)
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(share).catch(() => {})
    }
    setCopied(true)
    onCopyToast?.('?how tour link copied')
    window.setTimeout(() => setCopied(false), 1400)
  }

  return (
    <div
      className="cc-how-layer"
      role="dialog"
      aria-label="Interactive page walkthrough"
      data-testid="how-cursor-tour"
      data-how-view={view}
      data-how-step-num={stepIdx + 1}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      {/* Pulsing spotlight halo around the live DOM control */}
      <div
        className={`cc-how-halo ${activeStep.isCta ? 'cta' : ''}`}
        style={{
          left: `${spot.x}px`,
          top: `${spot.y}px`,
          width: `${spot.w}px`,
          height: `${spot.h}px`,
        }}
      />

      {/* Animated LMGTFY gliding pointer + viewport-clamped speech bubble */}
      <svg
        className="cc-how-pointer"
        width="32"
        height="34"
        viewBox="0 0 32 34"
        aria-hidden="true"
        style={{
          transform: `translate3d(${spot.cx}px, ${spot.cy}px, 0)`,
        }}
      >
        <path
          d="M4 3L27 14.5L16.8 18.2L12.5 29L4 3Z"
          fill="#F06292"
          stroke="#3A2418"
          strokeWidth="2.4"
          strokeLinejoin="round"
        />
      </svg>
      <div
        ref={calloutRef}
        className={`cc-how-cursor-wrap ${activeStep.isCta ? 'cta' : ''}`}
        style={{
          transform: `translate3d(${calloutX}px, ${calloutY}px, 0)`,
          maxWidth: `${maxCalloutW}px`,
        }}
      >
        <div className={`cc-how-bubble ${activeStep.isCta ? 'cta' : ''}`}>
          {activeStep.bubble}
        </div>
      </div>

      {/* Compact floating bottom-center tour control pill */}
      <div className="cc-how-bar" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="cc-how-btn"
          aria-label="Previous step"
          disabled={stepIdx === 0}
          onClick={() => {
            setPaused(true)
            setStepIdx((i) => Math.max(0, i - 1))
          }}
        >
          ◀
        </button>
        <span className="cc-how-count">
          {stepIdx + 1}/{steps.length}
        </span>
        <button
          type="button"
          className="cc-how-btn"
          aria-label="Next step"
          disabled={stepIdx >= steps.length - 1}
          onClick={() => {
            setPaused(true)
            setStepIdx((i) => Math.min(steps.length - 1, i + 1))
          }}
        >
          ▶
        </button>
        <button
          type="button"
          className="cc-how-btn replay"
          aria-label="Replay walkthrough"
          title="Replay walkthrough"
          onClick={() => {
            setStepIdx(0)
            setPaused(false)
          }}
        >
          <RotateCcw size={13} />
          <span className="cc-how-replay-label">replay</span>
        </button>
        <button
          type="button"
          className="cc-how-btn share"
          data-testid="copy-how-link-btn"
          onClick={handleCopyHow}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span className="cc-how-share-full">{copied ? 'copied' : 'copy ?how link'}</span>
          <span className="cc-how-share-short">{copied ? 'copied' : 'copy ?how'}</span>
        </button>
        <button
          type="button"
          className="cc-how-btn close"
          aria-label="Close walkthrough"
          onClick={onClose}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  )
}
