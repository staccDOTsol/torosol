import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import type { ArenaEventKind } from '../lib/types'

const PALETTES: Record<ArenaEventKind, string[]> = {
  BURN_CRANK: ['#FFB800', '#FF1E42', '#FFF1A8', '#FF6B00'],
  BURN_TO_NAV: ['#FFB800', '#00FF94', '#FF1E42', '#FFF1A8'],
  MINT_NAV: ['#00FF94', '#00E5FF', '#B8FFE0', '#FFB800'],
  ORCA_BUY: ['#00FF94', '#38BDF8', '#A7F3D0', '#FFB800'],
  ORCA_SELL: ['#FF1E42', '#FF6B00', '#FDA4AF', '#FFB800'],
  REDEEM_NAV: ['#FFB800', '#F97316', '#FDE68A', '#FF1E42'],
  LP_SHIFT: ['#00E5FF', '#FFB800', '#38BDF8', '#FFFFFF'],
  STAKE_CRANK: ['#FFB800', '#00FF94', '#FDE047', '#FFFFFF'],
  TRANSFER: ['#FF1E42', '#FFB800', '#F43F5E', '#FFF1A8'],
}

const MAX_CORNER_TOASTS = 2
const MAX_PARTICLES = 75

export interface DopamineCanvasHandle {
  pulseSlot: () => void
  detonate: (kind: ArenaEventKind, headline: string, subline: string, combo: number) => void
}

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  color: string
  life: number
  maxLife: number
  shape: 'shard' | 'spark'
}

interface Ring {
  x: number
  y: number
  r: number
  maxR: number
  color: string
  alpha: number
  width: number
}

interface Callout {
  headline: string
  subline: string
  color: string
  life: number
  maxLife: number
}

export const DopamineCanvas = forwardRef<DopamineCanvasHandle, { enabled?: boolean }>(
  function DopamineCanvas({ enabled = true }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const particlesRef = useRef<Particle[]>([])
    const ringsRef = useRef<Ring[]>([])
    const calloutsRef = useRef<Callout[]>([])
    const pulseRef = useRef(0)

    useImperativeHandle(
      ref,
      () => ({
        pulseSlot() {
          if (!enabled) return
          pulseRef.current = Math.min(1, pulseRef.current + 0.42)
        },
        detonate(kind, headline, subline, combo) {
          if (!enabled) return
          const w = window.innerWidth
          const h = window.innerHeight
          // Anchor bursts to the bottom-right corner so center Leaderboard / charts stay 100% readable
          const cx = Math.max(24, w - 34)
          const cy = Math.max(80, h - 34)
          const pal = PALETTES[kind] || PALETTES.BURN_CRANK
          const count = Math.min(48, 18 + combo * 4)
          const room = Math.max(0, MAX_PARTICLES - particlesRef.current.length)
          const toSpawn = Math.min(count, room)
          for (let i = 0; i < toSpawn; i++) {
            // Fan gently up-and-left from bottom-right corner
            const ang = Math.PI + (Math.PI * 0.52 * i) / Math.max(1, toSpawn) + (Math.random() - 0.5) * 0.28
            const spd = 2.6 + Math.random() * (7 + Math.min(combo, 6) * 0.6)
            particlesRef.current.push({
              x: cx,
              y: cy,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - Math.random() * 1.6,
              size: 1.5 + Math.random() * 2.4,
              color: pal[i % pal.length]!,
              life: 0,
              maxLife: 36 + Math.random() * 34,
              shape: i % 5 === 0 ? 'shard' : 'spark',
            })
          }
          const ringCount = Math.min(2, 1 + Math.floor(combo / 4))
          for (let i = 0; i < ringCount; i++) {
            ringsRef.current.push({
              x: cx,
              y: cy,
              r: 10 + i * 16,
              maxR: Math.min(w, h) * (0.24 + i * 0.08),
              color: pal[i % pal.length]!,
              alpha: 0.55 - i * 0.14,
              width: 3 - i,
            })
          }
          // Keep max 2 unobtrusive corner-docked toasts (drop oldest immediately)
          const next = calloutsRef.current.slice(-(MAX_CORNER_TOASTS - 1))
          next.push({
            headline,
            subline,
            color: pal[0]!,
            life: 0,
            maxLife: 110,
          })
          calloutsRef.current = next
        },
      }),
      [enabled],
    )

    useEffect(() => {
      if (!enabled) {
        particlesRef.current = []
        ringsRef.current = []
        calloutsRef.current = []
        pulseRef.current = 0
        return
      }
      const canvas = canvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      let raf = 0
      let width = 0
      let height = 0

      const resize = () => {
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        width = window.innerWidth
        height = window.innerHeight
        canvas.width = Math.floor(width * dpr)
        canvas.height = Math.floor(height * dpr)
        canvas.style.width = `${width}px`
        canvas.style.height = `${height}px`
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      }
      resize()
      window.addEventListener('resize', resize)

      let frame = 0
      const loop = () => {
        frame++
        ctx.clearRect(0, 0, width, height)

        if (pulseRef.current > 0.01) {
          const p = pulseRef.current
          const grad = ctx.createRadialGradient(width * 0.5, 0, 10, width * 0.5, 0, width * 0.55)
          grad.addColorStop(0, `rgba(255, 30, 66, ${0.08 * p})`)
          grad.addColorStop(0.5, `rgba(255, 184, 0, ${0.03 * p})`)
          grad.addColorStop(1, 'rgba(0,0,0,0)')
          ctx.fillStyle = grad
          ctx.fillRect(0, 0, width, height * 0.35)
          pulseRef.current *= 0.91
        }

        ctx.save()
        ctx.globalCompositeOperation = 'lighter'

        const nextRings: Ring[] = []
        for (const r of ringsRef.current) {
          r.r += (r.maxR - r.r) * 0.09 + 3.5
          r.alpha *= 0.91
          if (r.alpha > 0.025 && r.r < r.maxR) {
            ctx.beginPath()
            ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2)
            ctx.strokeStyle = r.color
            ctx.globalAlpha = r.alpha
            ctx.lineWidth = Math.max(1, r.width * r.alpha)
            ctx.stroke()
            nextRings.push(r)
          }
        }
        ringsRef.current = nextRings

        const nextParts: Particle[] = []
        for (const p of particlesRef.current) {
          p.life++
          p.vx *= 0.962
          p.vy = p.vy * 0.962 + 0.12
          p.x += p.vx
          p.y += p.vy
          const rem = 1 - p.life / p.maxLife
          if (rem > 0.02) {
            ctx.globalAlpha = Math.min(0.72, rem * 0.85)
            ctx.fillStyle = p.color
            if (p.shape === 'shard') {
              ctx.save()
              ctx.translate(p.x, p.y)
              ctx.rotate(Math.atan2(p.vy, p.vx))
              ctx.fillRect(-p.size * 2.0, -p.size * 0.5, p.size * 4.0, p.size)
              ctx.restore()
            } else {
              ctx.beginPath()
              ctx.arc(p.x, p.y, p.size * rem + 0.5, 0, Math.PI * 2)
              ctx.fill()
            }
            nextParts.push(p)
          }
        }
        particlesRef.current = nextParts
        ctx.restore()

        // Corner-docked bottom-right compact toasts (max 2, never blocking center Leaderboard/cards)
        const nextCallouts: Callout[] = []
        const sm = width < 640
        const bh = sm ? 38 : 42
        const gap = 8
        const marginRight = sm ? 10 : 16
        const marginBottom = sm ? 10 : 16
        const maxToastW = sm ? Math.min(width - 20, 268) : 320
        const headFont = sm ? '700 11.5px "Chakra Petch", sans-serif' : '700 12.5px "Chakra Petch", sans-serif'
        const subFont = sm ? '500 9.5px "JetBrains Mono", monospace' : '500 10.5px "JetBrains Mono", monospace'
        const maxChars = sm ? 34 : 44

        const liveToasts = calloutsRef.current.slice(-MAX_CORNER_TOASTS)
        for (let idx = 0; idx < liveToasts.length; idx++) {
          const c = liveToasts[idx]!
          c.life++
          const fadeIn = Math.min(1, c.life / 8)
          const fadeOut = Math.min(1, (c.maxLife - c.life) / 24)
          const alpha = Math.max(0, Math.min(fadeIn, fadeOut))
          if (c.life < c.maxLife) {
            const stackIdx = liveToasts.length - 1 - idx
            const slideY = (1 - fadeIn) * 8
            const sub = c.subline.length > maxChars ? `${c.subline.slice(0, maxChars - 3)}...` : c.subline
            const head = c.headline.length > 30 ? `${c.headline.slice(0, 27)}...` : c.headline
            ctx.save()
            ctx.globalAlpha = alpha * 0.94
            ctx.font = headFont
            const hw = ctx.measureText(head).width
            ctx.font = subFont
            const sw = ctx.measureText(sub).width
            const padX = sm ? 11 : 13
            const bw = Math.min(maxToastW, Math.max(168, Math.max(hw, sw) + padX * 2 + 6))
            const bx = width - marginRight - bw
            const by = height - marginBottom - bh - stackIdx * (bh + gap) + slideY

            ctx.fillStyle = 'rgba(7, 8, 14, 0.88)'
            ctx.strokeStyle = c.color
            ctx.lineWidth = 1
            ctx.shadowColor = 'rgba(0, 0, 0, 0.45)'
            ctx.shadowBlur = 10
            ctx.beginPath()
            ctx.roundRect(bx, by, bw, bh, 9)
            ctx.fill()
            ctx.stroke()

            // Crisp left color accent bar
            ctx.shadowBlur = 0
            ctx.fillStyle = c.color
            ctx.beginPath()
            ctx.roundRect(bx + 1, by + 5, 3, bh - 10, 2)
            ctx.fill()

            ctx.textAlign = 'left'
            ctx.font = headFont
            ctx.fillStyle = c.color
            ctx.fillText(head, bx + padX + 2, by + (sm ? 15 : 17))
            ctx.font = subFont
            ctx.fillStyle = '#D9E1F2'
            ctx.fillText(sub, bx + padX + 2, by + (sm ? 29 : 32))
            ctx.restore()
            nextCallouts.push(c)
          }
        }
        calloutsRef.current = nextCallouts

        if (frame % 36 === 0 && particlesRef.current.length < 12) {
          particlesRef.current.push({
            x: Math.random() * width,
            y: height + 6,
            vx: (Math.random() - 0.5) * 0.45,
            vy: -0.7 - Math.random() * 0.9,
            size: 1.2 + Math.random() * 1.1,
            color: Math.random() > 0.5 ? '#FF1E42' : '#FFB800',
            life: 0,
            maxLife: 105,
            shape: 'spark',
          })
        }

        raf = requestAnimationFrame(loop)
      }

      raf = requestAnimationFrame(loop)
      return () => {
        cancelAnimationFrame(raf)
        window.removeEventListener('resize', resize)
      }
    }, [enabled])

    if (!enabled) return null
    return <canvas ref={canvasRef} className="dopamine-canvas" aria-hidden="true" />
  },
)
