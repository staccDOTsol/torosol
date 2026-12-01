import type { ArenaEventKind } from './types'

class ArenaAudioEngine {
  ctx: AudioContext | null = null
  enabled = false
  masterEnabled = true

  setMasterEnabled(enabled: boolean): void {
    this.masterEnabled = enabled
    if (!enabled) {
      this.enabled = false
      if (this.ctx && this.ctx.state === 'running') {
        void this.ctx.suspend().catch(() => {})
      }
    }
  }

  ensure(): AudioContext | null {
    if (!this.masterEnabled || !this.enabled || typeof window === 'undefined') return null
    if (!this.ctx) {
      const AC = window.AudioContext || (window as any).webkitAudioContext
      if (!AC) return null
      this.ctx = new AC()
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume()
    }
    return this.ctx
  }

  unlock(): void {
    if (!this.masterEnabled) return
    this.enabled = true
    const ctx = this.ensure()
    if (!ctx) return
    const now = ctx.currentTime
    this.tone(ctx, 523.25, now, 0.08, 'triangle', 0.12)
    this.tone(ctx, 783.99, now + 0.06, 0.14, 'triangle', 0.12)
  }

  mute(): void {
    this.enabled = false
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => {})
    }
  }

  private tone(
    ctx: AudioContext,
    freq: number,
    start: number,
    dur: number,
    type: OscillatorType,
    gainPeak: number,
    rampTo?: number,
  ): void {
    const osc = ctx.createOscillator()
    const g = ctx.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(freq, start)
    if (rampTo) osc.frequency.exponentialRampToValueAtTime(rampTo, start + dur)
    g.gain.setValueAtTime(1e-4, start)
    g.gain.exponentialRampToValueAtTime(gainPeak, start + 0.012)
    g.gain.exponentialRampToValueAtTime(1e-4, start + dur)
    osc.connect(g)
    g.connect(ctx.destination)
    osc.start(start)
    osc.stop(start + dur + 0.02)
  }

  playEvent(kind: ArenaEventKind, combo: number): void {
    const ctx = this.ensure()
    if (!ctx) return
    const now = ctx.currentTime
    const mul = Math.min(1.5, 1 + (combo - 1) * 0.07)

    if (kind === 'BURN_CRANK' || kind === 'BURN_TO_NAV') {
      this.tone(ctx, 110, now, 0.44, 'sine', 0.32, 38)
      this.tone(ctx, 75, now, 0.32, 'sawtooth', 0.08, 42)
      const notes =
        kind === 'BURN_TO_NAV'
          ? [440, 554.37, 659.25, 880, 1108.73, 1318.51, 1760]
          : [440, 554.37, 659.25, 880, 1108.73, 1318.51]
      notes.forEach((f, i) => {
        this.tone(ctx, f * mul, now + i * 0.045, 0.24, 'triangle', 0.14)
      })
      return
    }
    if (kind === 'MINT_NAV' || kind === 'ORCA_BUY') {
      this.tone(ctx, 130, now, 0.25, 'sine', 0.26, 48)
      ;[523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        this.tone(ctx, f * mul, now + i * 0.05, 0.2, 'triangle', 0.13)
      })
      return
    }
    if (kind === 'LP_SHIFT' || kind === 'STAKE_CRANK') {
      this.tone(ctx, 160, now, 0.2, 'sine', 0.2, 65)
      this.tone(ctx, 392 * mul, now, 0.14, 'sawtooth', 0.07, 587.33 * mul)
      this.tone(ctx, 783.99 * mul, now + 0.08, 0.18, 'triangle', 0.1)
      return
    }
    this.tone(ctx, 95, now, 0.22, 'sine', 0.2, 44)
    this.tone(ctx, 493.88 * mul, now, 0.12, 'triangle', 0.11, 329.63)
  }
}

export const arenaAudio = new ArenaAudioEngine()
