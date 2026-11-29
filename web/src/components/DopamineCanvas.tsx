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
  x: number
  y: number
  vy: number
  headline: string
  subline: string
  color: string
  life: number
  maxLife: number
}

export const DopamineCanvas = forwardRef<DopamineCanvasHandle, { reducedFx: boolean }>(
  function DopamineCanvas({ reducedFx }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const particlesRef = useRef<Particle[]>([])
    const ringsRef = useRef<Ring[]>([])
    const calloutsRef = useRef<Callout[]>([])
    const pulseRef = useRef(0)

    useImperativeHandle(
      ref,
      () => ({
        pulseSlot() {
          pulseRef.current = Math.min(1, pulseRef.current + 0.55)
        },
        detonate(kind, headline, subline, combo) {
          const w = window.innerWidth
          const h = window.innerHeight
          const cx = w * (0.34 + Math.random() * 0.32)
          const cy = h * (0.24 + Math.random() * 0.22)
          const pal = PALETTES[kind] || PALETTES.BURN_CRANK
          const count = reducedFx ? 36 : Math.min(220, 95 + combo * 24)
          for (let i = 0; i < count; i++) {
            const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35
            const spd = (reducedFx ? 3 : 5) + Math.random() * (reducedFx ? 8 : 16 + combo * 1.4)
            particlesRef.current.push({
              x: cx,
              y: cy,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - Math.random() * 3.5,
              size: 1.8 + Math.random() * 4.2,
              color: pal[i % pal.length]!,
              life: 0,
              maxLife: 42 + Math.random() * 46,
              shape: i % 5 === 0 ? 'shard' : 'spark',
            })
          }
          const ringCount = reducedFx ? 1 : Math.min(4, 2 + Math.floor(combo / 2))
          for (let i = 0; i < ringCount; i++) {
            ringsRef.current.push({
              x: cx,
              y: cy,
              r: 14 + i * 22,
              maxR: Math.max(w, h) * (0.58 + i * 0.16),
              color: pal[i % pal.length]!,
              alpha: 0.9 - i * 0.16,
              width: 5 - i,
            })
          }
          calloutsRef.current.push({
            x: w < 640 ? w * 0.5 : Math.min(w - 240, Math.max(240, cx)),
            y: Math.max(118, Math.min(h * 0.42, cy - 12)),
            vy: -1.2,
            headline,
            subline,
            color: pal[0]!,
            life: 0,
            maxLife: 115,
          })
        },
      }),
      [reducedFx],
    )

    useEffect(() => {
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
          const grad = ctx.createRadialGradient(width * 0.5, 0, 10, width * 0.5, 0, width * 0.65)
          grad.addColorStop(0, `rgba(255, 30, 66, ${0.12 * p})`)
          grad.addColorStop(0.5, `rgba(255, 184, 0, ${0.05 * p})`)
          grad.addColorStop(1, 'rgba(0,0,0,0)')
          ctx.fillStyle = grad
          ctx.fillRect(0, 0, width, height * 0.55)
          pulseRef.current *= 0.91
        }

        ctx.save()
        ctx.globalCompositeOperation = 'lighter'

        const nextRings: Ring[] = []
        for (const r of ringsRef.current) {
          r.r += (r.maxR - r.r) * 0.085 + 6
          r.alpha *= 0.925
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
          p.vy = p.vy * 0.962 + 0.18
          p.x += p.vx
          p.y += p.vy
          const rem = 1 - p.life / p.maxLife
          if (rem > 0.02) {
            ctx.globalAlpha = Math.min(1, rem * 1.25)
            ctx.fillStyle = p.color
            if (p.shape === 'shard') {
              ctx.save()
              ctx.translate(p.x, p.y)
              ctx.rotate(Math.atan2(p.vy, p.vx))
              ctx.fillRect(-p.size * 2.2, -p.size * 0.55, p.size * 4.4, p.size * 1.1)
              ctx.restore()
            } else {
              ctx.beginPath()
              ctx.arc(p.x, p.y, p.size * rem + 0.6, 0, Math.PI * 2)
              ctx.fill()
            }
            nextParts.push(p)
          }
        }
        particlesRef.current = nextParts
        ctx.restore()

        const nextCallouts: Callout[] = []
        for (const c of calloutsRef.current) {
          c.life++
          c.y += c.vy
          c.vy *= 0.988
          const fadeIn = Math.min(1, c.life / 8)
          const fadeOut = Math.min(1, (c.maxLife - c.life) / 28)
          const alpha = Math.max(0, Math.min(fadeIn, fadeOut))
          if (c.life < c.maxLife) {
            ctx.save()
            ctx.globalAlpha = alpha
            const sm = width < 640
            const headFont = sm ? '800 16px "Chakra Petch", sans-serif' : '800 20px "Chakra Petch", sans-serif'
            const subFont = sm ? '600 11px "JetBrains Mono", monospace' : '600 12px "JetBrains Mono", monospace'
            const maxChars = sm ? 40 : 62
            const sub = c.subline.length > maxChars ? `${c.subline.slice(0, maxChars - 3)}...` : c.subline
            ctx.font = headFont
            const hw = ctx.measureText(c.headline).width
            ctx.font = subFont
            const sw = ctx.measureText(sub).width
            const pad = sm ? 14 : 20
            const bw = Math.min(width - 24, Math.max(hw, sw) + pad * 2)
            const bh = sm ? 50 : 58
            const bx = Math.max(12, Math.min(width - bw - 12, c.x - bw / 2))
            const by = c.y - (sm ? 22 : 26)
            ctx.fillStyle = 'rgba(7, 8, 13, 0.9)'
            ctx.strokeStyle = c.color
            ctx.lineWidth = 1.5
            ctx.shadowColor = c.color
            ctx.shadowBlur = 18
            ctx.beginPath()
            ctx.roundRect(bx, by, bw, bh, 12)
            ctx.fill()
            ctx.stroke()
            ctx.shadowBlur = 10
            ctx.textAlign = 'center'
            ctx.font = headFont
            ctx.fillStyle = c.color
            ctx.fillText(c.headline, bx + bw / 2, by + (sm ? 21 : 25))
            ctx.shadowBlur = 0
            ctx.font = subFont
            ctx.fillStyle = '#E8EDF7'
            ctx.fillText(sub, bx + bw / 2, by + (sm ? 39 : 45))
            ctx.restore()
            nextCallouts.push(c)
          }
        }
        calloutsRef.current = nextCallouts

        if (!reducedFx && frame % 24 === 0 && particlesRef.current.length < 30) {
          particlesRef.current.push({
            x: Math.random() * width,
            y: height + 8,
            vx: (Math.random() - 0.5) * 0.6,
            vy: -0.9 - Math.random() * 1.4,
            size: 1.5 + Math.random() * 1.5,
            color: Math.random() > 0.5 ? '#FF1E42' : '#FFB800',
            life: 0,
            maxLife: 130,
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
    }, [reducedFx])

    return <canvas ref={canvasRef} className="dopamine-canvas" aria-hidden="true" />
  },
)
